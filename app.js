/**
 * HydroSense 3D — Main UI & Replay Controller
 */

(function () {
  'use strict';

  const sim = new window.HydroSim.PipelineSimulation();

  let currentTick = 0;
  let isPlaying = true;
  let playbackSpeed = 1;
  let selectedSegId = 'SEG-03';
  let activeView = 'twin';
  let lastStepMs = performance.now();

  // DOM References
  const elPlayBtn = document.getElementById('btn-play');
  const elPlayIcon = document.getElementById('play-icon');
  const elPlayLabel = document.getElementById('play-label');
  const elRestartBtn = document.getElementById('btn-restart');
  const elScrubber = document.getElementById('timeline-scrubber');
  const elTimeDisplay = document.getElementById('time-display');
  const elSmaSlider = document.getElementById('sma-window');
  const elSmaValue = document.getElementById('sma-value');
  const elSpeedSelect = document.getElementById('speed-select');

  const elKpiMotor = document.getElementById('kpi-motor');
  const elChkAutoShutoff = document.getElementById('chk-autoshutoff');
  const elBtnMotorAction = document.getElementById('btn-motor-action');
  const elKpiAlerts = document.getElementById('kpi-alerts');

  // Motor Controller Panel Elements
  const elEsp32Status = document.getElementById('esp32-status-text');
  const elPanelMotorBadge = document.getElementById('panel-motor-badge');
  const elMcVoltage = document.getElementById('mc-voltage');
  const elMcCurrent = document.getElementById('mc-current');
  const elMcPower = document.getElementById('mc-power');
  const elMcRpm = document.getElementById('mc-rpm');
  const elMcPwmVal = document.getElementById('mc-pwm-val');
  const elMcPwmSlider = document.getElementById('mc-pwm-slider');
  const elMcBtnStart = document.getElementById('mc-btn-start');
  const elMcBtnStop = document.getElementById('mc-btn-stop');
  const elMcBtnReset = document.getElementById('mc-btn-reset');
  const elMcRelayState = document.getElementById('mc-relay-state');
  const elMcTripNote = document.getElementById('mc-trip-note');

  // Farmer Details & Instant Alert Dispatch Elements
  const elFarmerName = document.getElementById('farmer-name');
  const elFarmerPhone = document.getElementById('farmer-phone');
  const elFarmerEmail = document.getElementById('farmer-email');
  const elBtnSaveFarmer = document.getElementById('btn-save-farmer');
  const elBtnTestAlert = document.getElementById('btn-test-alert');
  const elFarmerSaveHint = document.getElementById('farmer-save-hint');
  const elFarmerNotifyBadge = document.getElementById('farmer-notify-badge');
  const elFarmerAlertLog = document.getElementById('farmer-alert-log');
  const elToastContainer = document.getElementById('alert-toast-container');
  const elTwilioChannel = document.getElementById('twilio-channel-select');
  const elTwilioFromLabel = document.getElementById('twilio-from-label');
  const elTwilioFrom = document.getElementById('twilio-from-input');
  const elBtnSaveTwilio = document.getElementById('btn-save-twilio');
  const elChkTwilioSms = document.getElementById('chk-twilio-sms');
  const elTwilioStatusLine = document.getElementById('twilio-status-line');

  const FARMER_STORAGE_KEY = 'agriflow_farmer_profile';
  const sentAlertKeys = new Set();
  let farmerAlertHistory = [];

  function normalizePhone(num) {
    const clean = (num || '').replace(/[^\+\d]/g, '').trim();
    if (/^\d{10}$/.test(clean)) return `+91${clean}`;
    if (/^\d{11,15}$/.test(clean)) return `+${clean}`;
    return clean;
  }

  function getFarmerProfile() {
    const rawPhone = (elFarmerPhone.value || '').trim();
    const norm = normalizePhone(rawPhone);
    return {
      name: (elFarmerName.value || '').trim() || 'Farmer',
      phone: norm || rawPhone || 'N/A',
      email: (elFarmerEmail.value || '').trim() || 'N/A'
    };
  }

  async function syncFarmerPhoneToTwilio(showStatus) {
    const profile = getFarmerProfile();
    try {
      await fetch('/api/twilio-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipientNumber: profile.phone === 'N/A' ? '' : profile.phone })
      });
      if (showStatus) await refreshTwilioStatus();
    } catch (e) { /* ignore */ }
  }

  async function refreshTwilioStatus() {
    const profile = getFarmerProfile();
    const channel = elTwilioChannel.value || 'whatsapp';
    try {
      const res = await fetch('/api/twilio-status');
      if (!res.ok) return;
      const data = await res.json();
      if (data.channel && !elTwilioChannel.dataset.userChanged) {
        elTwilioChannel.value = data.channel;
      }
      const activeCh = elTwilioChannel.value || 'whatsapp';
      if (activeCh === 'whatsapp') {
        elTwilioFromLabel.textContent = 'WhatsApp Sandbox From #';
        elTwilioFrom.value = (data.whatsappFrom || '+14155238886').replace(/^whatsapp:/, '');
        elTwilioStatusLine.textContent = `Twilio WhatsApp Ready (${elTwilioFrom.value}) → whatsapp:${profile.phone}`;
        elTwilioStatusLine.style.color = '#34d399';
      } else {
        elTwilioFromLabel.textContent = 'Twilio SMS From #';
        elTwilioFrom.value = data.fromNumber || '';
        if (data.configured && data.hasFrom) {
          elTwilioStatusLine.textContent = `Twilio SMS Live (${data.fromNumber}) → To ${profile.phone}`;
          elTwilioStatusLine.style.color = '#34d399';
        } else {
          elTwilioStatusLine.textContent = `Twilio Auth OK · To: ${profile.phone} (Enter Twilio SMS From #)`;
          elTwilioStatusLine.style.color = '#fbbf24';
        }
      }
    } catch (e) {
      elTwilioStatusLine.textContent = `Twilio API offline · Target: ${profile.phone}`;
    }
  }

  async function saveTwilioFromNumber() {
    const channel = elTwilioChannel.value || 'whatsapp';
    const rawFrom = (elTwilioFrom.value || '').trim();
    const profile = getFarmerProfile();
    const payload = {
      channel,
      recipientNumber: profile.phone === 'N/A' ? '' : profile.phone
    };
    if (channel === 'whatsapp') payload.whatsappFrom = rawFrom || '+14155238886';
    else payload.fromNumber = rawFrom;

    try {
      const res = await fetch('/api/twilio-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (data.ok) await refreshTwilioStatus();
    } catch (e) { /* ignore */ }
  }

  function loadFarmerProfile() {
    try {
      const saved = localStorage.getItem(FARMER_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed.name) elFarmerName.value = parsed.name;
        if (parsed.phone) elFarmerPhone.value = parsed.phone;
        if (parsed.email) elFarmerEmail.value = parsed.email;
      }
    } catch (e) { /* ignore storage errors */ }
  }

  function saveFarmerProfile(showHint) {
    const profile = getFarmerProfile();
    try {
      localStorage.setItem(FARMER_STORAGE_KEY, JSON.stringify(profile));
    } catch (e) { /* ignore storage errors */ }
    syncFarmerPhoneToTwilio(true);
    if (showHint) {
      elFarmerSaveHint.textContent = `Saved & synced SMS → ${profile.phone}`;
      setTimeout(() => {
        elFarmerSaveHint.textContent = 'Auto-dispatch active';
      }, 2500);
    }
  }

  function buildExactAlertText(title, message, farmer, simTime) {
    return `${title} (${simTime})\nTo: ${farmer.name} (${farmer.phone} · ${farmer.email})\n${message}`;
  }

  function showFarmerToast(entry) {
    const toast = document.createElement('div');
    toast.className = `alert-toast ${entry.severity}`;
    toast.innerHTML = `
      <div class="alert-log-head">
        <span>${entry.severity === 'critical' ? '🚨' : '⚠️'} <strong>SMS &amp; Dashboard Alert</strong></span>
        <span class="mono toast-twilio-badge" style="font-size:10px;color:#94a3b8;">${entry.twilioStatus || 'Sending...'}</span>
      </div>
      <pre class="toast-exact-msg">${entry.smsText}</pre>
    `;
    entry._toastEl = toast;
    elToastContainer.prepend(toast);
    while (elToastContainer.children.length > 3) {
      elToastContainer.lastElementChild.remove();
    }
    setTimeout(() => {
      if (toast.parentNode) toast.remove();
    }, 6500);
  }

  function renderFarmerAlertLog() {
    if (farmerAlertHistory.length === 0) {
      elFarmerAlertLog.innerHTML = '<div class="alert-log-empty">No alerts dispatched yet. Telemetry nominal.</div>';
      elFarmerNotifyBadge.className = 'status-pill normal';
      elFarmerNotifyBadge.textContent = 'READY';
      return;
    }

    const latest = farmerAlertHistory[0];
    elFarmerNotifyBadge.className = `status-pill ${latest.severity === 'critical' ? 'critical' : 'watch'}`;
    elFarmerNotifyBadge.textContent = latest.severity === 'critical' ? 'SMS+EMAIL SENT' : 'WARN SENT';

    elFarmerAlertLog.innerHTML = farmerAlertHistory.slice(0, 8).map((entry, idx) => {
      return `
        <div class="alert-log-entry ${entry.severity}">
          <div class="alert-log-head">
            <span>${entry.title}</span>
            <span class="mono">${entry.simTime} · ${entry.clockTime}</span>
          </div>
          <pre class="toast-exact-msg" style="font-size:10.5px;">${entry.smsText}</pre>
          <div class="alert-log-links mono">
            <button type="button" class="mini-btn btn-copy-sms" data-idx="${idx}">Copy SMS</button>
            <button type="button" class="mini-btn btn-copy-email" data-idx="${idx}">Copy Email</button>
            <span style="color:${entry.twilioOk ? '#34d399' : '#fbbf24'};align-self:center;">${entry.twilioStatus || '✓ Dispatched'}</span>
          </div>
        </div>
      `;
    }).join('');

    elFarmerAlertLog.querySelectorAll('.btn-copy-sms').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = farmerAlertHistory[Number(btn.dataset.idx)];
        if (!item) return;
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(item.smsText).catch(() => {});
        }
        btn.textContent = '✓ Copied SMS';
        setTimeout(() => { btn.textContent = 'Copy SMS'; }, 1500);
      });
    });

    elFarmerAlertLog.querySelectorAll('.btn-copy-email').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = farmerAlertHistory[Number(btn.dataset.idx)];
        if (!item) return;
        const text = `To: ${item.farmer.email}\nSubject: [AgriFlow 3D] ${item.title}\n\n${item.smsText}`;
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).catch(() => {});
        }
        btn.textContent = '✓ Copied Email';
        setTimeout(() => { btn.textContent = 'Copy Email'; }, 1500);
      });
    });
  }

  async function sendTwilioSmsForEntry(entry) {
    const channel = elTwilioChannel.value || 'whatsapp';
    if (!elChkTwilioSms.checked) {
      entry.twilioStatus = 'Twilio paused (Popup only)';
      renderFarmerAlertLog();
      return;
    }
    try {
      const res = await fetch('/api/send-sms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel,
          to: entry.farmer.phone,
          body: entry.smsText
        })
      });
      const data = await res.json();
      if (data.ok) {
        entry.twilioOk = true;
        const chLabel = data.channel === 'whatsapp' ? 'WhatsApp' : 'SMS';
        entry.twilioStatus = `✓ ${chLabel} Sent → ${data.to} (${data.sid})`;
      } else {
        entry.twilioOk = false;
        entry.twilioStatus = data.needsFromNumber
          ? `⚠ Set Twilio From # → To ${entry.farmer.phone}`
          : `⚠ ${data.error || 'Twilio failed'}`;
      }
    } catch (e) {
      entry.twilioOk = false;
      entry.twilioStatus = '⚠ Twilio API unreachable';
    }
    if (entry._toastEl) {
      const badge = entry._toastEl.querySelector('.toast-twilio-badge');
      if (badge) {
        badge.textContent = entry.twilioStatus;
        badge.style.color = entry.twilioOk ? '#34d399' : '#fbbf24';
      }
    }
    renderFarmerAlertLog();
  }

  function dispatchFarmerAlert(key, severity, title, message, tick) {
    if (sentAlertKeys.has(key)) return;
    sentAlertKeys.add(key);

    const farmer = getFarmerProfile();
    const channel = elTwilioChannel.value || 'whatsapp';
    const simTime = formatTime(tick);
    const nowStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const smsText = buildExactAlertText(title, message, farmer, simTime);
    const entry = {
      key,
      severity,
      title,
      message,
      smsText,
      farmer,
      simTime,
      clockTime: nowStr,
      twilioOk: false,
      twilioStatus: elChkTwilioSms.checked
        ? `Sending ${channel === 'whatsapp' ? 'WhatsApp' : 'SMS'} → ${farmer.phone}...`
        : 'Popup Logged'
    };
    farmerAlertHistory.unshift(entry);
    renderFarmerAlertLog();
    showFarmerToast(entry);
    sendTwilioSmsForEntry(entry);
  }

  function resetFarmerAlerts() {
    sentAlertKeys.clear();
    farmerAlertHistory = [];
    elToastContainer.innerHTML = '';
    renderFarmerAlertLog();
  }

  loadFarmerProfile();
  syncFarmerPhoneToTwilio(true);
  const elKpiTopSeg = document.getElementById('kpi-top-seg');
  const elKpiLoss = document.getElementById('kpi-loss');
  const elKpiStatus = document.getElementById('kpi-status');

  const elQueueList = document.getElementById('inspection-queue');
  const elSelTitle = document.getElementById('selected-seg-title');
  const elSelZone = document.getElementById('selected-seg-zone');
  const elSelBadge = document.getElementById('selected-seg-badge');
  const elBtnToggleValve = document.getElementById('btn-toggle-valve');
  const elBtnToggleBypass = document.getElementById('btn-toggle-bypass');
  const elBtnIsolateBypass = document.getElementById('btn-isolate-bypass');
  const elBtnFinishRepair = document.getElementById('btn-finish-repair');

  const elMPressure = document.getElementById('m-pressure');
  const elMPressureDelta = document.getElementById('m-pressure-delta');
  const elMFlow = document.getElementById('m-flow');
  const elMFlowInOut = document.getElementById('m-flow-inout');
  const elMVib = document.getElementById('m-vib');
  const elMVibDelta = document.getElementById('m-vib-delta');

  const elBarP = document.getElementById('bar-p');
  const elBarF = document.getElementById('bar-f');
  const elBarV = document.getElementById('bar-v');
  const elScoreParts = document.getElementById('score-parts-text');

  const canvasPressure = document.getElementById('chart-pressure');
  const canvasFlow = document.getElementById('chart-flow');
  const canvasVibration = document.getElementById('chart-vibration');

  const elZoneGrid = document.getElementById('zone-overview-grid');
  const elAllChartsGrid = document.getElementById('all-segments-charts');

  // Initialize 3D Scene
  const scene3d = new window.HydroScene3D.PipelineScene3D(
    document.getElementById('viewport-3d'),
    document.getElementById('labels-overlay'),
    document.getElementById('render-mode-badge'),
    (segId) => selectSegment(segId)
  );
  scene3d.setSelectedSegment(selectedSegId);

  function formatTime(sec) {
    const s = Math.floor(sec);
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }

  function selectSegment(segId) {
    selectedSegId = segId;
    scene3d.setSelectedSegment(segId);
    renderUI();
  }

  function focusCameraOnZone(zoneId) {
    const map = { A: 'zoneA', B: 'zoneB', C: 'zoneC' };
    const camKey = map[zoneId] || 'overview';
    scene3d.setCameraPreset(camKey);
    document.querySelectorAll('.cam-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.cam === camKey);
    });
  }

  function updatePlayButton() {
    elPlayIcon.textContent = isPlaying ? '⏸' : '▶';
    elPlayLabel.textContent = isPlaying ? 'Pause' : 'Play';
  }

  // Build static shells for View 3 (All 6 Segments Replay Charts)
  const allChartCanvases = {};
  const allChartBadges = {};
  function initAllChartsGrid() {
    elAllChartsGrid.innerHTML = '';
    window.HydroSim.SEGMENTS.forEach((seg) => {
      const card = document.createElement('div');
      card.className = 'card seg-replay-card';
      card.innerHTML = `
        <div class="queue-top">
          <div>
            <strong>${seg.id} · ${seg.name}</strong>
            <div class="card-subtitle">${seg.zoneLabel} · ${seg.diameterMm}mm ${seg.material}</div>
          </div>
          <span class="status-pill normal" id="replay-badge-${seg.id}">0%</span>
        </div>
        <canvas id="replay-canvas-${seg.id}" height="155"></canvas>
      `;
      elAllChartsGrid.appendChild(card);
      allChartCanvases[seg.id] = card.querySelector('canvas');
      allChartBadges[seg.id] = card.querySelector(`#replay-badge-${seg.id}`);
    });
  }
  initAllChartsGrid();

  // Render entire UI for currentTick
  function renderUI() {
    const tick = Math.round(currentTick);
    elTimeDisplay.textContent = formatTime(tick);
    elScrubber.value = tick;

    const snapshots = sim.getAllSnapshots(tick);
    const ranked = sim.getRankedQueue(tick);
    const motor = sim.getMotorState(tick);

    // Update 3D Scene
    scene3d.updateSnapshots(snapshots, motor);

    // Borewell 12V DC Motor KPI & Controller Panel Sync
    if (motor.on) {
      elKpiMotor.className = 'status-pill normal';
      elKpiMotor.textContent = `ON · ${motor.voltage.toFixed(1)}V · ${motor.rpm} RPM`;
      elBtnMotorAction.textContent = 'Stop';
      elBtnMotorAction.className = 'mini-btn';

      elPanelMotorBadge.className = 'status-pill normal';
      elPanelMotorBadge.textContent = 'RUNNING';
    } else if (motor.autoTripped) {
      elKpiMotor.className = 'status-pill critical';
      elKpiMotor.textContent = `OFF · AUTO-TRIP (${motor.trippedBy ? motor.trippedBy.segId : 'BURST'})`;
      elBtnMotorAction.textContent = 'Repair & Restart';
      elBtnMotorAction.className = 'mini-btn warn';

      elPanelMotorBadge.className = 'status-pill critical';
      elPanelMotorBadge.textContent = 'AUTO-CUTOFF';
    } else {
      elKpiMotor.className = 'status-pill watch';
      elKpiMotor.textContent = `OFF · MANUAL (${motor.rpm} RPM)`;
      elBtnMotorAction.textContent = 'Start Motor';
      elBtnMotorAction.className = 'mini-btn';

      elPanelMotorBadge.className = 'status-pill watch';
      elPanelMotorBadge.textContent = 'MANUAL OFF';
    }

    // Update Motor Controller Panel Real-Time Values
    elEsp32Status.textContent = `ESP32 Wi-Fi · ${motor.esp32Rssi} dBm · 1 Hz`;
    elMcVoltage.textContent = `${motor.voltage.toFixed(1)} V`;
    elMcCurrent.textContent = `${motor.current.toFixed(2)} A`;
    elMcPower.textContent = `${motor.powerW.toFixed(1)} W`;
    elMcRpm.textContent = `${motor.rpm} RPM`;
    elMcRelayState.textContent = `Relay: ${motor.relayState}`;
    elMcTripNote.textContent = motor.autoTripped && motor.trippedBy
      ? `Tripped by ${motor.trippedBy.segId} (${motor.trippedBy.reason || 'FAULT'})`
      : (sim.autoShutoffEnabled ? 'Burst Cutoff: Armed · Gradual: Auto-Bypass' : 'Burst Cutoff: Bypassed');

    // Check & Dispatch Instant SMS + Email Alerts to the Farmer
    ranked.forEach((snap) => {
      if (snap.trippedThisSegment) {
        const key = `${sim.scenario}|${snap.seg.id}|critical_trip|${motor.trippedBy ? motor.trippedBy.tick : tick}`;
        const sigText = snap.signals.map((s) => s.label).join(', ');
        dispatchFarmerAlert(
          key,
          'critical',
          `${snap.seg.id} Pipe Burst · Motor Auto-OFF`,
          `URGENT: ${snap.seg.name} (${snap.seg.zoneLabel}) burst! 12V DC Motor turned OFF automatically. Sensors: ${sigText}.`,
          tick
        );
      } else if (snap.autoIsolatedThisSegment) {
        const key = `${sim.scenario}|${snap.seg.id}|gradual_auto_bypass`;
        const sigText = snap.signals.map((s) => s.label).join(', ');
        dispatchFarmerAlert(
          key,
          'critical',
          `${snap.seg.id} Gradual Leak · Valve Closed & Bypass ON`,
          `ALERT: Gradual leak on ${snap.seg.name} (${snap.seg.zoneLabel}). Valve ${snap.seg.valveId} closed automatically, water rerouted via ${snap.seg.bypassId} (${snap.bypassFlowLpm.toFixed(1)} L/min). 12V DC Motor kept RUNNING. Sensors: ${sigText}.`,
          tick
        );
      } else if (snap.status === 'critical') {
        const key = `${sim.scenario}|${snap.seg.id}|critical`;
        const sigText = snap.signals.map((s) => s.label).join(', ');
        dispatchFarmerAlert(
          key,
          'critical',
          `${snap.seg.id} Critical Leak (${snap.scoreBreakdown.total}%)`,
          `CRITICAL alert on ${snap.seg.name}. Sensors: ${sigText}.`,
          tick
        );
      } else if (snap.status === 'watch') {
        const key = `${sim.scenario}|${snap.seg.id}|watch`;
        const sigText = snap.signals.map((s) => s.label).join(', ');
        dispatchFarmerAlert(
          key,
          'watch',
          `${snap.seg.id} Gradual Leak Warning (${snap.scoreBreakdown.total}%)`,
          `Early gradual leak detected on ${snap.seg.name} (${snap.seg.zoneLabel}). Sensors: ${sigText}.`,
          tick
        );
      }
    });

    // KPI Strip (exclude tiny healthy YF-S201 sensor noise < 0.35 L/min and closed/isolated segments)
    const alerts = ranked.filter((s) => s.scoreBreakdown.total >= 30 || s.autoIsolatedThisSegment);
    const totalLoss = snapshots.reduce((acc, s) => {
      if (!s.valveOpen) return acc;
      return acc + (s.deltas.flowMismatch >= 0.35 ? s.deltas.flowMismatch : 0);
    }, 0);
    const top = ranked[0];
    const anyAutoBypass = ranked.some((s) => s.autoIsolatedThisSegment);

    elKpiAlerts.textContent = `${alerts.length} / ${snapshots.length}`;
    elKpiTopSeg.textContent = top ? `${top.seg.id} (${top.scoreBreakdown.total}%)` : '—';
    elKpiLoss.textContent = `${totalLoss.toFixed(1)} L/min`;

    let netStatus = 'normal';
    let netText = 'NOMINAL';
    if (!motor.on && motor.autoTripped) {
      netStatus = 'critical';
      netText = 'MOTOR AUTO-TRIPPED';
    } else if (anyAutoBypass) {
      netStatus = 'bypass';
      netText = 'BYPASS ACTIVE · MOTOR ON';
    } else if (top && top.scoreBreakdown.total >= 65) {
      netStatus = 'critical';
      netText = 'CRITICAL LEAK';
    } else if (top && top.scoreBreakdown.total >= 30) {
      netStatus = 'watch';
      netText = 'SUSPICIOUS';
    }
    elKpiStatus.className = `status-pill ${netStatus}`;
    elKpiStatus.textContent = netText;

    // Render Ranked Inspection Queue
    renderQueue(ranked);

    // Render Selected Segment Telemetry & Charts
    const selectedSnap = snapshots.find((s) => s.seg.id === selectedSegId) || ranked[0];
    if (selectedSnap) {
      renderSelectedDetail(selectedSnap, tick);
    }

    // Secondary views if active
    if (activeView === 'zones') {
      renderZoneOverview(snapshots);
    } else if (activeView === 'charts') {
      renderAllReplayCharts(snapshots, tick);
    }
  }

  function renderQueue(ranked) {
    elQueueList.innerHTML = '';
    ranked.forEach((snap, idx) => {
      const item = document.createElement('div');
      const isSelected = snap.seg.id === selectedSegId;
      item.className = `queue-item ${snap.status}${isSelected ? ' selected' : ''}`;

      const chipsHtml = snap.signals
        .map((sig) => `<span class="signal-chip ${sig.type}">${sig.label}</span>`)
        .join('');

      const valveBtnText = snap.valveOpen ? `${snap.seg.valveId}: OPEN` : `${snap.seg.valveId}: CLOSED`;
      const bypassBtnHtml = !snap.valveOpen
        ? `<button class="mini-btn start-btn btn-finish-repair">${snap.bypassActive ? '✓ Finish Repair' : '✓ Re-Open'}</button>`
        : `<button class="mini-btn cyan-btn btn-isolate-bypass" title="Close valve & route via ${snap.seg.bypassId}">Isolate &amp; Bypass</button>`;

      item.innerHTML = `
        <div class="queue-top">
          <div class="queue-rank-title">
            <span class="rank-num mono">#${idx + 1}</span>
            <span>${snap.seg.id} · ${snap.seg.name}</span>
          </div>
          <span class="status-pill ${snap.status}">${snap.valveOpen ? `${snap.scoreBreakdown.total}% ` : ''}${snap.statusLabel}</span>
        </div>
        <div class="queue-meta">
          <span>${snap.seg.zoneLabel}</span>
          <span class="mono">${snap.bypassActive && snap.motor.on ? `Bypass: ${snap.bypassFlowLpm.toFixed(1)} L/min` : `Loss: ${snap.deltas.flowMismatch.toFixed(1)} L/min`}</span>
        </div>
        <div class="signal-tags">${chipsHtml}</div>
        <div class="queue-actions">
          <span class="card-subtitle">${snap.actionHint}</span>
          <div style="display:flex;gap:4px;flex-wrap:wrap;justify-content:flex-end;">
            <button class="mini-btn btn-valve-toggle ${snap.valveOpen ? '' : 'warn'}" title="Toggle isolation valve ${snap.seg.valveId}">${valveBtnText}</button>
            ${bypassBtnHtml}
            <button class="mini-btn btn-focus" title="Focus 3D camera on zone">3D</button>
            <button class="mini-btn btn-dispatch">${snap.dispatched ? '✓ Sent' : 'Dispatch'}</button>
          </div>
        </div>
      `;

      item.addEventListener('click', (e) => {
        if (e.target.closest('.btn-valve-toggle')) {
          e.stopPropagation();
          sim.setValveOpen(snap.seg.id, !snap.valveOpen, Math.round(currentTick));
          renderUI();
          return;
        }
        if (e.target.closest('.btn-isolate-bypass')) {
          e.stopPropagation();
          sim.isolateAndBypass(snap.seg.id, Math.round(currentTick));
          selectSegment(snap.seg.id);
          return;
        }
        if (e.target.closest('.btn-finish-repair')) {
          e.stopPropagation();
          sim.completeRepair(snap.seg.id, Math.round(currentTick));
          renderUI();
          return;
        }
        if (e.target.closest('.btn-focus')) {
          e.stopPropagation();
          selectSegment(snap.seg.id);
          focusCameraOnZone(snap.seg.zone);
          return;
        }
        if (e.target.closest('.btn-dispatch')) {
          e.stopPropagation();
          sim.toggleDispatched(snap.seg.id);
          renderUI();
          return;
        }
        selectSegment(snap.seg.id);
      });

      elQueueList.appendChild(item);
    });
  }

  function renderSelectedDetail(snap, tick) {
    elSelTitle.textContent = `${snap.seg.id} · ${snap.seg.name}`;
    elSelZone.textContent = `${snap.seg.zoneLabel} · ${snap.seg.diameterMm}mm`;
    elSelBadge.className = `status-pill ${snap.status}`;
    elSelBadge.textContent = snap.valveOpen
      ? `Score: ${snap.scoreBreakdown.total}% (${snap.statusLabel})`
      : snap.statusLabel;

    // Update Valve & Bypass Controls for selected segment
    elBtnToggleValve.textContent = `Valve ${snap.seg.valveId}: ${snap.valveOpen ? 'OPEN' : 'CLOSED'}`;
    elBtnToggleValve.className = `mini-btn ${snap.valveOpen ? '' : 'warn'}`;
    elBtnToggleBypass.textContent = `Bypass ${snap.seg.bypassId}: ${snap.bypassActive ? 'ON' : 'OFF'}`;
    elBtnToggleBypass.className = `mini-btn ${snap.bypassActive ? 'cyan-btn' : ''}`;
    elBtnIsolateBypass.style.display = snap.valveOpen ? 'inline-block' : 'none';
    elBtnFinishRepair.style.display = !snap.valveOpen ? 'inline-block' : 'none';

    elMPressure.textContent = `${snap.sma.diffPressureKpa.toFixed(2)} kPa`;
    elMPressureDelta.textContent = `Δ +${snap.deltas.dpRiseKpa.toFixed(2)} kPa (0–10 kPa)`;

    elMFlow.textContent = `${snap.sma.flowMismatch.toFixed(1)} L/min`;
    elMFlowInOut.textContent = `In ${snap.sma.flowIn.toFixed(1)} / Out ${snap.sma.flowOut.toFixed(1)}`;

    elMVib.textContent = `${snap.sma.vibration.toFixed(2)} g`;
    elMVibDelta.textContent = `+${snap.deltas.vibrationRiseG.toFixed(2)} g vs ${snap.seg.baseVibration.toFixed(2)}`;

    const { p, f, v, total } = snap.scoreBreakdown;
    elBarP.style.width = `${p}%`;
    elBarF.style.width = `${f}%`;
    elBarV.style.width = `${v}%`;
    elScoreParts.textContent = `P:${p} + F:${f} + V:${v} = ${total} / 100`;

    // Draw 3 hardware sensor charts up to current tick
    const history = sim.getSegmentHistory(snap.seg.id, tick);

    window.HydroCharts.drawMetricChart(canvasPressure, history, {
      minY: 0,
      maxY: 10.0,
      rawAccessor: (d) => d.raw.diffPressureKpa,
      smaAccessor: (d) => d.sma.diffPressureKpa,
      color: '#38bdf8',
      baselineY: snap.seg.baseDiffKpa
    });

    window.HydroCharts.drawMetricChart(canvasFlow, history, {
      minY: 0,
      maxY: 10.0,
      rawAccessor: (d) => d.raw.flowMismatch,
      smaAccessor: (d) => d.sma.flowMismatch,
      color: '#f59e0b',
      thresholdY: 1.2
    });

    window.HydroCharts.drawMetricChart(canvasVibration, history, {
      minY: 0,
      maxY: 1.4,
      rawAccessor: (d) => d.raw.vibration,
      smaAccessor: (d) => d.sma.vibration,
      color: '#f43f5e',
      baselineY: snap.seg.baseVibration
    });
  }

  function renderZoneOverview(snapshots) {
    elZoneGrid.innerHTML = '';
    window.HydroSim.ZONES.forEach((zone) => {
      const zoneSnaps = snapshots.filter((s) => s.seg.zone === zone.id);
      const maxScore = Math.max(...zoneSnaps.map((s) => s.scoreBreakdown.total));
      const zoneStatus = maxScore >= 65 ? 'critical' : maxScore >= 30 ? 'watch' : 'normal';
      const zoneLoss = zoneSnaps.reduce((acc, s) => acc + s.deltas.flowMismatch, 0);

      const card = document.createElement('div');
      card.className = 'card zone-card';
      card.innerHTML = `
        <div class="zone-header">
          <div>
            <h2>${zone.name}</h2>
            <div class="card-subtitle">Zone Loss: <span class="mono">${zoneLoss.toFixed(1)} L/min</span></div>
          </div>
          <span class="status-pill ${zoneStatus}">Max Risk ${maxScore}%</span>
        </div>
        ${zoneSnaps.map((s) => `
          <div class="segment-card-mini" data-seg="${s.seg.id}" style="cursor:pointer;">
            <div class="queue-top">
              <strong>${s.seg.id} · ${s.seg.name}</strong>
              <span class="status-pill ${s.status}">${s.scoreBreakdown.total}%</span>
            </div>
            <div class="seg-mini-grid mono">
              <span>ΔP: ${s.sma.diffPressureKpa.toFixed(2)} kPa</span>
              <span>ΔQ: ${s.sma.flowMismatch.toFixed(1)} L/m</span>
              <span>Vib: ${s.sma.vibration.toFixed(2)} g</span>
            </div>
            <div class="signal-tags">
              ${s.signals.map((sig) => `<span class="signal-chip ${sig.type}">${sig.label}</span>`).join('')}
            </div>
          </div>
        `).join('')}
      `;

      card.querySelectorAll('.segment-card-mini').forEach((el) => {
        el.addEventListener('click', () => {
          selectSegment(el.dataset.seg);
          switchView('twin');
          focusCameraOnZone(zone.id);
        });
      });

      elZoneGrid.appendChild(card);
    });
  }

  function renderAllReplayCharts(snapshots, tick) {
    snapshots.forEach((snap) => {
      const history = sim.getSegmentHistory(snap.seg.id, tick);
      const canvas = allChartCanvases[snap.seg.id];
      const badge = allChartBadges[snap.seg.id];
      if (canvas) {
        window.HydroCharts.drawMultiSignalReplayChart(canvas, history);
      }
      if (badge) {
        badge.className = `status-pill ${snap.status}`;
        badge.textContent = `${snap.scoreBreakdown.total}% ${snap.statusLabel}`;
      }
    });
  }

  function switchView(viewName) {
    activeView = viewName;
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === viewName);
    });
    document.getElementById('view-twin').classList.toggle('active-view', viewName === 'twin');
    document.getElementById('view-zones').classList.toggle('active-view', viewName === 'zones');
    document.getElementById('view-charts').classList.toggle('active-view', viewName === 'charts');
    renderUI();
  }

  // Event Listeners
  document.querySelectorAll('.pill-btn[data-scenario]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.pill-btn[data-scenario]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const scenario = btn.dataset.scenario;
      sim.setScenario(scenario);
      resetFarmerAlerts();

      // Start at tick 8 for fault scenarios so user sees clean baseline then fast <2m/<1m event
      currentTick = scenario === 'normal' ? 0 : 8;
      if (scenario === 'gradual') selectedSegId = 'SEG-03';
      else if (scenario === 'burst') selectedSegId = 'SEG-05';
      else if (scenario === 'combined') selectedSegId = 'SEG-05';
      scene3d.setSelectedSegment(selectedSegId);

      isPlaying = true;
      updatePlayButton();
      renderUI();
    });
  });

  elPlayBtn.addEventListener('click', () => {
    if (currentTick >= window.HydroSim.MAX_TICKS) currentTick = 0;
    isPlaying = !isPlaying;
    updatePlayButton();
  });

  elRestartBtn.addEventListener('click', () => {
    currentTick = 0;
    isPlaying = true;
    resetFarmerAlerts();
    updatePlayButton();
    renderUI();
  });

  elScrubber.addEventListener('input', (e) => {
    currentTick = Number(e.target.value);
    renderUI();
  });

  elSmaSlider.addEventListener('input', (e) => {
    const val = Number(e.target.value);
    elSmaValue.textContent = val;
    sim.setSmaWindow(val);
    renderUI();
  });

  elSpeedSelect.addEventListener('change', (e) => {
    playbackSpeed = Number(e.target.value) || 1;
  });

  elChkAutoShutoff.addEventListener('change', (e) => {
    sim.setAutoShutoffEnabled(e.target.checked);
    renderUI();
  });

  elBtnMotorAction.addEventListener('click', () => {
    const motor = sim.getMotorState(Math.round(currentTick));
    if (!motor.on && motor.autoTripped) {
      sim.restartMotorAt(Math.round(currentTick));
    } else {
      sim.setManualMotor(!motor.on, Math.round(currentTick));
    }
    renderUI();
  });

  // Dedicated 12V DC Motor Controller Panel Listeners
  elMcPwmSlider.addEventListener('input', (e) => {
    const val = Number(e.target.value);
    elMcPwmVal.textContent = `${val}%`;
    sim.setPwmPercent(val);
    renderUI();
  });

  elMcBtnStart.addEventListener('click', () => {
    sim.setManualMotor(true, Math.round(currentTick));
    renderUI();
  });

  elMcBtnStop.addEventListener('click', () => {
    sim.setManualMotor(false, Math.round(currentTick));
    renderUI();
  });

  elMcBtnReset.addEventListener('click', () => {
    sim.restartMotorAt(Math.round(currentTick));
    renderUI();
  });

  // Farmer Profile Save, Twilio Sync & Test Alert Listeners
  elBtnSaveFarmer.addEventListener('click', () => saveFarmerProfile(true));
  elBtnSaveTwilio.addEventListener('click', () => saveTwilioFromNumber());
  elTwilioChannel.addEventListener('change', () => {
    elTwilioChannel.dataset.userChanged = '1';
    saveTwilioFromNumber();
  });
  elFarmerPhone.addEventListener('input', () => refreshTwilioStatus());
  [elFarmerName, elFarmerPhone, elFarmerEmail].forEach((input) => {
    input.addEventListener('change', () => saveFarmerProfile(false));
  });
  elBtnTestAlert.addEventListener('click', () => {
    saveFarmerProfile(false);
    const tick = Math.round(currentTick);
    const farmer = getFarmerProfile();
    dispatchFarmerAlert(
      `manual_test_${Date.now()}`,
      'watch',
      'Test Farmer Notification',
      `Test SMS & Email check for ${farmer.name}: ESP32 Wi-Fi online (-54 dBm), 12V DC Pump & MPX5010DP/YF-S201/MPU6050 sensors active.`,
      tick
    );
  });

  document.querySelectorAll('.cam-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.cam-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      scene3d.setCameraPreset(btn.dataset.cam);
    });
  });

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  // Valve & Alternate Bypass Controls for selected segment
  elBtnToggleValve.addEventListener('click', () => {
    const tick = Math.round(currentTick);
    const cur = sim.getValveState(selectedSegId, tick);
    sim.setValveOpen(selectedSegId, !cur.valveOpen, tick);
    renderUI();
  });
  elBtnToggleBypass.addEventListener('click', () => {
    const tick = Math.round(currentTick);
    const cur = sim.getValveState(selectedSegId, tick);
    sim.setBypassActive(selectedSegId, !cur.bypassActive, tick);
    renderUI();
  });
  elBtnIsolateBypass.addEventListener('click', () => {
    sim.isolateAndBypass(selectedSegId, Math.round(currentTick));
    renderUI();
  });
  elBtnFinishRepair.addEventListener('click', () => {
    sim.completeRepair(selectedSegId, Math.round(currentTick));
    renderUI();
  });

  // Manual fault injection buttons
  document.getElementById('btn-inject-normal').addEventListener('click', () => {
    sim.injectFault(selectedSegId, 'normal', Math.round(currentTick));
    renderUI();
  });
  document.getElementById('btn-inject-gradual').addEventListener('click', () => {
    sim.injectFault(selectedSegId, 'gradual', Math.round(currentTick));
    renderUI();
  });
  document.getElementById('btn-inject-burst').addEventListener('click', () => {
    sim.injectFault(selectedSegId, 'burst', Math.round(currentTick));
    renderUI();
  });

  // Main Replay Timer Loop
  function tickLoop(now) {
    const dt = (now - lastStepMs) / 1000;
    lastStepMs = now;

    if (isPlaying) {
      const prevRounded = Math.round(currentTick);
      currentTick = Math.min(window.HydroSim.MAX_TICKS, currentTick + dt * 2.5 * playbackSpeed);
      if (Math.round(currentTick) !== prevRounded) {
        renderUI();
      }
      if (currentTick >= window.HydroSim.MAX_TICKS) {
        isPlaying = false;
        updatePlayButton();
        renderUI();
      }
    }
    requestAnimationFrame(tickLoop);
  }

  // Initial render
  updatePlayButton();
  renderUI();
  requestAnimationFrame(tickLoop);
})();
