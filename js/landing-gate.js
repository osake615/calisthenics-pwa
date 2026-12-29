/**
 * 雙軌判斷「啟動判斷頁（Landing Gate）」純邏輯模組
 * - 軌道 1（日曆排程）：維持「日曆 1 休 1 練」，讀取下一個 status === '未開始' 的訓練日期
 * - 軌道 2（生理恢復）：以 localStorage.lastWorkoutCompletedAt (UTC+8) + 48 小時精準倒數
 */

export const LAST_WORKOUT_KEY = 'lastWorkoutCompletedAt';
export const GATE_SESSION_KEY = 'cali_pwa_v1_gate_confirmed';
export const GATE_DECISION_KEY = 'cali_pwa_v1_gate_decision';

const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;
const UTC8_OFFSET_MS = 8 * HOUR_MS;
const RECOVERY_HOURS_MS = 48 * HOUR_MS;
const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

/**
 * 將 Date 物件格式化為固定 UTC+8 的 ISO 字串：YYYY-MM-DDTHH:mm:ss+08:00
 */
export function formatUTC8Iso(date = new Date()) {
  const shifted = new Date(date.getTime() + UTC8_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
  const ss = String(shifted.getUTCSeconds()).padStart(2, '0');
  return `${y}-${m}-${d}T${hh}:${mm}:${ss}+08:00`;
}

/**
 * 取得 UTC+8 的今日日期字串：YYYY/MM/DD
 */
export function getUTC8TodayStr(now = new Date()) {
  const shifted = new Date(now.getTime() + UTC8_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}/${m}/${d}`;
}

/**
 * 標準化日期字串為 YYYY/MM/DD
 */
export function normalizeDateStr(dateStr) {
  const m = String(dateStr || '').trim().match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})$/);
  if (!m) return '';
  return `${m[1]}/${String(Number(m[2])).padStart(2, '0')}/${String(Number(m[3])).padStart(2, '0')}`;
}

/**
 * 將 YYYY/MM/DD 解析為 UTC+8 當天 00:00:00 的 epoch 毫秒數
 */
export function parseUTC8DateMidnightMs(dateStr) {
  const norm = normalizeDateStr(dateStr);
  if (!norm) return null;
  const [y, m, d] = norm.split('/').map(Number);
  return Date.UTC(y, m - 1, d) - UTC8_OFFSET_MS;
}

/**
 * 對 YYYY/MM/DD 加減指定天數，回傳 YYYY/MM/DD
 */
export function addDaysToSheetDate(dateStr, deltaDays) {
  const norm = normalizeDateStr(dateStr);
  if (!norm) return '';
  const [y, m, d] = norm.split('/').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d) + Number(deltaDays) * DAY_MS);
  const ny = dt.getUTCFullYear();
  const nm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const nd = String(dt.getUTCDate()).padStart(2, '0');
  return `${ny}/${nm}/${nd}`;
}

/**
 * 取得 YYYY/MM/DD 的中文星期字元（日、一、二…）
 */
export function getWeekdayChar(dateStr) {
  const norm = normalizeDateStr(dateStr);
  if (!norm) return '';
  const [y, m, d] = norm.split('/').map(Number);
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

/**
 * 將毫秒數格式化為 HH:MM:SS（支援 >= 24 小時，如 47:59:59）
 */
export function formatCountdownHHMMSS(ms) {
  const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const hh = Math.floor(totalSec / 3600);
  const mm = Math.floor((totalSec % 3600) / 60);
  const ss = totalSec % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

/**
 * 將毫秒數格式化為「XX 小時 XX 分」
 */
export function formatHoursMins(ms) {
  const totalMin = Math.max(0, Math.floor((Number(ms) || 0) / 60000));
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return {
    hours,
    mins,
    text: `${hours} 小時 ${String(mins).padStart(2, '0')} 分`
  };
}

/**
 * 從 rows 中依 rowNumber 順序找出最早一筆「完成狀態 === 未開始」且有有效日期的課次
 */
export function findNextPendingSession(rows = []) {
  const sorted = [...rows].sort((a, b) => (Number(a.rowNumber) || 0) - (Number(b.rowNumber) || 0));
  for (const r of sorted) {
    if (String(r.status || '').trim() !== '未開始') continue;
    const dateNorm = normalizeDateStr(r.date);
    if (!dateNorm) continue;
    return {
      week: String(r.week || '').trim(),
      session: String(r.session || '').trim(),
      date: dateNorm,
      rowNumber: Number(r.rowNumber) || 0
    };
  }
  return null;
}

/**
 * 雙軌判斷啟動頁狀態
 */
export function evaluateLandingGate(rows = [], lastWorkoutCompletedAtIso = '', now = new Date()) {
  const nextSession = findNextPendingSession(rows);
  if (!nextSession) {
    return { shouldShow: false, mode: 'none' };
  }

  const nowMs = now.getTime();
  const todayStr = getUTC8TodayStr(now);
  const nextDateStr = nextSession.date;
  const weekday = getWeekdayChar(nextDateStr);
  const nextMidnightMs = parseUTC8DateMidnightMs(nextDateStr);

  const isBeforeScheduledDay = todayStr < nextDateStr;
  const isOverdue = todayStr > nextDateStr;

  const parsedLastMs = lastWorkoutCompletedAtIso ? Date.parse(lastWorkoutCompletedAtIso) : NaN;
  const hasLastTimestamp = Number.isFinite(parsedLastMs) && parsedLastMs > 0;

  let target48Ms = null;
  let elapsedMs = 0;
  let remaining48Ms = 0;
  let isUnder48h = false;

  if (hasLastTimestamp) {
    target48Ms = parsedLastMs + RECOVERY_HOURS_MS;
    elapsedMs = Math.max(0, nowMs - parsedLastMs);
    remaining48Ms = Math.max(0, target48Ms - nowMs);
    isUnder48h = remaining48Ms > 0;
  }

  const elapsed = formatHoursMins(elapsedMs);
  const remain48 = formatHoursMins(remaining48Ms);
  const remainCalMs = Math.max(0, (nextMidnightMs || nowMs) - nowMs);
  const remainCal = formatHoursMins(remainCalMs);

  // 介面 1：休息中頁面（未滿 48 小時，或今天 < 下一個未完成訓練日）
  if (isUnder48h || isBeforeScheduledDay) {
    const countdownReason = isUnder48h ? 'recovery48h' : 'nextDate';
    const targetMs = isUnder48h ? target48Ms : nextMidnightMs;
    const remainingMs = Math.max(0, targetMs - nowMs);
    const subText = isUnder48h
      ? `已完成修復：${elapsed.text}（建議滿 48 小時）`
      : `下次訓練：${nextDateStr}（星期${weekday}）`;

    let confirmMessage;
    if (isUnder48h) {
      confirmMessage = `距上次訓練已休息 ${elapsed.text}，還差 ${remain48.text} 滿 48 小時。確定要提前進入主介面嗎？`;
    } else if (hasLastTimestamp) {
      confirmMessage = `距上次訓練已休息 ${elapsed.text}（已滿 48 小時），但距離排定訓練日（${nextDateStr}）還差 ${remainCal.text}。確定要提前進入主介面嗎？`;
    } else {
      confirmMessage = `距離下一個排定訓練日（${nextDateStr}）還差 ${remainCal.text}。確定要提前進入主介面嗎？`;
    }

    return {
      shouldShow: true,
      mode: 'rest',
      title: '今天是休息日／肌肉修復中',
      countdownReason,
      targetMs,
      remainingMs,
      countdownText: formatCountdownHHMMSS(remainingMs),
      subText,
      confirmMessage,
      hasLastTimestamp,
      isUnder48h,
      isBeforeScheduledDay,
      isOverdue,
      todayStr,
      nextSession,
      nextDateStr,
      weekday,
      elapsed,
      remain48,
      remainCal,
      recoveryPct: hasLastTimestamp ? Math.min(100, Math.round((elapsedMs / RECOVERY_HOURS_MS) * 100)) : null
    };
  }

  // 介面 2：訓練日頁面（今天 >= 下一個未完成訓練日，且已滿 48 小時）
  const postponeNewDate = isOverdue
    ? addDaysToSheetDate(todayStr, 1)
    : addDaysToSheetDate(nextDateStr, 1);

  return {
    shouldShow: true,
    mode: 'train',
    title: isOverdue ? '有待補練的課表，今天訓練嗎？' : '今天訓練嗎？',
    subtitle: `${nextSession.week}・${nextSession.session}（${nextDateStr} 星期${weekday}）`,
    postponeNewDate,
    postponeWeekday: getWeekdayChar(postponeNewDate),
    hasLastTimestamp,
    isUnder48h: false,
    isBeforeScheduledDay: false,
    isOverdue,
    todayStr,
    nextSession,
    nextDateStr,
    weekday,
    elapsed
  };
}

/**
 * 計算「順延一天」更新計劃：
 * - 只針對「完成狀態 === 未開始」且「訓練日期 >= 下一個未完成訓練日」的列
 * - 嚴格跳過「已完成」與「調整／跳過」的歷史紀錄
 * - 若已逾期未練（today > nextDate），則以「今天 + 1 天」重新對齊並維持後續 1 休 1 練（間隔 +2 天）
 */
export function computePostponePlan(rows = [], now = new Date()) {
  const nextSession = findNextPendingSession(rows);
  if (!nextSession) {
    return { newNextDate: '', changes: [], isOverdue: false };
  }

  const todayStr = getUTC8TodayStr(now);
  const nextDateStr = nextSession.date;
  const isOverdue = todayStr > nextDateStr;

  const eligibleRows = [...rows]
    .filter((r) => {
      if (String(r.status || '').trim() !== '未開始') return false;
      const d = normalizeDateStr(r.date);
      return Boolean(d && d >= nextDateStr);
    })
    .sort((a, b) => (Number(a.rowNumber) || 0) - (Number(b.rowNumber) || 0));

  if (!eligibleRows.length) {
    return { newNextDate: '', changes: [], isOverdue };
  }

  const changes = [];
  if (isOverdue) {
    // 依 (week|session) 分組順序重新對齊為今天+1, +3, +5...（維持 1 休 1 練）
    const sessionOrderMap = new Map();
    let idx = 0;
    for (const r of eligibleRows) {
      const sk = `${String(r.week || '').trim()}|${String(r.session || '').trim()}`;
      if (!sessionOrderMap.has(sk)) {
        sessionOrderMap.set(sk, idx++);
      }
      const order = sessionOrderMap.get(sk);
      const oldDate = normalizeDateStr(r.date);
      const newDate = addDaysToSheetDate(todayStr, 1 + order * 2);
      changes.push({
        rowNumber: Number(r.rowNumber) || 0,
        week: String(r.week || '').trim(),
        session: String(r.session || '').trim(),
        exercise: String(r.exercise || '').trim(),
        oldDate,
        newDate
      });
    }
  } else {
    // 未逾期：所有符合條件列日期各 +1 天
    for (const r of eligibleRows) {
      const oldDate = normalizeDateStr(r.date);
      const newDate = addDaysToSheetDate(oldDate, 1);
      changes.push({
        rowNumber: Number(r.rowNumber) || 0,
        week: String(r.week || '').trim(),
        session: String(r.session || '').trim(),
        exercise: String(r.exercise || '').trim(),
        oldDate,
        newDate
      });
    }
  }

  const newNextDate = changes.length ? changes[0].newDate : '';
  return { newNextDate, changes, isOverdue };
}
