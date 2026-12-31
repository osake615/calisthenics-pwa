/**
 * 8 週徒手增肌 iPhone PWA — 主應用控制器
 */

import {
  EXERCISES_META,
  EXERCISE_ORDER,
  WARMUP_CHECKLIST,
  RIR_OPTIONS,
  FEELING_CHIPS,
  sanitizeFeelings,
  PROGRAM_PHASES,
  PROGRAM_RULES
} from './template-data.js';

import {
  parseTargetSpec,
  sumSets,
  getPreviousRecord,
  computeOverloadAdvice,
  detectExercisePR,
  computeRecoveryStatus,
  computeAnalytics,
  computeVTaperRoadmap,
  computeBodyMetricsSummary,
  groupRowsBySession,
  getRowKey,
  formatShortDate
} from './overload-engine.js';

import {
  soundFX,
  RestTimerController,
  TempoPacerController,
  WorkoutDurationTracker,
  DeadHangTimerController,
  formatMMSS
} from './timer-audio.js';

import { WorkoutStore, isPastHistoricalRow, getTodaySheetDateStr } from './sync.js';
import {
  evaluateLandingGate,
  formatCountdownHHMMSS,
  GATE_SESSION_KEY,
  GATE_DECISION_KEY
} from './landing-gate.js';
import { PluginHost, APP_VERSION, checkAndApplyPWAUpdate } from './plugin-host.js';
import {
  renderCompletionRingSVG,
  renderConsistencyHeatmapHTML,
  renderProgressionChartSVG,
  generateWorkoutShareBlob
} from './charts.js';

class CalisthenicsApp {
  constructor() {
    this.activeTab = 'workout';
    this.currentSessionIdx = 0;
    this.warmupExpanded = false;
    this.chartFilter = 'ALL';
    this.selectedChartPoint = null;
    this.celebratedPRMap = {}; // 避免同一組數重複彈跳 PR
    this.gateTickId = null;
    this.isPostponing = false;
    this.expandedGoldenCues = {};
    this.deadHangSnap = null;
    this.restMetricOpen = false;

    this.store = new WorkoutStore(() => this.onStoreChanged());
    this.plugins = new PluginHost(this);
    window.caliPlugins = this.plugins; // 開放全域註冊介面供未來外部腳本掛載

    this.restTimer = new RestTimerController(
      (snap) => this.renderRestTimerState(snap),
      () => this.onRestTimerFinished()
    );

    this.tempoPacer = new TempoPacerController((snap) => this.renderTempoPacerState(snap));

    this.deadHangTimer = new DeadHangTimerController(
      (snap) => this.onDeadHangTick(snap),
      (doneSec, doneKey) => this.onDeadHangComplete(doneSec, doneKey)
    );

    this.workoutTimer = new WorkoutDurationTracker((snap) => this.renderStopwatchChip(snap));

    this.init();
  }

  init() {
    this.registerServiceWorker();
    this.jumpToNextPendingSession(false);
    this.bindGlobalEvents();
    this.updateSoundButtonUI();
    this.renderAll();

    // 雙軌啟動判斷頁：同一分頁已確認進入過則不重複彈出
    let gateConfirmed = false;
    try {
      gateConfirmed = sessionStorage.getItem(GATE_SESSION_KEY) === '1';
    } catch {}

    if (!gateConfirmed) {
      this.openLandingGate();
      // 若已綁定雲端且無待同步佇列，背景拉取最新課表並重新評估啟動頁
      if (this.store.isConfigured() && navigator.onLine && this.store.getPendingSyncCount() === 0) {
        this.store
          .pullFromCloud()
          .then(() => {
            this.jumpToNextPendingSession(false);
            if (!this.isGateHidden()) {
              this.renderLandingGate();
            }
          })
          .catch(() => {});
      }
    }

    // 鎖屏回來立即校準啟動頁倒數時鐘
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && !this.isGateHidden()) {
        this.tickLandingGate();
      }
    });
  }

  registerServiceWorker() {
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').catch(() => {});
      });
    }
  }

  onStoreChanged() {
    this.updateSyncBadgeUI();
    if (this.activeTab === 'workout') {
      this.renderWorkoutTab();
    } else if (this.activeTab === 'analytics') {
      this.renderAnalyticsTab();
    } else if (this.activeTab === 'program') {
      this.updateProgramSyncStatusOnly();
    }
  }

  getSessions() {
    return groupRowsBySession(this.store.rows);
  }

  jumpToNextPendingSession(showFeedback = true) {
    this.resetTransientUIState();
    const sessions = this.getSessions();
    if (!sessions.length) return;
    const nextIdx = sessions.findIndex((s) => !s.isComplete);
    this.currentSessionIdx = nextIdx >= 0 ? nextIdx : sessions.length - 1;
    if (showFeedback) {
      const s = sessions[this.currentSessionIdx];
      this.showToast(`已定位至 ${s.week}・${s.session}`);
      this.renderWorkoutTab();
    }
  }

  /**
   * 切換課次或開啟新訓練時，確實清空暫存互動狀態與開啟的抽屜
   */
  resetTransientUIState() {
    this.activeFinishRowKey = null;
    this.closeFinishDrawer();
    this.closeModal();
    if (this.tempoPacer && this.tempoPacer.active) {
      this.tempoPacer.stop();
      this.activeTempoRowKey = null;
    }
  }

  bindGlobalEvents() {
    // 底部主分頁切換
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab;
        if (!tab || tab === this.activeTab) return;
        this.switchTab(tab);
      });
    });

    // 頂部返回今日狀態、音效開關與同步膠囊
    document.getElementById('btnReturnGate').addEventListener('click', () => {
      this.openLandingGate();
    });

    document.getElementById('btnToggleSound').addEventListener('click', () => {
      soundFX.setEnabled(!soundFX.enabled);
      this.updateSoundButtonUI();
      this.showToast(soundFX.enabled ? '🔊 已開啟計時與節拍提示音' : '🔇 已切換為靜音震動視覺模式');
    });

    document.getElementById('btnSyncBadge').addEventListener('click', () => {
      this.switchTab('program');
    });

    // 課次左右切換
    document.getElementById('btnPrevSession').addEventListener('click', () => {
      if (this.currentSessionIdx > 0) {
        this.resetTransientUIState();
        this.currentSessionIdx--;
        this.renderWorkoutTab();
      }
    });

    document.getElementById('btnNextSession').addEventListener('click', () => {
      const sessions = this.getSessions();
      if (this.currentSessionIdx < sessions.length - 1) {
        this.resetTransientUIState();
        this.currentSessionIdx++;
        this.renderWorkoutTab();
      }
    });

    document.getElementById('btnJumpNextPending').addEventListener('click', () => {
      this.jumpToNextPendingSession(true);
    });

    // 3-1-1 節奏器停止按鈕
    document.getElementById('btnStopTempo').addEventListener('click', () => {
      this.tempoPacer.stop();
      this.renderWorkoutTab();
    });

    // 組間休息控制項
    document.getElementById('btnMinimizeRest').addEventListener('click', () => {
      this.restTimer.setMinimized(true);
    });

    document.getElementById('btnExpandRest').addEventListener('click', () => {
      this.restTimer.setMinimized(false);
    });

    document.getElementById('btnSkipRestMain').addEventListener('click', () => {
      this.restTimer.skip();
    });

    document.getElementById('btnMiniSkipRest').addEventListener('click', () => {
      this.restTimer.skip();
    });

    document.querySelectorAll('[data-rest-adj]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const delta = Number(btn.dataset.restAdj);
        this.restTimer.adjust(delta);
      });
    });

    // 點擊休息單組 RIR 快選
    document.getElementById('restRirChips').addEventListener('click', (e) => {
      const chip = e.target.closest('[data-rir-id]');
      if (!chip || !this.restTimer.state) return;
      const { rowKey, setIndex } = this.restTimer.state;
      if (!rowKey || setIndex === null || setIndex === undefined) return;
      this.selectSetRir(rowKey, setIndex, chip.dataset.rirId);
      this.renderRestRirChips(rowKey, setIndex);
    });

    // 點擊遮罩背景關閉抽屜
    document.getElementById('restModalBackdrop').addEventListener('click', (e) => {
      if (e.target.id === 'restModalBackdrop') {
        this.restTimer.setMinimized(true);
      }
    });

    document.getElementById('finishDrawerBackdrop').addEventListener('click', (e) => {
      if (e.target.id === 'finishDrawerBackdrop') {
        this.closeFinishDrawer();
      }
    });

    document.getElementById('modalBackdrop').addEventListener('click', (e) => {
      if (e.target.id === 'modalBackdrop') {
        this.closeModal();
      }
    });

    document.getElementById('gateConfirmBackdrop').addEventListener('click', (e) => {
      if (e.target.id === 'gateConfirmBackdrop' && !this.isPostponing) {
        this.closeGateConfirm();
      }
    });

    // 主內容區事件委派
    const main = document.getElementById('appMain');
    main.addEventListener('click', (e) => this.handleMainClick(e));
  }

  switchTab(tab) {
    this.activeTab = tab;
    document.querySelectorAll('.tab-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === tab);
    });
    document.querySelectorAll('.tab-page').forEach((p) => {
      p.classList.toggle('hidden', p.id !== `tab-${tab}`);
      p.classList.toggle('active', p.id === `tab-${tab}`);
    });
    document.getElementById('sessionNavBar').classList.toggle('hidden', tab !== 'workout');

    if (tab === 'workout') this.renderWorkoutTab();
    else if (tab === 'analytics') this.renderAnalyticsTab();
    else if (tab === 'program') this.renderProgramTab();

    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  updateSoundButtonUI() {
    const btn = document.getElementById('btnToggleSound');
    if (btn) btn.textContent = soundFX.enabled ? '🔊' : '🔇';
  }

  updateSyncBadgeUI() {
    const pill = document.getElementById('btnSyncBadge');
    const txt = document.getElementById('syncBadgeText');
    if (!pill || !txt) return;
    const badge = this.store.getSyncStatusBadge();
    pill.dataset.state = badge.state;
    txt.textContent = badge.text;
  }

  renderStopwatchChip(snap) {
    const chip = document.getElementById('workoutStopwatchChip');
    if (!chip) return;
    const sessions = this.getSessions();
    const cur = sessions[this.currentSessionIdx];
    const currentSnap = snap || (cur ? this.workoutTimer.getSnapshot(cur.key) : null);

    if (!currentSnap || (!currentSnap.running && !currentSnap.elapsedSec)) {
      chip.classList.add('hidden');
      return;
    }
    chip.classList.remove('hidden');
    chip.textContent = `${currentSnap.finished ? '✓' : '⏱'} ${currentSnap.formatted}`;
  }

  renderAll() {
    this.updateSyncBadgeUI();
    this.renderWorkoutTab();
  }

  /* ==========================================================================
     分頁 1：今日訓練渲染與互動
     ========================================================================== */
  renderWorkoutTab() {
    const sessions = this.getSessions();
    if (!sessions.length) return;
    this.currentSessionIdx = Math.max(0, Math.min(sessions.length - 1, this.currentSessionIdx));
    const session = sessions[this.currentSessionIdx];

    // 更新頂部課次列
    document.getElementById('btnPrevSession').disabled = this.currentSessionIdx === 0;
    document.getElementById('btnNextSession').disabled = this.currentSessionIdx === sessions.length - 1;
    document.getElementById('sessionMainTitle').textContent = `${session.week}・${session.session}`;

    const dateLabel = formatShortDate(session.date) || '日期未定';
    const progressText = session.isComplete
      ? `已完成本堂課（總計 ${session.totalVolume} 下）`
      : `已完成 ${session.settledCount}/${session.rows.length} 動作`;
    document.getElementById('sessionSubTitle').textContent = `${dateLabel} ｜ ${progressText}`;

    this.renderStopwatchChip(null);

    const recovery = computeRecoveryStatus(this.store.rows, this.store.rowMeta);
    const warmupDoneCount = WARMUP_CHECKLIST.filter((w) => this.store.isWarmupChecked(session.key, w.id)).length;

    let html = '';
    const gateState = this.getGateState();
    if (this.getGateDecision() === 'undecided' && gateState.shouldShow && gateState.mode === 'train') {
      html += `
        <div class="undecided-bar" role="region" aria-label="今日課表決策">
          <span class="undecided-bar-text">${escapeHTML(gateState.nextSession.week)}・${escapeHTML(gateState.nextSession.session)} 尚未開始</span>
          <div class="undecided-bar-actions">
            <button type="button" class="undecided-start-btn" data-action="undecided-start">開始</button>
            <button type="button" class="undecided-postpone-btn" data-action="undecided-postpone">順延一天</button>
          </div>
        </div>
      `;
    }
    html += this.renderHeroHTML(session);
    html += this.plugins.renderSlot('workout-top', { session, recovery });

    // 首次尚未綁定 Google 試算表提醒橫幅
    if (!this.store.isConfigured()) {
      html += `
        <div class="onboard-banner">
          <div class="onboard-text">🔒 尚未綁定你的私密試算表：可先離線打卡，或點右側一鍵連線同步前兩週紀錄</div>
          <button type="button" class="onboard-btn" data-action="go-sync">綁定試算表</button>
        </div>
      `;
    }

    // 48 小時超量恢復狀態條
    html += `
      <div class="status-strip">
        <span class="recovery-badge ${recovery.state}">${escapeHTML(recovery.badge)}</span>
        <span class="recovery-detail">${escapeHTML(recovery.detail)}</span>
      </div>
    `;

    // 課前 3 分鐘關節暖身檢核折疊卡
    html += `
      <div class="warmup-card">
        <button type="button" class="warmup-header" data-action="toggle-warmup">
          <span>🔥 課前 3 分鐘關節暖身檢核（${warmupDoneCount}/${WARMUP_CHECKLIST.length}）</span>
          <span>${this.warmupExpanded ? '▴ 收合' : '▾ 展開'}</span>
        </button>
        ${
          this.warmupExpanded
            ? `<div class="warmup-body">
                ${WARMUP_CHECKLIST.map((item) => {
                  const checked = this.store.isWarmupChecked(session.key, item.id);
                  return `
                    <button type="button" class="warmup-item ${checked ? 'checked' : ''}" data-action="check-warmup" data-warmup-id="${item.id}">
                      <span class="warmup-check">${checked ? '✓' : ''}</span>
                      <span>
                        <div class="warmup-title">${escapeHTML(item.title)}</div>
                        <div class="warmup-sub">${escapeHTML(item.detail)}</div>
                      </span>
                    </button>
                  `;
                }).join('')}
              </div>`
            : ''
        }
      </div>
    `;

    // 渲染本堂課 4 大動作訓練卡
    for (const row of session.rows) {
      html += this.renderExerciseCardHTML(row);
    }

    // 若本堂課 4 個動作皆已完成，顯示戰報開啟橫幅
    if (session.isComplete) {
      html += `
        <div class="session-complete-banner">
          <div style="font-size:1.15rem;font-weight:900;color:var(--accent-emerald)">🎉 本次訓練課表已全數完成！</div>
          <div style="font-size:0.82rem;color:var(--text-secondary);margin-top:4px">
            共累積 <strong>${session.totalVolume}</strong> 下總訓練量
          </div>
          <button type="button" class="primary-cta-btn" data-action="open-workout-report">🏆 查看／分享今日訓練戰報卡</button>
        </div>
      `;
    }

    document.getElementById('tab-workout').innerHTML = html;
  }

  renderHeroHTML(session) {
    const total = session.rows.length || 1;
    const pct = Math.round((session.settledCount / total) * 100);
    const circ = 2 * Math.PI * 54;
    const offset = circ * (1 - session.settledCount / total);
    const setsDone = session.rows.reduce(
      (a, r) => a + r.sets.filter((v) => v !== null && v !== '' && Number(v) > 0).length,
      0
    );
    const grand = computeAnalytics(this.store.rows).grandTotalReps;
    return `
      <section class="session-hero">
        <div class="hero-ring-wrap">
          <svg viewBox="0 0 132 132" class="hero-ring-svg" aria-hidden="true">
            <defs>
              <linearGradient id="heroRingGrad" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stop-color="#a3e635" />
                <stop offset="100%" stop-color="#38bdf8" />
              </linearGradient>
            </defs>
            <circle class="hero-ring-track" cx="66" cy="66" r="54" />
            <circle class="hero-ring-progress" cx="66" cy="66" r="54"
              stroke-dasharray="${circ.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}" />
          </svg>
          <div class="hero-ring-center">
            <div class="hero-ring-pct">${pct}<small>%</small></div>
            <div class="hero-ring-cap">TODAY</div>
          </div>
        </div>
        <div>
          <div class="hero-eyebrow">本堂總容量</div>
          <div class="hero-big-num">${session.totalVolume}<span>下</span></div>
          <div class="hero-sub-grid">
            <div class="hero-sub-item">
              <div class="hero-sub-val">${setsDone}</div>
              <div class="hero-sub-label">今日完成組數</div>
            </div>
            <div class="hero-sub-item">
              <div class="hero-sub-val">${grand}</div>
              <div class="hero-sub-label">累積總次數</div>
            </div>
          </div>
        </div>
      </section>
    `;
  }

  renderExerciseCardHTML(row) {
    const rowKey = getRowKey(row);
    const exMeta = EXERCISES_META[row.exercise] || {
      shortName: row.exercise,
      muscle: '',
      color: '#34d399',
      restOptions: [60, 90, 120],
      defaultRest: 90,
      tempoMode: '3-1-1',
      tempoLabel: '3-1-1 節奏器',
      variants: [],
      cues: []
    };

    const meta = this.store.getMeta(rowKey);
    const spec = parseTargetSpec(row.target);
    const prevInfo = getPreviousRecord(this.store.rows, row);
    const advice = computeOverloadAdvice(row, prevInfo, spec);
    const isHistoryLocked = isPastHistoricalRow(row);

    // 決定顯示幾組正式組 (1~5 組)
    const filledSetCount = row.sets.reduce((last, v, idx) => (v !== null && v !== '' && Number(v) > 0 ? idx + 1 : last), 0);
    const visibleSets = Math.max(1, Math.min(5, meta.customSetCount || Math.max(spec.plannedSets, filledSetCount)));

    // 取得每組目前顯示的預填次數與完成狀態（歷史或跳過留白的組別絕不補入目標次數）
    const displayReps = [];
    const completedMask = [];
    for (let i = 0; i < visibleSets; i++) {
      const savedVal = row.sets[i];
      const hasSaved = savedVal !== null && savedVal !== '' && Number(savedVal) > 0;
      const isDone = isHistoryLocked ? hasSaved : Boolean(meta.completedSets[i] && hasSaved);
      completedMask.push(isDone);

      if (hasSaved) {
        displayReps.push(Number(savedVal));
      } else if (isHistoryLocked) {
        displayReps.push(null); // 歷史跳過組別直接顯示留白「—」
      } else if (meta.draftSets && meta.draftSets[i] !== null && meta.draftSets[i] !== undefined) {
        displayReps.push(Number(meta.draftSets[i]));
      } else {
        displayReps.push(advice.suggestedSets[i] ?? spec.minReps);
      }
    }

    const activeCommittedSets = displayReps.map((val, idx) => (completedMask[idx] && val !== null ? val : null));
    const prInfo = detectExercisePR(this.store.rows, row, activeCommittedSets);

    let cardStateClass = '';
    let statusBadgeHTML = `<span class="status-tag pending">未開始</span>`;
    if (row.status === '已完成') {
      cardStateClass = 'is-done';
      statusBadgeHTML = `<span class="status-tag done">✓ 已完成</span>`;
    } else if (row.status === '調整／跳過') {
      cardStateClass = 'is-adjusted';
      statusBadgeHTML = `<span class="status-tag adjusted">◐ 調整／跳過</span>`;
    } else if (completedMask.some(Boolean)) {
      statusBadgeHTML = `<span class="status-tag pending" style="color:var(--accent-cyan)">進行中 (${sumSets(activeCommittedSets)}下)</span>`;
    }
    if (isHistoryLocked) {
      statusBadgeHTML = `<span class="status-tag pending" title="過去歷史紀錄唯讀保護">🔒 歷史</span> ` + statusBadgeHTML;
    }

    const chosenRest = meta.restSec || exMeta.defaultRest;
    const isTempoActiveHere = this.tempoPacer.active && this.activeTempoRowKey === rowKey;

    // 歷史表現區塊
    const prevHTML = prevInfo
      ? `
        <div class="prev-history-box">
          <div class="prev-history-head">
            <span>⏮ 上次 ${escapeHTML(prevInfo.label)}</span>
            <span>${escapeHTML(prevInfo.activeSets.join(' / '))}（共 ${prevInfo.total} 下）</span>
          </div>
          ${prevInfo.note ? `<div class="prev-history-note">💬 ${escapeHTML(prevInfo.note)}</div>` : ''}
        </div>
      `
      : '';

    // 變體與負重膠囊
    const variantsHTML = exMeta.variants.length
      ? `
        <div class="variant-scroll-row">
          ${exMeta.variants
            .map((v) => {
              const active = meta.variant === v ? 'active' : '';
              return `<button type="button" class="variant-chip ${active}" data-action="pick-variant" data-row-key="${escapeHTML(rowKey)}" data-variant="${escapeHTML(v)}">${escapeHTML(v)}</button>`;
            })
            .join('')}
        </div>
      `
      : '';

    // 熱身組列表
    const warmupSetsHTML = (meta.warmupSets || [])
      .map(
        (ws, wIdx) => `
        <div class="set-row warmup-row ${ws.done ? 'completed' : ''}">
          <div class="set-badge warmup">W${wIdx + 1}</div>
          <div class="set-ghost-col">
            <span class="ghost-prev-text">熱身組（不計入正式容量）</span>
          </div>
          <div class="rep-stepper">
            <button type="button" class="step-btn" data-action="warmup-step" data-row-key="${escapeHTML(rowKey)}" data-widx="${wIdx}" data-delta="-1">−</button>
            <span class="rep-val">${ws.reps}</span>
            <button type="button" class="step-btn" data-action="warmup-step" data-row-key="${escapeHTML(rowKey)}" data-widx="${wIdx}" data-delta="1">+</button>
          </div>
          <button type="button" class="set-check-btn" data-action="warmup-toggle" data-row-key="${escapeHTML(rowKey)}" data-widx="${wIdx}">✓</button>
        </div>
      `
      )
      .join('');

    // 正式組列表
    const formalSetsHTML = Array.from({ length: visibleSets }, (_, idx) => {
      const done = completedMask[idx];
      const repVal = displayReps[idx];
      const prevSetVal = prevInfo && prevInfo.sets[idx] !== null && prevInfo.sets[idx] !== '' ? Number(prevInfo.sets[idx]) : null;
      const rirId = meta.setRirs ? meta.setRirs[idx] : null;
      const rirObj = rirId ? RIR_OPTIONS.find((o) => o.id === rirId) : null;
      const badgeLabel = spec.isAmrap ? 'MAX' : `${idx + 1}`;
      const isSkippedBlank = repVal === null;

      return `
        <div class="set-row ${done ? 'completed' : ''}">
          <div class="set-badge">${badgeLabel}</div>
          <div class="set-ghost-col">
            <span class="ghost-prev-text">${
              isSkippedBlank
                ? '本組留白（已跳過）'
                : prevSetVal
                ? `上次 ${prevSetVal} 下`
                : `建議 ${advice.suggestedSets[idx] ?? spec.minReps} 下（未勾選不寫入）`
            }</span>
            ${done && rirObj ? `<span class="set-rir-mini">${escapeHTML(rirObj.short)}</span>` : ''}
          </div>
          <div class="rep-stepper">
            <button type="button" class="step-btn" data-action="rep-step" data-row-key="${escapeHTML(rowKey)}" data-set-idx="${idx}" data-delta="-1" ${isHistoryLocked ? 'disabled' : ''} aria-label="減少次數">−</button>
            <span class="rep-val">${isSkippedBlank ? '—' : repVal}</span>
            <button type="button" class="step-btn" data-action="rep-step" data-row-key="${escapeHTML(rowKey)}" data-set-idx="${idx}" data-delta="1" ${isHistoryLocked ? 'disabled' : ''} aria-label="增加次數">+</button>
          </div>
          <button type="button" class="set-check-btn" data-action="toggle-set" data-row-key="${escapeHTML(rowKey)}" data-set-idx="${idx}" ${isHistoryLocked ? 'disabled' : ''} aria-label="完成第 ${idx + 1} 組">✓</button>
        </div>
      `;
    }).join('');

    // 引體向上第 3-6 週專屬「最後 1 組後補 2 下 4 秒慢放」補強卡
    const eccentricHTML = spec.hasEccentricBonus
      ? `
        <div class="eccentric-bonus-row ${meta.eccentricDone ? 'done' : ''}">
          <span class="ecc-text">⚡ ${escapeHTML(spec.eccentricText)}</span>
          <div class="ecc-actions">
            <button type="button" class="small-action-btn" data-action="start-tempo" data-row-key="${escapeHTML(rowKey)}" data-tempo-mode="eccentric4s">⏱ 4秒讀秒</button>
            <button type="button" class="small-action-btn ${meta.eccentricDone ? 'done' : ''}" data-action="toggle-eccentric" data-row-key="${escapeHTML(rowKey)}">
              ${meta.eccentricDone ? '✓ 已補' : '打卡'}
            </button>
          </div>
        </div>
      `
      : '';

    // 黃金口訣折疊提醒（單行精簡小字，點擊展開）
    const isCueExpanded = Boolean(this.expandedGoldenCues[rowKey]);
    const goldenCueHTML = exMeta.goldenCue
      ? `
        <button type="button" class="golden-cue-box ${isCueExpanded ? 'expanded' : ''}" data-action="toggle-golden-cue" data-row-key="${escapeHTML(rowKey)}">
          <span class="golden-cue-label">💡 口訣</span>
          <span class="golden-cue-text">${escapeHTML(exMeta.goldenCue)}</span>
          <span class="golden-cue-chevron">${isCueExpanded ? '▴' : '▾'}</span>
        </button>
      `
      : '';

    // 引體向上專屬：Dead Hang 自然垂吊 20-30 秒收尾計時卡
    const deadHangHTML = row.exercise === '正手引體向上' ? this.renderDeadHangCardHTML(rowKey, isHistoryLocked) : '';

    return `
      <article class="exercise-card ${cardStateClass}" data-card-row="${escapeHTML(rowKey)}">
        <div class="ex-accent-bar" style="background:${exMeta.color}"></div>

        <div class="ex-top-row">
          <div class="ex-title-group">
            <h2 class="ex-name">${escapeHTML(row.exercise)}</h2>
            <span class="ex-muscle-tag">${escapeHTML(exMeta.muscle)}</span>
            ${prInfo.isAnyPR ? `<span class="pr-live-pill">🏆 新 PR!</span>` : ''}
          </div>
          <div class="ex-top-right">
            <button type="button" class="cue-info-btn" data-action="show-cues" data-exercise="${escapeHTML(row.exercise)}">ⓘ 要領</button>
            ${statusBadgeHTML}
          </div>
        </div>

        ${goldenCueHTML}
        <div class="ex-target-line">📋 ${escapeHTML(row.target)}</div>
        <div class="overload-hint-box">${escapeHTML(advice.headline)}</div>
        ${prevHTML}
        ${variantsHTML}

        <div class="ex-Action-toolbar">
          <div class="rest-preset-group">
            <span class="rest-preset-label">休息</span>
            ${exMeta.restOptions
              .map(
                (sec) => `
                <button type="button" class="rest-opt-btn ${chosenRest === sec ? 'active' : ''}"
                  data-action="set-rest-sec" data-row-key="${escapeHTML(rowKey)}" data-sec="${sec}">${sec}s</button>
              `
              )
              .join('')}
          </div>

          <button type="button" class="tempo-launch-btn ${isTempoActiveHere ? 'active' : ''}"
            data-action="start-tempo" data-row-key="${escapeHTML(rowKey)}" data-tempo-mode="${exMeta.tempoMode}">
            ${isTempoActiveHere ? '⏹ 停止節拍' : `🎵 ${escapeHTML(exMeta.tempoLabel)}`}
          </button>
        </div>

        <div class="sets-container">
          ${warmupSetsHTML}
          ${formalSetsHTML}
        </div>

        ${eccentricHTML}
        ${deadHangHTML}

        <div class="ex-card-footer">
          <div class="aux-set-btns">
            <button type="button" class="ghost-mini-btn" data-action="add-warmup" data-row-key="${escapeHTML(rowKey)}">+ 熱身組 W</button>
            ${
              visibleSets < 5
                ? `<button type="button" class="ghost-mini-btn" data-action="adjust-set-count" data-row-key="${escapeHTML(rowKey)}" data-count="${visibleSets + 1}">+ 加組</button>`
                : ''
            }
            ${
              visibleSets > 1
                ? `<button type="button" class="ghost-mini-btn" data-action="adjust-set-count" data-row-key="${escapeHTML(rowKey)}" data-count="${visibleSets - 1}">− 減組</button>`
                : ''
            }
          </div>
          <button type="button" class="finish-note-btn" data-action="open-finish-drawer" data-row-key="${escapeHTML(rowKey)}">
            ✍️ 身體感覺＆收尾
          </button>
        </div>

        ${row.note ? `<div class="saved-note-preview">📝 ${escapeHTML(row.note)}</div>` : ''}
      </article>
    `;
  }

  /* ==========================================================================
     事件委派處理（單手極速反應）
     ========================================================================== */
  handleMainClick(e) {
    const pluginBtn = e.target.closest('[data-plugin-id][data-plugin-action]');
    if (pluginBtn) {
      this.plugins.handleAction(pluginBtn.dataset.pluginId, pluginBtn.dataset.pluginAction, pluginBtn.dataset, pluginBtn);
      return;
    }

    const btn = e.target.closest('[data-action],[data-jump-session],[data-chart-idx],[data-filter-chart]');
    if (!btn) return;

    if (btn.dataset.jumpSession !== undefined) {
      this.resetTransientUIState();
      this.currentSessionIdx = Number(btn.dataset.jumpSession);
      this.switchTab('workout');
      return;
    }

    if (btn.dataset.filterChart !== undefined) {
      this.chartFilter = btn.dataset.filterChart;
      this.selectedChartPoint = null;
      this.renderAnalyticsTab();
      return;
    }

    const chartNode = e.target.closest('[data-chart-idx]');
    if (chartNode) {
      this.selectedChartPoint = Number(chartNode.dataset.chartIdx);
      this.renderAnalyticsTab();
      return;
    }

    const action = btn.dataset.action;
    const rowKey = btn.dataset.rowKey;

    if (rowKey && ['pick-variant', 'rep-step', 'toggle-set', 'add-warmup', 'adjust-set-count', 'toggle-eccentric', 'open-finish-drawer'].includes(action)) {
      const targetRow = this.findRow(rowKey);
      if (targetRow && isPastHistoricalRow(targetRow)) {
        this.showToast('🔒 過去日期的歷史紀錄受保護，不會覆蓋試算表');
        return;
      }
    }

    switch (action) {
      case 'undecided-start':
        this.setGateDecision('train');
        this.jumpToNextPendingSession(false);
        this.renderWorkoutTab();
        this.showToast('💪 開始訓練！');
        break;
      case 'undecided-postpone':
        if (!this.isPostponing) {
          this.openPostponeConfirm();
        }
        break;
      case 'go-sync':
        this.switchTab('program');
        break;
      case 'toggle-golden-cue':
        this.expandedGoldenCues[rowKey] = !this.expandedGoldenCues[rowKey];
        this.renderWorkoutTab();
        break;
      case 'deadhang-preset': {
        const sec = Number(btn.dataset.sec) || 25;
        this.store.saveMeta(rowKey, { deadHangPreset: sec });
        break;
      }
      case 'deadhang-start': {
        const meta = this.store.getMeta(rowKey);
        const sec = Number(meta.deadHangPreset) || 25;
        this.deadHangTimer.start(sec, rowKey);
        this.showToast(`🧘 開始自然垂吊 ${sec} 秒`);
        break;
      }
      case 'deadhang-stop':
        this.deadHangTimer.stop(true);
        break;
      case 'toggle-warmup':
        this.warmupExpanded = !this.warmupExpanded;
        this.renderWorkoutTab();
        break;
      case 'check-warmup': {
        const session = this.getSessions()[this.currentSessionIdx];
        if (session) this.store.toggleWarmupItem(session.key, btn.dataset.warmupId);
        break;
      }
      case 'pick-variant': {
        const meta = this.store.getMeta(rowKey);
        const nextVariant = meta.variant === btn.dataset.variant ? '' : btn.dataset.variant;
        this.store.saveMeta(rowKey, { variant: nextVariant });
        this.syncAutoNoteIfNotManual(rowKey);
        break;
      }
      case 'set-rest-sec': {
        this.store.saveMeta(rowKey, { restSec: Number(btn.dataset.sec) });
        break;
      }
      case 'start-tempo': {
        const mode = btn.dataset.tempoMode || '3-1-1';
        if (this.tempoPacer.active && this.activeTempoRowKey === rowKey && this.tempoPacer.mode === mode) {
          this.tempoPacer.stop();
          this.activeTempoRowKey = null;
        } else {
          this.activeTempoRowKey = rowKey;
          this.tempoPacer.start(mode);
        }
        this.renderWorkoutTab();
        break;
      }
      case 'rep-step': {
        this.adjustSetReps(rowKey, Number(btn.dataset.setIdx), Number(btn.dataset.delta));
        break;
      }
      case 'toggle-set': {
        this.toggleSetComplete(rowKey, Number(btn.dataset.setIdx));
        break;
      }
      case 'add-warmup': {
        const meta = this.store.getMeta(rowKey);
        const nextWarmups = [...(meta.warmupSets || []), { reps: 5, done: false }];
        this.store.saveMeta(rowKey, { warmupSets: nextWarmups });
        break;
      }
      case 'warmup-step': {
        const meta = this.store.getMeta(rowKey);
        const wIdx = Number(btn.dataset.widx);
        const list = [...(meta.warmupSets || [])];
        if (list[wIdx]) {
          list[wIdx] = { ...list[wIdx], reps: Math.max(1, list[wIdx].reps + Number(btn.dataset.delta)) };
          this.store.saveMeta(rowKey, { warmupSets: list });
        }
        break;
      }
      case 'warmup-toggle': {
        const meta = this.store.getMeta(rowKey);
        const wIdx = Number(btn.dataset.widx);
        const list = [...(meta.warmupSets || [])];
        if (list[wIdx]) {
          const nextDone = !list[wIdx].done;
          list[wIdx] = { ...list[wIdx], done: nextDone };
          this.store.saveMeta(rowKey, { warmupSets: list });
          if (nextDone) {
            soundFX.playSetComplete();
            this.restTimer.start(45, { label: '熱身組短休 (45s)', rowKey, setIndex: null, minimized: true });
          }
        }
        break;
      }
      case 'adjust-set-count': {
        const newCount = Math.max(1, Math.min(5, Number(btn.dataset.count)));
        const row = this.findRow(rowKey);
        const meta = this.store.getMeta(rowKey);
        const completedSets = [...meta.completedSets];
        const nextSets = [...row.sets];
        for (let i = newCount; i < 5; i++) {
          completedSets[i] = false;
          nextSets[i] = null;
        }
        this.store.saveMeta(rowKey, { customSetCount: newCount, completedSets });
        this.store.updateRow(rowKey, { sets: nextSets });
        break;
      }
      case 'toggle-eccentric': {
        const meta = this.store.getMeta(rowKey);
        const next = !meta.eccentricDone;
        this.store.saveMeta(rowKey, { eccentricDone: next });
        if (next) soundFX.playSetComplete();
        this.syncAutoNoteIfNotManual(rowKey);
        break;
      }
      case 'open-finish-drawer': {
        this.openFinishDrawer(rowKey);
        break;
      }
      case 'show-cues': {
        this.openCuesModal(btn.dataset.exercise);
        break;
      }
      case 'open-workout-report': {
        const session = this.getSessions()[this.currentSessionIdx];
        if (session) this.openWorkoutSummaryModal(session);
        break;
      }
    }
  }

  findRow(rowKey) {
    return this.store.rows.find((r) => getRowKey(r) === rowKey);
  }

  getEffectiveRepForSet(row, setIdx) {
    const meta = this.store.getMeta(row);
    const saved = row.sets[setIdx];
    if (saved !== null && saved !== '' && Number(saved) > 0) return Number(saved);
    if (meta.draftSets && meta.draftSets[setIdx] !== null && meta.draftSets[setIdx] !== undefined) {
      return Number(meta.draftSets[setIdx]);
    }
    const spec = parseTargetSpec(row.target);
    const prev = getPreviousRecord(this.store.rows, row);
    const advice = computeOverloadAdvice(row, prev, spec);
    return advice.suggestedSets[setIdx] ?? spec.minReps;
  }

  adjustSetReps(rowKey, setIdx, delta) {
    const row = this.findRow(rowKey);
    if (!row || isPastHistoricalRow(row)) return;
    const meta = this.store.getMeta(rowKey);
    const currentVal = this.getEffectiveRepForSet(row, setIdx);
    const nextVal = Math.max(1, currentVal + delta);

    const draftSets = [...(meta.draftSets || [null, null, null, null, null])];
    draftSets[setIdx] = nextVal;
    this.store.saveMeta(rowKey, { draftSets });

    // 僅當該組已經打勾完成時，才更新該組數值（其餘未勾選組別一律保持 null 留白）
    if (meta.completedSets[setIdx]) {
      const nextSets = [0, 1, 2, 3, 4].map((i) => {
        if (!meta.completedSets[i]) return null;
        return i === setIdx ? nextVal : row.sets[i];
      });
      this.store.updateRow(rowKey, { sets: nextSets });
      this.checkAndCelebratePR(rowKey, nextSets);
    }
  }

  toggleSetComplete(rowKey, setIdx) {
    const row = this.findRow(rowKey);
    if (!row || isPastHistoricalRow(row)) return;
    const meta = this.store.getMeta(rowKey);
    const spec = parseTargetSpec(row.target);
    const exMeta = EXERCISES_META[row.exercise];

    const filledSetCount = row.sets.reduce((last, v, idx) => (v !== null && v !== '' && Number(v) > 0 ? idx + 1 : last), 0);
    const visibleSets = Math.max(1, Math.min(5, meta.customSetCount || Math.max(spec.plannedSets, filledSetCount)));

    const wasDone = Boolean(meta.completedSets[setIdx] && row.sets[setIdx] !== null && Number(row.sets[setIdx]) > 0);
    const completedSets = [...meta.completedSets];
    const draftSets = [...(meta.draftSets || [null, null, null, null, null])];
    const setRirs = [...(meta.setRirs || [null, null, null, null, null])];

    if (wasDone) {
      // 取消完成本組：該組儲存格嚴格清空為 null，若全數取消則重置本動作所有暫存標籤與狀態！
      draftSets[setIdx] = this.getEffectiveRepForSet(row, setIdx);
      completedSets[setIdx] = false;
      setRirs[setIdx] = null;
      const anyStillDone = completedSets.slice(0, visibleSets).some(Boolean);

      if (!anyStillDone) {
        this.store.resetMeta(rowKey);
        this.store.saveMeta(rowKey, { draftSets });
        this.store.updateRow(rowKey, {
          sets: [null, null, null, null, null],
          status: '未開始',
          note: ''
        });
      } else {
        this.store.saveMeta(rowKey, { completedSets, draftSets, setRirs });
        const nextSets = [0, 1, 2, 3, 4].map((i) => (i < visibleSets && completedSets[i] ? row.sets[i] : null));
        const prInfo = detectExercisePR(this.store.rows, row, nextSets);
        const nextNote = meta.noteEditedManually ? row.note : this.store.composeSmartNote({ ...row, sets: nextSets }, prInfo);
        this.store.updateRow(rowKey, {
          sets: nextSets,
          note: nextNote
        });
      }
      return;
    }

    // 若本動作是從 0 組全新開始第 1 次打卡，確保先清空殘留的舊體感標籤！
    if (this.getGateDecision() === 'undecided') {
      this.setGateDecision('train');
    }
    const hadAnyPriorCompletedSet = completedSets.some(Boolean) || row.sets.some((v) => v !== null && Number(v) > 0);
    let cleanFeelings = sanitizeFeelings(meta.feelings || []);
    let noteEditedManually = meta.noteEditedManually;
    if (!hadAnyPriorCompletedSet && row.status === '未開始') {
      cleanFeelings = [];
      noteEditedManually = false;
    }

    const session = this.getSessions()[this.currentSessionIdx];
    if (session) {
      this.workoutTimer.ensureStartedForSession(session.key);
    }

    const repVal = this.getEffectiveRepForSet(row, setIdx);
    draftSets[setIdx] = repVal;
    completedSets[setIdx] = true;

    // 嚴格組裝 sets：只寫入已實際勾選的組別，未填或跳過的組別一律留白 (null)！
    const nextSets = [0, 1, 2, 3, 4].map((i) => {
      if (i >= visibleSets || !completedSets[i]) return null;
      if (i === setIdx) return repVal;
      const existing = row.sets[i];
      return existing !== null && existing !== '' && Number(existing) > 0 ? Number(existing) : null;
    });

    const allSetsDone = Array.from({ length: visibleSets }, (_, i) => completedSets[i]).every(Boolean);

    // 不因總次數 > 0 強制改為「已完成」；維持原狀態直到使用者在「身體感覺＆收尾」抽屜明確儲存狀態！
    this.store.saveMeta(rowKey, { completedSets, draftSets, feelings: cleanFeelings, noteEditedManually });
    const prInfo = detectExercisePR(this.store.rows, row, nextSets);
    const nextNote = noteEditedManually ? row.note : this.store.composeSmartNote({ ...row, sets: nextSets }, prInfo);

    this.store.updateRow(rowKey, {
      sets: nextSets,
      status: row.status,
      note: nextNote
    });

    const gotPR = this.checkAndCelebratePR(rowKey, nextSets);
    if (!gotPR) {
      soundFX.playSetComplete();
    }
    this.plugins.emit('onSetComplete', { rowKey, setIdx, reps: repVal, allSetsDone });

    const restSec = meta.restSec || exMeta?.defaultRest || 90;

    if (allSetsDone) {
      // 最後一組完成：背景啟動懸浮休息倒數（銜接下個動作），同時彈出本動作身體感受收尾面板！
      this.restTimer.start(restSec, {
        label: `${exMeta?.shortName || row.exercise} 完成・換項休息`,
        rowKey,
        setIndex: setIdx,
        minimized: true
      });
      this.openFinishDrawer(rowKey, setIdx);
    } else {
      // 組間休息：展開休息倒數抽屜＋單組力竭感 (RIR) 快選
      this.restTimer.start(restSec, {
        label: `${exMeta?.shortName || row.exercise}・第 ${setIdx + 1} 組後休息`,
        rowKey,
        setIndex: setIdx,
        minimized: false
      });
      this.renderRestRirChips(rowKey, setIdx);
    }
  }

  checkAndCelebratePR(rowKey, candidateSets) {
    const row = this.findRow(rowKey);
    if (!row) return false;
    const pr = detectExercisePR(this.store.rows, row, candidateSets);
    if (!pr.isAnyPR) return false;

    const sig = `${pr.currentVol}-${pr.currentBestSet}`;
    if (this.celebratedPRMap[rowKey] === sig) return false;
    this.celebratedPRMap[rowKey] = sig;

    soundFX.playPRCelebration();
    const msg =
      pr.isVolumePR && pr.isSetPR
        ? `🏆 雙破紀錄！${row.exercise} 總量 ${pr.currentVol} 下 & 單組 ${pr.currentBestSet} 下！`
        : pr.isVolumePR
        ? `🏆 容量破紀錄！${row.exercise} 單次達 ${pr.currentVol} 下（原紀錄 ${pr.histBestVol} 下）！`
        : `🏆 單組破紀錄！${row.exercise} 單組達 ${pr.currentBestSet} 下！`;
    this.showToast(msg, 'pr');
    return true;
  }

  selectSetRir(rowKey, setIndex, rirId) {
    const meta = this.store.getMeta(rowKey);
    const setRirs = [...(meta.setRirs || [null, null, null, null, null])];
    setRirs[setIndex] = setRirs[setIndex] === rirId ? null : rirId;
    this.store.saveMeta(rowKey, { setRirs });
    this.syncAutoNoteIfNotManual(rowKey);
  }

  syncAutoNoteIfNotManual(rowKey) {
    const row = this.findRow(rowKey);
    if (!row) return;
    const meta = this.store.getMeta(rowKey);
    if (meta.noteEditedManually) return;
    const prInfo = detectExercisePR(this.store.rows, row, row.sets);
    const composed = this.store.composeSmartNote(row, prInfo);
    this.store.updateRow(rowKey, { note: composed });
  }

  /* ==========================================================================
     組間休息 UI 與 3-1-1 節奏器 UI 更新
     ========================================================================== */
  renderRestTimerState(snap) {
    const modal = document.getElementById('restModalBackdrop');
    const mini = document.getElementById('miniRestBar');

    if (!snap) {
      modal.classList.add('hidden');
      mini.classList.add('hidden');
      return;
    }

    if (snap.minimized) {
      modal.classList.add('hidden');
      mini.classList.remove('hidden');
      document.getElementById('miniRestTime').textContent = snap.formatted;
      document.getElementById('miniRestLabel').textContent = snap.label;
    } else {
      mini.classList.add('hidden');
      modal.classList.remove('hidden');
      document.getElementById('restSheetTitle').textContent = snap.label;
      document.getElementById('restClockDigits').textContent = snap.formatted;
      document.getElementById('restProgressFill').style.width = `${(snap.progress * 100).toFixed(1)}%`;
      const ring = document.getElementById('restRingProgress');
      if (ring) ring.style.strokeDashoffset = String(653.45 * (1 - snap.progress));

      const rirBox = document.getElementById('restRirBox');
      if (snap.rowKey && snap.setIndex !== null && snap.setIndex !== undefined) {
        rirBox.classList.remove('hidden');
        this.renderRestRirChips(snap.rowKey, snap.setIndex);
      } else {
        rirBox.classList.add('hidden');
      }
    }
  }

  renderRestRirChips(rowKey, setIndex) {
    const meta = this.store.getMeta(rowKey);
    const currentRir = meta.setRirs ? meta.setRirs[setIndex] : null;
    document.getElementById('restRirPrompt').textContent = `剛剛第 ${setIndex + 1} 組做完的力竭感覺？（點選自動記入備註）`;
    document.getElementById('restRirChips').innerHTML = RIR_OPTIONS.map((opt) => {
      const sel = currentRir === opt.id ? 'selected' : '';
      return `<button type="button" class="rir-chip ${sel}" data-rir-id="${opt.id}">${escapeHTML(opt.short)}</button>`;
    }).join('');
  }

  onRestTimerFinished() {
    const flash = document.getElementById('restFlashOverlay');
    flash.classList.remove('hidden');
    setTimeout(() => flash.classList.add('hidden'), 2100);
    this.showToast('⏰ 休息時間到！準備開始下一組 💪');
  }

  renderTempoPacerState(snap) {
    const panel = document.getElementById('tempoFloatingPanel');
    if (!snap || !snap.active) {
      panel.classList.add('hidden');
      return;
    }
    panel.classList.remove('hidden');
    document.getElementById('tempoPhaseLabel').textContent = snap.phase;
    document.getElementById('tempoSubLabel').textContent = snap.sub;
    document.getElementById('tempoBigCount').textContent = snap.count;
    document.getElementById('tempoBigCount').style.color = snap.color;
    document.getElementById('tempoRepCounter').textContent = `已跟拍 ${snap.repCount} 下`;
    const fill = document.getElementById('tempoVisualFill');
    fill.style.height = `${snap.pct}%`;
    fill.style.backgroundColor = snap.color;
  }

  /* ==========================================================================
     動作收尾抽屜（身體感覺互斥標籤 ＋ 使用者明確完成狀態 ＋ 備註）
     ========================================================================== */
  openFinishDrawer(rowKey, lastSetIndex = null) {
    const row = this.findRow(rowKey);
    if (!row || isPastHistoricalRow(row)) return;

    this.activeFinishRowKey = rowKey;
    const spec = parseTargetSpec(row.target);
    const meta = this.store.getMeta(rowKey);

    // 每次打開時強制清理一次互斥體感標籤，杜絕舊暫存矛盾
    const cleanedInitialFeelings = sanitizeFeelings(meta.feelings || []);
    if (cleanedInitialFeelings.length !== (meta.feelings || []).length) {
      this.store.saveMeta(rowKey, { feelings: cleanedInitialFeelings });
    }

    const visibleSets = Math.max(1, Math.min(5, meta.customSetCount || spec.plannedSets));
    const activeSetIndices = [0, 1, 2, 3, 4].filter(
      (i) => meta.completedSets[i] && row.sets[i] !== null && row.sets[i] !== '' && Number(row.sets[i]) > 0
    );
    const targetLastIdx =
      lastSetIndex !== null && meta.completedSets[lastSetIndex]
        ? lastSetIndex
        : activeSetIndices.length
        ? activeSetIndices[activeSetIndices.length - 1]
        : null;

    // 決定初始狀態選項：若已有明確狀態則沿用；若尚未設定，缺組／跳過組預設選「調整／跳過」，絕不因總次數 > 0 強迫變「已完成」！
    let draftStatus = row.status;
    if (draftStatus === '未開始') {
      if (activeSetIndices.length >= visibleSets) {
        draftStatus = '已完成';
      } else if (activeSetIndices.length > 0) {
        draftStatus = '調整／跳過';
      } else {
        draftStatus = '調整／跳過';
      }
    }

    const prInfo = detectExercisePR(this.store.rows, row, row.sets);
    let currentNote = meta.noteEditedManually && row.note ? row.note : this.store.composeSmartNote(row, prInfo);

    const backdrop = document.getElementById('finishDrawerBackdrop');
    const container = document.getElementById('finishDrawerContent');

    // 依群組整理體感標籤，視覺清楚標示單選互斥
    const feelingGroups = [
      { key: 'energy', title: '發力與體能（單選互斥）', items: FEELING_CHIPS.filter((c) => c.group === 'energy') },
      { key: 'soreness', title: '肌肉酸痛感（單選互斥）', items: FEELING_CHIPS.filter((c) => c.group === 'soreness') },
      { key: 'comfort', title: '呼吸與腸胃（單選互斥）', items: FEELING_CHIPS.filter((c) => c.group === 'comfort') },
      { key: 'exec', title: '節奏與慢放執行（可複選）', items: FEELING_CHIPS.filter((c) => !c.group) }
    ];

    const renderDrawer = () => {
      const latestRow = this.findRow(rowKey);
      const latestMeta = this.store.getMeta(rowKey);
      const selectedFeelings = sanitizeFeelings(latestMeta.feelings || []);
      const lastRir = targetLastIdx !== null && latestMeta.setRirs ? latestMeta.setRirs[targetLastIdx] : null;
      const skippedSetsCount = Math.max(0, visibleSets - activeSetIndices.length);

      container.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
          <div>
            <div style="font-size:1.08rem;font-weight:800">${escapeHTML(latestRow.exercise)}・收尾紀錄</div>
            <div style="font-size:0.76rem;color:var(--text-muted)">
              已勾選 ${activeSetIndices.length}/${visibleSets} 組（共 ${sumSets(latestRow.sets)} 下）${
                skippedSetsCount > 0 ? `・<span style="color:var(--accent-amber)">${skippedSetsCount} 組留白跳過</span>` : ''
              }
            </div>
          </div>
          <button type="button" class="ghost-pill-btn" id="btnCloseFinish">關閉</button>
        </div>

        ${
          latestRow.exercise === '正手引體向上'
            ? this.renderDeadHangCardHTML(rowKey, false, true)
            : ''
        }

        ${
          targetLastIdx !== null
            ? `
              <div style="margin-bottom:14px">
                <div class="form-label">第 ${targetLastIdx + 1} 組力竭程度</div>
                <div class="rir-chip-row" id="finishLastSetRir">
                  ${RIR_OPTIONS.map(
                    (opt) => `
                    <button type="button" class="rir-chip ${lastRir === opt.id ? 'selected' : ''}" data-finish-rir="${opt.id}">
                      ${escapeHTML(opt.short)}
                    </button>
                  `
                  ).join('')}
                </div>
              </div>
            `
            : ''
        }

        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
          <div class="form-label" style="margin:0">身體感覺標籤（互斥項目自動單選切換）</div>
          <button type="button" id="btnClearFeelings" style="font-size:0.73rem;color:var(--text-muted);font-weight:700">✕ 清空標籤</button>
        </div>

        <div id="finishFeelingGrid" style="display:flex;flex-direction:column;gap:10px;margin-bottom:16px">
          ${feelingGroups
            .map(
              (grp) => `
            <div>
              <div style="font-size:0.7rem;color:var(--text-dim);font-weight:700;margin-bottom:5px">${escapeHTML(grp.title)}</div>
              <div style="display:flex;flex-wrap:wrap;gap:8px">
                ${grp.items
                  .map((chip) => {
                    const sel = selectedFeelings.includes(chip.id) ? 'selected' : '';
                    const cat = chip.category === 'caution' ? 'caution' : '';
                    return `<button type="button" class="feeling-chip ${sel} ${cat}" data-feeling-id="${chip.id}">${escapeHTML(chip.label)}</button>`;
                  })
                  .join('')}
              </div>
            </div>
          `
            )
            .join('')}
        </div>

        <div class="form-label">完成狀態（依你實際勾選寫入試算表）</div>
        <div class="status-switch-row" style="grid-template-columns:1fr 1fr 0.75fr">
          <button type="button" class="status-choice-btn ${draftStatus === '已完成' ? 'active-done' : ''}" data-status-pick="已完成">
            ✓ 已完成
          </button>
          <button type="button" class="status-choice-btn ${draftStatus === '調整／跳過' ? 'active-adj' : ''}" data-status-pick="調整／跳過">
            ◐ 調整／跳過
          </button>
          <button type="button" class="status-choice-btn ${draftStatus === '未開始' ? 'active-adj' : ''}" data-status-pick="未開始">
            未開始
          </button>
        </div>

        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:5px">
          <label class="form-label" style="margin:0" for="finishNoteInput">訓練備註（同步至試算表 M 欄）</label>
          <button type="button" id="btnRebuildNote" style="font-size:0.74rem;color:var(--accent-cyan);font-weight:700">↻ 重新套用標籤</button>
        </div>
        <textarea id="finishNoteInput" class="note-textarea" placeholder="補充今日節奏、負重或身體感受…">${escapeHTML(currentNote)}</textarea>

        <button type="button" id="btnSaveFinish" class="primary-cta-btn">儲存動作紀錄 ✓</button>
      `;

      container.querySelector('#btnCloseFinish').addEventListener('click', () => this.closeFinishDrawer());

      // 收尾抽屜內的 Dead Hang 自然垂吊控制事件
      container.querySelectorAll('[data-drawer-dh-preset]').forEach((b) => {
        b.addEventListener('click', () => {
          const sec = Number(b.dataset.drawerDhPreset) || 25;
          this.store.saveMeta(rowKey, { deadHangPreset: sec });
          renderDrawer();
        });
      });
      const dhStartBtn = container.querySelector('#btnDrawerDhStart');
      if (dhStartBtn) {
        dhStartBtn.addEventListener('click', () => {
          const sec = Number(this.store.getMeta(rowKey).deadHangPreset) || 25;
          this.deadHangTimer.start(sec, rowKey);
          this.showToast(`🧘 開始自然垂吊 ${sec} 秒`);
          renderDrawer();
        });
      }
      const dhStopBtn = container.querySelector('#btnDrawerDhStop');
      if (dhStopBtn) {
        dhStopBtn.addEventListener('click', () => {
          this.deadHangTimer.stop(true);
          renderDrawer();
        });
      }

      const rirRow = container.querySelector('#finishLastSetRir');
      if (rirRow && targetLastIdx !== null) {
        rirRow.addEventListener('click', (ev) => {
          const b = ev.target.closest('[data-finish-rir]');
          if (!b) return;
          this.selectSetRir(rowKey, targetLastIdx, b.dataset.finishRir);
          currentNote = this.store.composeSmartNote(this.findRow(rowKey), prInfo);
          renderDrawer();
        });
      }

      container.querySelector('#btnClearFeelings').addEventListener('click', () => {
        this.store.saveMeta(rowKey, { feelings: [], noteEditedManually: false });
        currentNote = this.store.composeSmartNote(this.findRow(rowKey), prInfo);
        renderDrawer();
      });

      container.querySelector('#finishFeelingGrid').addEventListener('click', (ev) => {
        const b = ev.target.closest('[data-feeling-id]');
        if (!b) return;
        const id = b.dataset.feelingId;
        const clickedChip = FEELING_CHIPS.find((c) => c.id === id);
        if (!clickedChip) return;

        let list = sanitizeFeelings(this.store.getMeta(rowKey).feelings || []);
        if (list.includes(id)) {
          // 再次點擊同一標籤：取消選取
          list = list.filter((x) => x !== id);
        } else {
          // 若屬於互斥單選群組（例如 energy: 發力感很好 vs 力不從心），先移除同群組其他標籤！
          if (clickedChip.group) {
            list = list.filter((existingId) => {
              const exChip = FEELING_CHIPS.find((c) => c.id === existingId);
              return !exChip || exChip.group !== clickedChip.group;
            });
          }
          list.push(id);
        }

        this.store.saveMeta(rowKey, { feelings: sanitizeFeelings(list), noteEditedManually: false });
        currentNote = this.store.composeSmartNote(this.findRow(rowKey), prInfo);
        renderDrawer();
      });

      container.querySelectorAll('[data-status-pick]').forEach((b) => {
        b.addEventListener('click', () => {
          draftStatus = b.dataset.statusPick;
          currentNote = container.querySelector('#finishNoteInput').value;
          renderDrawer();
        });
      });

      container.querySelector('#btnRebuildNote').addEventListener('click', () => {
        this.store.saveMeta(rowKey, { noteEditedManually: false });
        currentNote = this.store.composeSmartNote(this.findRow(rowKey), prInfo);
        container.querySelector('#finishNoteInput').value = currentNote;
      });

      container.querySelector('#finishNoteInput').addEventListener('input', (ev) => {
        currentNote = ev.target.value;
        this.store.saveMeta(rowKey, { noteEditedManually: true });
      });

      container.querySelector('#btnSaveFinish').addEventListener('click', () => {
        const finalNote = container.querySelector('#finishNoteInput').value.trim();
        const latestM = this.store.getMeta(rowKey);
        const latestR = this.findRow(rowKey);
        // 再次確保未勾選／跳過的組別為 null（試算表留白）
        const cleanSets = [0, 1, 2, 3, 4].map((i) =>
          latestM.completedSets[i] && latestR.sets[i] !== null && Number(latestR.sets[i]) > 0
            ? Number(latestR.sets[i])
            : null
        );

        this.store.updateRow(rowKey, {
          sets: cleanSets,
          status: draftStatus,
          note: finalNote,
          markCompletedAt: draftStatus === '已完成' || draftStatus === '調整／跳過'
        });
        this.closeFinishDrawer();
        this.showToast(`已儲存「${latestR.exercise}」（${draftStatus}）！`);

        // 檢查整堂課 4 個動作是否已全部完成
        const updatedSession = this.getSessions()[this.currentSessionIdx];
        if (updatedSession && updatedSession.isComplete) {
          this.store.recordLastWorkoutCompletedAt();
          this.workoutTimer.finishSession(updatedSession.key);
          this.restTimer.skip();
          soundFX.playPRCelebration();
          this.plugins.emit('onWorkoutComplete', { session: updatedSession });
          setTimeout(() => this.openWorkoutSummaryModal(updatedSession), 320);
        }
      });
    };

    renderDrawer();
    backdrop.classList.remove('hidden');
  }

  closeFinishDrawer() {
    this.activeFinishRowKey = null;
    document.getElementById('finishDrawerBackdrop').classList.add('hidden');
  }

  /* ==========================================================================
     動作要領小抄 & 課後完訓戰報彈窗
     ========================================================================== */
  openCuesModal(exerciseName) {
    const meta = EXERCISES_META[exerciseName];
    if (!meta) return;
    const modal = document.getElementById('modalBackdrop');
    const content = document.getElementById('modalContent');

    content.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
        <div>
          <div style="font-size:1.1rem;font-weight:800">${escapeHTML(exerciseName)}・發力要領</div>
          <div style="font-size:0.78rem;color:var(--text-muted)">目標肌群：${escapeHTML(meta.muscle)}</div>
        </div>
        <button type="button" class="ghost-pill-btn" id="btnCloseModal">關閉</button>
      </div>
      <div style="display:flex;flex-direction:column;gap:10px;margin-bottom:14px">
        ${meta.cues
          .map(
            (c, i) => `
          <div style="padding:11px 13px;border-radius:12px;background:var(--bg-card);border:1px solid var(--border-subtle);font-size:0.86rem">
            <strong style="color:var(--accent-cyan)">要領 ${i + 1}：</strong>${escapeHTML(c)}
          </div>
        `
          )
          .join('')}
      </div>
    `;
    content.querySelector('#btnCloseModal').addEventListener('click', () => this.closeModal());
    modal.classList.remove('hidden');
  }

  openWorkoutSummaryModal(session) {
    const analytics = computeAnalytics(this.store.rows);
    const prevSession = session.index > 0 ? analytics.sessions[session.index - 1] : null;
    const prevVol = prevSession && prevSession.totalVolume > 0 ? prevSession.totalVolume : 0;
    const volDelta = prevVol > 0 ? session.totalVolume - prevVol : 0;
    const volumeDeltaText =
      prevVol > 0 ? (volDelta >= 0 ? `較上堂 +${volDelta} 下` : `較上堂 ${volDelta} 下`) : '首堂基準建立';

    const timerSnap = this.workoutTimer.getSnapshot(session.key);
    const durationFormatted = timerSnap && timerSnap.elapsedSec > 0 ? formatMMSS(timerSnap.elapsedSec) : '完訓打卡';

    let totalSetsDone = 0;
    let prCount = 0;
    const items = session.rows.map((r) => {
      const activeSets = r.sets.filter((v) => v !== null && v !== '' && Number(v) > 0).map(Number);
      totalSetsDone += activeSets.length;
      const pr = detectExercisePR(this.store.rows, r, r.sets);
      if (pr.isAnyPR) prCount++;
      return {
        exercise: r.exercise,
        activeSets,
        total: sumSets(r.sets) || r.total || 0,
        status: r.status,
        note: r.note,
        isPR: pr.isAnyPR
      };
    });

    const report = {
      week: session.week,
      session: session.session,
      date: session.date,
      totalVolume: session.totalVolume,
      volumeDeltaText,
      durationFormatted,
      totalSetsDone,
      streakSessions: analytics.streakSessions,
      prCount,
      items
    };

    const modal = document.getElementById('modalBackdrop');
    const content = document.getElementById('modalContent');

    content.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
        <div>
          <span style="font-size:0.74rem;font-weight:800;color:var(--accent-emerald);background:var(--accent-emerald-bg);padding:3px 9px;border-radius:99px">
            WORKOUT COMPLETE ✓
          </span>
          <div style="font-size:1.25rem;font-weight:900;margin-top:6px">${escapeHTML(report.week)}・${escapeHTML(report.session)} 完訓戰報</div>
          <div style="font-size:0.78rem;color:var(--text-muted)">${escapeHTML(formatShortDate(report.date))}</div>
        </div>
        <button type="button" class="ghost-pill-btn" id="btnCloseReport">關閉</button>
      </div>

      <div class="kpi-mini-grid" style="grid-template-columns:repeat(3,1fr);margin:12px 0">
        <div class="kpi-box">
          <div class="kpi-label">總訓練容量</div>
          <div class="kpi-val" style="color:var(--accent-emerald)">${report.totalVolume} 下</div>
          <div style="font-size:0.7rem;color:var(--text-muted)">${escapeHTML(report.volumeDeltaText)}</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-label">訓練耗時</div>
          <div class="kpi-val" style="color:var(--accent-cyan)">${escapeHTML(report.durationFormatted)}</div>
          <div style="font-size:0.7rem;color:var(--text-muted)">${report.totalSetsDone} 組正式組</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-label">連續出勤</div>
          <div class="kpi-val" style="color:var(--accent-amber)">🔥 ${report.streakSessions} 堂</div>
          <div style="font-size:0.7rem;color:var(--text-muted)">${report.prCount > 0 ? `🏆 ${report.prCount} 項新 PR` : '穩定推進'}</div>
        </div>
      </div>

      <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:14px">
        ${report.items
          .map(
            (it) => `
          <div style="padding:10px 12px;border-radius:12px;background:var(--bg-card);border:1px solid var(--border-subtle)">
            <div style="display:flex;justify-content:space-between;font-weight:800;font-size:0.9rem">
              <span>${escapeHTML(it.exercise)} ${it.isPR ? '<span style="color:var(--accent-amber)">🏆PR</span>' : ''}</span>
              <span style="color:var(--accent-emerald)">${it.total} 下</span>
            </div>
            <div style="font-size:0.76rem;color:var(--text-secondary);margin-top:2px">
              ${it.activeSets.length ? `各組：${it.activeSets.join(' / ')}` : it.status}
            </div>
            ${it.note ? `<div style="font-size:0.73rem;color:var(--text-muted);margin-top:2px">📝 ${escapeHTML(it.note)}</div>` : ''}
          </div>
        `
          )
          .join('')}
      </div>

      <div class="btn-grid-2">
        <button type="button" class="sec-btn" id="btnCopyTextReport">📋 複製文字戰報</button>
        <button type="button" class="sec-btn accent" id="btnShareImageReport">📤 分享／存戰報圖</button>
      </div>
    `;

    content.querySelector('#btnCloseReport').addEventListener('click', () => this.closeModal());

    content.querySelector('#btnCopyTextReport').addEventListener('click', async () => {
      const lines = [
        `💪 8週徒手增肌｜${report.week}${report.session} (${formatShortDate(report.date)})`,
        `總容量：${report.totalVolume} 下 (${report.volumeDeltaText})｜耗時：${report.durationFormatted}`,
        ...report.items.map(
          (it) =>
            `• ${it.exercise}：${it.total} 下 [${it.activeSets.join('/')}]${it.isPR ? ' 🏆PR' : ''}${
              it.note ? ` — ${it.note}` : ''
            }`
        )
      ];
      try {
        await navigator.clipboard.writeText(lines.join('\n'));
        this.showToast('已複製文字戰報到剪貼簿！');
      } catch {
        this.showToast('複製失敗，請手動選取或改用圖片戰報');
      }
    });

    content.querySelector('#btnShareImageReport').addEventListener('click', async () => {
      const btn = content.querySelector('#btnShareImageReport');
      btn.textContent = '繪製戰報中…';
      try {
        const blob = await generateWorkoutShareBlob(report);
        if (!blob) throw new Error('Canvas 輸出失敗');
        const fileName = `workout-${report.week}-${report.session}.png`.replace(/\s+/g, '');
        const file = new File([blob], fileName, { type: 'image/png' });

        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          await navigator.share({
            title: `${report.week}${report.session} 訓練戰報`,
            files: [file]
          });
        } else {
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = fileName;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 3000);
          this.showToast('已下載高畫質 PNG 戰報圖！');
        }
      } catch (err) {
        if (err && err.name !== 'AbortError') {
          this.showToast('戰報圖片產生失敗');
        }
      } finally {
        btn.textContent = '📤 分享／存戰報圖';
      }
    });

    modal.classList.remove('hidden');
  }

  closeModal() {
    document.getElementById('modalBackdrop').classList.add('hidden');
  }

  /* ==========================================================================
     分頁 2：進度趨勢與 PR 榮譽榜渲染
     ========================================================================== */
  renderAnalyticsTab() {
    const analytics = computeAnalytics(this.store.rows);
    const vTaper = computeVTaperRoadmap(this.store.rows);
    const bodySummary = computeBodyMetricsSummary(this.store.getBodyMetrics(), new Date());
    const ringSVG = renderCompletionRingSVG(analytics);
    const chartRes = renderProgressionChartSVG(analytics, this.chartFilter, this.selectedChartPoint);
    const heatmapHTML = renderConsistencyHeatmapHTML(analytics.sessions, this.currentSessionIdx);

    const filterOptions = [
      { key: 'ALL', label: '單次總量' },
      ...EXERCISE_ORDER.map((ex) => ({ key: ex, label: EXERCISES_META[ex]?.shortName || ex }))
    ];

    const pt = chartRes.activePoint;
    const inspectHTML = pt
      ? `
        <div class="chart-inspect-box">
          <div style="display:flex;justify-content:space-between;font-weight:800">
            <span>${escapeHTML(pt.label)} ${pt.date ? `(${escapeHTML(formatShortDate(pt.date))})` : ''} ${pt.isPR ? '<span style="color:var(--accent-amber)">🏆PR</span>' : ''}</span>
            <span style="color:var(--accent-emerald)">${pt.value} 下</span>
          </div>
          <div style="color:var(--text-secondary);margin-top:3px;font-size:0.76rem">${escapeHTML(pt.setsDetail)}</div>
          ${pt.note ? `<div style="color:var(--text-muted);margin-top:3px;font-size:0.74rem">📝 ${escapeHTML(pt.note)}</div>` : ''}
        </div>
      `
      : '';

    const html = `
      <!-- 整體完成率與四大核心指標 -->
      <div class="section-card">
        <h2 class="section-title">
          <span>訓練進度統計摘要</span>
          <span style="font-size:0.75rem;color:var(--text-muted)">與試算表總覽公式一致</span>
        </h2>
        <div class="hero-stats-layout">
          <div>${ringSVG}</div>
          <div class="kpi-mini-grid">
            <div class="kpi-box">
              <div class="kpi-label">累積總次數</div>
              <div class="kpi-val" style="color:var(--accent-emerald)">${analytics.grandTotalReps}</div>
            </div>
            <div class="kpi-box">
              <div class="kpi-label">每次平均總量</div>
              <div class="kpi-val" style="color:var(--accent-cyan)">${analytics.avgSessionTotal.toFixed(1)}</div>
            </div>
            <div class="kpi-box">
              <div class="kpi-label">連續出勤</div>
              <div class="kpi-val" style="color:var(--accent-amber)">🔥 ${analytics.streakSessions} 堂</div>
            </div>
            <div class="kpi-box">
              <div class="kpi-label">待完成紀錄</div>
              <div class="kpi-val">${analytics.pendingCount} 筆</div>
            </div>
          </div>
        </div>
      </div>

      <!-- 倒三角背肌 3 階段路線 -->
      <div class="section-card vtaper-card">
        <h2 class="section-title">
          <span>🔺 倒三角背肌 3 階段路線</span>
          <span class="vtaper-stage-badge">${escapeHTML(vTaper.currentStageName)}</span>
        </h2>
        <div class="vtaper-kpi-row">
          <div class="kpi-box">
            <div class="kpi-label">單次最佳</div>
            <div class="kpi-val" style="color:var(--volt-blue)">${vTaper.bestVolume} <small style="font-size:0.75rem;color:var(--text-muted)">下</small></div>
          </div>
          <div class="kpi-box">
            <div class="kpi-label">近 3 次平均</div>
            <div class="kpi-val" style="color:var(--lime)">${vTaper.recent3Avg.toFixed(1)} <small style="font-size:0.75rem;color:var(--text-muted)">下</small></div>
          </div>
          <div class="kpi-box">
            <div class="kpi-label">穩定達標</div>
            <div class="kpi-val" style="color:var(--accent-amber)">${vTaper.recent2Hits}/2 <small style="font-size:0.72rem;color:var(--text-muted)">次</small></div>
          </div>
        </div>
        <div class="vtaper-bar-meta">
          <span>下一里程碑：${escapeHTML(vTaper.nextMilestoneSpec)}</span>
          <strong>${vTaper.progressPct}%</strong>
        </div>
        <div class="vtaper-progress-track">
          <div class="vtaper-progress-fill" style="width:${vTaper.progressPct}%"></div>
        </div>
        ${
          vTaper.unlockMessage
            ? `<div class="vtaper-unlock-box">${escapeHTML(vTaper.unlockMessage)}</div>`
            : `<div style="font-size:0.75rem;color:var(--text-muted);margin-top:8px">距離單次達標門檻還差 <strong style="color:var(--text-primary)">${vTaper.remainingReps}</strong> 下（近 2 次已完成皆達標即視為穩定晉級）。</div>`
        }
        <div class="vtaper-stage-list">
          ${vTaper.stages
            .map(
              (st) => `
            <div class="vtaper-stage-item ${st.mastered ? 'mastered' : st.stage === vTaper.currentStage ? 'active' : ''}">
              <span class="vtaper-stage-dot">${st.mastered ? '✓' : st.stage}</span>
              <div style="flex:1;min-width:0">
                <div style="font-size:0.82rem;font-weight:800">${escapeHTML(st.name)}</div>
                <div style="font-size:0.72rem;color:var(--text-muted)">${escapeHTML(st.spec)}</div>
              </div>
              <span class="vtaper-stage-state">${st.mastered ? '穩定達成' : st.stage === vTaper.currentStage ? `近2次 ${st.recent2Hits}/2` : '待解鎖'}</span>
            </div>
          `
            )
            .join('')}
        </div>
      </div>

      <!-- 互動式容量成長曲線圖 -->
      <div class="section-card">
        <h2 class="section-title">
          <span>漸進超負荷容量趨勢</span>
          <span style="font-size:0.73rem;color:var(--text-muted)">點擊節點查看明細</span>
        </h2>
        <div class="chart-filter-pills">
          ${filterOptions
            .map(
              (f) => `
            <button type="button" class="filter-pill ${this.chartFilter === f.key ? 'active' : ''}" data-filter-chart="${escapeHTML(f.key)}">
              ${escapeHTML(f.label)}
            </button>
          `
            )
            .join('')}
        </div>
        ${chartRes.svg}
        ${inspectHTML}
      </div>

      <!-- 8 週 24 次一致性打卡熱力圖 -->
      <div class="section-card">
        <h2 class="section-title">
          <span>8 週 24 堂課打卡熱力圖</span>
          <span style="font-size:0.73rem;color:var(--text-muted)">點擊格子可跳至該課次</span>
        </h2>
        ${heatmapHTML}
      </div>

      <!-- 各動作累積表現與歷史 PR 榜 -->
      <div class="section-card">
        <h2 class="section-title"><span>四大動作累積容量 ＆ 個人 PR 榜</span></h2>
        <div class="ex-stat-list">
          ${EXERCISE_ORDER.map((ex) => {
            const st = analytics.perExercise[ex];
            const color = EXERCISES_META[ex]?.color || '#34d399';
            return `
              <div class="ex-stat-item">
                <div>
                  <div style="font-weight:800;font-size:0.92rem;display:flex;align-items:center;gap:6px">
                    <span style="width:8px;height:8px;border-radius:50%;background:${color};display:inline-block"></span>
                    ${escapeHTML(ex)}
                  </div>
                  <div style="font-size:0.75rem;color:var(--text-muted);margin-top:3px">
                    已完成平均 <strong>${st.avgReps.toFixed(1)}</strong> 下${
                      st.skippedCount > 0 ? ` <span class="stat-skip-tag">已跳過 ${st.skippedCount} 次</span>` : ''
                    } ｜ 🏆 單組最高 <strong>${st.bestSet}</strong> 下・單次最高 <strong>${st.bestVolume}</strong> 下
                  </div>
                </div>
                <div style="text-align:right">
                  <div style="font-size:1.15rem;font-weight:900;color:${color}">${st.totalReps}</div>
                  <div style="font-size:0.7rem;color:var(--text-muted)">累積總下數</div>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </div>

      <!-- 每週體重／腰圍紀錄與增肌趨勢 -->
      <div class="section-card">
        <h2 class="section-title">
          <span>⚖️ 每週體重／腰圍紀錄</span>
          <span style="font-size:0.73rem;color:var(--text-muted)">本機保存・獨立雲端備份</span>
        </h2>
        ${this.renderBodyMetricsSummaryHTML(bodySummary)}
        <form id="formBodyMetric" class="metric-form-grid">
          <input id="inputMetricDate" type="date" class="text-input metric-input" value="${getTodaySheetDateStr().replace(/\//g, '-')}" aria-label="紀錄日期" />
          <input id="inputMetricWeight" type="number" step="0.1" min="25" max="250" inputmode="decimal" class="text-input metric-input" placeholder="體重 kg *" required />
          <input id="inputMetricWaist" type="number" step="0.1" min="40" max="180" inputmode="decimal" class="text-input metric-input" placeholder="腰圍 cm (選填)" />
          <button type="submit" class="sec-btn accent metric-save-btn">記錄</button>
        </form>
        ${
          bodySummary.entries.length
            ? `<div class="metric-list">
                ${bodySummary.entries
                  .slice(0, 8)
                  .map(
                    (e) => `
                  <div class="metric-row">
                    <span class="metric-date">${escapeHTML(e.date)}</span>
                    <span class="metric-vals"><strong>${e.weightKg.toFixed(1)} kg</strong>${e.waistCm !== null ? `・腰圍 ${e.waistCm.toFixed(1)} cm` : ''}</span>
                    <button type="button" class="metric-del-btn" data-del-metric="${escapeHTML(e.date)}" aria-label="刪除此筆">✕</button>
                  </div>
                `
                  )
                  .join('')}
              </div>`
            : ''
        }
      </div>
    `;

    const analyticsEl = document.getElementById('tab-analytics');
    analyticsEl.innerHTML = html + this.plugins.renderSlot('analytics-extra', { analytics });

    const metricForm = analyticsEl.querySelector('#formBodyMetric');
    if (metricForm) {
      metricForm.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const dateVal = analyticsEl.querySelector('#inputMetricDate').value.replace(/-/g, '/');
        const weightVal = analyticsEl.querySelector('#inputMetricWeight').value;
        const waistVal = analyticsEl.querySelector('#inputMetricWaist').value;
        try {
          const saved = this.store.saveBodyMetric({ date: dateVal, weightKg: weightVal, waistCm: waistVal });
          this.showToast(`已記錄 ${saved.date}：${saved.weightKg.toFixed(1)} kg${saved.waistCm ? `／腰圍 ${saved.waistCm.toFixed(1)} cm` : ''}`);
        } catch (err) {
          this.showToast(`⚠️ ${err.message}`);
        }
      });
    }
    analyticsEl.querySelectorAll('[data-del-metric]').forEach((delBtn) => {
      delBtn.addEventListener('click', () => {
        this.store.deleteBodyMetric(delBtn.dataset.delMetric);
        this.showToast('已刪除該筆體態紀錄');
      });
    });
  }

  /* ==========================================================================
     分頁 3：課表與私密 Google 試算表雙向同步中心
     ========================================================================== */
  renderProgramTab() {
    const cfg = this.store.config;
    const pendingCount = this.store.getPendingSyncCount();
    const lastSyncText = cfg.lastSyncAt ? new Date(cfg.lastSyncAt).toLocaleString('zh-TW') : '尚未同步';

    const html = `
      <!-- 私密 Google 試算表雙向同步中心 -->
      <div class="section-card">
        <h2 class="section-title">
          <span>🔒 私密 Google 試算表雙向同步</span>
          <span id="progPendingBadge" style="font-size:0.75rem;color:var(--accent-cyan)">待同步：${pendingCount} 筆</span>
        </h2>
        <div style="font-size:0.78rem;color:var(--text-muted);margin-bottom:12px">
          你的試算表維持「不公開」，網址與通行密碼僅保存在你這支 iPhone 本機，透過 HTTPS POST 加密驗證雙向同步。
        </div>

        <div class="form-field">
          <label class="form-label" for="inputGasUrl">Apps Script 網頁應用程式網址 (/exec)</label>
          <input id="inputGasUrl" type="url" class="text-input" placeholder="https://script.google.com/macros/s/.../exec" value="${escapeHTML(cfg.webAppUrl)}" autocomplete="off" />
        </div>

        <div class="form-field">
          <label class="form-label" for="inputSecretKey">專屬通行密碼 (SYNC_SECRET_KEY)</label>
          <input id="inputSecretKey" type="password" class="text-input" placeholder="輸入你在 Code.gs 設定的通行密碼" value="${escapeHTML(cfg.secretKey)}" autocomplete="off" />
        </div>

        <div id="syncStatusLine" style="font-size:0.76rem;color:var(--text-muted);margin-bottom:10px">
          上次成功同步：${escapeHTML(lastSyncText)}
          ${cfg.lastError ? `<div style="color:var(--accent-rose);margin-top:3px">⚠️ ${escapeHTML(cfg.lastError)}</div>` : ''}
        </div>

        <button type="button" id="btnSaveAndPull" class="primary-cta-btn" style="margin-top:2px">
          💾 儲存設定並從試算表同步課表
        </button>

        <div class="btn-grid-2">
          <button type="button" id="btnTestPing" class="sec-btn">🔌 測試連線驗證</button>
          <button type="button" id="btnForcePush" class="sec-btn">⬆ 立即推送待同步 (${pendingCount})</button>
        </div>

        <details style="margin-top:14px;padding:10px 12px;border-radius:12px;background:var(--bg-surface);border:1px solid var(--border-subtle)">
          <summary style="font-size:0.82rem;font-weight:700;cursor:pointer;color:var(--accent-cyan)">
            📖 如何取得同步網址 & 加入 iPhone 主畫面？（點此展開）
          </summary>
          <ol style="font-size:0.77rem;color:var(--text-secondary);padding-left:18px;margin:8px 0 0;line-height:1.6">
            <li>在電腦開啟你的「8 週徒手增肌進度表」試算表（保持私密不需公開分享）。</li>
            <li>點選<strong>「擴充功能 > Apps Script」</strong>，貼上專案內的 <code>Code.gs</code> 程式碼。</li>
            <li>將第 16 行的 <code>SYNC_SECRET_KEY</code> 改成你自訂的密碼。</li>
            <li>右上角<strong>「部署 > 新增部署作業」</strong>，類型選「網頁應用程式」，執行身分選「我」，存取權選「所有人」（無密碼者會被擋下）。</li>
            <li>複製產生的 <code>.../exec</code> 網址貼到上方並按同步，前兩週紀錄與最新排程就會自動載入！</li>
            <li>在 iPhone Safari 點擊底部<strong>「分享 > 加入主畫面」</strong>即可全螢幕離線使用。</li>
          </ol>
        </details>
      </div>

      <!-- 本機備份與資料管理 -->
      <div class="section-card">
        <h2 class="section-title">
          <span>🧩 插件擴充 ＆ 軟體更新中心</span>
          <span class="plugin-ver-tag">v${APP_VERSION}</span>
        </h2>
        <div style="font-size:0.76rem;color:var(--text-muted);margin-bottom:12px">
          可隨時開關擴充模組，或載入未來新週期課表／插件包（<code>.json</code>），一鍵熱更新不影響訓練紀錄。
        </div>

        <div class="plugin-list">
          ${this.plugins
            .listPlugins()
            .map(
              (p) => `
            <div class="plugin-item-row">
              <div class="plugin-item-info">
                <div class="plugin-item-title">
                  ${escapeHTML(p.name)}
                  <span class="plugin-ver-tag">v${escapeHTML(p.version)}</span>
                </div>
                <div class="plugin-item-desc">${escapeHTML(p.description)}</div>
              </div>
              <div style="display:flex;align-items:center;gap:6px">
                ${
                  p.isCustom
                    ? `<button type="button" class="ghost-mini-btn" data-remove-plugin="${escapeHTML(p.id)}">移除</button>`
                    : ''
                }
                <button type="button" class="ios-switch ${p.enabled ? 'on' : ''}" data-toggle-plugin="${escapeHTML(p.id)}" aria-label="切換 ${escapeHTML(p.name)}">
                  <span class="ios-switch-knob"></span>
                </button>
              </div>
            </div>
          `
            )
            .join('')}
        </div>

        <div class="btn-grid-2" style="margin-top:14px">
          <button type="button" id="btnCheckUpdate" class="sec-btn accent">🔄 檢查版本更新</button>
          <button type="button" id="btnInstallPack" class="sec-btn">➕ 載入擴充／新課表包</button>
        </div>
        <input type="file" id="hiddenPluginFileInput" accept=".json,application/json" class="hidden" />
      </div>

      ${this.plugins.renderSlot('program-extra', {})}

      <!-- 本機備份與資料管理 -->
      <div class="section-card">
        <h2 class="section-title"><span>本機資料備份與管理</span></h2>
        <div class="btn-grid-2">
          <button type="button" id="btnExportCSV" class="sec-btn">📄 匯出 CSV (試算表格式)</button>
          <button type="button" id="btnExportJSON" class="sec-btn">📦 匯出 JSON 完整備份</button>
          <button type="button" id="btnImportJSON" class="sec-btn">📂 匯入 JSON 備份</button>
          <button type="button" id="btnResetLocal" class="sec-btn danger">🗑 重置本機快取</button>
        </div>
        <input type="file" id="hiddenFileInput" accept=".json,application/json" class="hidden" />
      </div>

      <!-- 8 週 4 階段課表總覽 -->
      <div class="section-card">
        <h2 class="section-title"><span>課表 A：8 週漸進超負荷四階段總覽</span></h2>
        ${PROGRAM_PHASES.map(
          (p) => `
          <div class="phase-card">
            <div class="phase-title">${escapeHTML(p.phase)}</div>
            <div class="phase-goal">${escapeHTML(p.goal)}</div>
            ${EXERCISE_ORDER.map(
              (ex) => `
              <div class="phase-ex-line"><strong>${escapeHTML(EXERCISES_META[ex]?.shortName || ex)}：</strong>${escapeHTML(p.items[ex])}</div>
            `
            ).join('')}
          </div>
        `
        ).join('')}
      </div>

      <!-- 核心執行與營養規則 -->
      <div class="section-card">
        <h2 class="section-title"><span>執行與進階核心規範</span></h2>
        ${PROGRAM_RULES.map(
          (r) => `
          <div class="phase-card">
            <div class="phase-title" style="color:var(--accent-emerald)">${escapeHTML(r.title)}</div>
            <div style="font-size:0.8rem;color:var(--text-secondary);margin-top:4px">${escapeHTML(r.body)}</div>
          </div>
        `
        ).join('')}
      </div>
    `;

    const container = document.getElementById('tab-program');
    container.innerHTML = html;

    const saveInputs = () => {
      const webAppUrl = container.querySelector('#inputGasUrl').value.trim();
      const secretKey = container.querySelector('#inputSecretKey').value.trim();
      this.store.saveSyncConfig({ webAppUrl, secretKey, autoSync: true });
    };

    container.querySelector('#btnSaveAndPull').addEventListener('click', async () => {
      saveInputs();
      const btn = container.querySelector('#btnSaveAndPull');
      btn.disabled = true;
      btn.textContent = '同步拉取試算表中…';
      try {
        await this.store.pullFromCloud();
        this.plugins.emit('onSyncSuccess', { action: 'pull' });
        this.jumpToNextPendingSession(false);
        this.showToast('✓ 已成功從 Google 試算表同步全部 96 筆課表與紀錄！');
        this.renderProgramTab();
      } catch (err) {
        this.showToast(`⚠️ ${err.message}`);
        this.renderProgramTab();
      } finally {
        btn.disabled = false;
      }
    });

    container.querySelector('#btnTestPing').addEventListener('click', async () => {
      saveInputs();
      try {
        const res = await this.store.testConnection();
        this.showToast(`✓ 連線驗證成功！已連接「${res.title}」`);
      } catch (err) {
        this.showToast(`⚠️ ${err.message}`);
      }
    });

    container.querySelector('#btnForcePush').addEventListener('click', async () => {
      saveInputs();
      if (this.store.getPendingSyncCount() === 0) {
        this.showToast('目前沒有待推送的變更');
        return;
      }
      const ok = await this.store.flushSyncQueue();
      this.showToast(ok ? '✓ 已將待同步紀錄寫回 Google 試算表！' : '⚠️ 推送失敗，請檢查網路或設定');
      this.renderProgramTab();
    });

    container.querySelector('#btnExportCSV').addEventListener('click', () => {
      const csv = this.store.exportCSV();
      downloadTextFile(csv, `calisthenics-log-${new Date().toISOString().slice(0, 10)}.csv`, 'text/csv;charset=utf-8');
      this.showToast('已匯出 CSV 訓練紀錄表');
    });

    container.querySelector('#btnExportJSON').addEventListener('click', () => {
      const json = this.store.exportBackupJSON();
      downloadTextFile(json, `calisthenics-backup-${new Date().toISOString().slice(0, 10)}.json`, 'application/json');
      this.showToast('已匯出 JSON 完整備份');
    });

    // 插件開關、熱更新與擴充包載入事件
    container.querySelectorAll('[data-toggle-plugin]').forEach((sw) => {
      sw.addEventListener('click', () => {
        const id = sw.dataset.togglePlugin;
        const enabled = this.plugins.toggle(id);
        this.showToast(`${enabled ? '✓ 已啟用' : '已停用'}插件`);
        this.renderProgramTab();
      });
    });

    container.querySelectorAll('[data-remove-plugin]').forEach((rm) => {
      rm.addEventListener('click', () => {
        this.plugins.removeCustomPlugin(rm.dataset.removePlugin);
        this.showToast('已移除自訂擴充插件');
        this.renderProgramTab();
      });
    });

    container.querySelector('#btnCheckUpdate').addEventListener('click', async () => {
      const btn = container.querySelector('#btnCheckUpdate');
      btn.disabled = true;
      btn.textContent = '檢查並更新快取中…';
      this.showToast('正在檢查並套用最新版本（訓練資料會完整保留）…');
      await checkAndApplyPWAUpdate();
    });

    const pluginFileInput = container.querySelector('#hiddenPluginFileInput');
    container.querySelector('#btnInstallPack').addEventListener('click', () => pluginFileInput.click());
    pluginFileInput.addEventListener('change', async (ev) => {
      const file = ev.target.files && ev.target.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        const res = this.plugins.installPackFromJSON(text);
        this.showToast(`✓ 已成功安裝擴充：${res.title}`);
        this.renderProgramTab();
      } catch (err) {
        this.showToast(`擴充載入失敗：${err.message}`);
      }
      pluginFileInput.value = '';
    });

    const fileInput = container.querySelector('#hiddenFileInput');
    container.querySelector('#btnImportJSON').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async (ev) => {
      const file = ev.target.files && ev.target.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        this.store.importBackupJSON(text);
        this.jumpToNextPendingSession(false);
        this.showToast('✓ 已成功還原備份紀錄！');
      } catch (err) {
        this.showToast(`匯入失敗：${err.message}`);
      }
      fileInput.value = '';
    });

    container.querySelector('#btnResetLocal').addEventListener('click', () => {
      if (window.confirm('確定要清除這支手機上的本地訓練快取嗎？（不會刪除雲端 Google 試算表內的資料，重新同步即可拉回）')) {
        this.store.resetLocalData();
        this.workoutTimer.resetSession(this.getSessions()[this.currentSessionIdx]?.key);
        this.currentSessionIdx = 0;
        this.showToast('已重置本機快取資料');
        this.renderProgramTab();
      }
    });
  }

  updateProgramSyncStatusOnly() {
    const badge = document.getElementById('progPendingBadge');
    if (badge) {
      badge.textContent = `待同步：${this.store.getPendingSyncCount()} 筆`;
    }
  }

  /* ==========================================================================
     雙軌判斷「啟動判斷頁（Landing Gate）」
     ========================================================================== */
  isGateHidden() {
    const overlay = document.getElementById('landingGateOverlay');
    return !overlay || overlay.classList.contains('hidden');
  }

  openLandingGate() {
    const overlay = document.getElementById('landingGateOverlay');
    if (!overlay) return;
    const state = this.getGateState();
    if (!state.shouldShow) {
      this.closeLandingGate(true);
      this.showToast('目前沒有待執行的排定訓練日期');
      return;
    }
    this.closeGateConfirm();
    overlay.classList.remove('hidden');
    this.renderLandingGate();
    this.startGateTick();
  }

  closeLandingGate(markSessionConfirmed = true) {
    this.stopGateTick();
    this.closeGateConfirm();
    const overlay = document.getElementById('landingGateOverlay');
    if (overlay) overlay.classList.add('hidden');
    if (markSessionConfirmed) {
      try {
        sessionStorage.setItem(GATE_SESSION_KEY, '1');
      } catch {}
    }
  }

  closeGateConfirm() {
    const backdrop = document.getElementById('gateConfirmBackdrop');
    if (backdrop) backdrop.classList.add('hidden');
  }

  getGateDecision() {
    try {
      return sessionStorage.getItem(GATE_DECISION_KEY) || '';
    } catch {
      return '';
    }
  }

  setGateDecision(val) {
    try {
      if (val) sessionStorage.setItem(GATE_DECISION_KEY, val);
      else sessionStorage.removeItem(GATE_DECISION_KEY);
    } catch {}
  }

  getGateState() {
    return evaluateLandingGate(this.store.rows, this.store.getLastWorkoutCompletedAt(), new Date());
  }

  startGateTick() {
    this.stopGateTick();
    this.gateTickId = window.setInterval(() => this.tickLandingGate(), 1000);
  }

  stopGateTick() {
    if (this.gateTickId) {
      clearInterval(this.gateTickId);
      this.gateTickId = null;
    }
  }

  tickLandingGate() {
    if (this.isGateHidden()) {
      this.stopGateTick();
      return;
    }
    const state = this.getGateState();
    if (!state.shouldShow) {
      this.closeLandingGate(true);
      return;
    }

    // 如果模式改變（例如 48 小時剛滿或跨過午夜），立即重繪整張啟動卡
    if (state.mode !== this.currentGateMode || (state.mode === 'rest' && state.countdownReason !== this.currentGateReason)) {
      this.renderLandingGate();
      return;
    }

    if (state.mode === 'rest') {
      const clockEl = document.getElementById('gateClockDigits');
      const subEl = document.getElementById('gateClockSub');
      const fillEl = document.getElementById('gateProgressFill');
      if (clockEl) clockEl.textContent = formatCountdownHHMMSS(state.remainingMs);
      if (subEl) subEl.textContent = state.subText;
      if (fillEl && state.recoveryPct !== null) {
        fillEl.style.width = `${state.recoveryPct}%`;
      }
    }
  }

  renderLandingGate() {
    const overlay = document.getElementById('landingGateOverlay');
    if (!overlay) return;
    const state = this.getGateState();

    if (!state.shouldShow) {
      this.closeLandingGate(true);
      return;
    }

    this.currentGateMode = state.mode;
    this.currentGateReason = state.countdownReason || null;

    if (state.mode === 'rest') {
      const progressBarHTML =
        state.countdownReason === 'recovery48h' && state.recoveryPct !== null
          ? `<div class="gate-progress-track"><div id="gateProgressFill" class="gate-progress-fill" style="width:${state.recoveryPct}%"></div></div>`
          : '';

      overlay.innerHTML = `
        <div class="gate-card">
          <div class="gate-mode-pill rest">RECOVERY MODE</div>
          <h2 class="gate-title">${escapeHTML(state.title)}</h2>
          <div class="gate-subtitle">${escapeHTML(state.nextSession.week)}・${escapeHTML(state.nextSession.session)}</div>

          <div class="gate-clock-box">
            <div id="gateClockDigits" class="gate-clock-digits">${escapeHTML(state.countdownText)}</div>
            <div id="gateClockSub" class="gate-clock-sub">${escapeHTML(state.subText)}</div>
            ${progressBarHTML}
          </div>

          <div class="gate-actions">
            <button type="button" id="btnGateContinue" class="gate-btn-ghost">繼續</button>
            <button type="button" id="btnGateDirectEnter" class="gate-btn-text">直接進入</button>
          </div>

          <details class="gate-metric-details" ${this.restMetricOpen ? 'open' : ''}>
            <summary class="gate-metric-summary">⚖️ 記錄今日空腹體重／腰圍</summary>
            <form id="formGateMetric" class="gate-metric-form">
              <div class="gate-metric-inputs">
                <input id="gateMetricWeight" type="number" step="0.1" min="25" max="250" inputmode="decimal" class="text-input metric-input" placeholder="空腹體重 kg" required />
                <input id="gateMetricWaist" type="number" step="0.1" min="40" max="180" inputmode="decimal" class="text-input metric-input" placeholder="腰圍 cm (選填)" />
              </div>
              <button type="submit" class="sec-btn accent" style="width:100%;min-height:42px;margin-top:8px">儲存今日紀錄</button>
            </form>
          </details>
        </div>
      `;

      overlay.querySelector('#btnGateContinue').addEventListener('click', () => {
        this.openRestContinueConfirm();
      });
      overlay.querySelector('#btnGateDirectEnter').addEventListener('click', () => {
        this.setGateDecision('rest_entered');
        this.closeLandingGate(true);
        this.switchTab('workout');
      });
      const det = overlay.querySelector('.gate-metric-details');
      if (det) {
        det.addEventListener('toggle', () => {
          this.restMetricOpen = det.open;
        });
      }
      const gateMetricForm = overlay.querySelector('#formGateMetric');
      if (gateMetricForm) {
        gateMetricForm.addEventListener('submit', (ev) => {
          ev.preventDefault();
          const w = overlay.querySelector('#gateMetricWeight').value;
          const waist = overlay.querySelector('#gateMetricWaist').value;
          try {
            const saved = this.store.saveBodyMetric({ date: getTodaySheetDateStr(), weightKg: w, waistCm: waist });
            this.showToast(`✓ 已記錄今日體重 ${saved.weightKg.toFixed(1)} kg${saved.waistCm ? `／腰圍 ${saved.waistCm.toFixed(1)} cm` : ''}`);
            gateMetricForm.reset();
          } catch (err) {
            this.showToast(`⚠️ ${err.message}`);
          }
        });
      }
      return;
    }

    // 介面 2：訓練日頁面
    overlay.innerHTML = `
      <div class="gate-card">
        <div class="gate-mode-pill ${state.isOverdue ? 'overdue' : 'train'}">
          ${state.isOverdue ? 'CATCH-UP DAY' : 'TRAINING DAY'}
        </div>
        <h2 class="gate-title">${escapeHTML(state.title)}</h2>
        <div class="gate-subtitle">${escapeHTML(state.subtitle)}</div>

        <div class="gate-actions">
          <button type="button" id="btnGateTrainNow" class="gate-btn-primary">訓練</button>
          <button type="button" id="btnGatePostpone" class="gate-btn-secondary">順延一天</button>
          <button type="button" id="btnGateBrowse" class="gate-btn-text">先進入介面看看（暫不決定）</button>
        </div>
      </div>
    `;

    overlay.querySelector('#btnGateTrainNow').addEventListener('click', () => {
      this.setGateDecision('train');
      this.closeLandingGate(true);
      this.jumpToNextPendingSession(false);
      this.switchTab('workout');
    });

    overlay.querySelector('#btnGatePostpone').addEventListener('click', () => {
      if (this.isPostponing) return;
      this.openPostponeConfirm();
    });

    overlay.querySelector('#btnGateBrowse').addEventListener('click', () => {
      this.setGateDecision('undecided');
      this.closeLandingGate(true);
      this.switchTab('workout');
    });
  }

  openRestContinueConfirm() {
    const state = this.getGateState();
    const backdrop = document.getElementById('gateConfirmBackdrop');
    const content = document.getElementById('gateConfirmContent');
    if (!backdrop || !content) return;

    content.innerHTML = `
      <div class="sheet-handle-bar"></div>
      <h3 class="gate-confirm-title">你確定嗎？</h3>
      <p class="gate-confirm-body">${escapeHTML(state.confirmMessage || '確定要提前進入主介面嗎？')}</p>
      <div class="gate-confirm-actions">
        <button type="button" id="btnConfirmStayRest" class="gate-btn-secondary">再休息一下</button>
        <button type="button" id="btnConfirmForceEnter" class="gate-btn-primary">確認進入</button>
      </div>
    `;

    content.querySelector('#btnConfirmStayRest').addEventListener('click', () => {
      this.closeGateConfirm();
    });
    content.querySelector('#btnConfirmForceEnter').addEventListener('click', () => {
      this.setGateDecision('rest_entered');
      this.closeLandingGate(true);
      this.switchTab('workout');
    });

    backdrop.classList.remove('hidden');
  }

  openPostponeConfirm() {
    const state = this.getGateState();
    const backdrop = document.getElementById('gateConfirmBackdrop');
    const content = document.getElementById('gateConfirmContent');
    if (!backdrop || !content || state.mode !== 'train') return;

    const newDateText = state.postponeNewDate;

    content.innerHTML = `
      <div class="sheet-handle-bar"></div>
      <h3 class="gate-confirm-title">確定要順延一天嗎？</h3>
      <p class="gate-confirm-body">
        確定將今日及後續所有未完成訓練都順延 1 天嗎？${
          state.isOverdue ? '<br>（偵測到已逾期，將以「今天 + 1 天」重新對齊並維持 1 休 1 練）' : ''
        }<br>新日期：<strong>${escapeHTML(newDateText)}</strong>
      </p>
      <div class="gate-confirm-actions">
        <button type="button" id="btnPostponeCancel" class="gate-btn-secondary">取消</button>
        <button type="button" id="btnPostponeConfirm" class="gate-btn-primary">確認順延</button>
      </div>
    `;

    const cancelBtn = content.querySelector('#btnPostponeCancel');
    const confirmBtn = content.querySelector('#btnPostponeConfirm');

    cancelBtn.addEventListener('click', () => {
      if (!this.isPostponing) this.closeGateConfirm();
    });

    confirmBtn.addEventListener('click', async () => {
      if (this.isPostponing) return;
      this.isPostponing = true;
      cancelBtn.disabled = true;
      confirmBtn.disabled = true;
      confirmBtn.textContent = '更新中…';

      const gatePostponeBtn = document.getElementById('btnGatePostpone');
      if (gatePostponeBtn) {
        gatePostponeBtn.disabled = true;
        gatePostponeBtn.textContent = '順延更新中…';
      }

      try {
        const res = await this.store.postponeScheduleOneDay(new Date());
        this.isPostponing = false;
        this.setGateDecision('');
        try {
          sessionStorage.removeItem(GATE_SESSION_KEY);
        } catch {}
        this.closeGateConfirm();
        this.jumpToNextPendingSession(false);
        const overlay = document.getElementById('landingGateOverlay');
        if (overlay) overlay.classList.remove('hidden');
        this.renderLandingGate();
        this.startGateTick();
        this.showToast(`已順延至 ${res.newNextDate}`);
      } catch (err) {
        this.isPostponing = false;
        cancelBtn.disabled = false;
        confirmBtn.disabled = false;
        confirmBtn.textContent = '確認順延';
        if (gatePostponeBtn) {
          gatePostponeBtn.disabled = false;
          gatePostponeBtn.textContent = '順延一天';
        }
        this.showToast(`⚠️ ${err.message || '順延失敗，請稍後再試'}`);
      }
    });

    backdrop.classList.remove('hidden');
  }

  renderDeadHangCardHTML(rowKey, isHistoryLocked = false, inDrawer = false) {
    const meta = this.store.getMeta(rowKey);
    const preset = Number(meta.deadHangPreset) || 25;
    const isRunning = this.deadHangTimer.isRunning(rowKey);
    const remSec = isRunning && this.deadHangSnap ? this.deadHangSnap.remainingSec : preset;
    const completedSec = meta.deadHangSec ? Number(meta.deadHangSec) : null;
    const presetAttr = inDrawer ? 'data-drawer-dh-preset' : 'data-action="deadhang-preset" data-row-key="' + escapeHTML(rowKey) + '" data-sec';

    return `
      <div class="deadhang-row ${completedSec ? 'done' : ''} ${isRunning ? 'running' : ''}" data-dh-row="${escapeHTML(rowKey)}">
        <div class="deadhang-head">
          <span class="deadhang-title">🧘 Dead Hang 自然垂吊 ${completedSec ? `<strong style="color:var(--lime)">✓ 已完成 ${completedSec}s</strong>` : ''}</span>
          <div class="deadhang-presets">
            ${[20, 25, 30]
              .map(
                (s) => `
              <button type="button" class="dh-preset-btn ${preset === s ? 'active' : ''}"
                ${inDrawer ? `data-drawer-dh-preset="${s}"` : `${presetAttr}="${s}"`}
                ${isHistoryLocked || isRunning ? 'disabled' : ''}>${s}s</button>
            `
              )
              .join('')}
          </div>
        </div>
        <div class="deadhang-controls">
          ${
            isRunning
              ? `<span class="dh-countdown-live">倒數 <strong data-dh-digits="${escapeHTML(rowKey)}">${remSec}</strong> 秒…</span>
                 <button type="button" class="small-action-btn" ${inDrawer ? 'id="btnDrawerDhStop"' : `data-action="deadhang-stop" data-row-key="${escapeHTML(rowKey)}"`}>跳過／停止</button>`
              : `<button type="button" class="dh-start-btn" ${inDrawer ? 'id="btnDrawerDhStart"' : `data-action="deadhang-start" data-row-key="${escapeHTML(rowKey)}"`} ${isHistoryLocked ? 'disabled' : ''}>
                   ⏱ 自然垂吊 ${preset} 秒
                 </button>`
          }
        </div>
      </div>
    `;
  }

  onDeadHangTick(snap) {
    this.deadHangSnap = snap && snap.active ? snap : null;
    if (snap && snap.active) {
      document.querySelectorAll(`[data-dh-digits="${CSS.escape(snap.rowKey)}"]`).forEach((el) => {
        el.textContent = String(snap.remainingSec);
      });
    }
    if (snap && !snap.active && !snap.justCompleted && this.activeTab === 'workout') {
      this.renderWorkoutTab();
    }
  }

  onDeadHangComplete(doneSec, doneKey) {
    if (!doneKey) return;
    const row = this.findRow(doneKey);
    if (!row || isPastHistoricalRow(row)) return;
    this.store.saveMeta(doneKey, { deadHangSec: doneSec });
    const meta = this.store.getMeta(doneKey);
    const prInfo = detectExercisePR(this.store.rows, row, row.sets);
    const nextNote = meta.noteEditedManually
      ? (row.note && row.note.includes('垂吊') ? row.note : `${row.note ? row.note + '｜' : ''}＋垂吊 ${doneSec}s`)
      : this.store.composeSmartNote(row, prInfo);

    // 僅附加備註，絕不動原本組數與總次數！
    this.store.updateRow(doneKey, { note: nextNote });
    this.showToast(`🧘 自然垂吊 ${doneSec} 秒完成！已附註至備註`);

    const noteEl = document.getElementById('finishNoteInput');
    if (noteEl && this.activeFinishRowKey === doneKey) {
      noteEl.value = nextNote;
    }
    if (this.activeTab === 'workout') {
      this.renderWorkoutTab();
    }
  }

  renderBodyMetricsSummaryHTML(summary) {
    if (!summary || !summary.count) {
      return `<div class="metric-empty-tip">${escapeHTML(summary?.guidance || '尚無紀錄')}</div>`;
    }
    const wDeltaText =
      summary.weightDelta !== null
        ? `${summary.weightDelta > 0 ? '+' : ''}${summary.weightDelta.toFixed(2)} kg`
        : '—';
    const waistDeltaText =
      summary.waistDelta !== null
        ? `${summary.waistDelta > 0 ? '+' : ''}${summary.waistDelta.toFixed(1)} cm`
        : '—';
    return `
      <div class="metric-summary-grid">
        <div class="kpi-box">
          <div class="kpi-label">${escapeHTML(summary.compareLabel)}</div>
          <div class="kpi-val" style="font-size:1.25rem;color:var(--lime)">${wDeltaText}</div>
          <div style="font-size:0.7rem;color:var(--text-muted)">均值 ${summary.thisWeekAvgWeight.toFixed(1)} kg</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-label">腰圍變化</div>
          <div class="kpi-val" style="font-size:1.25rem;color:var(--volt-blue)">${waistDeltaText}</div>
          <div style="font-size:0.7rem;color:var(--text-muted)">${summary.thisWeekAvgWaist !== null ? `均值 ${summary.thisWeekAvgWaist.toFixed(1)} cm` : '尚未填寫'}</div>
        </div>
      </div>
      <div class="metric-guidance-box">${escapeHTML(summary.guidance)}</div>
    `;
  }

  showToast(message, type = 'normal') {
    const container = document.getElementById('toastContainer');
    const el = document.createElement('div');
    el.className = `toast-msg ${type}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s ease';
      setTimeout(() => el.remove(), 260);
    }, 2800);
  }
}

function downloadTextFile(content, filename, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2500);
}

function escapeHTML(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

window.addEventListener('DOMContentLoaded', () => {
  window.caliApp = new CalisthenicsApp();
});
