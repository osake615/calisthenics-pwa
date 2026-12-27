/**
 * 模組化插件系統與版本熱更新核心 (Plugin Host & OTA Updater)
 *
 * 未來新增功能只需呼叫 pluginHost.register({...}) 或放入新插件模組，無須改動主程式核心邏輯！
 * 支援生命週期鉤子：onInit, onSetComplete, onWorkoutComplete, onSyncSuccess
 * 支援畫面插槽 (UI Slots)：'workout-top', 'analytics-extra', 'program-extra'
 */

import { sumSets } from './overload-engine.js';

export const APP_VERSION = '2.2.0';
const PLUGIN_STATE_KEY = 'cali_pwa_v1_plugins_state';
const PLUGIN_DATA_PREFIX = 'cali_pwa_v1_pdata_';
const CUSTOM_PLUGINS_KEY = 'cali_pwa_v1_custom_packs';

export class PluginHost {
  constructor(app) {
    this.app = app;
    this.registry = new Map();
    this.enabledMap = this._loadJSON(PLUGIN_STATE_KEY, {});
    this.customPacks = this._loadJSON(CUSTOM_PLUGINS_KEY, []);

    this._registerBuiltinPlugins();
    this._restoreCustomPacks();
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

  getPluginStorage(pluginId, fallback = {}) {
    return this._loadJSON(`${PLUGIN_DATA_PREFIX}${pluginId}`, fallback);
  }

  setPluginStorage(pluginId, data) {
    this._saveJSON(`${PLUGIN_DATA_PREFIX}${pluginId}`, data);
  }

  /**
   * 註冊插件標準介面
   */
  register(manifest) {
    if (!manifest || !manifest.id) return;
    const defaultEnabled = Boolean(manifest.defaultEnabled);
    if (this.enabledMap[manifest.id] === undefined) {
      this.enabledMap[manifest.id] = defaultEnabled;
    }
    this.registry.set(manifest.id, {
      version: '1.0.0',
      author: 'Built-in',
      description: '',
      slots: {},
      hooks: {},
      ...manifest
    });

    if (this.isEnabled(manifest.id) && manifest.hooks?.onInit) {
      try {
        manifest.hooks.onInit(this._createContext(manifest.id));
      } catch (e) {
        console.warn(`[Plugin:${manifest.id}] onInit error`, e);
      }
    }
  }

  isEnabled(id) {
    return Boolean(this.enabledMap[id]);
  }

  toggle(id, forceState = null) {
    if (!this.registry.has(id)) return false;
    const next = forceState !== null ? Boolean(forceState) : !this.isEnabled(id);
    this.enabledMap[id] = next;
    this._saveJSON(PLUGIN_STATE_KEY, this.enabledMap);

    const plugin = this.registry.get(id);
    if (next && plugin.hooks?.onInit) {
      try {
        plugin.hooks.onInit(this._createContext(id));
      } catch {}
    }
    return next;
  }

  listPlugins() {
    return Array.from(this.registry.values()).map((p) => ({
      id: p.id,
      name: p.name,
      version: p.version,
      description: p.description,
      isCustom: Boolean(p.isCustom),
      enabled: this.isEnabled(p.id)
    }));
  }

  /**
   * 觸發生命週期事件（例如完成單組、完成整堂課、雲端同步成功）
   */
  emit(hookName, payload = {}) {
    for (const [id, plugin] of this.registry.entries()) {
      if (!this.isEnabled(id)) continue;
      const fn = plugin.hooks && plugin.hooks[hookName];
      if (typeof fn === 'function') {
        try {
          fn(this._createContext(id), payload);
        } catch (err) {
          console.warn(`[Plugin:${id}] hook ${hookName} failed`, err);
        }
      }
    }
  }

  /**
   * 渲染指定 UI 插槽的 HTML
   */
  renderSlot(slotName, renderPayload = {}) {
    const chunks = [];
    for (const [id, plugin] of this.registry.entries()) {
      if (!this.isEnabled(id)) continue;
      const renderer = plugin.slots && plugin.slots[slotName];
      if (typeof renderer === 'function') {
        try {
          const html = renderer(this._createContext(id), renderPayload);
          if (html) chunks.push(html);
        } catch (err) {
          console.warn(`[Plugin:${id}] slot ${slotName} error`, err);
        }
      }
    }
    return chunks.join('');
  }

  /**
   * 委派處理插件內部按鈕與輸入事件
   */
  handleAction(pluginId, actionName, dataset, targetEl) {
    const plugin = this.registry.get(pluginId);
    if (!plugin || !this.isEnabled(pluginId)) return;
    if (typeof plugin.onAction === 'function') {
      plugin.onAction(this._createContext(pluginId), actionName, dataset, targetEl);
    }
  }

  _createContext(pluginId) {
    return {
      app: this.app,
      store: this.app.store,
      getData: (fb) => this.getPluginStorage(pluginId, fb),
      setData: (val) => this.setPluginStorage(pluginId, val),
      toast: (msg) => this.app.showToast(msg),
      rerender: () => this.app.onStoreChanged()
    };
  }

  /**
   * 匯入未來擴充 JSON 包（支援「新週期課表包（如課表 B）」或「宣告式小工具插件」）
   */
  installPackFromJSON(jsonText) {
    const pack = JSON.parse(jsonText);
    if (!pack || typeof pack !== 'object') {
      throw new Error('擴充包格式無效');
    }

    // 類型 1：新課表週期擴充包（例如未來第 9~16 週「課表 B」）
    if (pack.type === 'program-pack' && Array.isArray(pack.rows) && pack.rows.length > 0) {
      this.app.store.importBackupJSON(
        JSON.stringify({
          overview: {
            title: pack.title || '擴充週期課表',
            subtitle: pack.subtitle || ''
          },
          rows: pack.rows
        })
      );
      return { kind: 'program', title: pack.title || '新週期課表' };
    }

    // 類型 2：自訂提示／檢核小工具插件包
    if (pack.type === 'widget-plugin' && pack.id && pack.name) {
      const idx = this.customPacks.findIndex((p) => p.id === pack.id);
      if (idx >= 0) this.customPacks[idx] = pack;
      else this.customPacks.push(pack);
      this._saveJSON(CUSTOM_PLUGINS_KEY, this.customPacks);
      this._mountCustomPack(pack);
      this.toggle(pack.id, true);
      return { kind: 'plugin', title: pack.name };
    }

    throw new Error('不支援的擴充包類型（需為 program-pack 或 widget-plugin）');
  }

  removeCustomPlugin(pluginId) {
    this.customPacks = this.customPacks.filter((p) => p.id !== pluginId);
    this._saveJSON(CUSTOM_PLUGINS_KEY, this.customPacks);
    this.registry.delete(pluginId);
    delete this.enabledMap[pluginId];
    this._saveJSON(PLUGIN_STATE_KEY, this.enabledMap);
  }

  _restoreCustomPacks() {
    for (const pack of this.customPacks) {
      this._mountCustomPack(pack);
    }
  }

  _mountCustomPack(pack) {
    const targetSlot = pack.slot || 'workout-top';
    this.register({
      id: pack.id,
      name: pack.name,
      version: pack.version || '1.0.0',
      description: pack.description || '自訂擴充小工具',
      isCustom: true,
      defaultEnabled: true,
      slots: {
        [targetSlot]: () => `
          <div class="plugin-widget-card">
            <div class="plugin-widget-head">
              <span>🧩 ${escapeHTML(pack.name)}</span>
              <span class="plugin-ver-tag">v${escapeHTML(pack.version || '1.0')}</span>
            </div>
            <div class="plugin-widget-body">${escapeHTML(pack.content || '')}</div>
          </div>
        `
      }
    });
  }

  /**
   * 內建 2 款實用可開關官方插件（同時作為未來擴充範本）
   */
  _registerBuiltinPlugins() {
    // 插件 1：TUT 肌肉張力時間估算器（依 3-1-1 每下 5 秒計算有效肌肥大刺激時間）
    this.register({
      id: 'tut-estimator',
      name: 'TUT 張力時間估算器',
      version: '1.0.0',
      description: '在今日訓練與趨勢頁自動依 3-1-1 節奏（每下 5 秒）計算有效肌肥大張力時間',
      defaultEnabled: true,
      slots: {
        'workout-top': (_ctx, { session }) => {
          if (!session) return '';
          const tutSec = session.totalVolume * 5;
          const mins = Math.floor(tutSec / 60);
          const secs = tutSec % 60;
          const tutStr = mins > 0 ? `${mins}分 ${String(secs).padStart(2, '0')}秒` : `${secs} 秒`;
          return `
            <div class="plugin-widget-card compact">
              <div class="plugin-inline-row">
                <span class="plugin-tag-dot"></span>
                <span style="font-size:0.78rem;color:var(--text-secondary);font-weight:700">⚡ 今日有效張力時間 (TUT)</span>
                <strong style="margin-left:auto;font-size:0.95rem;color:var(--lime);font-variant-numeric:tabular-nums">${tutStr}</strong>
              </div>
            </div>
          `;
        },
        'analytics-extra': (_ctx, { analytics }) => {
          const totalTutMin = Math.round((analytics.grandTotalReps * 5) / 60);
          return `
            <div class="section-card">
              <h2 class="section-title">
                <span>⚡ 累積張力時間 (TUT 插件)</span>
                <span class="plugin-ver-tag">3-1-1 基準</span>
              </h2>
              <div style="display:flex;align-items:baseline;gap:8px">
                <span style="font-size:2.2rem;font-weight:900;color:var(--lime);font-variant-numeric:tabular-nums">${totalTutMin}</span>
                <span style="font-size:0.85rem;color:var(--text-muted)">分鐘高張力肌肥大刺激（累積 ${analytics.grandTotalReps * 5} 秒）</span>
              </div>
            </div>
          `;
        }
      }
    });

    // 插件 2：體重與每日增肌蛋白質計算機（對應課表規範：每日體重 1.6~2.2 倍克數）
    this.register({
      id: 'protein-calculator',
      name: '體重與增肌蛋白質計算器',
      version: '1.0.0',
      description: '記錄目前體重並依課表規範（1.6–2.2 g/kg）自動換算每日蛋白質攝取目標',
      defaultEnabled: false,
      slots: {
        'workout-top': (ctx) => {
          const data = ctx.getData({ weightKg: 68 });
          const w = Number(data.weightKg) || 68;
          const minP = Math.round(w * 1.6);
          const maxP = Math.round(w * 2.2);
          return `
            <div class="plugin-widget-card">
              <div class="plugin-widget-head">
                <span>🥩 增肌營養目標（體重 ${w} kg）</span>
                <div style="display:flex;gap:5px">
                  <button type="button" class="ghost-mini-btn" data-plugin-id="protein-calculator" data-plugin-action="adj-weight" data-delta="-0.5">−0.5</button>
                  <button type="button" class="ghost-mini-btn" data-plugin-id="protein-calculator" data-plugin-action="adj-weight" data-delta="0.5">+0.5</button>
                </div>
              </div>
              <div style="font-size:0.8rem;color:var(--text-secondary);margin-top:4px">
                今日建議蛋白質：<strong style="color:var(--lime);font-variant-numeric:tabular-nums">${minP}g ～ ${maxP}g</strong>（1.6–2.2 g/kg）
              </div>
            </div>
          `;
        }
      },
      onAction: (ctx, action, dataset) => {
        if (action === 'adj-weight') {
          const cur = Number(ctx.getData({ weightKg: 68 }).weightKg) || 68;
          const next = Math.max(35, Math.min(180, Number((cur + Number(dataset.delta)).toFixed(1))));
          ctx.setData({ weightKg: next, updatedAt: Date.now() });
          ctx.rerender();
        }
      }
    });
  }
}

/**
 * 一鍵檢查並套用最新線上 PWA 版本（不影響 localStorage 內的訓練紀錄與同步設定）
 */
export async function checkAndApplyPWAUpdate() {
  if (!('serviceWorker' in navigator)) {
    window.location.reload();
    return { updated: true, msg: '已重新載入最新版本' };
  }

  const reg = await navigator.serviceWorker.getRegistration();
  if (!reg) {
    window.location.reload();
    return { updated: true, msg: '已重新整理頁面' };
  }

  await reg.update();

  if (reg.waiting) {
    reg.waiting.postMessage('SKIP_WAITING');
    await clearOldCachesAndReload();
    return { updated: true, msg: '發現新版本，正在套用更新…' };
  }

  if (reg.installing) {
    await new Promise((resolve) => {
      reg.installing.addEventListener('statechange', () => {
        if (reg.waiting) {
          reg.waiting.postMessage('SKIP_WAITING');
          resolve();
        }
      });
      setTimeout(resolve, 2500);
    });
    await clearOldCachesAndReload();
    return { updated: true, msg: '已下載並套用最新版本！' };
  }

  // 即使 SW 檔案本身未變，也主動刷新靜態資源快取確保無殘留
  await clearOldCachesAndReload();
  return { updated: true, msg: '已刷新快取，目前為最新版本！' };
}

async function clearOldCachesAndReload() {
  if ('caches' in window) {
    const keys = await caches.keys();
    await Promise.all(keys.map((k) => caches.delete(k)));
  }
  window.location.reload();
}

function escapeHTML(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
