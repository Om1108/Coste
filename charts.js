/**
 * HydroSense 3D — HiDPI Canvas Time-Series & Replay Charts
 * Draws raw vs SMA-filtered signals, threshold lines, and 6-segment multi-signal replay charts.
 */

(function (global) {
  'use strict';

  function prepCanvas(canvas) {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(180, rect.width || canvas.clientWidth || 280);
    const h = Math.max(90, rect.height || canvas.clientHeight || 120);
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return { ctx, w, h };
  }

  function drawLine(ctx, points, xScale, yScale, color, width, dash) {
    if (points.length < 2) return;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    if (dash) ctx.setLineDash(dash);
    ctx.beginPath();
    points.forEach((pt, idx) => {
      const x = xScale(pt.x);
      const y = yScale(pt.y);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Single-metric detailed chart (Raw vs SMA) for the selected segment
   */
  function drawMetricChart(canvas, history, options) {
    const { ctx, w, h } = prepCanvas(canvas);
    const pad = { top: 8, right: 8, bottom: 16, left: 34 };
    const plotW = w - pad.left - pad.right;
    const plotH = h - pad.top - pad.bottom;

    const maxTicks = global.HydroSim.MAX_TICKS;
    const { minY, maxY, rawAccessor, smaAccessor, color, rawColor, baselineY, thresholdY } = options;

    const xScale = (t) => pad.left + (t / maxTicks) * plotW;
    const yScale = (val) => {
      const clamped = Math.max(minY, Math.min(maxY, val));
      return pad.top + plotH - ((clamped - minY) / (maxY - minY)) * plotH;
    };

    // Grid lines
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
    ctx.lineWidth = 1;
    ctx.fillStyle = '#64748b';
    ctx.font = '10px "JetBrains Mono", monospace';
    for (let i = 0; i <= 2; i++) {
      const val = minY + ((maxY - minY) * i) / 2;
      const y = yScale(val);
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(w - pad.right, y);
      ctx.stroke();
      ctx.fillText(val.toFixed(1), 2, y + 3);
    }

    // Optional baseline or threshold horizontal guide
    if (typeof baselineY === 'number') {
      const by = yScale(baselineY);
      ctx.save();
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.32)';
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(pad.left, by);
      ctx.lineTo(w - pad.right, by);
      ctx.stroke();
      ctx.restore();
    }

    if (typeof thresholdY === 'number') {
      const ty = yScale(thresholdY);
      ctx.save();
      ctx.strokeStyle = 'rgba(239, 68, 68, 0.45)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(pad.left, ty);
      ctx.lineTo(w - pad.right, ty);
      ctx.stroke();
      ctx.restore();
    }

    if (history.length > 0) {
      if (rawAccessor) {
        const rawPts = history.map((d) => ({ x: d.tick, y: rawAccessor(d) }));
        drawLine(ctx, rawPts, xScale, yScale, rawColor || 'rgba(148, 163, 184, 0.38)', 1.1);
      }

      const smaPts = history.map((d) => ({ x: d.tick, y: smaAccessor(d) }));
      drawLine(ctx, smaPts, xScale, yScale, color, 2.2);

      // Highlight latest point
      const last = smaPts[smaPts.length - 1];
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(xScale(last.x), yScale(last.y), 3.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // X-axis time ticks
    ctx.fillStyle = '#64748b';
    ctx.fillText('0s', pad.left, h - 3);
    ctx.fillText('60s', xScale(60) - 8, h - 3);
    ctx.fillText('120s', xScale(120) - 22, h - 3);
  }

  /**
   * Synchronized multi-signal replay chart for a single segment (used in View 3)
   */
  function drawMultiSignalReplayChart(canvas, history) {
    const { ctx, w, h } = prepCanvas(canvas);
    const pad = { top: 10, right: 10, bottom: 18, left: 32 };
    const plotW = w - pad.left - pad.right;
    const plotH = h - pad.top - pad.bottom;

    const maxTicks = global.HydroSim.MAX_TICKS;
    const xScale = (t) => pad.left + (t / maxTicks) * plotW;
    const yNorm = (pct) => pad.top + plotH - (Math.max(0, Math.min(100, pct)) / 100) * plotH;

    // Grid & Threshold zones (30% suspicious, 65% critical)
    ctx.fillStyle = 'rgba(239, 68, 68, 0.06)';
    ctx.fillRect(pad.left, yNorm(100), plotW, yNorm(65) - yNorm(100));

    ctx.fillStyle = 'rgba(245, 158, 11, 0.05)';
    ctx.fillRect(pad.left, yNorm(65), plotW, yNorm(30) - yNorm(65));

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
    ctx.lineWidth = 1;
    ctx.fillStyle = '#64748b';
    ctx.font = '10px "JetBrains Mono", monospace';
    [0, 30, 65, 100].forEach((val) => {
      const y = yNorm(val);
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(w - pad.right, y);
      ctx.stroke();
      ctx.fillText(`${val}%`, 2, y + 3);
    });

    if (history.length > 0) {
      // Normalized signals (0-100 scale) for side-by-side comparison
      const pPts = history.map((d) => ({ x: d.tick, y: (d.sma.diffPressureKpa / 10.0) * 100 }));
      const fPts = history.map((d) => ({ x: d.tick, y: (d.deltas.flowMismatch / 10.0) * 100 }));
      const vPts = history.map((d) => ({ x: d.tick, y: (d.sma.vibration / 1.2) * 100 }));
      const sPts = history.map((d) => ({ x: d.tick, y: d.scoreBreakdown.total }));

      drawLine(ctx, pPts, xScale, yNorm, '#38bdf8', 1.6);
      drawLine(ctx, fPts, xScale, yNorm, '#f59e0b', 1.6);
      drawLine(ctx, vPts, xScale, yNorm, '#f43f5e', 1.6);
      drawLine(ctx, sPts, xScale, yNorm, '#a855f7', 2.4);

      const last = sPts[sPts.length - 1];
      ctx.fillStyle = '#a855f7';
      ctx.beginPath();
      ctx.arc(xScale(last.x), yNorm(last.y), 3.5, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = '#64748b';
    ctx.fillText('0s', pad.left, h - 4);
    ctx.fillText('60s', xScale(60) - 8, h - 4);
    ctx.fillText('120s', xScale(120) - 24, h - 4);
  }

  global.HydroCharts = {
    drawMetricChart,
    drawMultiSignalReplayChart
  };
})(window);
