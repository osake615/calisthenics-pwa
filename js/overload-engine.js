/**
 * 雙重漸進目標建議引擎、PR 破紀錄偵測、48 小時超量恢復與統計計算模組
 */

import { EXERCISE_ORDER } from './template-data.js';

/**
 * 解析「目標組數與次數」文字規格
 * 例如：
 * - "5 組 × 2–3 下標準（最後 1 組後補 2 下 4 秒慢放）"
 * - "4 組 × 10–12 下（雙腳墊高 20 公分，3-1-1 節奏）"
 * - "減量 2–3 組 × 10 下（留 3 下餘力）"
 * - "標準正手引體向上單組最大次數（AMRAP）極限驗收"
 */
export function parseTargetSpec(targetText = '') {
  const text = String(targetText);
  const isAmrap = /AMRAP|最大次數|極限驗收/i.test(text);
  const isDeload = /減量/.test(text);
  const hasEccentricBonus = /慢放/.test(text) && /補\s*\d+\s*下/.test(text);

  if (isAmrap) {
    return {
      plannedSets: 1,
      minReps: 5,
      maxReps: 10,
      isAmrap: true,
      isDeload: false,
      hasEccentricBonus: false,
      eccentricText: ''
    };
  }

  // 解析組數（若寫 "2–3 組"，取上限 3 組或預設組數）
  let plannedSets = 4;
  const setMatch = text.match(/(\d+)(?:\s*[–\-~]\s*(\d+))?\s*組/);
  if (setMatch) {
    plannedSets = setMatch[2] ? Number(setMatch[2]) : Number(setMatch[1]);
    if (isDeload && setMatch[1]) {
      // 減量週 "2–3 組" 預設排 3 組（可彈性做 2~3 組）
      plannedSets = Number(setMatch[2] || setMatch[1]);
    }
  }

  plannedSets = Math.max(1, Math.min(5, plannedSets));

  // 解析次數區間（例如 "× 10–12 下" 或 "× 15 下"）
  let minReps = 8;
  let maxReps = 10;
  const repMatch = text.match(/[×xX*]\s*(\d+)(?:\s*[–\-~]\s*(\d+))?\s*下/);
  if (repMatch) {
    minReps = Number(repMatch[1]);
    maxReps = repMatch[2] ? Number(repMatch[2]) : minReps;
  }

  let eccentricText = '';
  if (hasEccentricBonus) {
    const eccMatch = text.match(/補\s*(\d+)\s*下(?:\s*(\d+)\s*秒)?慢放/);
    const reps = eccMatch && eccMatch[1] ? eccMatch[1] : '2';
    const secs = eccMatch && eccMatch[2] ? eccMatch[2] : '4';
    eccentricText = `最後 1 組後補 ${reps} 下 ${secs} 秒離心慢放`;
  }

  return {
    plannedSets,
    minReps,
    maxReps,
    isAmrap,
    isDeload,
    hasEccentricBonus,
    eccentricText
  };
}

/**
 * 計算單列有效總次數
 */
export function sumSets(sets = []) {
  return sets.reduce((acc, v) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? acc + n : acc;
  }, 0);
}

/**
 * 尋找同一動作在當前課次之前的「最近一次實際執行紀錄」
 */
export function getPreviousRecord(allRows, currentRow) {
  let latest = null;
  for (const r of allRows) {
    if (r.exercise !== currentRow.exercise) continue;
    if (r.rowNumber >= currentRow.rowNumber) continue;
    const total = sumSets(r.sets) || Number(r.total) || 0;
    if (total > 0) {
      latest = r;
    }
  }
  if (!latest) return null;

  const activeSets = latest.sets.filter((v) => v !== null && v !== '' && Number(v) > 0).map(Number);
  return {
    row: latest,
    sets: latest.sets,
    activeSets,
    total: sumSets(latest.sets) || Number(latest.total) || 0,
    date: latest.date,
    label: `${latest.week}${latest.session}${latest.date ? ` (${formatShortDate(latest.date)})` : ''}`,
    note: latest.note || ''
  };
}

/**
 * 依「雙重漸進原則」產生今日建議各組次數與一句話教練提示
 */
export function computeOverloadAdvice(currentRow, prevInfo, spec) {
  if (spec.isAmrap) {
    const bestEver = prevInfo ? Math.max(...prevInfo.activeSets, 4) : 4;
    const targetRep = bestEver + 2;
    return {
      suggestedSets: [targetRep, null, null, null, null],
      headline: `🔥 極限驗收日：充分熱身後挑戰單組 ${targetRep}+ 下標準極限！`,
      badge: 'AMRAP 驗收'
    };
  }

  if (spec.isDeload) {
    const suggested = Array.from({ length: 5 }, (_, i) => (i < spec.plannedSets ? spec.minReps : null));
    return {
      suggestedSets: suggested,
      headline: `🌿 減量恢復模式：做 ${spec.plannedSets} 組 × ${spec.minReps} 下即可，保留 3 下餘力消除疲勞`,
      badge: '減量恢復'
    };
  }

  if (!prevInfo || !prevInfo.activeSets.length) {
    const suggested = Array.from({ length: 5 }, (_, i) => (i < spec.plannedSets ? spec.minReps : null));
    const sum = spec.plannedSets * spec.minReps;
    return {
      suggestedSets: suggested,
      headline: `🎯 首堂基準目標：穩定完成 ${spec.plannedSets} 組 × ${spec.minReps} 下（共 ${sum} 下）`,
      badge: '建立基準'
    };
  }

  // 對照上次表現與本週規格
  const base = Array.from({ length: spec.plannedSets }, (_, i) => {
    const prevVal = Number(prevInfo.sets[i]);
    if (Number.isFinite(prevVal) && prevVal > 0) {
      return Math.min(spec.maxReps, Math.max(spec.minReps, prevVal));
    }
    return spec.minReps;
  });

  const prevTotal = prevInfo.total;
  const allHitMaxLastTime =
    prevInfo.activeSets.length >= spec.plannedSets &&
    prevInfo.activeSets.slice(0, spec.plannedSets).every((n) => n >= spec.maxReps);

  if (allHitMaxLastTime) {
    const suggested = padToFive(base.map(() => spec.maxReps));
    return {
      suggestedSets: suggested,
      headline: `🚀 上次已達本階上限（${prevTotal} 下）！今日穩固 ${spec.plannedSets}×${spec.maxReps} 或微升難度變體`,
      badge: '準備進階'
    };
  }

  // 若還沒全組滿標：找出第一個還沒到 maxReps 的組別 +1 下（推進 1~2 下總容量）
  const nextSets = [...base];
  let currentSum = sumSets(nextSets);

  if (currentSum <= prevTotal) {
    let added = 0;
    for (let i = 0; i < nextSets.length && added < 2; i++) {
      if (nextSets[i] < spec.maxReps) {
        nextSets[i] += 1;
        added++;
        if (sumSets(nextSets) > prevTotal) break;
      }
    }
  }

  currentSum = sumSets(nextSets);
  const diff = currentSum - prevTotal;
  const setStr = nextSets.join('-');
  const headline =
    diff > 0
      ? `🎯 雙重漸進建議：目標 ${setStr}（共 ${currentSum} 下，較上次 +${diff} 下）`
      : `🎯 今日階段目標：穩定推進 ${setStr}（共 ${currentSum} 下，嚴控節奏）`;

  return {
    suggestedSets: padToFive(nextSets),
    headline,
    badge: diff > 0 ? `+${diff} 下進階` : '穩固容量'
  };
}

/**
 * 即時偵測當前動作是否打破歷史「單組最高次數 PR」或「單次總容量 PR」
 */
export function detectExercisePR(allRows, currentRow, candidateSets) {
  let histBestSet = 0;
  let histBestVol = 0;
  let priorCount = 0;

  for (const r of allRows) {
    if (r.exercise !== currentRow.exercise) continue;
    if (r.rowNumber >= currentRow.rowNumber) continue;
    const vol = sumSets(r.sets) || Number(r.total) || 0;
    if (vol <= 0) continue;
    priorCount++;
    if (vol > histBestVol) histBestVol = vol;
    for (const s of r.sets) {
      const n = Number(s);
      if (Number.isFinite(n) && n > histBestSet) histBestSet = n;
    }
  }

  const activeNums = (candidateSets || [])
    .map((v) => Number(v))
    .filter((n) => Number.isFinite(n) && n > 0);
  const currentBestSet = activeNums.length ? Math.max(...activeNums) : 0;
  const currentVol = sumSets(activeNums);

  // 至少要有 1 次歷史紀錄才算破紀錄 PR
  const isSetPR = priorCount > 0 && currentBestSet > histBestSet;
  const isVolumePR = priorCount > 0 && currentVol > histBestVol;

  return {
    hasHistory: priorCount > 0,
    isSetPR,
    isVolumePR,
    isAnyPR: isSetPR || isVolumePR,
    currentBestSet,
    currentVol,
    histBestSet,
    histBestVol
  };
}

/**
 * 計算距離上次訓練的「48 小時超量恢復進度」
 */
export function computeRecoveryStatus(allRows, localMeta = {}, now = new Date()) {
  let latestTimestamp = null;
  let latestLabel = '';

  // 按課次分組找最後一次已執行的課次（排除今天正在進行中的未完成課次）
  const sessions = groupRowsBySession(allRows);
  for (const sess of sessions) {
    const totalReps = sess.rows.reduce((acc, r) => acc + (sumSets(r.sets) || Number(r.total) || 0), 0);
    const allSettled = sess.rows.every((r) => r.status === '已完成' || r.status === '調整／跳過');
    if (totalReps <= 0 || !allSettled) continue;

    // 優先使用本地打卡精確時間戳，否則以訓練日期中午 15:00 估算
    let ts = null;
    for (const r of sess.rows) {
      const meta = localMeta[getRowKey(r)];
      if (meta && meta.completedAt) {
        ts = Math.max(ts || 0, Number(meta.completedAt));
      }
    }
    if (!ts && sess.date) {
      const parsed = parseSheetDate(sess.date);
      if (parsed) {
        parsed.setHours(15, 0, 0, 0);
        ts = parsed.getTime();
      }
    }

    if (ts && ts <= now.getTime() && (!latestTimestamp || ts > latestTimestamp)) {
      latestTimestamp = ts;
      latestLabel = `${sess.week}${sess.session} (${formatShortDate(sess.date)})`;
    }
  }

  if (!latestTimestamp) {
    return {
      state: 'fresh',
      hours: null,
      pct: 100,
      badge: '蓄勢待發',
      detail: '尚無近期完訓時間紀錄，隨時可開始首堂課表'
    };
  }

  const diffHours = Math.max(0, Math.round((now.getTime() - latestTimestamp) / 3600000));
  const pct = Math.min(100, Math.round((diffHours / 48) * 100));

  if (diffHours >= 48) {
    return {
      state: 'ready',
      hours: diffHours,
      pct: 100,
      badge: `已恢復 ${diffHours}h ✓`,
      detail: `距上次 ${latestLabel} 已滿 48 小時超量恢復標準，狀態極佳！`
    };
  }

  return {
    state: 'recovering',
    hours: diffHours,
    pct,
    badge: `恢復中 ${diffHours}h / 48h`,
    detail: `距上次 ${latestLabel} 約 ${diffHours} 小時（建議滿 48 小時再進行高強度訓練）`
  };
}

/**
 * 計算與 Google 試算表「8週進度總覽」完全一致的統計摘要 ＋ PR 榜單 ＋ Streak
 */
export function computeAnalytics(allRows) {
  const totalScheduled = allRows.length;
  let completedCount = 0;
  let adjustedCount = 0;

  const uniqueActiveDates = new Set();
  const uniqueActiveSessions = new Set();

  const perExercise = {};
  for (const ex of EXERCISE_ORDER) {
    perExercise[ex] = {
      exercise: ex,
      totalReps: 0,
      activeCount: 0,
      completedReps: 0,
      completedSessions: 0,
      skippedCount: 0,
      avgReps: 0,
      bestSet: 0,
      bestVolume: 0,
      bestVolumeDate: '',
      history: []
    };
  }

  for (const r of allRows) {
    if (r.status === '已完成') completedCount++;
    else if (r.status === '調整／跳過') adjustedCount++;

    const vol = sumSets(r.sets) || Number(r.total) || 0;
    const exStat = perExercise[r.exercise];
    if (!exStat) continue;

    if (r.status === '調整／跳過') {
      exStat.skippedCount += 1;
    }

    if (vol > 0) {
      exStat.totalReps += vol;
      exStat.activeCount += 1;
      if (r.date) uniqueActiveDates.add(r.date);
      uniqueActiveSessions.add(`${r.week}|${r.session}`);

      if (r.status === '已完成') {
        exStat.completedReps += vol;
        exStat.completedSessions += 1;
      }

      const nums = r.sets.map(Number).filter((n) => Number.isFinite(n) && n > 0);
      const maxSet = nums.length ? Math.max(...nums) : vol;
      if (maxSet > exStat.bestSet) exStat.bestSet = maxSet;
      if (vol > exStat.bestVolume) {
        exStat.bestVolume = vol;
        exStat.bestVolumeDate = r.date || `${r.week}${r.session}`;
      }
    }

    exStat.history.push({
      rowNumber: r.rowNumber,
      week: r.week,
      session: r.session,
      date: r.date,
      total: vol,
      sets: r.sets,
      status: r.status,
      note: r.note
    });
  }

  let grandTotalReps = 0;
  for (const ex of EXERCISE_ORDER) {
    const st = perExercise[ex];
    grandTotalReps += st.totalReps;
    // 平均每次完成次數：僅納入「完成狀態 === 已完成」且總次數 > 0 的列，排除「調整／跳過」
    st.avgReps = st.completedSessions > 0 ? st.completedReps / st.completedSessions : 0;
  }

  const pendingCount = Math.max(0, totalScheduled - completedCount - adjustedCount);
  const completionRate = totalScheduled > 0 ? (completedCount / totalScheduled) * 100 : 0;
  const sessionDenominator = uniqueActiveDates.size || uniqueActiveSessions.size;
  const avgSessionTotal = sessionDenominator > 0 ? grandTotalReps / sessionDenominator : 0;

  // 計算課次清單與連續出勤 Streak
  const sessions = groupRowsBySession(allRows);
  let streak = 0;
  for (const sess of sessions) {
    const sessVol = sess.rows.reduce((a, r) => a + (sumSets(r.sets) || Number(r.total) || 0), 0);
    const anyDone = sess.rows.some((r) => r.status === '已完成' || r.status === '調整／跳過');
    if (sessVol > 0 || anyDone) {
      streak++;
    } else {
      break;
    }
  }

  return {
    totalScheduled,
    completedCount,
    adjustedCount,
    pendingCount,
    completionRate,
    grandTotalReps,
    activeTrainingDays: sessionDenominator,
    avgSessionTotal,
    streakSessions: streak,
    perExercise,
    sessions
  };
}

/**
 * 將 96 筆動作列整理成 24 個課次物件
 */
export function groupRowsBySession(allRows) {
  const map = new Map();
  for (const r of allRows) {
    const key = `${r.week}|${r.session}`;
    if (!map.has(key)) {
      map.set(key, {
        key,
        week: r.week,
        session: r.session,
        date: r.date,
        rows: []
      });
    }
    const g = map.get(key);
    if (!g.date && r.date) g.date = r.date;
    g.rows.push(r);
  }

  return Array.from(map.values()).map((g, idx) => {
    const doneCount = g.rows.filter((r) => r.status === '已完成').length;
    const adjCount = g.rows.filter((r) => r.status === '調整／跳過').length;
    const settledCount = doneCount + adjCount;
    const totalVolume = g.rows.reduce((a, r) => a + (sumSets(r.sets) || Number(r.total) || 0), 0);
    return {
      ...g,
      index: idx,
      doneCount,
      adjCount,
      settledCount,
      isComplete: g.rows.length > 0 && settledCount === g.rows.length,
      isInProgress: settledCount > 0 && settledCount < g.rows.length,
      totalVolume
    };
  });
}

export function getRowKey(row) {
  return `${row.week}|${row.session}|${row.exercise}`;
}

export function parseSheetDate(dateStr) {
  if (!dateStr) return null;
  const m = String(dateStr).trim().match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})$/);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

export function formatShortDate(dateStr) {
  const d = parseSheetDate(dateStr);
  if (!d) return dateStr || '';
  const days = ['日', '一', '二', '三', '四', '五', '六'];
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${mm}/${dd}（${days[d.getDay()]}）`;
}

/**
 * 倒三角背肌 3 階段路線追蹤（僅採計「正手引體向上」且「完成狀態 === 已完成」的紀錄）
 */
export function computeVTaperRoadmap(allRows = []) {
  const stages = [
    {
      stage: 1,
      name: '階段 1：打地基',
      spec: '5×3（15 下）或 4×4–5（16–20 下）',
      targetReps: 15,
      hitCheck: (vol, sets) =>
        vol >= 15 && (sets.filter((n) => n >= 3).length >= 5 || sets.filter((n) => n >= 4).length >= 4 || vol >= 16)
    },
    {
      stage: 2,
      name: '階段 2：長寬度',
      spec: '4×6–8（單次 24–32 下）',
      targetReps: 24,
      hitCheck: (vol, sets) => vol >= 24 && (sets.filter((n) => n >= 6).length >= 4 || vol >= 24)
    },
    {
      stage: 3,
      name: '階段 3：負重暴衝',
      spec: '4×8–10（單次 32–40 下）',
      targetReps: 32,
      hitCheck: (vol, sets) => vol >= 32 && (sets.filter((n) => n >= 8).length >= 4 || vol >= 32)
    }
  ];

  const completed = [...allRows]
    .filter((r) => r.exercise === '正手引體向上' && r.status === '已完成')
    .sort((a, b) => (Number(a.rowNumber) || 0) - (Number(b.rowNumber) || 0))
    .map((r) => {
      const sets = (r.sets || [])
        .map(Number)
        .filter((n) => Number.isFinite(n) && n > 0);
      const vol = sumSets(sets) || Number(r.total) || 0;
      return { row: r, sets, vol };
    })
    .filter((x) => x.vol > 0);

  const bestVolume = completed.length ? Math.max(...completed.map((x) => x.vol)) : 0;
  const bestSet = completed.length ? Math.max(...completed.flatMap((x) => x.sets), 0) : 0;
  const recent3 = completed.slice(-3);
  const recent3Avg = recent3.length ? recent3.reduce((a, x) => a + x.vol, 0) / recent3.length : 0;
  const recent2 = completed.slice(-2);

  const evaluatedStages = stages.map((st) => {
    const recent2Hits = recent2.filter((x) => st.hitCheck(x.vol, x.sets)).length;
    const everHitCount = completed.filter((x) => st.hitCheck(x.vol, x.sets)).length;
    const mastered = recent2.length >= 2 && recent2Hits === 2;
    return {
      stage: st.stage,
      name: st.name,
      spec: st.spec,
      targetReps: st.targetReps,
      recent2Hits,
      everHitCount,
      mastered
    };
  });

  // 判定目前正在挑戰的階段（依序找到第一個尚未「近 2 次穩定達成」的階段）
  let currentStageIdx = evaluatedStages.findIndex((s) => !s.mastered);
  const allMastered = currentStageIdx === -1;
  if (allMastered) currentStageIdx = 2;

  const activeStage = evaluatedStages[currentStageIdx];
  const refReps = Math.max(recent3Avg, bestVolume * 0.9);
  const progressPct = allMastered
    ? 100
    : Math.min(100, Math.round((Math.min(bestVolume, activeStage.targetReps) / activeStage.targetReps) * 100));
  const remainingReps = allMastered ? 0 : Math.max(0, activeStage.targetReps - bestVolume);

  return {
    stages: evaluatedStages,
    currentStage: activeStage.stage,
    currentStageName: allMastered ? '階段 3 已穩定解鎖負重' : activeStage.name,
    nextMilestoneSpec: activeStage.spec,
    nextTargetReps: activeStage.targetReps,
    progressPct,
    refReps,
    bestVolume,
    bestSet,
    recent3Avg,
    recent2Hits: activeStage.recent2Hits,
    recent2Total: recent2.length,
    completedSessions: completed.length,
    remainingReps,
    unlockedWeighted: evaluatedStages[2].mastered,
    unlockMessage: evaluatedStages[2].mastered
      ? '🎒 已解鎖進階里程碑：可背 5–10kg 背包進階負重引體！'
      : ''
  };
}

/**
 * 每週體重／腰圍均值與趨勢計算（輔助判斷乾淨增肌盈餘：每週約 +0.15～+0.25 kg 或體重持平、腰圍穩定）
 */
export function computeBodyMetricsSummary(entries = [], now = new Date()) {
  const valid = (Array.isArray(entries) ? entries : [])
    .filter((e) => e && e.date && Number.isFinite(Number(e.weightKg)) && Number(e.weightKg) > 0)
    .map((e) => {
      const m = String(e.date).trim().match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})$/);
      const normDate = m
        ? `${m[1]}/${String(Number(m[2])).padStart(2, '0')}/${String(Number(m[3])).padStart(2, '0')}`
        : String(e.date).trim();
      const waist = e.waistCm !== null && e.waistCm !== undefined && e.waistCm !== '' && Number.isFinite(Number(e.waistCm)) && Number(e.waistCm) > 0
        ? Number(e.waistCm)
        : null;
      return {
        date: normDate,
        weightKg: Number(e.weightKg),
        waistCm: waist
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date));

  if (!valid.length) {
    return {
      count: 0,
      entries: [],
      latest: null,
      thisWeekAvgWeight: null,
      lastWeekAvgWeight: null,
      weightDelta: null,
      compareLabel: '',
      thisWeekAvgWaist: null,
      lastWeekAvgWaist: null,
      waistDelta: null,
      guidance: '尚未記錄空腹體重，建議固定早上起床排空後量測 1–2 次追蹤增肌速度。'
    };
  }

  // 以 UTC+8 當天午夜為基準劃分近 7 天（本週）與前 7 天（上週）
  const utc8Now = new Date(now.getTime() + 8 * 3600 * 1000);
  const todayUtcMs = Date.UTC(utc8Now.getUTCFullYear(), utc8Now.getUTCMonth(), utc8Now.getUTCDate());
  const toUtcDayMs = (dateStr) => {
    const [y, m, d] = dateStr.split('/').map(Number);
    return Date.UTC(y, m - 1, d);
  };
  const avgOf = (arr) =>
    arr.length ? Number((arr.reduce((s, v) => s + v, 0) / arr.length).toFixed(2)) : null;

  const thisWeek = [];
  const lastWeek = [];
  for (const e of valid) {
    const diffDays = Math.floor((todayUtcMs - toUtcDayMs(e.date)) / (24 * 3600 * 1000));
    if (diffDays >= 0 && diffDays <= 6) thisWeek.push(e);
    else if (diffDays >= 7 && diffDays <= 13) lastWeek.push(e);
  }

  const latest = valid[valid.length - 1];
  let thisWeekAvgWeight = avgOf(thisWeek.map((e) => e.weightKg));
  let lastWeekAvgWeight = avgOf(lastWeek.map((e) => e.weightKg));
  let compareLabel = '本週均值 vs. 上週';

  if (thisWeekAvgWeight === null) {
    thisWeekAvgWeight = latest.weightKg;
    compareLabel = '最新體重 vs. 前次';
  }
  if (lastWeekAvgWeight === null) {
    const earlier = valid.filter((e) => e.date < (thisWeek.length ? thisWeek[0].date : latest.date));
    if (earlier.length) {
      lastWeekAvgWeight = earlier[earlier.length - 1].weightKg;
      compareLabel = thisWeek.length ? '本週均值 vs. 前次紀錄' : '最新體重 vs. 前次紀錄';
    }
  }

  const weightDelta =
    thisWeekAvgWeight !== null && lastWeekAvgWeight !== null
      ? Number((thisWeekAvgWeight - lastWeekAvgWeight).toFixed(2))
      : null;

  const thisWaists = thisWeek.map((e) => e.waistCm).filter((v) => v !== null);
  const lastWaists = lastWeek.map((e) => e.waistCm).filter((v) => v !== null);
  let thisWeekAvgWaist = avgOf(thisWaists);
  let lastWeekAvgWaist = avgOf(lastWaists);
  if (thisWeekAvgWaist === null && latest.waistCm !== null) {
    thisWeekAvgWaist = latest.waistCm;
  }
  if (lastWeekAvgWaist === null && thisWeekAvgWaist !== null) {
    const refDate = thisWaists.length ? thisWeek[0].date : latest.date;
    const earlierWaists = valid.filter((e) => e.date < refDate && e.waistCm !== null);
    if (earlierWaists.length) lastWeekAvgWaist = earlierWaists[earlierWaists.length - 1].waistCm;
  }
  const waistDelta =
    thisWeekAvgWaist !== null && lastWeekAvgWaist !== null
      ? Number((thisWeekAvgWaist - lastWeekAvgWaist).toFixed(1))
      : null;

  let guidance = '繼續維持紀錄，滿兩週後將自動對比增肌速率（理想約 +0.15～+0.25 kg／週）。';
  if (weightDelta !== null) {
    if (weightDelta >= 0.1 && weightDelta <= 0.3) {
      guidance = '🎯 節奏極佳：處於理想乾淨增肌區間（每週 +0.15～+0.25 kg 左右）。';
    } else if (weightDelta > 0.3) {
      guidance = '⚠️ 增重偏快：留意腰圍是否同步增加，可微調碳水避免囤脂。';
    } else if (weightDelta > -0.15 && weightDelta < 0.1) {
      if (waistDelta !== null && waistDelta <= 0) {
        guidance = '✨ 體態重組訊號：體重持平但腰圍穩定／變細，肌肉量可能正穩步上升！';
      } else {
        guidance = '體重持平：若目標增肌，每日可適度多補充約 100–200 大卡優質蛋白與碳水。';
      }
    } else {
      guidance = '體重微幅下滑：確認蛋白質（1.6–2.2 g/kg）與總熱量是否充足。';
    }
  }

  return {
    count: valid.length,
    entries: [...valid].reverse(),
    latest,
    thisWeekAvgWeight,
    lastWeekAvgWeight,
    weightDelta,
    compareLabel,
    thisWeekAvgWaist,
    lastWeekAvgWaist,
    waistDelta,
    guidance
  };
}

function padToFive(arr) {
  return Array.from({ length: 5 }, (_, i) => (i < arr.length ? arr[i] : null));
}
