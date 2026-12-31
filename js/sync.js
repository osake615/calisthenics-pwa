/**
 * 離線優先資料儲存、待同步佇列（Sync Queue）與 Google Apps Script HTTPS POST 雙向同步引擎
 * 隱私原則：所有連線網址、通行密碼與訓練紀錄僅儲存於使用者本機 localStorage，原始碼零寫死。
 *
 * 防覆蓋保護機制：
 * 1. 只允許將「當天日期（date === 今日）且使用者實際修改」的動作列排入雲端同步佇列，絕不批量重寫歷史已完成列。
 * 2. 未勾選或跳過的組數嚴格保持 null（寫入試算表為空字串 ""），絕不自動填入目標次數。
 * 3. 完成狀態嚴格依使用者實際選擇寫入，絕不因總次數 > 0 而強制改為「已完成」。
 */

import { generateCleanTemplateRows, RIR_OPTIONS, FEELING_CHIPS, sanitizeFeelings } from './template-data.js';
import { getRowKey, sumSets, parseSheetDate } from './overload-engine.js';
import { LAST_WORKOUT_KEY, formatUTC8Iso, computePostponePlan } from './landing-gate.js';

const STORAGE_KEYS = {
  ROWS: 'cali_pwa_v1_rows',
  META: 'cali_pwa_v1_row_meta',
  QUEUE: 'cali_pwa_v1_sync_queue',
  CONFIG: 'cali_pwa_v1_sync_config',
  OVERVIEW: 'cali_pwa_v1_overview_meta',
  WARMUP: 'cali_pwa_v1_warmup_done',
  BODY_METRICS: 'cali_pwa_v1_body_metrics'
};

/**
 * 取得本機今日的試算表日期字串 (YYYY/MM/DD)
 */
export function getTodaySheetDateStr(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}/${m}/${d}`;
}

/**
 * 統一格式化日期為 YYYY/MM/DD 以便精準比對
 */
export function normalizeDateStr(dateStr) {
  const d = parseSheetDate(dateStr);
  if (!d) return String(dateStr || '').trim();
  return getTodaySheetDateStr(d);
}

/**
 * 判斷某列是否屬於「過去日期的歷史紀錄」（防止誤觸或重寫覆蓋）
 */
export function isPastHistoricalRow(row, now = new Date()) {
  if (!row || !row.date) return false;
  const rowDate = parseSheetDate(row.date);
  if (!rowDate) return false;
  const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return rowDate.getTime() < todayMidnight.getTime();
}

export function createCleanRowMeta() {
  return {
    completedSets: [false, false, false, false, false],
    draftSets: [null, null, null, null, null],
    setRirs: [null, null, null, null, null],
    warmupSets: [],
    eccentricDone: false,
    deadHangSec: null,
    deadHangPreset: 25,
    variant: '',
    restSec: null,
    feelings: [],
    noteEditedManually: false,
    completedAt: null
  };
}

export class WorkoutStore {
  constructor(onChange) {
    this.onChange = onChange;
    this.rows = this._loadRows();
    this.rowMeta = this._loadJSON(STORAGE_KEYS.META, {});
    this.syncQueue = this._loadJSON(STORAGE_KEYS.QUEUE, {});
    this.config = this._loadJSON(STORAGE_KEYS.CONFIG, {
      webAppUrl: '',
      secretKey: '',
      autoSync: true,
      lastSyncAt: null,
      lastError: ''
    });
    this.overview = this._loadJSON(STORAGE_KEYS.OVERVIEW, {
      title: '8 週徒手增肌進度表（課表 A）',
      subtitle: '漸進超負荷週期化課表｜每週 3 次｜動態追蹤與數據統計'
    });
    this.warmupState = this._loadJSON(STORAGE_KEYS.WARMUP, {});
    this.bodyMetrics = this._loadJSON(STORAGE_KEYS.BODY_METRICS, []);
    this.isSyncing = false;
    this._syncDebounceTimer = null;

    this._purgeHistoricalFromQueue();

    window.addEventListener('online', () => {
      if (this.isConfigured() && this.getPendingSyncCount() > 0) {
        this.flushSyncQueue();
      }
      this._notify();
    });
    window.addEventListener('offline', () => this._notify());
  }

  _loadRows() {
    const saved = this._loadJSON(STORAGE_KEYS.ROWS, null);
    if (Array.isArray(saved) && saved.length > 0) {
      return saved;
    }
    const clean = generateCleanTemplateRows();
    this._saveJSON(STORAGE_KEYS.ROWS, clean);
    return clean;
  }

  _loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  _saveJSON(key, val) {
    localStorage.setItem(key, JSON.stringify(val));
  }

  _notify() {
    if (this.onChange) this.onChange();
  }

  /**
   * 自動清理同步佇列中非今日或未帶明確日期的舊項目，徹底杜絕覆蓋歷史資料
   */
  _purgeHistoricalFromQueue() {
    const todayStr = getTodaySheetDateStr();
    let changed = false;
    for (const [k, item] of Object.entries(this.syncQueue || {})) {
      const itemDate = normalizeDateStr(item?.date);
      if (!item || !item.dirtyByUser || (itemDate && itemDate !== todayStr)) {
        delete this.syncQueue[k];
        changed = true;
      }
    }
    if (changed) {
      this._saveJSON(STORAGE_KEYS.QUEUE, this.syncQueue);
    }
  }

  isConfigured() {
    return Boolean(this.config.webAppUrl && this.config.secretKey);
  }

  getPendingSyncCount() {
    return Object.keys(this.syncQueue || {}).length;
  }

  getSyncStatusBadge() {
    if (this.isSyncing) {
      return { state: 'syncing', text: '雲端同步中…' };
    }
    const pending = this.getPendingSyncCount();
    if (!this.isConfigured()) {
      return { state: 'local', text: '本機離線模式' };
    }
    if (!navigator.onLine) {
      return { state: 'offline', text: pending > 0 ? `離線・待同步 (${pending})` : '離線就緒' };
    }
    if (this.config.lastError) {
      return { state: 'error', text: pending > 0 ? `同步待重試 (${pending})` : '同步異常' };
    }
    if (pending > 0) {
      return { state: 'pending', text: `待同步 (${pending})` };
    }
    return { state: 'synced', text: '試算表已同步' };
  }

  saveSyncConfig({ webAppUrl, secretKey, autoSync = true }) {
    this.config = {
      ...this.config,
      webAppUrl: String(webAppUrl || '').trim(),
      secretKey: String(secretKey || '').trim(),
      autoSync: Boolean(autoSync),
      lastError: ''
    };
    this._saveJSON(STORAGE_KEYS.CONFIG, this.config);
    this._notify();
  }

  getMeta(row) {
    const key = typeof row === 'string' ? row : getRowKey(row);
    if (!this.rowMeta[key]) {
      this.rowMeta[key] = createCleanRowMeta();
    } else if (Array.isArray(this.rowMeta[key].feelings)) {
      this.rowMeta[key].feelings = sanitizeFeelings(this.rowMeta[key].feelings);
    }
    return this.rowMeta[key];
  }

  resetMeta(row) {
    const key = typeof row === 'string' ? row : getRowKey(row);
    this.rowMeta[key] = createCleanRowMeta();
    this._saveJSON(STORAGE_KEYS.META, this.rowMeta);
  }

  saveMeta(row, patch) {
    const key = typeof row === 'string' ? row : getRowKey(row);
    const current = this.getMeta(key);
    const nextPatch = { ...patch };
    if (Array.isArray(nextPatch.feelings)) {
      nextPatch.feelings = sanitizeFeelings(nextPatch.feelings);
    }
    this.rowMeta[key] = { ...current, ...nextPatch };
    this._saveJSON(STORAGE_KEYS.META, this.rowMeta);
    this._notify();
  }

  isWarmupChecked(sessionKey, itemId) {
    return Boolean(this.warmupState[`${sessionKey}|${itemId}`]);
  }

  toggleWarmupItem(sessionKey, itemId) {
    const k = `${sessionKey}|${itemId}`;
    this.warmupState[k] = !this.warmupState[k];
    this._saveJSON(STORAGE_KEYS.WARMUP, this.warmupState);
    this._notify();
  }

  /**
   * 更新單一動作列（組數、狀態、備註）
   * - 未填寫或跳過的組數嚴格存為 null
   * - 僅當該列日期與「今天日期」完全相符時，才排入 Google Sheet 同步佇列，絕不覆寫歷史列！
   */
  updateRow(rowKeyOrObj, { sets, status, note, markCompletedAt = false }) {
    const key = typeof rowKeyOrObj === 'string' ? rowKeyOrObj : getRowKey(rowKeyOrObj);
    const idx = this.rows.findIndex((r) => getRowKey(r) === key);
    if (idx === -1) return null;

    const target = { ...this.rows[idx] };

    // 保護過去歷史紀錄不被意外修改
    if (isPastHistoricalRow(target)) {
      return target;
    }

    if (Array.isArray(sets)) {
      const meta = this.getMeta(key);
      target.sets = [0, 1, 2, 3, 4].map((i) => {
        // 未實際打勾完成的組別一律維持 null（試算表留白）
        if (!meta.completedSets[i]) return null;
        const v = sets[i];
        if (v === null || v === undefined || v === '') return null;
        const n = Number(v);
        return Number.isFinite(n) && n > 0 ? n : null;
      });
      target.total = sumSets(target.sets);
    }

    if (status !== undefined && status !== null) {
      target.status = status;
    }
    if (note !== undefined) {
      target.note = String(note);
    }

    this.rows[idx] = target;
    this._saveJSON(STORAGE_KEYS.ROWS, this.rows);

    if (markCompletedAt) {
      const m = this.getMeta(key);
      m.completedAt = Date.now();
      this._saveJSON(STORAGE_KEYS.META, this.rowMeta);
    }

    // 嚴格檢查：只有「日期為今天（YYYY/MM/DD）且動作名稱明確」的使用者實際修改列，才允許寫回試算表
    const todayStr = getTodaySheetDateStr();
    const rowDateNorm = normalizeDateStr(target.date);
    if (rowDateNorm && rowDateNorm === todayStr && target.exercise) {
      this.syncQueue[key] = {
        rowNumber: target.rowNumber,
        week: target.week,
        session: target.session,
        date: rowDateNorm,
        exercise: target.exercise,
        sets: target.sets,
        status: target.status,
        note: target.note,
        dirtyByUser: true,
        queuedAt: Date.now()
      };
      this._saveJSON(STORAGE_KEYS.QUEUE, this.syncQueue);

      if (this.config.autoSync && this.isConfigured() && navigator.onLine) {
        this._scheduleAutoSync();
      }
    }

    this._notify();
    return target;
  }

  getLastWorkoutCompletedAt() {
    try {
      return localStorage.getItem(LAST_WORKOUT_KEY) || '';
    } catch {
      return '';
    }
  }

  recordLastWorkoutCompletedAt(now = new Date()) {
    const iso = formatUTC8Iso(now);
    try {
      localStorage.setItem(LAST_WORKOUT_KEY, iso);
    } catch {}
    return iso;
  }

  /**
   * 將「未開始」且 >= 下一個未完成訓練日的課表順延一天（逾期則以今天+1重新對齊 1 休 1 練）
   * - 已綁定試算表時：呼叫 Apps Script action: 'postpone'（僅更新 C 欄日期，絕不動 K 欄公式與 L 欄驗證）
   * - 離線未綁定時：直接更新本機 rows 並寫入 localStorage
   */
  async postponeScheduleOneDay(now = new Date()) {
    const plan = computePostponePlan(this.rows, now);
    if (!plan.changes.length || !plan.newNextDate) {
      throw new Error('找不到可順延的未開始訓練課表');
    }

    if (this.isConfigured()) {
      this.isSyncing = true;
      this.config.lastError = '';
      this._notify();
      try {
        const res = await this._postToGAS({
          action: 'postpone',
          changes: plan.changes,
          newNextDate: plan.newNextDate
        });
        this._applyCloudSnapshot(res);
        this.config.lastSyncAt = new Date().toISOString();
        this.config.lastError = '';
        this._saveJSON(STORAGE_KEYS.CONFIG, this.config);
        return {
          newNextDate: res.newNextDate || plan.newNextDate,
          updatedCount: res.postponedCount ?? plan.changes.length,
          cloudSynced: true
        };
      } catch (err) {
        const msg = err && err.message ? err.message : '順延更新失敗';
        if (/不支援的操作類型.*postpone/.test(msg)) {
          throw new Error('雲端 Apps Script 尚未更新：請先將最新版 Code.gs 貼上並部署新版本，再點「順延一天」。');
        }
        this.config.lastError = msg;
        this._saveJSON(STORAGE_KEYS.CONFIG, this.config);
        throw err;
      } finally {
        this.isSyncing = false;
        this._notify();
      }
    }

    // 純離線未綁定模式
    const changeMap = new Map(
      plan.changes.map((c) => [`${c.week}|${c.session}|${c.exercise}`, c.newDate])
    );
    this.rows = this.rows.map((r) => {
      if (String(r.status || '').trim() !== '未開始') return r;
      const newDate = changeMap.get(getRowKey(r));
      return newDate ? { ...r, date: newDate } : r;
    });
    this._saveJSON(STORAGE_KEYS.ROWS, this.rows);
    this._notify();
    return {
      newNextDate: plan.newNextDate,
      updatedCount: plan.changes.length,
      cloudSynced: false
    };
  }

  _scheduleAutoSync() {
    if (this._syncDebounceTimer) clearTimeout(this._syncDebounceTimer);
    this._syncDebounceTimer = setTimeout(() => {
      this.flushSyncQueue();
    }, 1200);
  }

  /**
   * 自動組合結構化訓練備註（強制套用 sanitizeFeelings 防止互斥標籤並存）
   */
  composeSmartNote(row, prInfo = null) {
    const meta = this.getMeta(row);
    const parts = [];

    if (meta.variant) {
      parts.push(`[${meta.variant}]`);
    }

    if (prInfo && prInfo.isAnyPR) {
      if (prInfo.isVolumePR && prInfo.isSetPR) {
        parts.push(`🏆雙破紀錄 ${prInfo.currentVol}下(單組${prInfo.currentBestSet}下)`);
      } else if (prInfo.isVolumePR) {
        parts.push(`🏆新紀錄 ${prInfo.currentVol}下`);
      } else if (prInfo.isSetPR) {
        parts.push(`🏆單組PR ${prInfo.currentBestSet}下`);
      }
    }

    // 整理各組力竭感 RIR（僅限實際已完成組別）
    const rirNotes = [];
    (meta.setRirs || []).forEach((rirId, idx) => {
      if (!rirId || !meta.completedSets[idx]) return;
      const opt = RIR_OPTIONS.find((o) => o.id === rirId);
      if (opt) rirNotes.push(`第${idx + 1}組${opt.noteText}`);
    });
    if (rirNotes.length) {
      parts.push(rirNotes.join('、'));
    }

    if (meta.eccentricDone) {
      parts.push('最後補2下4秒慢放');
    }

    if (meta.deadHangSec && Number(meta.deadHangSec) > 0) {
      parts.push(`＋垂吊 ${Number(meta.deadHangSec)}s`);
    }

    // 整理身體感受標籤（先經過互斥過濾）
    const cleanFeelingIds = sanitizeFeelings(meta.feelings || []);
    const chipLabels = cleanFeelingIds
      .map((id) => FEELING_CHIPS.find((c) => c.id === id)?.label)
      .filter(Boolean);
    if (chipLabels.length) {
      parts.push(chipLabels.join('、'));
    }

    return parts.join('｜');
  }

  async testConnection() {
    if (!this.isConfigured()) {
      throw new Error('請先填寫 Apps Script 網頁應用程式網址與通行密碼');
    }
    return this._postToGAS({ action: 'ping' });
  }

  /**
   * 從 Google 試算表拉取全部 96 筆最新課表與紀錄
   * 先清除非今日的無效佇列，僅推送今日有明確日期的實際打卡，絕不覆蓋試算表歷史列！
   */
  async pullFromCloud() {
    if (!this.isConfigured()) {
      throw new Error('尚未設定 Google 試算表同步網址與通行密碼');
    }

    this._purgeHistoricalFromQueue();
    if (this.getPendingSyncCount() > 0) {
      await this.flushSyncQueue();
      return { ok: true, mergedFromPush: true };
    }

    this.isSyncing = true;
    this.config.lastError = '';
    this._notify();

    try {
      const data = await this._postToGAS({ action: 'pull' });
      this._applyCloudSnapshot(data);
      this.config.lastSyncAt = new Date().toISOString();
      this.config.lastError = '';
      this._saveJSON(STORAGE_KEYS.CONFIG, this.config);
      return data;
    } catch (err) {
      this.config.lastError = err.message || '同步失敗';
      this._saveJSON(STORAGE_KEYS.CONFIG, this.config);
      throw err;
    } finally {
      this.isSyncing = false;
      this._notify();
    }
  }

  /**
   * 將本機「今日實際修改列」推送回 Google 試算表
   */
  async flushSyncQueue() {
    if (!this.isConfigured() || !navigator.onLine) return false;
    this._purgeHistoricalFromQueue();

    const todayStr = getTodaySheetDateStr();
    const entries = Object.entries(this.syncQueue).filter(
      ([, val]) => val && val.dirtyByUser && normalizeDateStr(val.date) === todayStr && val.exercise
    );
    if (!entries.length) return true;

    if (this.isSyncing) return false;
    this.isSyncing = true;
    this._notify();

    const snapshotKeys = entries.map(([k]) => k);
    const updates = entries.map(([, val]) => val);

    try {
      const res = await this._postToGAS({
        action: 'push',
        updates
      });

      for (const k of snapshotKeys) {
        const sentItem = updates.find((u) => `${u.week}|${u.session}|${u.exercise}` === k);
        const currentQueued = this.syncQueue[k];
        if (currentQueued && sentItem && currentQueued.queuedAt <= sentItem.queuedAt) {
          delete this.syncQueue[k];
        }
      }
      this._saveJSON(STORAGE_KEYS.QUEUE, this.syncQueue);

      if (this.getPendingSyncCount() === 0 && res && Array.isArray(res.rows)) {
        this._applyCloudSnapshot(res);
      }

      this.config.lastSyncAt = new Date().toISOString();
      this.config.lastError = '';
      this._saveJSON(STORAGE_KEYS.CONFIG, this.config);
      return true;
    } catch (err) {
      this.config.lastError = err.message || '推送失敗';
      this._saveJSON(STORAGE_KEYS.CONFIG, this.config);
      return false;
    } finally {
      this.isSyncing = false;
      this._notify();
    }
  }

  /**
   * 套用試算表快照：
   * - 未開始且無組數的新課次一律清空本機暫存狀態（避免前次測試殘留體感標籤！）
   * - 已有紀錄的列嚴格還原已填組數（空儲存格保持 null，絕不補入目標次數）
   */
  _applyCloudSnapshot(data) {
    if (data && Array.isArray(data.rows) && data.rows.length > 0) {
      this.rows = data.rows.map((r) => ({
        ...r,
        sets: [0, 1, 2, 3, 4].map((i) => {
          const v = Array.isArray(r.sets) ? r.sets[i] : null;
          if (v === null || v === undefined || v === '') return null;
          const n = Number(v);
          return Number.isFinite(n) && n > 0 ? n : null;
        })
      }));
      this._saveJSON(STORAGE_KEYS.ROWS, this.rows);

      for (const r of this.rows) {
        const key = getRowKey(r);
        const hasCloudSets = r.sets.some((v) => v !== null && Number(v) > 0);
        if (!hasCloudSets && r.status === '未開始') {
          // 全新未開始的訓練動作：徹底重置暫存標籤、RIR 與草稿，防止任何狀態殘留！
          this.rowMeta[key] = createCleanRowMeta();
        } else {
          const meta = this.getMeta(key);
          meta.completedSets = r.sets.map((v) => v !== null && Number(v) > 0);
          meta.draftSets = [...r.sets];
          meta.feelings = sanitizeFeelings(meta.feelings || []);
        }
      }
      this._saveJSON(STORAGE_KEYS.META, this.rowMeta);
    }

    if (data && data.overview) {
      this.overview = { ...this.overview, ...data.overview };
      this._saveJSON(STORAGE_KEYS.OVERVIEW, this.overview);
    }
  }

  async _postToGAS(payload) {
    const url = this.config.webAppUrl;
    if (!/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec/i.test(url)) {
      throw new Error('網址格式不正確，請貼上以 https://script.google.com/macros/s/.../exec 結尾的部署網址');
    }

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8'
      },
      body: JSON.stringify({
        secret: this.config.secretKey,
        ...payload
      })
    });

    if (!response.ok) {
      throw new Error(`網路回應錯誤 (HTTP ${response.status})`);
    }

    const json = await response.json();
    if (!json || json.ok !== true) {
      throw new Error((json && json.error) || '試算表同步回應失敗');
    }
    return json;
  }

  exportCSV() {
    const headers = [
      '週次',
      '訓練次別',
      '訓練日期',
      '動作名稱',
      '目標組數與次數',
      '第1組次數',
      '第2組次數',
      '第3組次數',
      '第4組次數',
      '第5組次數',
      '本次總次數',
      '完成狀態',
      '備註（節奏／負重／感受）'
    ];
    const escapeCell = (val) => {
      const s = val === null || val === undefined ? '' : String(val);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };

    const lines = [headers.map(escapeCell).join(',')];
    for (const r of this.rows) {
      const total = sumSets(r.sets) || r.total || 0;
      lines.push(
        [
          r.week,
          r.session,
          r.date,
          r.exercise,
          r.target,
          r.sets[0] ?? '',
          r.sets[1] ?? '',
          r.sets[2] ?? '',
          r.sets[3] ?? '',
          r.sets[4] ?? '',
          total,
          r.status,
          r.note
        ]
          .map(escapeCell)
          .join(',')
      );
    }

    return '\uFEFF' + lines.join('\n');
  }

  getBodyMetrics() {
    return Array.isArray(this.bodyMetrics) ? [...this.bodyMetrics] : [];
  }

  saveBodyMetric({ date, weightKg, waistCm = null }) {
    const normDate = normalizeDateStr(date) || getTodaySheetDateStr();
    const weight = Number(weightKg);
    if (!Number.isFinite(weight) || weight <= 0) {
      throw new Error('請輸入有效的空腹體重 (kg)');
    }
    const waistVal =
      waistCm !== null && waistCm !== undefined && waistCm !== '' && Number.isFinite(Number(waistCm)) && Number(waistCm) > 0
        ? Number(Number(waistCm).toFixed(1))
        : null;

    const list = Array.isArray(this.bodyMetrics) ? [...this.bodyMetrics] : [];
    const idx = list.findIndex((x) => normalizeDateStr(x.date) === normDate);
    const entry = { date: normDate, weightKg: Number(weight.toFixed(1)), waistCm: waistVal };
    if (idx >= 0) list[idx] = entry;
    else list.push(entry);

    list.sort((a, b) => a.date.localeCompare(b.date));
    this.bodyMetrics = list;
    this._saveJSON(STORAGE_KEYS.BODY_METRICS, this.bodyMetrics);
    this._notify();

    // 選擇性非阻塞同步至 Google Sheet 獨立「體態紀錄」分頁（若未更新 Code.gs 也不報錯、不影響本機儲存）
    if (this.isConfigured() && navigator.onLine) {
      this._postToGAS({ action: 'syncBodyMetrics', metrics: this.bodyMetrics }).catch(() => {});
    }
    return entry;
  }

  deleteBodyMetric(date) {
    const normDate = normalizeDateStr(date);
    this.bodyMetrics = (Array.isArray(this.bodyMetrics) ? this.bodyMetrics : []).filter(
      (x) => normalizeDateStr(x.date) !== normDate
    );
    this._saveJSON(STORAGE_KEYS.BODY_METRICS, this.bodyMetrics);
    this._notify();
    if (this.isConfigured() && navigator.onLine) {
      this._postToGAS({ action: 'syncBodyMetrics', metrics: this.bodyMetrics }).catch(() => {});
    }
  }

  exportBackupJSON() {
    return JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        overview: this.overview,
        rows: this.rows,
        rowMeta: this.rowMeta,
        bodyMetrics: this.bodyMetrics
      },
      null,
      2
    );
  }

  importBackupJSON(jsonText) {
    const parsed = JSON.parse(jsonText);
    if (!parsed || !Array.isArray(parsed.rows) || !parsed.rows.length) {
      throw new Error('備份檔案格式無效');
    }
    this.rows = parsed.rows;
    this._saveJSON(STORAGE_KEYS.ROWS, this.rows);
    if (parsed.rowMeta && typeof parsed.rowMeta === 'object') {
      this.rowMeta = parsed.rowMeta;
      this._saveJSON(STORAGE_KEYS.META, this.rowMeta);
    }
    if (Array.isArray(parsed.bodyMetrics)) {
      this.bodyMetrics = parsed.bodyMetrics;
      this._saveJSON(STORAGE_KEYS.BODY_METRICS, this.bodyMetrics);
    }
    if (parsed.overview) {
      this.overview = parsed.overview;
      this._saveJSON(STORAGE_KEYS.OVERVIEW, this.overview);
    }
    this._notify();
  }

  resetLocalData() {
    localStorage.removeItem(STORAGE_KEYS.ROWS);
    localStorage.removeItem(STORAGE_KEYS.META);
    localStorage.removeItem(STORAGE_KEYS.QUEUE);
    localStorage.removeItem(STORAGE_KEYS.WARMUP);
    this.rows = this._loadRows();
    this.rowMeta = {};
    this.syncQueue = {};
    this.warmupState = {};
    this._notify();
  }
}
