/**
 * 乾淨無個資的 8 週徒手增肌標準課表模板與動作知識庫
 * 注意：本檔案會隨靜態網頁部署，絕不包含任何個人歷史紀錄、個人備註、試算表 ID 或金鑰。
 */

export const EXERCISE_ORDER = [
  '正手引體向上',
  '標準伏地挺身',
  '徒手深蹲',
  '單杠懸垂抬膝／舉腿'
];

export const EXERCISES_META = {
  '正手引體向上': {
    shortName: '引體向上',
    muscle: '背闊肌、上背',
    muscleGroup: '背部拉系',
    color: '#38bdf8',
    restOptions: [90, 105, 120],
    defaultRest: 105,
    tempoMode: 'eccentric4s',
    tempoLabel: '4 秒慢放讀秒',
    goldenCue: '握距略寬於肩｜底部放直 → 先沉肩遠離耳朵 → 手肘往腰側插、挺胸找槓｜雙腳併攏微往前收、不交叉',
    variants: ['標準正手', '補2下4秒慢放', '底部微停1秒', '+2kg背包', '彈力帶輔助'],
    cues: [
      '起拉前先「沉肩（肩胛骨下壓）」啟動背闊肌，避免只靠二頭肌硬拉。',
      '呼吸節奏：上拉吐氣、下放吸氣；頂點挺胸夾背兼顧中上背。',
      '每組保留規定餘力、嚴禁甩動借力，離心下放控制張力。'
    ]
  },
  '標準伏地挺身': {
    shortName: '伏地挺身',
    muscle: '胸大肌、前三角、三頭',
    muscleGroup: '上肢推系',
    color: '#a3e635',
    restOptions: [60, 90, 120],
    defaultRest: 90,
    tempoMode: '3-1-1',
    tempoLabel: '3-1-1 節奏器',
    goldenCue: '前兩組穩配速、休滿 90 秒｜下放 3 秒吸氣、推起吐氣',
    variants: ['腳墊高20cm', '平地標準', '雙手墊書加大行程', '腳墊高+墊書', '+3kg背包', '+5kg背包'],
    cues: [
      '核心收緊、骨盆微後傾夾臀，從頭到腳跟呈一直線不塌腰。',
      '嚴格 3-1-1 節奏：下放吸氣 3 秒 → 胸微觸地停頓 1 秒 → 推起吐氣 1 秒。',
      '手肘與軀幹呈約 45° 箭頭夾角，推起時保持肩胛穩定。'
    ]
  },
  '徒手深蹲': {
    shortName: '徒手深蹲',
    muscle: '股四頭肌、臀大肌',
    muscleGroup: '下肢腿臀',
    color: '#a78bfa',
    restOptions: [60, 90, 120],
    defaultRest: 90,
    tempoMode: '3-1-1',
    tempoLabel: '3-1-1 節奏器',
    goldenCue: '全程 3-1-1 蹲至大腿平行｜第 5 週起可逐步加上負重背包（於備註記錄 kg）',
    variants: ['標準徒手', '底部停頓1秒', '底部停頓2秒', '1.5倍深蹲', '+3kg背包', '+5kg背包', '扶單槓單腿深蹲'],
    cues: [
      '雙腳與肩同寬或略寬，膝蓋全程朝腳尖方向推進，起身絕不內扣。',
      '下放吸氣 3 秒蹲至大腿與地面平行，底部完全停頓消除牽張反射。',
      '起身吐氣全腳掌踩穩地面，頂點夾臀穩定骨盆。'
    ]
  },
  '單杠懸垂抬膝／舉腿': {
    shortName: '懸垂抬膝',
    muscle: '下腹、核心、前臂',
    muscleGroup: '核心前臂',
    color: '#fbbf24',
    restOptions: [45, 60, 90],
    defaultRest: 60,
    tempoMode: '3-1-1',
    tempoLabel: '3秒慢放節奏',
    goldenCue: '次數先鎖 10–12 下，重質不重量｜骨盆主動上捲＋下放慢 2–3 秒｜抬腿吐氣、放下吸氣',
    variants: ['懸垂屈膝至水平', '骨盆主動上捲', '微屈腿舉腿', '直腿舉至水平+', '替代：地板反向捲腹'],
    cues: [
      '增肌關鍵在「骨盆主動後傾上捲（屁股往前上方捲）」，而非只抬大腿練到髖屈肌。',
      '上捲時徹底吐氣排空腹部、下放 3 秒吸氣控制身體不晃動。',
      '防腹脹提醒：建議與正餐間隔 1.5～2 小時；若懸垂胃部壓迫不適，可改做地板仰臥反向捲腹。'
    ]
  }
};

export const WARMUP_CHECKLIST = [
  { id: 'wrist', title: '手腕四向繞環 ＋ 掌根壓地伸展', detail: '左右與前後輕壓 30 秒，保護伏地挺身與單槓握持腕關節' },
  { id: 'scapula', title: '單槓被動懸垂 ＋ 肩胛下壓啟動 × 8 下', detail: '手肘打直不彎，只做沉肩與放鬆，喚醒背闊肌與肩袖穩定' },
  { id: 'hip', title: '深蹲到底開髖搖擺（Prying Squat）30 秒', detail: '手肘輕頂膝蓋內側左右微移，打開踝關節與髖關節活動度' },
  { id: 'push', title: '上斜或跪姿熱身伏地挺身 × 8 下', detail: '慢速感受胸大肌與前三角肌充血，不求疲勞' }
];

export const RIR_OPTIONS = [
  { id: 'rir3', short: '輕鬆', label: '輕鬆 (RIR 3+)', noteText: '輕鬆(RIR 3+)', tone: 'easy' },
  { id: 'rir2', short: '留2下', label: '留 2 下 (RIR 2)', noteText: 'RIR 2', tone: 'good' },
  { id: 'rir1', short: '留1下', label: '留 1 下 (RIR 1)', noteText: 'RIR 1', tone: 'good' },
  { id: 'rir0', short: '剛好力竭', label: '剛好力竭 (RIR 0)', noteText: '剛好力竭', tone: 'hard' },
  { id: 'fail', short: '力竭掉數', label: '力竭未達標', noteText: '力竭掉次數', tone: 'max' }
];

export const FEELING_CHIPS = [
  // 體能與發力狀態（單選互斥 group: 'energy' — 避免同時出現「發力感很好」與「力不從心」）
  { id: 'pump_great', label: '發力感很好', category: 'positive', group: 'energy', groupLabel: '發力與體能（單選）' },
  { id: 'tired', label: '力不從心', category: 'caution', group: 'energy', groupLabel: '發力與體能（單選）' },

  // 肌肉疲勞度（單選互斥 group: 'soreness' — 避免同時出現「微酸可控」與「肌肉酸痛」）
  { id: 'mild_sore', label: '微酸可控', category: 'neutral', group: 'soreness', groupLabel: '肌肉感受（單選）' },
  { id: 'muscle_sore', label: '肌肉酸痛', category: 'caution', group: 'soreness', groupLabel: '肌肉感受（單選）' },

  // 呼吸與腸胃狀態（單選互斥 group: 'comfort'）
  { id: 'breath_ok', label: '呼吸順暢', category: 'positive', group: 'comfort', groupLabel: '呼吸與腸胃（單選）' },
  { id: 'stomach', label: '肚子漲／不適', category: 'caution', group: 'comfort', groupLabel: '呼吸與腸胃（單選）' },

  // 動作節奏執行（可搭配勾選）
  { id: 'tempo_ok', label: '標準 3-1-1', category: 'positive', group: null, groupLabel: '節奏與慢放執行' },
  { id: 'eccentric_done', label: '已補慢放', category: 'positive', group: null, groupLabel: '節奏與慢放執行' }
];

/**
 * 清理並強制執行體感標籤互斥規則（同一個 group 只保留最後選取的一項）
 */
export function sanitizeFeelings(feelingIds = []) {
  if (!Array.isArray(feelingIds)) return [];
  const validMap = new Map(FEELING_CHIPS.map((c) => [c.id, c]));
  const groupWinner = new Map();
  const ordered = [];

  for (const id of feelingIds) {
    const chip = validMap.get(id);
    if (!chip) continue;
    if (chip.group) {
      groupWinner.set(chip.group, id);
    }
    if (!ordered.includes(id)) {
      ordered.push(id);
    }
  }

  return ordered.filter((id) => {
    const chip = validMap.get(id);
    if (!chip) return false;
    if (chip.group && groupWinner.get(chip.group) !== id) return false;
    return true;
  });
}

export const PROGRAM_PHASES = [
  {
    phase: '第 1–2 週｜適應喚醒',
    goal: '建立標準動作軌跡、呼吸配合與 3-1-1 離心控制神經連結',
    items: {
      '正手引體向上': '5 組 × 2 下標準（不做慢放，留 2 下餘力）',
      '標準伏地挺身': '4 組 × 10–12 下（3-1-1 節奏）',
      '徒手深蹲': '4 組 × 15 下（3-1-1 節奏，大腿與地面平行）',
      '單杠懸垂抬膝／舉腿': '3 組 × 10 下（屈膝至水平，控制不晃）'
    }
  },
  {
    phase: '第 3–4 週｜容量累積',
    goal: '穩定拉高總訓練容量與張力時間（TUT），引體加入離心慢放補強',
    items: {
      '正手引體向上': '5 組 × 2–3 下標準（最後 1 組後補 2 下 4 秒慢放）',
      '標準伏地挺身': '4 組 × 10–12 下（雙腳墊高 20 公分，3-1-1 節奏）',
      '徒手深蹲': '4 組 × 18–20 下（3-1-1 節奏，底部停頓 1 秒）',
      '單杠懸垂抬膝／舉腿': '3 組 × 12–15 下（骨盆主動上捲）'
    }
  },
  {
    phase: '第 5–6 週｜難度升級',
    goal: '升級力臂角度、動作行程與底部停頓秒數，給予高強度肌肥大刺激',
    items: {
      '正手引體向上': '4 組 × 3–4 下標準（最後 1 組後補 2 下慢放，底部微停 1 秒）',
      '標準伏地挺身': '4 組 × 12–15 下（雙腳墊高 20–30 公分，或加雙手墊書加大行程，3-1-1）',
      '徒手深蹲': '4 組 × 15–18 下（1.5 倍深蹲或背 3–5 公斤背包，底部停頓 2 秒）',
      '單杠懸垂抬膝／舉腿': '3 組 × 10–12 下（改微屈腿舉腿，下放 3 秒）'
    }
  },
  {
    phase: '第 7–8 週｜高峰與減量驗收',
    goal: '第 7 週高峰衝刺；第 8 週前兩次減量排除疲勞，第 3 次執行引體 AMRAP 驗收',
    items: {
      '正手引體向上': 'W7：5 組 × 4 下（高峰衝刺）｜W8 前 2 次：減量 3 組 × 2–3 下｜W8 第 3 次：單組最大次數（AMRAP）極限驗收',
      '標準伏地挺身': 'W7：4 組 × 12–15 下（腳墊高或背 3–5 公斤背包）｜W8：減量 2–3 組 × 10 下（留 3 下餘力）',
      '徒手深蹲': 'W7：4 組 × 18–20 下（負重或扶單槓單腿深蹲每邊 6–8 下）｜W8：減量 2–3 組 × 12–15 下（留 3 下餘力）',
      '單杠懸垂抬膝／舉腿': 'W7：3 組 × 10–12 下（盡量直腿舉至水平以上）｜W8：減量 2 組 × 8–10 下（留 3 下餘力）'
    }
  }
];

export const PROGRAM_RULES = [
  {
    title: '節奏代號（3-1-1）',
    body: '代表「離心下放 3 秒、底部停頓 1 秒、向心發力 1 秒」。增肌關鍵在於延長肌肉處於張力下的時間（TUT），底部微停以消除牽張反射借力。'
  },
  {
    title: '雙重漸進原則',
    body: '每週先增加各組次數，直到所有組數皆能以標準節奏達到目標次數上限，才於下一階段增加難度（墊高、墊書、負重）；若卡關則維持原規格，每次比上次多累積 1–2 下總次數。'
  },
  {
    title: '第 8 週減量與 AMRAP 驗收',
    body: '第 8 週前 2 次組數調降至 2–3 組並保留 3 下餘力，積極排除神經與肌肉累積疲勞；第 3 次進行「標準正手引體向上」單組極限次數（AMRAP）驗收。'
  },
  {
    title: '48 小時恢復與營養基石',
    body: '每次訓練日之間需間隔至少 48 小時休息；每日攝取體重 1.6–2.2 倍（公克）優質蛋白質，並維持每晚 7–8 小時深層睡眠，促進超量恢復。'
  }
];

/**
 * 產生乾淨空白的 8 週 × 3 次 × 4 動作 = 96 筆預設課表（未綁定雲端前可離線直接使用）
 */
export function generateCleanTemplateRows() {
  const rows = [];
  let rowNumber = 2;

  for (let w = 1; w <= 8; w++) {
    for (let s = 1; s <= 3; s++) {
      for (const exercise of EXERCISE_ORDER) {
        rows.push({
          rowNumber: rowNumber++,
          week: `第 ${w} 週`,
          session: `第 ${s} 次`,
          date: '',
          exercise,
          target: getTemplateTarget(w, s, exercise),
          sets: [null, null, null, null, null],
          total: 0,
          status: '未開始',
          note: ''
        });
      }
    }
  }
  return rows;
}

function getTemplateTarget(week, session, exercise) {
  if (week <= 2) return PROGRAM_PHASES[0].items[exercise];
  if (week <= 4) return PROGRAM_PHASES[1].items[exercise];
  if (week <= 6) return PROGRAM_PHASES[2].items[exercise];
  if (week === 7) {
    const w7 = {
      '正手引體向上': '5 組 × 4 下標準（或 4 組 × 4–5 下，高峰衝刺）',
      '標準伏地挺身': '4 組 × 12–15 下（腳墊高或背 3–5 公斤背包）',
      '徒手深蹲': '4 組 × 18–20 下（負重背包或扶單杠練輔助單腿深蹲每邊 6–8 下）',
      '單杠懸垂抬膝／舉腿': '3 組 × 10–12 下（盡量直腿舉至水平以上）'
    };
    return w7[exercise];
  }
  // 第 8 週減量與驗收
  if (exercise === '正手引體向上' && session === 3) {
    return '標準正手引體向上單組最大次數（AMRAP）極限驗收';
  }
  const w8 = {
    '正手引體向上': '減量 3 組 × 2–3 下標準（留 3 下餘力）',
    '標準伏地挺身': '減量 2–3 組 × 10 下（留 3 下餘力）',
    '徒手深蹲': '減量 2–3 組 × 12–15 下（標準徒手深蹲，留 3 下餘力）',
    '單杠懸垂抬膝／舉腿': '減量 2 組 × 8–10 下（留 3 下餘力）'
  };
  return w8[exercise];
}
