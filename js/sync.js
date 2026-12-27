/**
 * 離線優先資料儲存、待同步佇列（Sync Queue）與 Google Apps Script HTTPS POST 雙向同步引擎
 * 隱私原則：所有連線網址、通行密碼與訓練紀錄僅儲存於使用者本機 localStorage，原始碼零寫死。
 */

import { generateCleanTemplateRows, RIR_OPTIONS, FEELING_CHIPS } from './template-data.js';
import { getRowKey, sumSets } from './overload-engine.js';

const STORAGE_KEYS = {
  ROWS: 'cali_pwa_v1_rows',
  META: 'cali_pwa_v1_row_meta',
  QUEUE: 'cali_pwa_v1_sync_queue',
  CONFIG: 'cali_pwa_v1_sync_config',
  OVERVIEW: 'cali_pwa_v1_overview_meta',
  WARMUP: 'cali_pwa_v1_warmup_done'
};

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
    this.isSyncing = false;
    this._syncDebounceTimer = null;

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
      this.rowMeta[key] = {
        completedSets: [false, false, false, false, false],
        draftSets: [null, null, null, null, null],
        setRirs: [null, null, null, null, null],
        warmupSets: [],
        eccentricDone: false,
        variant: '',
        restSec: null,
        feelings: [],
        noteEditedManually: false,
        completedAt: null
      };
    }
    return this.rowMeta[key];
  }

  saveMeta(row, patch) {
    const key = typeof row === 'string' ? row : getRowKey(row);
    const current = this.getMeta(key);
    this.rowMeta[key] = { ...current, ...patch };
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
   * 更新單一動作列（組數、狀態、備註），立即寫入本機並排入背景同步佇列
   */
  updateRow(rowKeyOrObj, { sets, status, note, markCompletedAt = false }) {
    const key = typeof rowKeyOrObj === 'string' ? rowKeyOrObj : getRowKey(rowKeyOrObj);
    const idx = this.rows.findIndex((r) => getRowKey(r) === key);
    if (idx === -1) return null;

    const target = { ...this.rows[idx] };
    if (Array.isArray(sets)) {
      target.sets = [0, 1, 2, 3, 4].map((i) => {
        const v = sets[i];
        if (v === null || v === undefined || v === '') return null;
        const n = Number(v);
        return Number.isFinite(n) && n >= 0 ? n : null;
      });
      target.total = sumSets(target.sets);
    }
    if (status) {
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

    // 加入待同步佇列（同列自動覆蓋去重）
    this.syncQueue[key] = {
      rowNumber: target.rowNumber,
      week: target.week,
      session: target.session,
      exercise: target.exercise,
      sets: target.sets,
      status: target.status,
      note: target.note,
      queuedAt: Date.now()
    };
    this._saveJSON(STORAGE_KEYS.QUEUE, this.syncQueue);
    this._notify();

    if (this.config.autoSync && this.isConfigured() && navigator.onLine) {
      this._scheduleAutoSync();
    }

    return target;
  }

  _scheduleAutoSync() {
    if (this._syncDebounceTimer) clearTimeout(this._syncDebounceTimer);
    this._syncDebounceTimer = setTimeout(() => {
      this.flushSyncQueue();
    }, 1200);
  }

  /**
   * 自動組合結構化訓練備註（與試算表 M 欄習慣一致）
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

    // 整理各組力竭感 RIR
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

    // 整理身體感受標籤
    const chipLabels = (meta.feelings || [])
      .map((id) => FEELING_CHIPS.find((c) => c.id === id)?.label)
      .filter(Boolean);
    if (chipLabels.length) {
      parts.push(chipLabels.join('、'));
    }

    return parts.join('｜');
  }

  /**
   * 測試與 Google Apps Script 的連線與通行密碼是否正確
   */
  async testConnection() {
    if (!this.isConfigured()) {
      throw new Error('請先填寫 Apps Script 網頁應用程式網址與通行密碼');
    }
    const res = await this._postToGAS({ action: 'ping' });
    return res;
  }

  /**
   * 從 Google 試算表拉取全部 96 筆最新課表與紀錄
   * 若本機尚有未同步佇列，先推送再拉取，確保離線打卡紀錄絕不遺失！
   */
  async pullFromCloud() {
    if (!this.isConfigured()) {
      throw new Error('尚未設定 Google 試算表同步網址與通行密碼');
    }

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
   * 將本機待同步佇列推送回 Google 試算表
   */
  async flushSyncQueue() {
    if (!this.isConfigured() || !navigator.onLine) return false;
    const entries = Object.entries(this.syncQueue);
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

      // 移除已成功送出的佇列項目（若同步期間使用者又新打了某一列，比對 queuedAt 保留最新）
      for (const k of snapshotKeys) {
        const sentItem = updates.find((u) => `${u.week}|${u.session}|${u.exercise}` === k);
        const currentQueued = this.syncQueue[k];
        if (currentQueued && sentItem && currentQueued.queuedAt <= sentItem.queuedAt) {
          delete this.syncQueue[k];
        }
      }
      this._saveJSON(STORAGE_KEYS.QUEUE, this.syncQueue);

      // 若佇列已清空，順便套用雲端回傳的最新試算表快照（確保總次數公式一致）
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

  _applyCloudSnapshot(data) {
    if (data && Array.isArray(data.rows) && data.rows.length > 0) {
      this.rows = data.rows;
      this._saveJSON(STORAGE_KEYS.ROWS, this.rows);

      // 同步更新本地 completedSets 遮罩以反映試算表已有數據的組別
      for (const r of this.rows) {
        const key = getRowKey(r);
        const meta = this.getMeta(key);
        const hasCloudSets = r.sets.some((v) => v !== null && v !== '' && Number(v) > 0);
        if (hasCloudSets) {
          meta.completedSets = r.sets.map((v) => v !== null && v !== '' && Number(v) > 0);
          meta.draftSets = [...r.sets];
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
        // 使用 text/plain 避開跨網域 CORS OPTIONS 預檢請求（Google Apps Script 標準最佳實踐）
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

  /**
   * 匯出與「訓練紀錄表」欄位一致的 CSV（含 UTF-8 BOM 支援 Excel / Numbers 正確顯示中文）
   */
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

  exportBackupJSON() {
    return JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        overview: this.overview,
        rows: this.rows,
        rowMeta: this.rowMeta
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
