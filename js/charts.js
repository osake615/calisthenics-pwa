/**
 * 進度視覺化引擎：
 * 1. 完成率三色環形圖 (SVG Donut)
 * 2. 8 週 × 3 次 = 24 堂課一致性打卡熱力圖 (Hevy / GitHub 風格)
 * 3. 互動式容量成長曲線圖 (原生 SVG + PR 獎盃標記 + 節點點擊回顧)
 * 4. 課後高解析度戰報分享圖產生器 (HTML5 Canvas 1080×1350 Retina，支援 iOS 原生分享面板)
 */

import { EXERCISES_META, EXERCISE_ORDER } from './template-data.js';
import { formatShortDate, sumSets } from './overload-engine.js';

/**
 * 渲染整體完成率 SVG 圓環圖
 */
export function renderCompletionRingSVG(analytics) {
  const size = 128;
  const stroke = 12;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;

  const total = Math.max(1, analytics.totalScheduled);
  const doneLen = (analytics.completedCount / total) * c;
  const adjLen = (analytics.adjustedCount / total) * c;

  const rateText = `${analytics.completionRate.toFixed(1)}%`;

  return `
    <svg viewBox="0 0 ${size} ${size}" class="donut-svg" aria-label="整體完成率 ${rateText}">
      <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="rgba(148,163,184,0.14)" stroke-width="${stroke}" />
      ${
        adjLen > 0
          ? `<circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none"
              stroke="#fbbf24" stroke-width="${stroke}" stroke-linecap="round"
              stroke-dasharray="${adjLen} ${c}"
              stroke-dashoffset="${-doneLen}"
              transform="rotate(-90 ${size / 2} ${size / 2})" />`
          : ''
      }
      ${
        doneLen > 0
          ? `<circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none"
              stroke="#a3e635" stroke-width="${stroke}" stroke-linecap="round"
              stroke-dasharray="${doneLen} ${c}"
              transform="rotate(-90 ${size / 2} ${size / 2})" />`
          : ''
      }
      <text x="50%" y="48%" text-anchor="middle" dominant-baseline="middle" class="donut-pct">${rateText}</text>
      <text x="50%" y="67%" text-anchor="middle" dominant-baseline="middle" class="donut-sub">已完成 ${analytics.completedCount}/${analytics.totalScheduled}</text>
    </svg>
  `;
}

/**
 * 渲染 8 週 × 3 次（共 24 次訓練）一致性打卡熱力圖
 */
export function renderConsistencyHeatmapHTML(sessions, currentSessionIndex) {
  const weeksMap = new Map();
  for (const s of sessions) {
    if (!weeksMap.has(s.week)) weeksMap.set(s.week, []);
    weeksMap.get(s.week).push(s);
  }

  let html = `<div class="heatmap-grid">`;
  for (const [weekLabel, weekSessions] of weeksMap.entries()) {
    html += `<div class="heatmap-week-row">
      <div class="heatmap-week-label">${escapeHTML(weekLabel.replace(' ', ''))}</div>
      <div class="heatmap-cells">`;

    for (const s of weekSessions) {
      let stateClass = 'cell-pending';
      let icon = '○';
      if (s.isComplete && s.doneCount === s.rows.length) {
        stateClass = 'cell-done';
        icon = '✓';
      } else if (s.isComplete) {
        stateClass = 'cell-adjusted';
        icon = '◐';
      } else if (s.isInProgress || s.totalVolume > 0) {
        stateClass = 'cell-active';
        icon = '▶';
      }

      const isCurrent = s.index === currentSessionIndex ? 'is-selected-cell' : '';
      const shortDate = s.date ? s.date.slice(5) : s.session;
      const volText = s.totalVolume > 0 ? `${s.totalVolume}下` : '待練';

      html += `
        <button type="button" class="heatmap-cell ${stateClass} ${isCurrent}" data-jump-session="${s.index}">
          <span class="hm-top"><span>${escapeHTML(shortDate)}</span><span>${icon}</span></span>
          <span class="hm-vol">${escapeHTML(volText)}</span>
        </button>`;
    }

    html += `</div></div>`;
  }
  html += `</div>`;
  return html;
}

/**
 * 渲染互動式 SVG 容量成長折線圖（支援「全課表單次總量」或個別動作，自動標示 🏆 PR 點）
 */
export function renderProgressionChartSVG(analytics, filterKey = 'ALL', selectedIdx = null) {
  const points = buildChartSeries(analytics, filterKey);
  const color = filterKey === 'ALL' ? '#a3e635' : EXERCISES_META[filterKey]?.color || '#a3e635';

  const executedPoints = points.filter((p) => p.value > 0);
  if (!executedPoints.length) {
    return {
      svg: `<div class="chart-empty">尚無已完成的訓練數據，完成第一組打卡或從 Google 試算表同步後即會自動繪製成長曲線！</div>`,
      points,
      activePoint: null
    };
  }

  const width = 360;
  const height = 195;
  const padL = 36;
  const padR = 16;
  const padT = 24;
  const padB = 30;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const maxVal = Math.max(...executedPoints.map((p) => p.value), 10);
  const minVal = 0;
  const yMax = Math.ceil(maxVal * 1.15);

  const getX = (i) => padL + (points.length > 1 ? (i / (points.length - 1)) * plotW : plotW / 2);
  const getY = (v) => padT + plotH - ((v - minVal) / Math.max(1, yMax - minVal)) * plotH;

  // 標記歷史遞增 PR 點
  let runningBest = 0;
  points.forEach((p, idx) => {
    p.x = getX(idx);
    p.y = getY(p.value);
    if (p.value > 0) {
      if (runningBest > 0 && p.value > runningBest) {
        p.isPR = true;
      }
      if (p.value > runningBest) runningBest = p.value;
    }
  });

  const activeCoords = points.filter((p) => p.value > 0);
  const polylinePoints = activeCoords.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

  let areaPath = '';
  if (activeCoords.length >= 2) {
    const first = activeCoords[0];
    const last = activeCoords[activeCoords.length - 1];
    const lineSegs = activeCoords.map((p) => `L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
    areaPath = `M ${first.x.toFixed(1)} ${(padT + plotH).toFixed(1)} ${lineSegs} L ${last.x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`;
  }

  // 預設選取最後一個有數據的節點
  const targetIdx =
    selectedIdx !== null && points[selectedIdx] && points[selectedIdx].value > 0
      ? selectedIdx
      : activeCoords[activeCoords.length - 1].index;
  const activePoint = points[targetIdx] || null;

  // Y 軸參考網格線 (3 條)
  const yTicks = [0, Math.round(yMax / 2), yMax];
  const gridLines = yTicks
    .map((tv) => {
      const y = getY(tv).toFixed(1);
      return `
        <line x1="${padL}" y1="${y}" x2="${width - padR}" y2="${y}" stroke="rgba(148,163,184,0.14)" stroke-dasharray="3 3" />
        <text x="${padL - 6}" y="${y}" text-anchor="end" dominant-baseline="middle" class="chart-axis-text">${tv}</text>
      `;
    })
    .join('');

  // X 軸週次標籤 (W1..W8)
  const xLabels = [0, 3, 6, 9, 12, 15, 18, 21]
    .filter((i) => i < points.length)
    .map((i) => {
      const x = getX(i).toFixed(1);
      return `<text x="${x}" y="${height - 8}" text-anchor="middle" class="chart-axis-text">W${Math.floor(i / 3) + 1}</text>`;
    })
    .join('');

  // 未開始課次淡點 + 已執行節點
  const nodesSVG = points
    .map((p) => {
      if (p.value <= 0) {
        const baseY = (padT + plotH).toFixed(1);
        return `<circle cx="${p.x.toFixed(1)}" cy="${baseY}" r="2" fill="rgba(148,163,184,0.22)" />`;
      }
      const isSelected = activePoint && activePoint.index === p.index;
      const radius = isSelected ? 6.5 : p.isPR ? 5.2 : 4;
      const fill = p.isPR ? '#fbbf24' : color;
      const strokeColor = isSelected ? '#ffffff' : '#0b1120';
      const strokeW = isSelected ? 2.5 : 1.5;

      return `
        <g class="chart-node-group" data-chart-idx="${p.index}" style="cursor:pointer">
          <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="14" fill="transparent" />
          ${
            isSelected
              ? `<line x1="${p.x.toFixed(1)}" y1="${padT}" x2="${p.x.toFixed(1)}" y2="${padT + plotH}" stroke="${fill}" stroke-opacity="0.35" stroke-dasharray="2 2" />`
              : ''
          }
          <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${radius}" fill="${fill}" stroke="${strokeColor}" stroke-width="${strokeW}" />
          ${
            p.isPR
              ? `<text x="${p.x.toFixed(1)}" y="${(p.y - 10).toFixed(1)}" text-anchor="middle" class="chart-pr-star">★PR</text>`
              : ''
          }
        </g>
      `;
    })
    .join('');

  const svg = `
    <svg viewBox="0 0 ${width} ${height}" class="trend-svg" role="img" aria-label="容量成長趨勢圖">
      <defs>
        <linearGradient id="trendGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${color}" stop-opacity="0.36" />
          <stop offset="100%" stop-color="${color}" stop-opacity="0.01" />
        </linearGradient>
      </defs>
      ${gridLines}
      ${areaPath ? `<path d="${areaPath}" fill="url(#trendGrad)" />` : ''}
      ${
        activeCoords.length >= 2
          ? `<polyline fill="none" stroke="${color}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" points="${polylinePoints}" />`
          : ''
      }
      ${nodesSVG}
      ${xLabels}
    </svg>
  `;

  return { svg, points, activePoint };
}

function buildChartSeries(analytics, filterKey) {
  if (filterKey === 'ALL') {
    return analytics.sessions.map((s, idx) => {
      const breakdown = s.rows
        .map((r) => `${EXERCISES_META[r.exercise]?.shortName || r.exercise} ${sumSets(r.sets) || r.total || 0}`)
        .join('・');
      return {
        index: idx,
        label: `${s.week} ${s.session}`,
        date: s.date,
        value: s.totalVolume,
        setsDetail: breakdown,
        note: s.rows
          .map((r) => (r.note ? `${EXERCISES_META[r.exercise]?.shortName}: ${r.note}` : ''))
          .filter(Boolean)
          .join(' ／ ')
      };
    });
  }

  const ex = analytics.perExercise[filterKey];
  if (!ex) return [];
  return ex.history.map((h, idx) => {
    const cleanSets = (h.sets || []).filter((v) => v !== null && v !== '' && Number(v) > 0);
    return {
      index: idx,
      label: `${h.week} ${h.session}`,
      date: h.date,
      value: h.total,
      setsDetail: cleanSets.length ? `各組：${cleanSets.join(' / ')} 下` : '未執行',
      note: h.note || ''
    };
  });
}

/**
 * 繪製高質感 Apple Fitness / Hevy 風格「今日訓練完成戰報卡」PNG Blob
 */
export async function generateWorkoutShareBlob(report) {
  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = 1350;
  const ctx = canvas.getContext('2d');

  // 深色漸層背景
  const bg = ctx.createLinearGradient(0, 0, 1080, 1350);
  bg.addColorStop(0, '#0b0d10');
  bg.addColorStop(0.5, '#12151b');
  bg.addColorStop(1, '#080a0d');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 1080, 1350);

  // 頂部運動霓虹光暈
  const glow = ctx.createRadialGradient(860, 180, 40, 860, 180, 520);
  glow.addColorStop(0, 'rgba(163, 230, 53, 0.22)');
  glow.addColorStop(1, 'rgba(163, 230, 53, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, 1080, 800);

  const fontStack = '-apple-system, BlinkMacSystemFont, "PingFang TC", "Microsoft JhengHei", sans-serif';

  // 頂部徽章
  drawRoundedRect(ctx, 72, 78, 340, 56, 28, 'rgba(163, 230, 53, 0.14)', 'rgba(163, 230, 53, 0.45)');
  ctx.fillStyle = '#a3e635';
  ctx.font = `700 26px ${fontStack}`;
  ctx.fillText('WORKOUT COMPLETED ✓', 100, 115);

  // 標題與課次日期
  ctx.fillStyle = '#f8fafc';
  ctx.font = `800 58px ${fontStack}`;
  ctx.fillText(`${report.week}・${report.session}`, 72, 215);

  ctx.fillStyle = '#94a3b8';
  ctx.font = `500 32px ${fontStack}`;
  ctx.fillText(`8 週徒手增肌課表 A ｜ ${formatShortDate(report.date) || '今日完訓'}`, 72, 268);

  // 三大核心數據卡
  const cards = [
    { label: '本次總容量', val: `${report.totalVolume} 下`, sub: report.volumeDeltaText || '持續超負荷', accent: '#a3e635' },
    { label: '訓練總耗時', val: report.durationFormatted || '--:--', sub: `${report.totalSetsDone} 組正式組`, accent: '#38bdf8' },
    { label: '連續打卡', val: `${report.streakSessions} 堂`, sub: report.prCount > 0 ? `🏆 破 ${report.prCount} 項 PR` : '穩定累積中', accent: '#fbbf24' }
  ];

  cards.forEach((c, idx) => {
    const x = 72 + idx * 318;
    drawRoundedRect(ctx, x, 320, 298, 190, 28, 'rgba(30, 41, 59, 0.72)', 'rgba(148, 163, 184, 0.16)');
    ctx.fillStyle = '#94a3b8';
    ctx.font = `600 24px ${fontStack}`;
    ctx.fillText(c.label, x + 28, 368);

    ctx.fillStyle = c.accent;
    ctx.font = `800 50px ${fontStack}`;
    ctx.fillText(c.val, x + 28, 435);

    ctx.fillStyle = '#cbd5e1';
    ctx.font = `500 22px ${fontStack}`;
    ctx.fillText(c.sub, x + 28, 480);
  });

  // 4 大動作明細卡片區
  let y = 556;
  for (const item of report.items) {
    drawRoundedRect(ctx, 72, y, 936, 152, 26, 'rgba(15, 23, 42, 0.88)', 'rgba(148, 163, 184, 0.15)');

    // 左側色條
    const metaColor = EXERCISES_META[item.exercise]?.color || '#34d399';
    drawRoundedRect(ctx, 72, y, 12, 152, 6, metaColor);

    ctx.fillStyle = '#f8fafc';
    ctx.font = `700 34px ${fontStack}`;
    ctx.fillText(item.exercise, 110, y + 54);

    if (item.isPR) {
      drawRoundedRect(ctx, 430, y + 20, 130, 42, 21, 'rgba(251, 191, 36, 0.18)', 'rgba(251, 191, 36, 0.6)');
      ctx.fillStyle = '#fbbf24';
      ctx.font = `700 22px ${fontStack}`;
      ctx.fillText('🏆 新 PR', 452, y + 49);
    }

    ctx.fillStyle = metaColor;
    ctx.font = `800 42px ${fontStack}`;
    ctx.textAlign = 'right';
    ctx.fillText(`${item.total} 下`, 972, y + 58);
    ctx.textAlign = 'left';

    const setLine = item.activeSets.length ? `各組次數：${item.activeSets.join('  /  ')}` : `狀態：${item.status}`;
    ctx.fillStyle = '#cbd5e1';
    ctx.font = `500 25px ${fontStack}`;
    ctx.fillText(setLine, 110, y + 100);

    if (item.note) {
      const clipped = item.note.length > 34 ? item.note.slice(0, 34) + '…' : item.note;
      ctx.fillStyle = '#94a3b8';
      ctx.font = `400 22px ${fontStack}`;
      ctx.fillText(clipped, 110, y + 134);
    }

    y += 174;
  }

  // 底部標語
  ctx.fillStyle = '#64748b';
  ctx.font = `500 24px ${fontStack}`;
  ctx.fillText('漸進超負荷・嚴控 3-1-1 離心張力・超量恢復', 72, 1295);

  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), 'image/png');
  });
}

function drawRoundedRect(ctx, x, y, w, h, r, fill, stroke = null) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 2;
    ctx.stroke();
  }
}

function escapeHTML(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
