/**
 * AgriFlow 3D — Farm Hardware Sensor & 12V DC Motor Simulation Engine
 * Hardware Sensor Suite:
 * - MPX5010DP Differential Pressure Sensor (0 - 10 kPa) across segment start & end
 * - YF-S201 Inlet & Outlet Hall-Effect Flow Sensors (1 - 30 L/min)
 * - MPU6050 / ADXL345 Pipe-Mounted Accelerometer (g RMS)
 * - ESP32 Wi-Fi Controller + 12V DC Water Pump ("Motor") with PWM & Instant Burst Auto-Shutoff
 *
 * Timing:
 * - Gradual Leak duration: ~45 seconds (< 2 minutes)
 * - Pipe Burst duration: ~10 seconds (< 1 minute), with instant motor auto-shutoff on burst onset
 */

(function (global) {
  'use strict';

  const MAX_TICKS = 120; // 120s (2:00) ESP32 1 Hz replay timeline

  const SENSORS_SPEC = {
    pressure: { part: 'MPX5010DP', range: '0–10 kPa', unit: 'kPa' },
    flow: { part: 'YF-S201 (x2)', range: '1–30 L/min', unit: 'L/min' },
    vibration: { part: 'MPU6050 / ADXL345', range: '±2g RMS', unit: 'g' },
    controller: { part: 'ESP32 Wi-Fi', rssi: '-54 dBm', rate: '1 Hz' },
    motor: { part: '12V DC Water Pump', maxV: 12.0, maxRpm: 2800 }
  };

  const ZONES = [
    { id: 'A', name: 'Zone A · North Borewell & Row Crops', color: '#22c55e' },
    { id: 'B', name: 'Zone B · Greenhouse & Pivot Field', color: '#38bdf8' },
    { id: 'C', name: 'Zone C · South Orchard & Farm Pond', color: '#a3e635' }
  ];

  // Segment baselines matched to MPX5010DP (0-10 kPa) & YF-S201 (1-30 L/min) & MPU6050 (g RMS)
  const SEGMENTS = [
    {
      id: 'SEG-01',
      name: 'Borewell Pump Mainline',
      zone: 'A',
      zoneLabel: 'Zone A · North Row Crops',
      baseDiffKpa: 1.40,
      baseFlow: 24.0,
      baseVibration: 0.10,
      diameterMm: 25,
      material: 'HDPE (12V Main)',
      start: [-13, 0.55, -7],
      end: [-4, 0.55, -7],
      bypassOffset: [0, 0, 1.35],
      valveId: 'V-01',
      bypassId: 'BYP-01',
      radius: 0.34
    },
    {
      id: 'SEG-02',
      name: 'Wheat Plot Lateral A',
      zone: 'A',
      zoneLabel: 'Zone A · North Row Crops',
      baseDiffKpa: 1.65,
      baseFlow: 15.0,
      baseVibration: 0.11,
      diameterMm: 20,
      material: 'PVC Sub-Main',
      start: [-4, 0.55, -7],
      end: [5, 0.55, -6],
      bypassOffset: [0, 0, 1.35],
      valveId: 'V-02',
      bypassId: 'BYP-02',
      radius: 0.29
    },
    {
      id: 'SEG-03',
      name: 'Greenhouse Drip Header',
      zone: 'B',
      zoneLabel: 'Zone B · Greenhouse & Pivot',
      baseDiffKpa: 1.85,
      baseFlow: 10.5,
      baseVibration: 0.12,
      diameterMm: 16,
      material: 'HDPE Drip Line',
      start: [5, 0.55, -6],
      end: [6, 0.55, 2],
      bypassOffset: [-1.45, 0, 0],
      valveId: 'V-03',
      bypassId: 'BYP-03',
      radius: 0.25
    },
    {
      id: 'SEG-04',
      name: 'Center-Pivot Feeder',
      zone: 'B',
      zoneLabel: 'Zone B · Greenhouse & Pivot',
      baseDiffKpa: 1.55,
      baseFlow: 12.5,
      baseVibration: 0.10,
      diameterMm: 20,
      material: 'PVC / HDPE',
      start: [-4, 0.55, -7],
      end: [-6, 0.55, 2],
      bypassOffset: [1.45, 0, 0],
      valveId: 'V-04',
      bypassId: 'BYP-04',
      radius: 0.28
    },
    {
      id: 'SEG-05',
      name: 'Orchard Sub-Main',
      zone: 'C',
      zoneLabel: 'Zone C · South Orchard',
      baseDiffKpa: 1.95,
      baseFlow: 9.0,
      baseVibration: 0.11,
      diameterMm: 16,
      material: 'PVC-U',
      start: [6, 0.55, 2],
      end: [0, 0.55, 7],
      bypassOffset: [-1.15, 0, -1.0],
      valveId: 'V-05',
      bypassId: 'BYP-05',
      radius: 0.25
    },
    {
      id: 'SEG-06',
      name: 'Pasture & Pond Return',
      zone: 'C',
      zoneLabel: 'Zone C · South Orchard',
      baseDiffKpa: 1.75,
      baseFlow: 11.0,
      baseVibration: 0.10,
      diameterMm: 20,
      material: 'HDPE',
      start: [-6, 0.55, 2],
      end: [0, 0.55, 7],
      bypassOffset: [1.15, 0, -1.0],
      valveId: 'V-06',
      bypassId: 'BYP-06',
      radius: 0.26
    }
  ];

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function gaussianNoise(rand, std) {
    const u1 = Math.max(1e-6, rand());
    const u2 = rand();
    return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2) * std;
  }

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  /**
   * Computes raw hardware sensor deviations:
   * - Gradual Leak: develops cleanly in ~45 seconds (< 2 minutes!)
   * - Sudden Burst: spikes immediately within 1 second (< 1 minute total event)
   */
  function evaluateFaultAt(faultType, startTick, t) {
    if (!faultType || faultType === 'normal' || t < startTick) {
      return { dpRiseKpa: 0, flowLossLpm: 0, vibRiseG: 0, severity: 0 };
    }
    const elapsed = t - startTick;

    if (faultType === 'gradual') {
      // Full gradual leak progression within 45 seconds (< 2 min requirement)
      const ramp = clamp(elapsed / 45, 0, 1);
      const eased = ramp * ramp * (3 - 2 * ramp);
      return {
        dpRiseKpa: 3.8 * eased,     // MPX5010DP rises from ~1.8 to ~5.6 kPa
        flowLossLpm: 4.8 * eased,   // YF-S201 mismatch rises to ~4.8 L/min
        vibRiseG: 0.42 * eased,     // MPU6050 rises by +0.42 g
        severity: eased * 0.80
      };
    }

    if (faultType === 'burst') {
      // Instant burst signature (< 1 min total event) triggers immediate ESP32 motor shutoff
      const hammer = Math.exp(-elapsed / 2.5) * 0.9;
      return {
        dpRiseKpa: 6.8 + hammer * 1.1, // MPX5010DP surges toward 8.5+ kPa
        flowLossLpm: 7.4 + hammer * 1.2,
        vibRiseG: 0.95 + hammer * 0.35, // MPU6050 shock spike > 1.0 g
        severity: 1.0
      };
    }

    return { dpRiseKpa: 0, flowLossLpm: 0, vibRiseG: 0, severity: 0 };
  }

  function getScenarioFaults(scenario) {
    switch (scenario) {
      case 'gradual':
        // Starts at t=12s, fully developed by t=57s (< 2 min!)
        return {
          'SEG-03': { type: 'gradual', startTick: 12 }
        };
      case 'burst':
        // Burst at t=15s -> instant motor auto-shutoff at t=15s (< 1 min!)
        return {
          'SEG-05': { type: 'burst', startTick: 15 }
        };
      case 'combined':
        // Gradual leak at t=10s (SEG-02), Burst at t=38s (SEG-05)
        return {
          'SEG-02': { type: 'gradual', startTick: 10 },
          'SEG-05': { type: 'burst', startTick: 38 }
        };
      case 'normal':
      default:
        return {};
    }
  }

  class PipelineSimulation {
    constructor() {
      this.scenario = 'normal';
      this.smaWindow = 5;
      this.autoShutoffEnabled = true;
      this.pwmPercent = 100; // 30% - 100% 12V DC pump PWM control
      this.manualMotorOverride = null; // null | { on: boolean, atTick: number }
      this.manualFaults = {};
      this.dispatched = {};
      this.autoIsolatedEvents = {};
      this.manualValveOverrides = {};
      this.series = {};
      this.motorTimeline = [];
      this.tripEvent = null;
      this.regenerateSeries();
    }

    setScenario(scenario) {
      this.scenario = scenario;
      this.manualFaults = {};
      this.manualMotorOverride = null;
      this.dispatched = {};
      this.autoIsolatedEvents = {};
      this.manualValveOverrides = {};
      this.regenerateSeries();
    }

    setSmaWindow(n) {
      this.smaWindow = clamp(Math.round(n), 3, 12);
      this.regenerateSeries();
    }

    setAutoShutoffEnabled(enabled) {
      this.autoShutoffEnabled = !!enabled;
      this.regenerateSeries();
    }

    setPwmPercent(pwm) {
      this.pwmPercent = clamp(Math.round(pwm), 30, 100);
      this.regenerateSeries();
    }

    restartMotorAt(currentTick) {
      if (this.tripEvent && this.tripEvent.segId) {
        this.manualFaults[this.tripEvent.segId] = { type: 'normal', startTick: currentTick };
      }
      this.manualMotorOverride = { on: true, atTick: currentTick };
      this.regenerateSeries();
    }

    setManualMotor(on, currentTick) {
      if (on && this.tripEvent && this.tripEvent.segId && currentTick >= this.tripEvent.tick) {
        this.manualFaults[this.tripEvent.segId] = { type: 'normal', startTick: currentTick };
      }
      this.manualMotorOverride = { on: !!on, atTick: currentTick };
      this.regenerateSeries();
    }

    injectFault(segId, faultType, currentTick) {
      this.manualFaults[segId] = { type: faultType, startTick: currentTick };
      if (faultType === 'burst') {
        this.manualMotorOverride = null;
      }
      this.regenerateSeries();
    }

    toggleDispatched(segId) {
      this.dispatched[segId] = !this.dispatched[segId];
    }

    getValveState(segId, t) {
      const tick = typeof t === 'number' ? clamp(Math.round(t), 0, MAX_TICKS) : MAX_TICKS;
      let state = { valveOpen: true, bypassActive: false, autoIsolated: false, event: null };
      const autoEv = this.autoIsolatedEvents[segId];
      if (autoEv && tick >= autoEv.tick) {
        state = { valveOpen: false, bypassActive: true, autoIsolated: true, event: autoEv };
      }
      const man = this.manualValveOverrides[segId];
      if (man && tick >= man.atTick) {
        state = {
          valveOpen: man.valveOpen,
          bypassActive: man.bypassActive,
          autoIsolated: false,
          event: autoEv || null
        };
      }
      return state;
    }

    setValveOpen(segId, open, currentTick) {
      const tick = typeof currentTick === 'number' ? Math.round(currentTick) : 0;
      const cur = this.getValveState(segId, tick);
      this.manualValveOverrides[segId] = { valveOpen: !!open, bypassActive: cur.bypassActive, atTick: tick };
      this.regenerateSeries();
    }

    setBypassActive(segId, active, currentTick) {
      const tick = typeof currentTick === 'number' ? Math.round(currentTick) : 0;
      const cur = this.getValveState(segId, tick);
      this.manualValveOverrides[segId] = { valveOpen: cur.valveOpen, bypassActive: !!active, atTick: tick };
      this.regenerateSeries();
    }

    isolateAndBypass(segId, currentTick) {
      const tick = typeof currentTick === 'number' ? Math.round(currentTick) : 0;
      this.manualValveOverrides[segId] = { valveOpen: false, bypassActive: true, atTick: tick };
      // Allow motor to resume delivering water through alternate pipeline if it was tripped by this isolated segment
      if (this.tripEvent && this.tripEvent.segId === segId) {
        this.manualMotorOverride = { on: true, atTick: tick };
      }
      this.regenerateSeries();
    }

    completeRepair(segId, currentTick) {
      const tick = typeof currentTick === 'number' ? Math.round(currentTick) : 0;
      this.manualFaults[segId] = { type: 'normal', startTick: tick };
      this.manualValveOverrides[segId] = { valveOpen: true, bypassActive: false, atTick: tick };
      if (this.tripEvent && this.tripEvent.segId === segId) {
        this.manualMotorOverride = { on: true, atTick: tick };
      }
      this.regenerateSeries();
    }

    _scoreFromDeltas(dpRiseKpa, flowMismatchLpm, vibRiseG) {
      const pScore = clamp((dpRiseKpa / 4.2) * 35, 0, 35);
      const fScore = clamp((flowMismatchLpm / 5.2) * 35, 0, 35);
      const vScore = clamp((vibRiseG / 0.55) * 30, 0, 30);
      return {
        p: Math.round(pScore),
        f: Math.round(fScore),
        v: Math.round(vScore),
        total: Math.round(clamp(pScore + fScore + vScore, 0, 100))
      };
    }

    regenerateSeries() {
      const scenarioFaults = getScenarioFaults(this.scenario);
      const scenarioSeed = this.scenario.split('').reduce((acc, ch) => acc + ch.charCodeAt(0) * 31, 4099);
      const pwmScale = this.pwmPercent / 100;

      // Pass 1: Sensor readings driven by PWM scale before auto-shutoff
      const baseSeries = {};
      SEGMENTS.forEach((seg, idx) => {
        const rand = mulberry32(scenarioSeed + idx * 9973);
        const samples = [];

        const override = this.manualFaults[seg.id];
        const fault = override
          ? (override.type === 'normal' ? null : override)
          : (scenarioFaults[seg.id] || null);

        for (let t = 0; t <= MAX_TICKS; t++) {
          const cycleWave = Math.sin((t / MAX_TICKS) * Math.PI * 2) * 0.04;
          const transient = (t === 8 || t === 74) && idx % 2 === 0 ? 1 : 0;

          const f = fault ? evaluateFaultAt(fault.type, fault.startTick, t) : { dpRiseKpa: 0, flowLossLpm: 0, vibRiseG: 0, severity: 0 };

          const dpNoise = gaussianNoise(rand, 0.05) + transient * 0.25;
          const fInNoise = gaussianNoise(rand, 0.03) + transient * 0.30;
          const fOutNoise = gaussianNoise(rand, 0.03) + transient * 0.25;
          const vNoise = gaussianNoise(rand, 0.010) + transient * 0.04;

          const nomFlow = seg.baseFlow * pwmScale * (1 + cycleWave);
          const nomDp = seg.baseDiffKpa * (0.45 + 0.55 * pwmScale);
          const nomVib = seg.baseVibration * (0.6 + 0.4 * pwmScale);

          // MPX5010DP differential sensor (0 - 10 kPa)
          const diffPressureKpa = clamp(nomDp + f.dpRiseKpa * (0.5 + 0.5 * pwmScale) + dpNoise, 0.1, 10.0);
          // YF-S201 inlet & outlet flow sensors (1 - 30 L/min)
          const flowIn = clamp(nomFlow + fInNoise + f.flowLossLpm * 0.25 * pwmScale, 0, 30.0);
          const flowOut = clamp(nomFlow + fOutNoise - f.flowLossLpm * 0.75 * pwmScale, 0, 30.0);
          const flowMismatch = Math.max(0, flowIn - flowOut);
          // MPU6050 / ADXL345 accelerometer (g RMS)
          const vibration = clamp(nomVib + f.vibRiseG * (0.5 + 0.5 * pwmScale) + vNoise, 0.02, 2.0);

          samples.push({
            t,
            diffPressureKpa,
            flowIn,
            flowOut,
            flowMismatch,
            vibration,
            faultSeverity: f.severity,
            faultType: fault && t >= fault.startTick ? fault.type : 'none'
          });
        }
        baseSeries[seg.id] = samples;
      });

      // Pass 2:
      // - Sudden Pipe Burst -> Motor turns OFF immediately!
      // - Gradual Leak (>= 65%) -> Valve closes AUTOMATICALLY, Alternate Bypass turns ON, Motor stays RUNNING!
      this.tripEvent = null;
      this.autoIsolatedEvents = {};
      for (let t = 0; t <= MAX_TICKS; t++) {
        for (const seg of SEGMENTS) {
          const man = this.manualValveOverrides[seg.id];
          if (man && t >= man.atTick && !man.valveOpen) continue; // Already manually closed
          if (this.autoIsolatedEvents[seg.id] && t >= this.autoIsolatedEvents[seg.id].tick && !(man && t >= man.atTick && man.valveOpen)) {
            continue; // Already auto-isolated
          }

          const arr = baseSeries[seg.id];
          const sample = arr[t];
          const start = Math.max(0, t - this.smaWindow + 1);
          const slice = arr.slice(start, t + 1);
          const avg = (k) => slice.reduce((sum, x) => sum + x[k], 0) / slice.length;

          const nomDp = seg.baseDiffKpa * (0.45 + 0.55 * pwmScale);
          const nomVib = seg.baseVibration * (0.6 + 0.4 * pwmScale);
          const dpRise = Math.max(0, avg('diffPressureKpa') - nomDp);
          const fMis = avg('flowMismatch');
          const vRise = Math.max(0, avg('vibration') - nomVib);
          const score = this._scoreFromDeltas(dpRise, fMis, vRise).total;

          if (sample.faultType === 'burst') {
            if (
              this.autoShutoffEnabled &&
              !this.tripEvent &&
              !(this.manualMotorOverride && this.manualMotorOverride.on && t >= this.manualMotorOverride.atTick)
            ) {
              this.tripEvent = {
                tick: t,
                segId: seg.id,
                segName: seg.name,
                reason: 'BURST',
                dpRise: 6.8,
                flowMismatch: 7.4 * pwmScale,
                vibRise: 0.95 * (0.5 + 0.5 * pwmScale),
                score: 100
              };
            }
          } else if (sample.faultType === 'gradual' && score >= 65 && !this.autoIsolatedEvents[seg.id]) {
            // Gradual leak: Auto-close this segment's valve & activate alternate bypass, keep motor RUNNING!
            this.autoIsolatedEvents[seg.id] = {
              tick: t,
              segId: seg.id,
              segName: seg.name,
              dpRise,
              flowMismatch: fMis,
              vibRise: vRise,
              score
            };
          }
        }
      }

      // Pass 3: Build 12V DC Motor Real-Time Timeline (Voltage, Current, Power, RPM)
      this.motorTimeline = [];
      for (let t = 0; t <= MAX_TICKS; t++) {
        let motorOn = true;
        let autoTripped = false;

        if (this.tripEvent && t >= this.tripEvent.tick) {
          motorOn = false;
          autoTripped = true;
        }
        if (this.manualMotorOverride && t >= this.manualMotorOverride.atTick) {
          motorOn = this.manualMotorOverride.on;
          if (motorOn) autoTripped = false;
        }

        let rpmFactor = pwmScale;
        let voltage = motorOn ? 12.0 * pwmScale : 0.0;
        let current = 0;

        if (motorOn) {
          // Slight current bump on burst tick before relay cuts
          const isBurstTick = this.tripEvent && t === this.tripEvent.tick;
          current = (0.45 + 1.95 * pwmScale) + (isBurstTick ? 0.65 : 0);
        } else {
          const offStart = this.manualMotorOverride && !this.manualMotorOverride.on
            ? this.manualMotorOverride.atTick
            : (this.tripEvent ? this.tripEvent.tick : t);
          const offElapsed = Math.max(0, t - offStart);
          // Inertia coast-down (< 2s) while electrical supply is 0.0 V / 0.00 A immediately!
          rpmFactor = pwmScale * Math.exp(-offElapsed / 0.9);
          if (rpmFactor < 0.03) rpmFactor = 0;
          voltage = 0.0;
          current = 0.0;
        }

        const rpm = Math.round(SENSORS_SPEC.motor.maxRpm * rpmFactor);
        const powerW = Number((voltage * current).toFixed(1));

        this.motorTimeline.push({
          t,
          on: motorOn,
          autoTripped,
          pwmPercent: motorOn ? this.pwmPercent : 0,
          voltage: Number(voltage.toFixed(1)),
          current: Number(current.toFixed(2)),
          powerW,
          rpmFactor,
          rpm,
          esp32Connected: true,
          esp32Rssi: -54 + Math.round(Math.sin(t * 0.4) * 2),
          relayState: motorOn ? 'CLOSED (ENERGIZED)' : 'OPEN (CUTOFF)',
          trippedBy: autoTripped && this.tripEvent ? this.tripEvent : null
        });
      }

      // Pass 4: Apply instant motor shutoff & per-tick isolation valve state to pipe readings
      SEGMENTS.forEach((seg) => {
        const rawArr = baseSeries[seg.id];
        this.series[seg.id] = rawArr.map((sample, t) => {
          const m = this.motorTimeline[t];
          const vState = this.getValveState(seg.id, t);
          if (!vState.valveOpen) {
            return {
              t: sample.t,
              diffPressureKpa: 0.05,
              flowIn: 0,
              flowOut: 0,
              flowMismatch: 0,
              vibration: 0.02,
              faultSeverity: 0,
              faultType: sample.faultType
            };
          }
          if (m.on) return sample;

          const scale = m.rpmFactor;
          const flowIn = sample.flowIn * scale;
          const flowOut = sample.flowOut * scale;
          return {
            t: sample.t,
            diffPressureKpa: clamp(sample.diffPressureKpa * (0.05 + 0.95 * scale), 0.05, 10.0),
            flowIn,
            flowOut,
            flowMismatch: Math.max(0, flowIn - flowOut),
            vibration: clamp(0.02 + (sample.vibration - 0.02) * scale, 0.01, 2.0),
            faultSeverity: sample.faultSeverity * scale,
            faultType: sample.faultType
          };
        });
      });
    }

    getMotorState(t) {
      const tick = clamp(Math.round(t), 0, MAX_TICKS);
      return this.motorTimeline[tick] || this.motorTimeline[0];
    }

    getSegmentSnapshot(segId, t) {
      const seg = SEGMENTS.find((s) => s.id === segId);
      const samples = this.series[segId];
      const tick = clamp(Math.round(t), 0, MAX_TICKS);
      const motor = this.getMotorState(tick);
      const pwmScale = this.pwmPercent / 100;

      const start = Math.max(0, tick - this.smaWindow + 1);
      const windowSlice = samples.slice(start, tick + 1);
      const avg = (key) => windowSlice.reduce((sum, item) => sum + item[key], 0) / windowSlice.length;

      const smaDiffKpa = avg('diffPressureKpa');
      const smaFlowIn = avg('flowIn');
      const smaFlowOut = avg('flowOut');
      const smaFlowMismatch = avg('flowMismatch');
      const smaVibration = avg('vibration');

      const nomDp = seg.baseDiffKpa * (0.45 + 0.55 * pwmScale);
      const nomVib = seg.baseVibration * (0.6 + 0.4 * pwmScale);

      const dpRiseKpa = Math.max(0, smaDiffKpa - nomDp);
      const vibrationRiseG = Math.max(0, smaVibration - nomVib);

      let scoreBreakdown = this._scoreFromDeltas(dpRiseKpa, smaFlowMismatch, vibrationRiseG);

      const trippedThisSegment = !!(motor.autoTripped && motor.trippedBy && motor.trippedBy.segId === seg.id);
      const vState = this.getValveState(seg.id, tick);
      const bypassFlowLpm = (vState.bypassActive && motor.on) ? Number((seg.baseFlow * pwmScale).toFixed(1)) : 0;
      const autoIsolatedThisSegment = !vState.valveOpen && vState.autoIsolated;

      // When valve is closed, original pipe leakage and telemetry drop to exact zero immediately (no SMA lag)
      const effectiveSmaDiffKpa = vState.valveOpen ? smaDiffKpa : 0.0;
      const effectiveSmaFlowIn = vState.valveOpen ? smaFlowIn : 0.0;
      const effectiveSmaFlowOut = vState.valveOpen ? smaFlowOut : 0.0;
      const effectiveSmaFlowMismatch = vState.valveOpen ? smaFlowMismatch : 0.0;
      const effectiveSmaVibration = vState.valveOpen ? smaVibration : 0.0;
      const effectiveDpRiseKpa = vState.valveOpen ? dpRiseKpa : 0.0;
      const effectiveVibRiseG = vState.valveOpen ? vibrationRiseG : 0.0;

      if (!vState.valveOpen) {
        scoreBreakdown = { p: 0, f: 0, v: 0, total: 0 };
      }

      let status = 'normal';
      let statusLabel = 'NORMAL';
      let signals = [];
      let actionHint = 'ESP32 telemetry nominal';

      if (autoIsolatedThisSegment) {
        const ev = vState.event;
        scoreBreakdown = this._scoreFromDeltas(ev.dpRise, ev.flowMismatch, ev.vibRise);
        scoreBreakdown.total = Math.max(65, ev.score || scoreBreakdown.total);
        status = 'bypass';
        statusLabel = 'AUTO-ISOLATED · BYPASS ON';
        signals = [
          { type: 'ok', label: `Original Pipe Leak: 0.0 L/min (${seg.valveId} CLOSED)` },
          { type: 'bypass', label: `${seg.bypassId} carrying ${bypassFlowLpm.toFixed(1)} L/min` }
        ];
        actionHint = 'Motor ON · Zero leak · Water via alternate pipe';
      } else if (!vState.valveOpen) {
        scoreBreakdown = { p: 0, f: 0, v: 0, total: 0 };
        status = vState.bypassActive ? 'bypass' : 'isolated';
        statusLabel = vState.bypassActive ? 'UNDER REPAIR · BYPASS ON' : 'VALVE CLOSED';
        signals = [
          { type: 'ok', label: `Original Pipe Leak: 0.0 L/min (${seg.valveId} CLOSED)` }
        ];
        if (vState.bypassActive) {
          signals.push({
            type: 'bypass',
            label: motor.on
              ? `${seg.bypassId} carrying ${bypassFlowLpm.toFixed(1)} L/min`
              : `${seg.bypassId} armed (Start motor to pump)`
          });
        }
        actionHint = vState.bypassActive
          ? 'Zero leak · Repair pipe then click Finish Repair'
          : 'Enable Alternate Bypass to keep water flowing';
        scoreBreakdown = { p: 0, f: 0, v: 0, total: 0 };
        status = vState.bypassActive ? 'bypass' : 'isolated';
        statusLabel = vState.bypassActive ? 'UNDER REPAIR · BYPASS ON' : 'VALVE CLOSED';
        signals = [
          { type: 'ok', label: `${seg.valveId} CLOSED (Isolated for repair)` }
        ];
        if (vState.bypassActive) {
          signals.push({
            type: 'bypass',
            label: motor.on
              ? `${seg.bypassId} carrying ${bypassFlowLpm.toFixed(1)} L/min`
              : `${seg.bypassId} armed (Start motor to pump)`
          });
        }
        actionHint = vState.bypassActive
          ? 'Repair pipe then click Finish Repair'
          : 'Enable Alternate Bypass to keep water flowing';
      } else if (trippedThisSegment) {
        // Latch exact peak sensor readings captured by ESP32 when critical/burst cutoff fired
        const tb = motor.trippedBy;
        const peakDp = tb.dpRise || 3.5;
        const peakFlow = tb.flowMismatch || 4.0;
        const peakVib = tb.vibRise || 0.35;
        scoreBreakdown = this._scoreFromDeltas(peakDp, peakFlow, peakVib);
        scoreBreakdown.total = Math.max(tb.reason === 'BURST' ? 100 : 65, tb.score || scoreBreakdown.total);
        status = 'critical';
        statusLabel = tb.reason === 'BURST' ? 'BURST · MOTOR OFF' : 'CRITICAL · MOTOR OFF';
        signals = [
          { type: 'p', label: `MPX5010DP Surge (+${peakDp.toFixed(2)} kPa ΔP)` },
          { type: 'f', label: `YF-S201 Mismatch (+${peakFlow.toFixed(1)} L/min)` },
          { type: 'v', label: `MPU6050 Shock (+${peakVib.toFixed(2)} g)` }
        ];
        actionHint = `ESP32 cut 12V pump (${tb.reason}) · Farmer alerted`;
      } else if (!motor.on) {
        scoreBreakdown = { p: 0, f: 0, v: 0, total: 0 };
        status = 'normal';
        statusLabel = 'PUMP OFF';
        signals = [{ type: 'ok', label: '12V DC Pump OFF · Zero flow' }];
        actionHint = 'Motor stopped · Line safe';
      } else {
        if (scoreBreakdown.total >= 65) {
          status = 'critical';
          statusLabel = 'CRITICAL';
        } else if (scoreBreakdown.total >= 30) {
          status = 'watch';
          statusLabel = 'SUSPICIOUS';
        }

        if (dpRiseKpa >= 0.75) {
          signals.push({ type: 'p', label: `MPX5010DP ΔP (+${dpRiseKpa.toFixed(2)} kPa)` });
        }
        if (smaFlowMismatch >= 1.1) {
          signals.push({ type: 'f', label: `YF-S201 Loss (+${smaFlowMismatch.toFixed(1)} L/min)` });
        }
        if (vibrationRiseG >= 0.10) {
          signals.push({ type: 'v', label: `MPU6050 Vib (+${vibrationRiseG.toFixed(2)} g)` });
        }
        if (signals.length === 0) {
          signals.push({ type: 'ok', label: 'MPX5010DP, YF-S201 & MPU6050 nominal' });
        }

        if (status === 'critical') {
          actionHint = 'Inspect lateral & isolate solenoid';
        } else if (status === 'watch') {
          actionHint = 'Early gradual leak (<2 min) · Inspect joint';
        }
      }

      const raw = samples[tick];

      return {
        seg,
        tick,
        raw,
        motor,
        valveOpen: vState.valveOpen,
        bypassActive: vState.bypassActive,
        bypassFlowLpm,
        autoIsolatedThisSegment,
        trippedThisSegment,
        sma: {
          diffPressureKpa: effectiveSmaDiffKpa,
          flowIn: effectiveSmaFlowIn,
          flowOut: effectiveSmaFlowOut,
          flowMismatch: effectiveSmaFlowMismatch,
          vibration: effectiveSmaVibration
        },
        deltas: {
          dpRiseKpa: effectiveDpRiseKpa,
          flowMismatch: effectiveSmaFlowMismatch,
          vibrationRiseG: effectiveVibRiseG
        },
        scoreBreakdown,
        status,
        statusLabel,
        signals,
        actionHint,
        dispatched: !!this.dispatched[segId]
      };
    }

    getSegmentHistory(segId, endTick) {
      const limit = clamp(Math.round(endTick), 0, MAX_TICKS);
      const history = [];
      for (let i = 0; i <= limit; i++) {
        history.push(this.getSegmentSnapshot(segId, i));
      }
      return history;
    }

    getAllSnapshots(t) {
      return SEGMENTS.map((seg) => this.getSegmentSnapshot(seg.id, t));
    }

    getRankedQueue(t) {
      return this.getAllSnapshots(t).sort((a, b) => {
        if (b.scoreBreakdown.total !== a.scoreBreakdown.total) {
          return b.scoreBreakdown.total - a.scoreBreakdown.total;
        }
        if (a.autoIsolatedThisSegment !== b.autoIsolatedThisSegment) {
          return a.autoIsolatedThisSegment ? -1 : 1;
        }
        return b.deltas.flowMismatch - a.deltas.flowMismatch;
      });
    }
  }

  global.HydroSim = {
    MAX_TICKS,
    SENSORS_SPEC,
    ZONES,
    SEGMENTS,
    PipelineSimulation
  };
})(window);
