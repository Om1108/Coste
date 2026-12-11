/**
 * UrbanFlow 3D — Main UI, House Valve Control & Government Repair Dispatch Controller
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

  // Government Water Authority Repair Dispatch Elements
  const elGovName = document.getElementById('gov-name');
  const elGovPhone = document.getElementById('gov-phone');
  const elGovEmail = document.getElementById('gov-email');
  const elBtnSaveGov = document.getElementById('btn-save-gov');
  const elBtnTestAlert = document.getElementById('btn-test-alert');
  const elGovSaveHint = document.getElementById('gov-save-hint');
  const elGovNotifyBadge = document.getElementById('gov-notify-badge');
  const elGovAlertLog = document.getElementById('gov-alert-log');
  const elToastContainer = document.getElementById('alert-toast-container');
  const elTwilioFrom = document.getElementById('twilio-from-input');
  const elBtnSaveTwilio = document.getElementById('btn-save-twilio');
  const elChkTwilioSms = document.getElementById('chk-twilio-sms');
  const elTwilioStatusLine = document.getElementById('twilio-status-line');

  const GOV_STORAGE_KEY = 'urbanflow_gov_profile';
  const sentAlertKeys = new Set();
  let govAlertHistory = [];

  async function refreshTwilioStatus() {
    try {
      const res = await fetch('/api/twilio-status');
      if (!res.ok) return;
      const data = await res.json();
      if (data.fromNumber) elTwilioFrom.value = data.fromNumber;
      if (data.configured && data.hasFrom) {
        elTwilioStatusLine.textContent = `Twilio Live (${data.accountSidMasked}) · From: ${data.fromNumber}`;
        elTwilioStatusLine.style.color = '#34d399';
      } else if (data.configured) {
        elTwilioStatusLine.textContent = `Twilio Auth OK (${data.accountSidMasked}) · Enter Twilio From # to send real SMS`;
        elTwilioStatusLine.style.color = '#fbbf24';
      } else {
        elTwilioStatusLine.textContent = 'Twilio not configured on server';
      }
    } catch (e) {
      elTwilioStatusLine.textContent = 'Twilio API offline (using local popup alerts)';
    }
  }

  async function saveTwilioFromNumber() {
    const fromNumber = (elTwilioFrom.value || '').trim();
    try {
      const res = await fetch('/api/twilio-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fromNumber })
      });
      const data = await res.json();
      if (data.ok) {
        await refreshTwilioStatus();
      }
    } catch (e) { /* ignore */ }
  }

  function getGovProfile() {
    return {
      name: (elGovName.value || '').trim() || 'Metro Water Board',
      phone: (elGovPhone.value || '').trim() || 'N/A',
      email: (elGovEmail.value || '').trim() || 'N/A'
    };
  }

  function loadGovProfile() {
    try {
      const saved = localStorage.getItem(GOV_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed.name) elGovName.value = parsed.name;
        if (parsed.phone) elGovPhone.value = parsed.phone;
        if (parsed.email) elGovEmail.value = parsed.email;
      }
    } catch (e) { /* ignore storage errors */ }
  }

  function saveGovProfile(showHint) {
    const profile = getGovProfile();
    try {
      localStorage.setItem(GOV_STORAGE_KEY, JSON.stringify(profile));
    } catch (e) { /* ignore storage errors */ }
    if (showHint) {
      elGovSaveHint.textContent = `Saved: ${profile.name}`;
      setTimeout(() => { elGovSaveHint.textContent = 'Auto-report active'; }, 2500);
    }
  }

  function buildExactAlertText(title, message, gov, simTime) {
    return `${title} (${simTime})\nTo: ${gov.name} (${gov.phone} · ${gov.email})\n${message}`;
  }

  function showGovToast(entry) {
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
    setTimeout(() => { if (toast.parentNode) toast.remove(); }, 6500);
  }

  function renderGovAlertLog() {
    if (govAlertHistory.length === 0) {
      elGovAlertLog.innerHTML = '<div class="alert-log-empty">No repair tickets sent yet. All houses supplied.</div>';
      elGovNotifyBadge.className = 'status-pill normal';
      elGovNotifyBadge.textContent = 'READY';
      return;
    }

    const latest = govAlertHistory[0];
    elGovNotifyBadge.className = `status-pill ${latest.severity === 'critical' ? 'critical' : 'watch'}`;
    elGovNotifyBadge.textContent = latest.severity === 'critical' ? 'GOV NOTIFIED' : 'WARN SENT';

    elGovAlertLog.innerHTML = govAlertHistory.slice(0, 8).map((entry, idx) => `
      <div class="alert-log-entry ${entry.severity}">
        <div class="alert-log-head">
          <span>${entry.title}</span>
          <span class="mono">${entry.simTime} · ${entry.clockTime}</span>
        </div>
        <pre class="toast-exact-msg" style="font-size:10.5px;">${entry.smsText}</pre>
        <div class="alert-log-links mono">
          <button type="button" class="mini-btn btn-copy-sms" data-idx="${idx}">Copy SMS</button>
          <button type="button" class="mini-btn btn-copy-email" data-idx="${idx}">Copy Email</button>
          <span style="color:${entry.twilioOk ? '#34d399' : '#fbbf24'};align-self:center;">${entry.twilioStatus || '✓ Popup Logged'}</span>
        </div>
      </div>
    `).join('');

    elGovAlertLog.querySelectorAll('.btn-copy-sms').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = govAlertHistory[Number(btn.dataset.idx)];
        if (!item) return;
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(item.smsText).catch(() => {});
        btn.textContent = '✓ Copied SMS';
        setTimeout(() => { btn.textContent = 'Copy SMS'; }, 1500);
      });
    });

    elGovAlertLog.querySelectorAll('.btn-copy-email').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = govAlertHistory[Number(btn.dataset.idx)];
        if (!item) return;
        const text = `To: ${item.gov.email}\nSubject: [UrbanFlow Gov Repair] ${item.title}\n\n${item.smsText}`;
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).catch(() => {});
        btn.textContent = '✓ Copied Email';
        setTimeout(() => { btn.textContent = 'Copy Email'; }, 1500);
      });
    });
  }

  async function sendTwilioSmsForEntry(entry) {
    if (!elChkTwilioSms.checked) {
      entry.twilioStatus = 'Twilio SMS paused (Popup only)';
      renderGovAlertLog();
      return;
    }
    try {
      const res = await fetch('/api/send-sms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: entry.gov.phone,
          body: entry.smsText
        })
      });
      const data = await res.json();
      if (data.ok) {
        entry.twilioOk = true;
        entry.twilioStatus = `✓ Twilio SMS Sent (${data.sid})`;
      } else {
        entry.twilioOk = false;
        entry.twilioStatus = data.needsFromNumber
          ? '⚠ Set Twilio From # to send SMS'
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
    renderGovAlertLog();
  }

  function dispatchGovAlert(key, severity, title, message, tick) {
    if (sentAlertKeys.has(key)) return;
    sentAlertKeys.add(key);

    const gov = getGovProfile();
    const simTime = formatTime(tick);
    const nowStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const smsText = buildExactAlertText(title, message, gov, simTime);
    const entry = {
      key,
      severity,
      title,
      message,
      smsText,
      gov,
      simTime,
      clockTime: nowStr,
      twilioOk: false,
      twilioStatus: elChkTwilioSms.checked ? 'Sending Twilio SMS...' : 'Popup Logged'
    };
    govAlertHistory.unshift(entry);
    renderGovAlertLog();
    showGovToast(entry);
    sendTwilioSmsForEntry(entry);
  }

  function resetGovAlerts() {
    sentAlertKeys.clear();
    govAlertHistory = [];
    elToastContainer.innerHTML = '';
    renderGovAlertLog();
  }

  loadGovProfile();
  refreshTwilioStatus();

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

  function renderUI() {
    const tick = Math.round(currentTick);
    elTimeDisplay.textContent = formatTime(tick);
    elScrubber.value = tick;

    const snapshots = sim.getAllSnapshots(tick);
    const ranked = sim.getRankedQueue(tick);
    const motor = sim.getMotorState(tick);

    scene3d.updateSnapshots(snapshots, motor);

    if (motor.on) {
      elKpiMotor.className = 'status-pill normal';
      elKpiMotor.textContent = `ON · ${motor.voltage.toFixed(1)}V · ${motor.rpm} RPM`;
      elBtnMotorAction.textContent = 'Stop';
      elBtnMotorAction.className = 'mini-btn';

      elPanelMotorBadge.className = 'status-pill normal';
      elPanelMotorBadge.textContent = 'RUNNING';
    } else if (motor.autoTripped) {
      elKpiMotor.className = 'status-pill critical';
      elKpiMotor.textContent = `OFF · AUTO-TRIP (${motor.trippedBy ? motor.trippedBy.houseId : 'BURST'})`;
      elBtnMotorAction.textContent = 'Repair & Restart';
      elBtnMotorAction.className = 'mini-btn warn';

      elPanelMotorBadge.className = 'status-pill critical';
      elPanelMotorBadge.textContent = 'AUTO-CUTOFF';
    } else {
      elKpiMotor.className = 'status-pill watch';
      elKpiMotor.textContent = `OFF · MANUAL (${motor.rpm} RPM)`;
      elBtnMotorAction.textContent = 'Start Pump';
      elBtnMotorAction.className = 'mini-btn';

      elPanelMotorBadge.className = 'status-pill watch';
      elPanelMotorBadge.textContent = 'MANUAL OFF';
    }

    elEsp32Status.textContent = `ESP32 Wi-Fi · ${motor.esp32Rssi} dBm · 1 Hz`;
    elMcVoltage.textContent = `${motor.voltage.toFixed(1)} V`;
    elMcCurrent.textContent = `${motor.current.toFixed(2)} A`;
    elMcPower.textContent = `${motor.powerW.toFixed(1)} W`;
    elMcRpm.textContent = `${motor.rpm} RPM`;
    elMcRelayState.textContent = `Relay: ${motor.relayState}`;
    elMcTripNote.textContent = motor.autoTripped && motor.trippedBy
      ? `Tripped by ${motor.trippedBy.houseId} Burst`
      : (sim.autoShutoffEnabled ? 'Burst Cutoff: Armed · Leak: Auto-Close House' : 'Burst Cutoff: Bypassed');

    // Immediate Government Water Board Repair Alerts
    ranked.forEach((snap) => {
      if (snap.trippedThisSegment) {
        const key = `${sim.scenario}|${snap.seg.id}|burst_trip|${motor.trippedBy ? motor.trippedBy.tick : tick}`;
        const sigText = snap.signals.map((s) => s.label).join(', ');
        dispatchGovAlert(
          key,
          'critical',
          `${snap.seg.houseId} Pipe Burst · Gov Repair Urgent`,
          `URGENT GOV DISPATCH: Main burst at ${snap.seg.name} (${snap.seg.zoneLabel}). Supply pump auto-stopped. Sensors: ${sigText}.`,
          tick
        );
      } else if (snap.autoIsolatedThisSegment) {
        const key = `${sim.scenario}|${snap.seg.id}|house_auto_closed`;
        const sigText = snap.signals.map((s) => s.label).join(', ');
        dispatchGovAlert(
          key,
          'critical',
          `${snap.seg.houseId} Pipeline Closed · Gov Repair Requested`,
          `REPAIR TICKET: Leakage detected at ${snap.seg.name} (${snap.seg.zoneLabel}). Valve ${snap.seg.valveId} closed automatically for ${snap.seg.houseId}; water continues to other houses via ${snap.seg.bypassId} (${snap.bypassFlowLpm.toFixed(1)} L/min). Status: ${sigText}.`,
          tick
        );
      } else if (snap.status === 'critical') {
        const key = `${sim.scenario}|${snap.seg.id}|critical`;
        const sigText = snap.signals.map((s) => s.label).join(', ');
        dispatchGovAlert(
          key,
          'critical',
          `${snap.seg.houseId} Critical Leak (${snap.scoreBreakdown.total}%)`,
          `CRITICAL leak at ${snap.seg.name}. Dispatch municipal crew. Sensors: ${sigText}.`,
          tick
        );
      } else if (snap.status === 'watch') {
        const key = `${sim.scenario}|${snap.seg.id}|watch`;
        const sigText = snap.signals.map((s) => s.label).join(', ');
        dispatchGovAlert(
          key,
          'watch',
          `${snap.seg.houseId} Early Leak Warning (${snap.scoreBreakdown.total}%)`,
          `Early leakage detected on ${snap.seg.name} (${snap.seg.zoneLabel}). Sensors: ${sigText}.`,
          tick
        );
      }
    });

    const alerts = ranked.filter((s) => s.scoreBreakdown.total >= 30 || s.autoIsolatedThisSegment);
    const totalLoss = snapshots.reduce((acc, s) => {
      if (!s.valveOpen) return acc;
      return acc + (s.deltas.flowMismatch >= 0.35 ? s.deltas.flowMismatch : 0);
    }, 0);
    const top = ranked[0];
    const anyAutoBypass = ranked.some((s) => s.autoIsolatedThisSegment);

    elKpiAlerts.textContent = `${alerts.length} / ${snapshots.length}`;
    elKpiTopSeg.textContent = top ? `${top.seg.houseId} (${top.scoreBreakdown.total}%)` : '—';
    elKpiLoss.textContent = `${totalLoss.toFixed(1)} L/min`;

    let netStatus = 'normal';
    let netText = 'NOMINAL';
    if (!motor.on && motor.autoTripped) {
      netStatus = 'critical';
      netText = 'PUMP AUTO-TRIPPED';
    } else if (anyAutoBypass) {
      netStatus = 'bypass';
      netText = 'HOUSE SHUT · GOV NOTIFIED';
    } else if (top && top.scoreBreakdown.total >= 65) {
      netStatus = 'critical';
      netText = 'CRITICAL LEAK';
    } else if (top && top.scoreBreakdown.total >= 30) {
      netStatus = 'watch';
      netText = 'SUSPICIOUS';
    }
    elKpiStatus.className = `status-pill ${netStatus}`;
    elKpiStatus.textContent = netText;

    renderQueue(ranked);

    const selectedSnap = snapshots.find((s) => s.seg.id === selectedSegId) || ranked[0];
    if (selectedSnap) {
      renderSelectedDetail(selectedSnap, tick);
    }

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

      const chipsHtml = snap.signals.map((sig) => `<span class="signal-chip ${sig.type}">${sig.label}</span>`).join('');
      const valveBtnText = snap.valveOpen ? `${snap.seg.valveId}: OPEN` : `${snap.seg.valveId}: CLOSED`;
      const bypassBtnHtml = !snap.valveOpen
        ? `<button class="mini-btn start-btn btn-finish-repair">${snap.bypassActive ? '✓ Finish Repair' : '✓ Re-Open'}</button>`
        : `<button class="mini-btn cyan-btn btn-isolate-bypass" title="Close ${snap.seg.houseId} valve & feed other houses via ${snap.seg.bypassId}">Close &amp; Bypass</button>`;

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
            <button class="mini-btn btn-valve-toggle ${snap.valveOpen ? '' : 'warn'}">${valveBtnText}</button>
            ${bypassBtnHtml}
            <button class="mini-btn btn-focus" title="Focus 3D camera on ward">3D</button>
            <button class="mini-btn btn-dispatch">${snap.dispatched ? '✓ Gov Sent' : 'Gov Crew'}</button>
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
      const zoneLoss = zoneSnaps.reduce((acc, s) => acc + (s.valveOpen ? s.deltas.flowMismatch : 0), 0);

      const card = document.createElement('div');
      card.className = 'card zone-card';
      card.innerHTML = `
        <div class="zone-header">
          <div>
            <h2>${zone.name}</h2>
            <div class="card-subtitle">Ward Loss: <span class="mono">${zoneLoss.toFixed(1)} L/min</span></div>
          </div>
          <span class="status-pill ${zoneStatus}">Max Risk ${maxScore}%</span>
        </div>
        ${zoneSnaps.map((s) => `
          <div class="segment-card-mini" data-seg="${s.seg.id}" style="cursor:pointer;">
            <div class="queue-top">
              <strong>${s.seg.id} · ${s.seg.name}</strong>
              <span class="status-pill ${s.status}">${s.valveOpen ? `${s.scoreBreakdown.total}%` : s.statusLabel}</span>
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
      if (canvas) window.HydroCharts.drawMultiSignalReplayChart(canvas, history);
      if (badge) {
        badge.className = `status-pill ${snap.status}`;
        badge.textContent = snap.valveOpen ? `${snap.scoreBreakdown.total}% ${snap.statusLabel}` : snap.statusLabel;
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

  document.querySelectorAll('.pill-btn[data-scenario]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.pill-btn[data-scenario]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const scenario = btn.dataset.scenario;
      sim.setScenario(scenario);
      resetGovAlerts();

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
    resetGovAlerts();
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
    if (!motor.on && motor.autoTripped) sim.restartMotorAt(Math.round(currentTick));
    else sim.setManualMotor(!motor.on, Math.round(currentTick));
    renderUI();
  });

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

  elBtnSaveGov.addEventListener('click', () => saveGovProfile(true));
  elBtnSaveTwilio.addEventListener('click', () => saveTwilioFromNumber());
  [elGovName, elGovPhone, elGovEmail].forEach((input) => {
    input.addEventListener('change', () => saveGovProfile(false));
  });
  elBtnTestAlert.addEventListener('click', () => {
    saveGovProfile(false);
    const tick = Math.round(currentTick);
    const gov = getGovProfile();
    dispatchGovAlert(
      `manual_test_${Date.now()}`,
      'watch',
      'Test Gov Repair Notification',
      `Test alert for ${gov.name}: Municipal ESP32 network online (-54 dBm), all 6 house connections monitored.`,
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

  function tickLoop(now) {
    const dt = (now - lastStepMs) / 1000;
    lastStepMs = now;

    if (isPlaying) {
      const prevRounded = Math.round(currentTick);
      currentTick = Math.min(window.HydroSim.MAX_TICKS, currentTick + dt * 2.5 * playbackSpeed);
      if (Math.round(currentTick) !== prevRounded) renderUI();
      if (currentTick >= window.HydroSim.MAX_TICKS) {
        isPlaying = false;
        updatePlayButton();
        renderUI();
      }
    }
    requestAnimationFrame(tickLoop);
  }

  updatePlayButton();
  renderUI();
  requestAnimationFrame(tickLoop);
})();
