/**
 * iPhone Safari 計時與音效引擎：
 * 1. Web Audio API 零外部音檔合成器（打卡音效、倒數最後 3 秒提示、休息結束雙響鈴、PR 慶祝號角、3-1-1 / 4秒慢放節拍）
 * 2. 時間戳校準（Date.now()）防鎖屏掉秒組間休息計時器（持久化至 localStorage，重整或鎖屏回來自動校準）
 * 3. 3-1-1 增肌節奏輔助器 & 4 秒離心慢放讀秒器
 * 4. 單場訓練總耗時碼錶 & Screen Wake Lock 防螢幕休眠管理
 */

const REST_STORAGE_KEY = 'cali_pwa_v1_active_rest';
const WORKOUT_TIMER_KEY = 'cali_pwa_v1_workout_timer';
const SOUND_PREF_KEY = 'cali_pwa_v1_sound_enabled';

class SoundSynthesizer {
  constructor() {
    this.ctx = null;
    this.enabled = localStorage.getItem(SOUND_PREF_KEY) !== 'false';
    this._bindUnlock();
  }

  _bindUnlock() {
    const unlock = () => {
      this.ensureContext();
    };
    window.addEventListener('touchstart', unlock, { passive: true, once: false });
    window.addEventListener('click', unlock, { passive: true, once: false });
  }

  ensureContext() {
    if (!this.enabled) return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx) {
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  setEnabled(flag) {
    this.enabled = Boolean(flag);
    localStorage.setItem(SOUND_PREF_KEY, String(this.enabled));
    if (this.enabled) this.playTone(660, 0.08, 'sine', 0.12);
  }

  playTone(freq, duration = 0.12, type = 'sine', volume = 0.18, delay = 0) {
    if (!this.enabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(volume, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  playSetComplete() {
    this.playTone(523.25, 0.09, 'triangle', 0.18, 0);    // C5
    this.playTone(659.25, 0.14, 'triangle', 0.20, 0.08); // E5
  }

  playPRCelebration() {
    this.playTone(523.25, 0.10, 'triangle', 0.20, 0);     // C5
    this.playTone(659.25, 0.10, 'triangle', 0.20, 0.09);  // E5
    this.playTone(783.99, 0.10, 'triangle', 0.22, 0.18);  // G5
    this.playTone(1046.5, 0.28, 'triangle', 0.25, 0.27);  // C6
  }

  playCountdownPip() {
    this.playTone(440, 0.07, 'sine', 0.14, 0);
  }

  playRestFinished() {
    // 雙響明亮提醒音（穿透環境背景音）
    this.playTone(880, 0.16, 'sine', 0.26, 0);
    this.playTone(1174.66, 0.24, 'sine', 0.28, 0.18);
    this.playTone(880, 0.16, 'sine', 0.26, 0.52);
    this.playTone(1174.66, 0.30, 'sine', 0.30, 0.70);
  }

  playDeadHangComplete() {
    // 輕柔雙音收尾提示（自然垂吊完成）
    this.playTone(587.33, 0.18, 'sine', 0.20, 0);    // D5
    this.playTone(880, 0.32, 'sine', 0.22, 0.20);    // A5
  }

  playTempoCue(kind) {
    if (kind === 'eccentric') {
      this.playTone(392, 0.09, 'sine', 0.16, 0); // G4 低沉下放節拍
    } else if (kind === 'hold') {
      this.playTone(523.25, 0.14, 'triangle', 0.18, 0); // C5 停頓鎖定
    } else if (kind === 'concentric') {
      this.playTone(783.99, 0.16, 'triangle', 0.24, 0); // G5 發力推拉
    } else if (kind === 'ready') {
      this.playTone(440, 0.07, 'sine', 0.10, 0);
    }
  }
}

export const soundFX = new SoundSynthesizer();

/**
 * 螢幕常亮鎖定（iOS 16.4+ Safari / 主畫面 Web App 支援）
 */
class ScreenWakeLockManager {
  constructor() {
    this.sentinel = null;
    this.shouldKeepAwake = false;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.shouldKeepAwake) {
        this.acquire();
      }
    });
  }

  async acquire() {
    this.shouldKeepAwake = true;
    if (!('wakeLock' in navigator)) return false;
    try {
      if (this.sentinel && !this.sentinel.released) return true;
      this.sentinel = await navigator.wakeLock.request('screen');
      return true;
    } catch {
      return false;
    }
  }

  async release() {
    this.shouldKeepAwake = false;
    if (this.sentinel) {
      try {
        await this.sentinel.release();
      } catch {}
      this.sentinel = null;
    }
  }
}

export const wakeLock = new ScreenWakeLockManager();

/**
 * 防鎖屏掉秒的組間休息計時器
 */
export class RestTimerController {
  constructor(onUpdate, onComplete) {
    this.onUpdate = onUpdate;
    this.onComplete = onComplete;
    this.state = null; // { endTime, totalSec, label, rowKey, setIndex, minimized }
    this.intervalId = null;
    this.lastPipSec = null;

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.state) {
        this._tick();
      }
    });

    this._restoreFromStorage();
  }

  start(seconds, meta = {}) {
    const now = Date.now();
    this.state = {
      endTime: now + seconds * 1000,
      totalSec: seconds,
      label: meta.label || '組間休息',
      rowKey: meta.rowKey || '',
      setIndex: meta.setIndex ?? null,
      minimized: Boolean(meta.minimized)
    };
    this.lastPipSec = null;
    this._persist();
    wakeLock.acquire();
    this._startLoop();
    this._tick();
  }

  adjust(deltaSeconds) {
    if (!this.state) return;
    const now = Date.now();
    const newEnd = Math.max(now + 1000, this.state.endTime + deltaSeconds * 1000);
    this.state.endTime = newEnd;
    this.state.totalSec = Math.max(this.state.totalSec, Math.ceil((newEnd - now) / 1000));
    this.lastPipSec = null;
    this._persist();
    this._tick();
  }

  setMinimized(minimized) {
    if (!this.state) return;
    this.state.minimized = Boolean(minimized);
    this._persist();
    this._tick();
  }

  setRirContextCleared() {
    if (!this.state) return;
    this._persist();
    this._tick();
  }

  skip() {
    this._clearLoop();
    this.state = null;
    localStorage.removeItem(REST_STORAGE_KEY);
    this.onUpdate(null);
  }

  _startLoop() {
    this._clearLoop();
    this.intervalId = window.setInterval(() => this._tick(), 200);
  }

  _clearLoop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  _tick() {
    if (!this.state) return;
    const remainingMs = this.state.endTime - Date.now();
    const remainingSec = Math.max(0, Math.ceil(remainingMs / 1000));

    if (remainingSec > 0 && remainingSec <= 3 && this.lastPipSec !== remainingSec) {
      this.lastPipSec = remainingSec;
      soundFX.playCountdownPip();
    }

    if (remainingMs <= 0) {
      const finishedMeta = { ...this.state };
      this._clearLoop();
      this.state = null;
      localStorage.removeItem(REST_STORAGE_KEY);
      soundFX.playRestFinished();
      this._trySystemNotification(finishedMeta);
      this.onUpdate(null);
      if (this.onComplete) this.onComplete(finishedMeta);
      return;
    }

    const progress = Math.max(0, Math.min(1, remainingMs / (this.state.totalSec * 1000)));
    this.onUpdate({
      ...this.state,
      remainingSec,
      formatted: formatMMSS(remainingSec),
      progress
    });
  }

  _trySystemNotification(meta) {
    if ('Notification' in window && Notification.permission === 'granted' && document.visibilityState !== 'visible') {
      try {
        new Notification('休息時間到！準備下一組 💪', {
          body: `${meta.label} 休息結束，可以開始下一組訓練了。`,
          silent: false
        });
      } catch {}
    }
  }

  _persist() {
    if (this.state) {
      localStorage.setItem(REST_STORAGE_KEY, JSON.stringify(this.state));
    }
  }

  _restoreFromStorage() {
    try {
      const raw = localStorage.getItem(REST_STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (saved && saved.endTime > Date.now()) {
        this.state = saved;
        wakeLock.acquire();
        this._startLoop();
        this._tick();
      } else {
        localStorage.removeItem(REST_STORAGE_KEY);
      }
    } catch {
      localStorage.removeItem(REST_STORAGE_KEY);
    }
  }
}

/**
 * 3-1-1 增肌節奏輔助器 & 4 秒離心慢放讀秒器
 */
export class TempoPacerController {
  constructor(onTick) {
    this.onTick = onTick;
    this.timerId = null;
    this.active = false;
    this.mode = '3-1-1'; // '3-1-1' | 'eccentric4s'
    this.repCount = 0;
    this.stepIndex = 0;
  }

  getSequence(mode) {
    if (mode === 'eccentric4s') {
      // 引體向上 4 秒離心慢放專用序列
      return [
        { phase: '準備上槓到頂點', sub: '踩椅或跳上槓頂下巴過槓', cue: 'ready', count: '預備', pct: 100, color: '#94a3b8' },
        { phase: '離心慢放 (4s)', sub: '嚴格控制下放速度', cue: 'eccentric', count: '4', pct: 85, color: '#38bdf8' },
        { phase: '離心慢放 (4s)', sub: '保持背闊肌張力', cue: 'eccentric', count: '3', pct: 60, color: '#38bdf8' },
        { phase: '離心慢放 (4s)', sub: '手肘緩慢伸展', cue: 'eccentric', count: '2', pct: 35, color: '#38bdf8' },
        { phase: '離心慢放 (4s)', sub: '到底完全懸垂', cue: 'hold', count: '1', pct: 10, color: '#a3e635', endRep: true }
      ];
    }

    // 標準 3-1-1 增肌節奏序列（每一下共 5 秒 TUT + 1 秒頂點換氣穩定）
    return [
      { phase: '離心下放 (3s)', sub: '吸氣慢放・控制張力', cue: 'eccentric', count: '3', pct: 80, color: '#38bdf8' },
      { phase: '離心下放 (3s)', sub: '吸氣慢放・穩定核心', cue: 'eccentric', count: '2', pct: 50, color: '#38bdf8' },
      { phase: '離心下放 (3s)', sub: '即將到底', cue: 'eccentric', count: '1', pct: 20, color: '#38bdf8' },
      { phase: '底部停頓 (1s)', sub: '完全靜止・消除反彈借力', cue: 'hold', count: 'HOLD', pct: 5, color: '#fbbf24' },
      { phase: '向心發力 (1s)', sub: '吐氣爆發推拉！', cue: 'concentric', count: 'UP!', pct: 100, color: '#a3e635', endRep: true },
      { phase: '頂點換氣 (1s)', sub: '鎖定姿勢準備下一下', cue: 'ready', count: '穩', pct: 100, color: '#94a3b8' }
    ];
  }

  toggle(mode = '3-1-1') {
    if (this.active && this.mode === mode) {
      this.stop();
      return false;
    }
    this.start(mode);
    return true;
  }

  start(mode = '3-1-1') {
    this.stop();
    this.mode = mode;
    this.active = true;
    this.repCount = 0;
    this.stepIndex = 0;
    wakeLock.acquire();

    const runStep = () => {
      if (!this.active) return;
      const seq = this.getSequence(this.mode);
      const step = seq[this.stepIndex];
      soundFX.playTempoCue(step.cue);

      if (step.endRep) {
        this.repCount += 1;
      }

      this.onTick({
        active: true,
        mode: this.mode,
        repCount: this.repCount,
        ...step
      });

      this.stepIndex = (this.stepIndex + 1) % seq.length;
    };

    runStep();
    this.timerId = window.setInterval(runStep, 1000);
  }

  stop() {
    this.active = false;
    if (this.timerId) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
    this.onTick({ active: false, mode: this.mode, repCount: this.repCount });
  }
}

/**
 * 單場訓練總耗時碼錶（開始第一組時自動啟動，按課次持久化）
 */
export class WorkoutDurationTracker {
  constructor(onTick) {
    this.onTick = onTick;
    this.intervalId = null;
    this.data = this._load();
    if (this.data && this.data.running) {
      this._startLoop();
    }
  }

  ensureStartedForSession(sessionKey) {
    if (this.data && this.data.sessionKey === sessionKey) {
      if (!this.data.running && !this.data.finished) {
        this.data.running = true;
        this.data.startedAt = Date.now() - (this.data.elapsedSec || 0) * 1000;
        this._save();
        this._startLoop();
      }
      return;
    }
    this.data = {
      sessionKey,
      startedAt: Date.now(),
      elapsedSec: 0,
      running: true,
      finished: false
    };
    this._save();
    wakeLock.acquire();
    this._startLoop();
  }

  finishSession(sessionKey) {
    if (!this.data || this.data.sessionKey !== sessionKey) return 0;
    const sec = this.getElapsedSec(sessionKey);
    this.data.elapsedSec = sec;
    this.data.running = false;
    this.data.finished = true;
    this._save();
    this._stopLoop();
    wakeLock.release();
    if (this.onTick) this.onTick(this.getSnapshot(sessionKey));
    return sec;
  }

  resetSession(sessionKey) {
    if (this.data && this.data.sessionKey === sessionKey) {
      this._stopLoop();
      this.data = null;
      localStorage.removeItem(WORKOUT_TIMER_KEY);
      if (this.onTick) this.onTick(null);
    }
  }

  getElapsedSec(sessionKey) {
    if (!this.data || this.data.sessionKey !== sessionKey) return 0;
    if (!this.data.running) return this.data.elapsedSec || 0;
    return Math.max(0, Math.floor((Date.now() - this.data.startedAt) / 1000));
  }

  getSnapshot(sessionKey) {
    if (!this.data || this.data.sessionKey !== sessionKey) return null;
    const sec = this.getElapsedSec(sessionKey);
    return {
      sessionKey,
      elapsedSec: sec,
      formatted: formatMMSS(sec),
      running: this.data.running,
      finished: this.data.finished
    };
  }

  _startLoop() {
    this._stopLoop();
    this.intervalId = window.setInterval(() => {
      if (this.data && this.onTick) {
        this.onTick(this.getSnapshot(this.data.sessionKey));
      }
    }, 1000);
  }

  _stopLoop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  _save() {
    if (this.data) {
      localStorage.setItem(WORKOUT_TIMER_KEY, JSON.stringify(this.data));
    }
  }

  _load() {
    try {
      const raw = localStorage.getItem(WORKOUT_TIMER_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }
}

/**
 * Dead Hang 自然垂吊收尾計時器（復用防鎖屏掉秒時間戳與 Wake Lock）
 */
export class DeadHangTimerController {
  constructor(onTick, onComplete) {
    this.onTick = onTick;
    this.onComplete = onComplete;
    this.intervalId = null;
    this.endTime = null;
    this.durationSec = 25;
    this.rowKey = null;
    this.lastPipSec = null;

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.endTime) {
        this._tick();
      }
    });
  }

  isRunning(rowKey = null) {
    if (!this.endTime) return false;
    return rowKey === null ? true : this.rowKey === rowKey;
  }

  start(seconds = 25, rowKey = '') {
    this.stop(false);
    this.durationSec = Number(seconds) || 25;
    this.rowKey = rowKey;
    this.endTime = Date.now() + this.durationSec * 1000;
    this.lastPipSec = null;
    wakeLock.acquire();
    this.intervalId = window.setInterval(() => this._tick(), 150);
    this._tick();
  }

  stop(emit = true) {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    const prevKey = this.rowKey;
    this.endTime = null;
    this.rowKey = null;
    this.lastPipSec = null;
    if (emit && this.onTick) {
      this.onTick({ active: false, rowKey: prevKey, remainingSec: 0, durationSec: this.durationSec });
    }
  }

  _tick() {
    if (!this.endTime) return;
    const remainingMs = this.endTime - Date.now();
    const remainingSec = Math.max(0, Math.ceil(remainingMs / 1000));

    if (remainingSec > 0 && remainingSec <= 3 && this.lastPipSec !== remainingSec) {
      this.lastPipSec = remainingSec;
      soundFX.playCountdownPip();
    }

    if (remainingMs <= 0) {
      const doneSec = this.durationSec;
      const doneKey = this.rowKey;
      this.stop(false);
      soundFX.playDeadHangComplete();
      if (this.onTick) {
        this.onTick({ active: false, rowKey: doneKey, remainingSec: 0, durationSec: doneSec, justCompleted: true });
      }
      if (this.onComplete) {
        this.onComplete(doneSec, doneKey);
      }
      return;
    }

    if (this.onTick) {
      this.onTick({
        active: true,
        rowKey: this.rowKey,
        remainingSec,
        durationSec: this.durationSec,
        progress: Math.max(0, Math.min(1, remainingMs / (this.durationSec * 1000)))
      });
    }
  }
}

export function formatMMSS(totalSeconds) {
  const s = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
