/**
 * 8 週徒手增肌進度表（課表 A）— iPhone PWA 雙向安全同步腳本 (Code.gs)
 *
 * 【安裝與綁定步驟（約 2 分鐘）】
 * 1. 打開你的「8 週徒手增肌進度表（課表 A）」Google 試算表（維持私人不公開即可！）
 * 2. 點選上方選單「擴充功能 (Extensions)」>「Apps Script」
 * 3. 清空編輯器原本的程式碼，將本檔案完整貼上
 * 4. 修改下方第 16 行的 SYNC_SECRET_KEY，換成你自己設定的專屬通行密碼（至少 8 碼）
 * 5. 點選右上角「部署 (Deploy)」>「新增部署作業 (New deployment)」
 *    - 選取類型（齒輪圖示）：「網頁應用程式 (Web app)」
 *    - 執行身分 (Execute as)：「我 (Me)」
 *    - 誰可以存取 (Who has access)：「所有人 (Anyone)」（放心，無通行密碼者會被立即擋下）
 * 6. 點選「部署」並完成授權，複製產生的「網頁應用程式網址 (https://script.google.com/macros/s/.../exec)」
 * 7. 打開 iPhone PWA 的「課表與同步」分頁，貼上網址與你的專屬通行密碼，即可安全雙向同步！
 */

const SYNC_SECRET_KEY = '請改成你自訂的專屬通行密碼'; // <-- 部署前請務必修改此行！
const LOG_SHEET_NAME = '訓練紀錄表';
const OVERVIEW_SHEET_NAME = '8週進度總覽';

/**
 * GET 請求絕不回傳任何個人資料（防止網址意外曝光時洩漏紀錄）
 */
function doGet() {
  return jsonOutput({
    ok: true,
    service: 'Calisthenics PWA Private Sync Bridge',
    authRequired: true,
    message: '此端點受私密金鑰保護，請透過 PWA 以 HTTPS POST 同步。'
  });
}

/**
 * 統一以 HTTPS POST (Content-Type: text/plain;charset=utf-8) 傳輸，
 * 既能避開 iOS Safari CORS 預檢阻擋，又能將通行密碼保護於加密封包內。
 */
function doPost(e) {
  try {
    if (!SYNC_SECRET_KEY || SYNC_SECRET_KEY === '請改成你自訂的專屬通行密碼') {
      return jsonOutput({
        ok: false,
        error: '請先在 Apps Script (Code.gs 第 16 行) 設定你自訂的 SYNC_SECRET_KEY 並重新部署新版本！'
      });
    }

    const rawBody = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    const body = JSON.parse(rawBody);

    if (!body || typeof body.secret !== 'string' || !constantTimeEquals(body.secret, SYNC_SECRET_KEY)) {
      return jsonOutput({
        ok: false,
        error: '通行密碼驗證失敗，拒絕存取。'
      });
    }

    const action = body.action || 'pull';
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    if (!ss) {
      return jsonOutput({
        ok: false,
        error: '找不到綁定的試算表，請確認你是從試算表「擴充功能 > Apps Script」建立此腳本。'
      });
    }

    if (action === 'ping') {
      return jsonOutput({
        ok: true,
        title: ss.getName(),
        serverTime: new Date().toISOString()
      });
    }

    if (action === 'pull') {
      return jsonOutput(readAllData(ss));
    }

    if (action === 'push') {
      const lock = LockService.getScriptLock();
      lock.waitLock(10000);
      try {
        const updates = Array.isArray(body.updates) ? body.updates : [];
        const appliedCount = applyRowUpdates(ss, updates);
        SpreadsheetApp.flush();
        const fresh = readAllData(ss);
        fresh.appliedCount = appliedCount;
        return jsonOutput(fresh);
      } finally {
        lock.releaseLock();
      }
    }

    return jsonOutput({ ok: false, error: '不支援的操作類型: ' + action });
  } catch (err) {
    return jsonOutput({
      ok: false,
      error: '伺服器執行錯誤: ' + (err && err.message ? err.message : String(err))
    });
  }
}

/**
 * 讀取「訓練紀錄表」全部 96 筆紀錄與「8週進度總覽」標題資訊
 * 使用 getDisplayValues() 讀取日期字串，徹底避免時區轉換造成日期偏移 ±1 天
 */
function readAllData(ss) {
  const logSheet = ss.getSheetByName(LOG_SHEET_NAME);
  if (!logSheet) {
    throw new Error('找不到分頁「' + LOG_SHEET_NAME + '」');
  }

  const lastRow = logSheet.getLastRow();
  const rows = [];

  if (lastRow >= 2) {
    const numRows = lastRow - 1;
    const rawValues = logSheet.getRange(2, 1, numRows, 13).getValues();
    const displayValues = logSheet.getRange(2, 1, numRows, 13).getDisplayValues();

    for (let i = 0; i < numRows; i++) {
      const raw = rawValues[i];
      const disp = displayValues[i];
      const exercise = String(disp[3] || '').trim();
      if (!exercise) continue;

      const sets = [];
      for (let c = 5; c <= 9; c++) {
        const val = raw[c];
        if (val === '' || val === null || val === undefined) {
          sets.push(null);
        } else {
          const n = Number(val);
          sets.push(Number.isFinite(n) ? n : null);
        }
      }

      const totalNum = Number(raw[10]);
      rows.push({
        rowNumber: i + 2,
        week: String(disp[0] || '').trim(),
        session: String(disp[1] || '').trim(),
        date: String(disp[2] || '').trim(),
        exercise: exercise,
        target: String(disp[4] || '').trim(),
        sets: sets,
        total: Number.isFinite(totalNum) ? totalNum : 0,
        status: String(disp[11] || '未開始').trim() || '未開始',
        note: String(disp[12] || '')
      });
    }
  }

  let overviewMeta = { title: ss.getName(), subtitle: '', phases: [] };
  const ovSheet = ss.getSheetByName(OVERVIEW_SHEET_NAME);
  if (ovSheet && ovSheet.getLastRow() >= 5) {
    const ovDisp = ovSheet.getRange(1, 1, 9, 7).getDisplayValues();
    overviewMeta = {
      title: ovDisp[0][0] || ss.getName(),
      subtitle: ovDisp[1][0] || '',
      phaseHeaders: ovDisp[4].slice(3, 7)
    };
  }

  return {
    ok: true,
    syncedAt: new Date().toISOString(),
    overview: overviewMeta,
    rows: rows
  };
}

/**
 * 精準寫入「訓練紀錄表」：
 * - 只寫入 F:J（第 1~5 組正式次數）與 L:M（完成狀態、備註）
 * - 絕不觸碰 K 欄（保留 =SUM(F:J) 公式與總覽連動統計！）
 */
function applyRowUpdates(ss, updates) {
  if (!updates.length) return 0;
  const logSheet = ss.getSheetByName(LOG_SHEET_NAME);
  if (!logSheet) {
    throw new Error('找不到分頁「' + LOG_SHEET_NAME + '」');
  }

  const lastRow = logSheet.getLastRow();
  if (lastRow < 2) return 0;

  const numRows = lastRow - 1;
  const idCols = logSheet.getRange(2, 1, numRows, 4).getDisplayValues();

  // 建立 (週次|次別|動作) -> rowNumber 對照表，雙重校驗避免寫錯列
  const lookup = {};
  for (let i = 0; i < numRows; i++) {
    const key = [
      String(idCols[i][0] || '').trim(),
      String(idCols[i][1] || '').trim(),
      String(idCols[i][3] || '').trim()
    ].join('|');
    lookup[key] = i + 2;
  }

  let count = 0;
  for (let u = 0; u < updates.length; u++) {
    const item = updates[u];
    if (!item) continue;

    let targetRow = Number(item.rowNumber);
    const matchKey = [
      String(item.week || '').trim(),
      String(item.session || '').trim(),
      String(item.exercise || '').trim()
    ].join('|');

    // 優先確認 rowNumber 該列動作名稱是否吻合；若不吻合則以鍵值查找
    if (
      !Number.isInteger(targetRow) ||
      targetRow < 2 ||
      targetRow > lastRow ||
      String(idCols[targetRow - 2][3] || '').trim() !== String(item.exercise || '').trim()
    ) {
      targetRow = lookup[matchKey];
    }

    if (!targetRow) continue;

    // 1. 寫入 F:J (第 6~10 欄：第 1~5 組次數)
    if (Array.isArray(item.sets)) {
      const cleanSets = [0, 1, 2, 3, 4].map(function (idx) {
        const v = item.sets[idx];
        if (v === null || v === undefined || v === '') return '';
        const n = Number(v);
        return Number.isFinite(n) && n >= 0 ? n : '';
      });
      logSheet.getRange(targetRow, 6, 1, 5).setValues([cleanSets]);
    }

    // 2. 寫入 L:M (第 12~13 欄：完成狀態、備註) — 跳過第 11 欄 K 欄公式！
    const validStatuses = { '已完成': true, '調整／跳過': true, '未開始': true };
    const statusVal = validStatuses[item.status] ? item.status : '未開始';
    const noteVal = item.note !== undefined && item.note !== null ? String(item.note) : '';
    logSheet.getRange(targetRow, 12, 1, 2).setValues([[statusVal, noteVal]]);

    count++;
  }

  return count;
}

function constantTimeEquals(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  let diff = a.length ^ b.length;
  const maxLen = Math.max(a.length, b.length);
  for (let i = 0; i < maxLen; i++) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

function jsonOutput(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
