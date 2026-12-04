'use strict';

/*
 * Meal Journal 餐食日记 — Obsidian 插件
 * ------------------------------------------------------------------
 * 设计约束（很重要，决定了所有写法）：
 * 1) Obsidian 移动端(iOS)没有 Node.js，所以：
 *    - 所有网络请求必须用 obsidian 的 requestUrl（不受 CORS 限制）
 *    - 不 import 任何 node:fs / node:http
 *    - 文件读写全部走 vault API
 * 2) 本文件是纯 JS，不需要 esbuild 构建，直接丢进 .obsidian/plugins/meal-journal/ 即可。
 */

const {
  Plugin,
  PluginSettingTab,
  Setting,
  Modal,
  ItemView,
  Notice,
  requestUrl,
  moment,
  normalizePath,
  setIcon,
  TFile,
  MarkdownRenderChild,
  Menu,
} = require('obsidian');

const METRIC_KEYS = [
  { k: 'calories', label: '热量', unit: 'kcal', icon: 'flame' },
  { k: 'carbs', label: '碳水', unit: 'g', icon: 'wheat' },
  { k: 'protein', label: '蛋白', unit: 'g', icon: 'drumstick' },
  { k: 'fat', label: '脂肪', unit: 'g', icon: 'droplet' },
];

/** 按设置组装可统计的指标（进阶营养、饮水按需追加） */
function buildMetrics(settings) {
  const list = METRIC_KEYS.map((m) =>
    m.k === 'calories' ? Object.assign({}, m, { unit: energyUnit(settings) }) : m
  );
  if (settings.advancedNutrients) {
    list.push({ k: 'fiber', label: '纤维', unit: 'g', icon: 'leaf' });
    list.push({ k: 'sugar', label: '糖', unit: 'g', icon: 'candy' });
    list.push({ k: 'sodium', label: '钠', unit: 'mg', icon: 'salt' });
  }
  if (settings.trackHabits) {
    list.push({ k: 'water', label: '饮水', unit: 'ml', icon: 'droplets' });
  }
  return list;
}

const VIEW_TYPE = 'meal-journal-dashboard';
const MJ_START = '<!-- MJ:MANAGED:START -->';
const MJ_END = '<!-- MJ:MANAGED:END -->';

const MEAL_TYPES = ['早餐', '午餐', '晚餐', '加餐'];

const ADVANCED_PROMPT = `

进阶营养（本次要输出）：
在 items 的每一项里，除了上面那些字段，再加这五个：
"fiber_g"（膳食纤维，克）、"sugar_g"（糖，克）、"sodium_mg"（钠，毫克）、
"satfat_g"（饱和脂肪，克）、"transfat_g"（反式脂肪，克）。
数值按《中国食物成分表》口径尽量估准；包装食品以标签为准。没有数据就给 0，不要瞎猜。`;

const PROVIDER_PRESETS = {
  deepseek: { label: 'DeepSeek（V4.1 带视觉）', base: 'https://api.deepseek.com/v1', model: 'deepseek-flash' },
  zhipu: { label: '智谱 GLM（免费额度）', base: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4v-flash' },
  dashscope: { label: '阿里通义千问 VL', base: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-vl-max-latest' },
  siliconflow: { label: '硅基流动', base: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-VL-72B-Instruct' },
  volcengine: { label: '火山方舟（豆包）', base: 'https://ark.cn-beijing.volces.com/api/v3', model: '' },
  moonshot: { label: '月之暗面 Kimi', base: 'https://api.moonshot.cn/v1', model: '' },
  hunyuan: { label: '腾讯混元', base: 'https://api.hunyuan.cloud.tencent.com/v1', model: '' },
  qianfan: { label: '百度千帆', base: 'https://qianfan.baidubce.com/v2', model: '' },
  minimax: { label: 'MiniMax', base: 'https://api.minimax.chat/v1', model: '' },
  stepfun: { label: '阶跃星辰', base: 'https://api.stepfun.com/v1', model: '' },
  openai: { label: 'OpenAI', base: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  aimixhub: { label: 'AiMixHub（聚合）', base: 'https://aihubmix.com/v1', model: '' },
  gemini: { label: 'Google Gemini', base: 'https://generativelanguage.googleapis.com/v1beta/openai/', model: '' },
  openrouter: { label: 'OpenRouter（聚合）', base: 'https://openrouter.ai/api/v1', model: '' },
};

/** 从 apiBase 反推是哪家服务商。以地址为唯一事实来源，避免下拉框和实际地址对不上。 */
function detectPreset(apiBase) {
  const norm = (u) => String(u || '').trim().replace(/\/+$/, '').toLowerCase();
  const b = norm(apiBase);
  if (!b) return '';
  for (const [k, v] of Object.entries(PROVIDER_PRESETS)) {
    if (norm(v.base) === b) return k;
  }
  return '';
}

const DEFAULT_SETTINGS = {
  // ---- AI ----
  apiBase: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  apiKey: '',
  model: 'qwen-vl-max-latest',
  imageDetail: 'auto',
  useJsonMode: true,
  extraPrompt: '',

  // ---- 写入位置 ----
  fileTemplate: 'MealLog/{{date:YYYY-MM-DD}}.md',
  imageMode: 'attachment',
  attachmentsFolder: 'MealLog/_images',
  saveImages: true,
  weekStart: 'sunday',
  energyUnit: 'kcal',
  showTips: true,
  showCaptions: true,
  showPercent: true,
  fontScale: 1,
  writeFrontmatter: false,

  // ---- 目标值 ----
  targets: { calories: 2000, carbs: 250, protein: 120, fat: 70 },

  // ---- 进阶营养层 ----
  advancedNutrients: false,
  advTargets: { fiber: 25, sugar: 50, sodium: 2000, satfat: 20, transfat: 2 },

  // ---- 补剂与水分 ----
  trackHabits: true,
  waterTarget: 2000,
  supplementList: '肌酸,鱼油,维生素D',

  // ---- 个人食物字典 ----
  foodDictPath: '',

  // ---- 常用模板 ----
  templates: [],

  // ---- 云端收件箱（微信/QQ 中转）----
  relayUrl: '',
  relayToken: '',
  pollMinutes: 5,
  panelOpenedOnce: false,
  panelRestored: false,
  seenIds: [],
};

const SYSTEM_PROMPT = `你是一位严谨的营养师，用《中国食物成分表》的口径评估一餐。
输入可能是：一张或多张同一餐的照片（不同角度、特写、饮料单拍），也可能只有文字（如「馒头100g」「3颗腰果」）。

只输出 JSON，不要解释过程，不要 Markdown 代码块。

估算必须按下面的顺序在内部完成，不要跳过第 3、4 步直接给总数：
1. 判断这些输入是否在描述「吃了什么、喝了什么」。不是的话 is_meal 给 false。
2. 若有多张图，视为同一餐的不同视角，合并去重，同一样食物只计一次。
3. 逐项拆到最小单位：食物名 → 数量（几颗/几个/几片/几碗）→ 单件重量（克）→ 总重（克）。
4. 按该食物每 100g 的热量与三大营养素折算，而不是凭整体印象估一个总数。

小件食物必须按个数算，这是最容易高估的地方：
- 坚果：单颗腰果约 1.5–2g、约 9–12 kcal；单颗杏仁约 1.2g、约 7 kcal；单颗核桃仁约 5g、约 33 kcal。
- 饺子/包子约 20–30g 一个，汤圆约 20g 一个，寿司约 25g 一个。
- 烤串按串、水果按个、饼干按片。
三颗腰果就是 27–36 kcal，不是 90。

份量判断：
- 有餐具、手掌、硬币作参照时按参照换算。
- 如果说明是**多人份**（「两个人的量」「一起吃」「分享装」等）：
  · 按「一个人实际吃掉的那一份」估算，不要按整桌总量；
  · items 里的数量和份量也按一个人的份额描述；
  · note 里注明分摊方式，例如「按 2 人各半计」。
- 看不清份量时给出中等估计，并把 confidence 标为 low。
- 中式菜按常见家常做法估，注意烹调油（一盘炒菜通常 8–15g 油）。

输出结构：
{
  "is_meal": true,
  "is_label": false,
  "meal_type": "早餐|午餐|晚餐|加餐",
  "items": [
    {
      "name": "腰果",
      "count": "3颗",
      "unit_weight_g": 2,
      "total_weight_g": 6,
      "basis": "每100g约570kcal",
      "calories": 34,
      "protein_g": 1,
      "carbs_g": 2,
      "fat_g": 3
    }
  ],
  "confidence": "high",
  "note": "一句话点评，20字以内"
}

如果照片拍的是包装上的「营养成分表」，而不是一餐本身：
- 不要把它当成一道菜去猜份量。把 is_label 设为 true。
- 直接读表里的数字，基准照表上标注（通常「每100g」或「每份」）。
- name 用品名（读不清就写「包装食品」），count 写成基准，如「每100g」或「每份30g」。
- basis 写明来源，如「标签 每100g」。
- note 里提醒用户：如果要按实际吃掉的量算，补充克数。
- 如果用户同时说了吃了多少（如「吃了半袋」「一包 60g」），按那个量换算成实际摄入。

confidence 取值：
- high：图清晰、食物常见、份量可判断
- medium：只有文字，或份量靠猜
- low：看不清、食物罕见、或多图之间对不上`;



/* ==================================================================
 * 小工具
 * ================================================================== */

/** 界面缩放：把倍率写成 CSS 变量，字号/图标/环径都按它算 */
function applyScale(el, settings) {
  try {
    const raw = Number(settings && settings.fontScale);
    const k = Number.isFinite(raw) && raw > 0 ? raw : 1;
    if (el && el.style) el.style.setProperty('--mj-scale', String(k));
  } catch (e) {
    /* ignore */
  }
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/**
 * 统一提示：默认 2 秒，末尾 150ms 渐隐。
 * duration 传 0 表示常驻（用于"正在识别…"这类进度提示），此时不加渐隐动画。
 */
const NOTICE_MS = 1200;
function notify(msg, ms) {
  const dur = typeof ms === 'number' ? ms : NOTICE_MS;
  const n = new Notice(msg, dur);
  try {
    if (n && n.noticeEl) {
      n.noticeEl.addClass('mj-notice');
      if (dur > 0) n.noticeEl.style.setProperty('--mj-notice-ms', `${dur}ms`);
      else n.noticeEl.addClass('mj-notice-stay');
    }
  } catch (e) {
    /* 老版本没有 noticeEl，忽略 */
  }
  return n;
}

function round(v) {
  return Math.round(num(v));
}

function truncate(s, n) {
  s = String(s || '');
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function mdCell(s) {
  return String(s == null ? '' : s).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function oneLine(s) {
  return String(s == null ? '' : s).replace(/\r?\n/g, ' ').trim();
}

function applyTemplate(tpl, d) {
  return String(tpl)
    .replace(/\{\{\s*date\s*:\s*([^}]+?)\s*\}\}/g, (_, f) => moment(d).format(f))
    .replace(/\{\{\s*date\s*\}\}/g, () => moment(d).format('YYYY-MM-DD'))
    .replace(/\{\{\s*time\s*\}\}/g, () => moment(d).format('HHmm'));
}

function guessMealType(text) {
  const t = String(text || '');
  if (/早餐|早饭|早点|早上|早晨|上午|breakfast/i.test(t)) return '早餐';
  if (/午餐|午饭|中饭|中午|lunch/i.test(t)) return '午餐';
  if (/晚餐|晚饭|晚上|傍晚|dinner|supper/i.test(t)) return '晚餐';
  if (/加餐|夜宵|宵夜|零食|下午茶|半夜|凌晨|snack/i.test(t)) return '加餐';
  return null;
}

function guessMealTypeByHour(h) {
  if (h < 4) return '加餐';
  if (h < 10.5) return '早餐';
  if (h < 15) return '午餐';
  if (h < 21) return '晚餐';
  return '加餐';
}

/* ------------------------------------------------------------------
 * 消息判定：这条消息到底该不该写进 md
 * 微信/QQ 群里什么话都有，不能见一条写一条。
 * 先做本地规则（零成本、毫秒级），再把边缘情况交给 AI 复核。
 * ------------------------------------------------------------------ */

const FOOD_WORDS =
  /米饭|面条|面|粉|馒头|包子|饺子|馄饨|粥|面包|吐司|鸡蛋|蛋|牛奶|豆浆|酸奶|芝士|咖啡|奶茶|茶|可乐|果汁|啤酒|酒|鸡|鸭|鱼|虾|蟹|牛|猪|羊|肉|排骨|豆腐|豆干|菜|汤|沙拉|汉堡|披萨|薯条|炸鸡|寿司|饭团|水果|苹果|香蕉|橙|西瓜|葡萄|草莓|坚果|饼|糕|巧克力|零食|外卖|食堂|早餐|午餐|晚餐|夜宵|rice|noodle|bread|egg|milk|coffee|chicken|beef|fish|salad|burger/i;

const QTY_WORDS =
  /(\d+(\.\d+)?\s*(g|克|kg|ml|毫升|l|升|两|斤|个|只|碗|份|杯|盒|瓶|片|块|根|串|勺|包|袋|颗|粒))|半[碗杯个份瓶盒块]|一[碗杯个份瓶盒串根块片]/i;

// 词表兜不住所有菜名（"烤串""麻辣烫"），用词素再兜一层。
// 宁可多放一条给 AI 否决，也别漏掉真吃了的。
const FOODISH_WORDS =
  /串|烤|炒|炖|卤|煎|蒸|煮|炸|拌|涮|火锅|麻辣烫|烧烤|盖饭|炒饭|米线|米粉|拌面|拉面|套餐|快餐|便当|盒饭|小吃|甜品|奶茶|咖啡|果汁|炖汤|卤味/i;

/**
 * @returns {{log:boolean, reason:string, forced:boolean}}
 */
function classifyMessage(caption, hasImage) {
  const t = String(caption || '').trim();

  if (!t && !hasImage) return { log: false, reason: '空消息', forced: false };

  // 1) 明确不要记
  if (/别记|不用记|不要记|别写|不算|取消记录|删掉|ignore|skip/i.test(t)) {
    return { log: false, reason: '你说了不记', forced: false };
  }
  // 2) 机器人指令 / 菜单 / 明显非饮食
  if (/^\/(help|start|status|menu)\b/i.test(t) || /^(help|在吗|你好|hi|hello)$/i.test(t)) {
    return { log: false, reason: '指令或寒暄', forced: false };
  }
  if (/(没吃|不吃|没拍|忘了吃|减肥中|好饿|饿了|想吃)/.test(t) && !FOOD_WORDS.test(t)) {
    return { log: false, reason: '没有在描述吃了什么', forced: false };
  }
  // 3) 用户显式要求记录 → 一定记
  if (/记录|记一下|记一餐|记一顿|打卡|#记|#meal/i.test(t)) {
    return { log: true, reason: '你要求记录', forced: true };
  }
  // 5) 有图就是要记
  if (hasImage) return { log: true, reason: '带图片', forced: false };

  // 6) 纯文字：靠关键词、份量、时间推断
  const mealKw = guessMealType(t);
  const food = FOOD_WORDS.test(t);
  const qty = QTY_WORDS.test(t);

  if (mealKw && (food || qty || t.length <= 10)) {
    return { log: true, reason: `含餐次关键词「${mealKw}」`, forced: false };
  }
  if (food && qty) return { log: true, reason: '食物＋份量', forced: false };
  if ((food || FOODISH_WORDS.test(t)) && t.length <= 20 && !/[?？]/.test(t)) {
    return { log: true, reason: '像食物描述', forced: false };
  }

  // 7) 拿不准也交给 AI：AI 自己会返回 is_meal=false，不必在本地拦
  return { log: true, reason: '交给 AI 判断', forced: false };
}

/** 本周 7 天（起始日可配）。周日 → 周六，或周一 → 周日。 */
function weekDays(weekStart) {
  const ws = weekStart === 'monday' ? 1 : 0;
  const offset = (moment().day() - ws + 7) % 7;
  const out = [];
  for (let i = 0; i < 7; i++) {
    const d = moment().subtract(offset - i, 'days');
    out.push({ date: d.format('YYYY-MM-DD'), label: d.format('dd') });
  }
  return out;
}

/** 比较两个 x.y.z 版本号，a > b 返回 1 */
/** 内部一律按 kcal 存，只在显示时换算，切换单位不影响已有数据 */
const KJ_PER_KCAL = 4.184;

function energyUnit(settings) {
  return settings && settings.energyUnit === 'kj' ? 'kJ' : 'kcal';
}

function energyVal(kcal, settings) {
  const v = num(kcal);
  return round(energyUnit(settings) === 'kJ' ? v * KJ_PER_KCAL : v);
}

function energyText(kcal, settings) {
  return `${energyVal(kcal, settings)} ${energyUnit(settings)}`;
}

/** 输入框里的数字换算回 kcal 再存 */
function toKcal(value, settings) {
  const v = num(value);
  return energyUnit(settings) === 'kJ' ? v / KJ_PER_KCAL : v;
}

function compareVersion(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b || '').replace(/^v/i, '').split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

function barLine(label, val, target, unit) {  const p = target > 0 ? Math.round((val / target) * 100) : 0;
  const filled = Math.max(0, Math.min(10, Math.round(p / 10)));
  const bar = '▰'.repeat(filled) + '▱'.repeat(10 - filled);
  return `**${label}** ${round(val)} / ${round(target)} ${unit}\u3000${bar} ${p}%`;
}


/** Lucide 图标名在个别版本里可能缺失，空了就退成文字字形，别留白 */
const ICON_FALLBACK = {
  flame: '🔥', wheat: '🌾', drumstick: '🍗', droplet: '💧',
  sunrise: '🌅', sun: '☀️', moon: '🌙', cookie: '🍪', lightbulb: '💡',
  droplets: '💧', check: '✓', leaf: '🌿', candy: '🍬', salt: '🧂',
  'corner-right-up': '↱', utensils: '🍴', 'layout-dashboard': '📊',
};
function ensureIcon(el, name) {
  const svg = el.querySelector && el.querySelector('svg');
  if (svg && svg.childElementCount) return;
  el.empty();
  el.createSpan({ text: ICON_FALLBACK[name] || '•' });
}

/**
 * 环形进度：SVG 描边比 conic-gradient 多一个圆线头（stroke-linecap），
 * 着色走 CSS 变量，跟随主题。pct 超过 100 时按 100 画，但文字仍显示真实值。
 */
function buildRingSvg(pct, colorVar, cls, animate) {
  const NS = 'http://www.w3.org/2000/svg';
  const r = 42;
  const c = 2 * Math.PI * r;
  const p = Math.max(0, Math.min(100, pct || 0));

  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('aria-hidden', 'true');
  const names = cls || {};
  svg.classList.add(names.svg || 'mj-ring');

  const track = document.createElementNS(NS, 'circle');
  track.setAttribute('cx', '50');
  track.setAttribute('cy', '50');
  track.setAttribute('r', String(r));
  track.classList.add(names.track || 'mj-ring-track');

  const prog = document.createElementNS(NS, 'circle');
  prog.setAttribute('cx', '50');
  prog.setAttribute('cy', '50');
  prog.setAttribute('r', String(r));
  prog.classList.add(names.prog || 'mj-ring-prog');
  prog.style.stroke = colorVar;
  const target = `${(c * p) / 100} ${c}`;
  // 只有首次挂载才播「从 0 长出来」；之后重渲染直接到位，
  // 否则每次点饮水 +200 都会让四个环重跑一遍动画。
  if (animate === false) {
    prog.style.strokeDasharray = target;
  } else {
    prog.style.strokeDasharray = `0 ${c}`;
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        prog.style.strokeDasharray = target;
      });
    } else {
      prog.style.strokeDasharray = target;
    }
  }

  svg.appendChild(track);
  svg.appendChild(prog);
  return svg;
}

/* ---------------------------- 图片处理 ---------------------------- */

function loadImageElement(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('图片解码失败'));
    };
    img.src = url;
  });
}

/** 压缩成 dataURL，控制上传体积（手机上很重要） */
async function compressImage(file, maxSide = 1280, quality = 0.82) {
  const img = await loadImageElement(file);
  let w = img.naturalWidth || img.width;
  let h = img.naturalHeight || img.height;
  const scale = Math.min(1, maxSide / Math.max(w, h));
  w = Math.max(1, Math.round(w * scale));
  h = Math.max(1, Math.round(h * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);

  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  return { dataUrl, base64: dataUrl.split(',')[1] || '', mime: 'image/jpeg' };
}

function dataUrlToArrayBuffer(dataUrl) {
  const base64 = String(dataUrl).split(',')[1] || '';
  const bin = atob(base64);
  const len = bin.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

/* ---------------------------- 文件辅助 ---------------------------- */

async function ensureFolder(app, folder) {
  const clean = String(folder || '').replace(/^\/+|\/+$/g, '');
  if (!clean) return;
  const parts = clean.split('/').filter(Boolean);
  let cur = '';
  for (const p of parts) {
    cur = cur ? `${cur}/${p}` : p;
    if (!app.vault.getAbstractFileByPath(cur)) {
      try {
        await app.vault.createFolder(cur);
      } catch (e) {
        /* 并发/已存在，忽略 */
      }
    }
  }
}

/**
 * 决定图片存哪儿。
 * attachment（默认）：交给 Obsidian 自己的「附件默认位置」设置决定，
 *   这样用户在设置里改成 attachments/ 或者根目录，插件都跟着走，不另起炉灶。
 * custom：用插件里指定的文件夹。
 */
async function resolveImageTarget(app, settings, filename) {
  const mode = settings.imageMode || 'attachment';
  if (mode === 'attachment') {
    try {
      const p = await app.fileManager.getAvailablePathForAttachment(filename);
      if (p) return normalizePath(p);
    } catch (e) {
      /* 旧版本没有这个 API，退化成仓库根目录 */
    }
    return normalizePath(filename);
  }
  const folder = String(settings.attachmentsFolder || '').replace(/^\/+|\/+$/g, '');
  return normalizePath(folder ? `${folder}/${filename}` : filename);
}

function parseEntries(content) {
  const text = String(content);
  // 新格式：```meal-log { ... } ``` 里带 entries
  const fence = text.match(/```meal-log\s*\r?\n([\s\S]*?)\r?\n```/);
  if (fence) {
    try {
      const obj = JSON.parse(fence[1]);
      if (obj && Array.isArray(obj.entries)) return obj.entries;
    } catch (e) {
      /* 落到旧格式 */
    }
  }
  // 旧格式：%% mj-data %% 里直接是数组
  const m = text.match(/%%\s*mj-data\s*\r?\n([\s\S]*?)\r?\n%%/);
  if (!m) return [];
  try {
    const arr = JSON.parse(m[1]);
    return Array.isArray(arr) ? arr : [];
  } catch (e) {
    return [];
  }
}

function setNoteBlock(content, payload) {
  const block = '```meal-log\n' + JSON.stringify(payload) + '\n```';
  let out = String(content);

  const reNew = /```meal-log\s*\r?\n[\s\S]*?\r?\n```/;
  const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  if (reNew.test(out)) {
    out = out.replace(reNew, () => block);
  } else {
    // 旧版受管区块整段换掉
    const reOld = new RegExp(esc(MJ_START) + '[\\s\\S]*?' + esc(MJ_END));
    if (reOld.test(out)) out = out.replace(reOld, () => block);
    else out = out.replace(/\s*$/, '') + '\n\n' + block + '\n';
  }

  // 旧版的隐藏数据块不再需要，清掉避免两份数据打架
  out = out.replace(/%%\s*mj-data\s*\r?\n[\s\S]*?\r?\n%%\s*/g, '');
  return out.replace(/\n{3,}/g, '\n\n');
}

/** 只摘掉本插件写的几个键；用户自己的属性一律不动，空了才整块删除 */
const MJ_FM_KEYS = ['date', 'calories', 'carbs_g', 'protein_g', 'fat_g', 'meal_count'];
function stripManagedFrontmatter(content) {
  const text = String(content);
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return text;
  const keep = m[1]
    .split(/\r?\n/)
    .filter((line) => {
      if (!line.trim()) return false;
      if (MJ_FM_KEYS.some((k) => new RegExp('^' + k + '\\s*:').test(line))) return false;
      if (line.trim().replace(/\s+/g, '') === 'tags:[meal-log]') return false;
      return true;
    });
  const rest = text.slice(m[0].length);
  if (!keep.length) return rest.replace(/^\r?\n+/, '');
  return '---\n' + keep.join('\n') + '\n---\n' + rest;
}

function setScalar(fmText, key, value) {
  const re = new RegExp('^' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*:.*$', 'm');
  if (re.test(fmText)) return fmText.replace(re, `${key}: ${value}`);
  return fmText.replace(/\s*$/, '') + `\n${key}: ${value}`;
}

function setFrontmatter(content, kv) {
  const m = String(content).match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) {
    const lines = Object.entries(kv).map(([k, v]) => (Array.isArray(v) ? `${k}: [${v.join(', ')}]` : `${k}: ${v}`));
    return `---\n${lines.join('\n')}\n---\n\n` + String(content).replace(/^\s+/, '');
  }
  let fm = m[1];
  for (const [k, v] of Object.entries(kv)) {
    // 用户自己写过 tags 就别动
    if (k === 'tags' && /^tags\s*:/m.test(fm)) continue;
    fm = setScalar(fm, k, v);
  }
  return content.replace(m[0], `---\n${fm}\n---`);
}

function skeleton(dateStr, withFm) {
  const fm = withFm
    ? `---
date: ${dateStr}
calories: 0
carbs_g: 0
protein_g: 0
fat_g: 0
meal_count: 0
tags: [meal-log]
---

`
    : '';
  return `${fm}# ${dateStr} 饮食记录

<!-- 下面的 meal-log 代码块由插件渲染成卡片，改数字请改块里的 JSON -->

`;
}

/* ==================================================================
 * 渲染 Markdown
 * ================================================================== */

const ADV_KEYS = ['fiber', 'sugar', 'sodium', 'satfat', 'transfat'];

function sumTotals(entries) {
  const t = { calories: 0, carbs: 0, protein: 0, fat: 0 };
  for (const k of ADV_KEYS) t[k] = 0;
  for (const e of entries) {
    t.calories += num(e.calories);
    t.carbs += num(e.carbs);
    t.protein += num(e.protein);
    t.fat += num(e.fat);
    for (const k of ADV_KEYS) t[k] += num(e[k]);
  }
  return t;
}

const byTime = (a, b) => String(a.time || '').localeCompare(String(b.time || ''));

/* ==================================================================
 * AI 识别
 * ================================================================== */

function extractJson(text) {
  let s = String(text || '').trim();
  if (s.startsWith('```')) s = s.replace(/^```[a-zA-Z]*\s*/, '').replace(/```$/, '').trim();
  try {
    return JSON.parse(s);
  } catch (e) {
    /* continue */
  }
  const first = s.indexOf('{');
  const last = s.lastIndexOf('}');
  if (first >= 0 && last > first) {
    try {
      return JSON.parse(s.slice(first, last + 1));
    } catch (e) {
      /* continue */
    }
  }
  throw new Error('AI 返回的不是合法 JSON');
}

function normalizeResult(raw, fallbackType) {
  const j = raw || {};
  const items = (Array.isArray(j.items) ? j.items : []).map((it) => {
    const count = it.count ? oneLine(it.count) : '';
    const weight = num(it.total_weight_g != null ? it.total_weight_g : it.weight_g);
    let portion = it.portion ? oneLine(it.portion) : '';
    if (!portion) {
      if (count && weight) portion = `${count} · ${Math.round(weight)}g`;
      else if (count) portion = count;
      else if (weight) portion = `${Math.round(weight)}g`;
    }
    return {
      name: oneLine(it.name || it.food || '食物'),
      portion,
      calories: num(it.calories != null ? it.calories : it.kcal),
      carbs: num(it.carbs_g != null ? it.carbs_g : it.carbs),
      protein: num(it.protein_g != null ? it.protein_g : it.protein),
      fat: num(it.fat_g != null ? it.fat_g : it.fat),
      fiber: num(it.fiber_g != null ? it.fiber_g : it.fiber),
      sugar: num(it.sugar_g != null ? it.sugar_g : it.sugar),
      sodium: num(it.sodium_mg != null ? it.sodium_mg : it.sodium),
      satfat: num(it.satfat_g != null ? it.satfat_g : it.satfat),
      transfat: num(it.transfat_g != null ? it.transfat_g : it.transfat),
    };
  });

  const total = j.total || {};
  let calories = items.length
    ? items.reduce((a, i) => a + i.calories, 0)
    : num(total.calories != null ? total.calories : j.calories);
  let carbs = items.length
    ? items.reduce((a, i) => a + i.carbs, 0)
    : num(total.carbs_g != null ? total.carbs_g : total.carbs);
  let protein = items.length
    ? items.reduce((a, i) => a + i.protein, 0)
    : num(total.protein_g != null ? total.protein_g : total.protein);
  let fat = items.length
    ? items.reduce((a, i) => a + i.fat, 0)
    : num(total.fat_g != null ? total.fat_g : total.fat);

  const advSum = (key, altKey) =>
    items.length
      ? items.reduce((a, i) => a + num(i[key]), 0)
      : num(total[altKey || key + '_g'] != null ? total[altKey || key + '_g'] : total[key]);
  const fiber = advSum('fiber', 'fiber_g');
  const sugar = advSum('sugar', 'sugar_g');
  const sodium = advSum('sodium', 'sodium_mg');
  const satfat = advSum('satfat', 'satfat_g');
  const transfat = advSum('transfat', 'transfat_g');

  let type = String(j.meal_type || '').trim();
  if (!MEAL_TYPES.includes(type)) type = fallbackType || guessMealType(type) || '加餐';

  const isMeal = !(j.is_meal === false || j.is_meal === 'false' || j.is_meal === 0 || j.is_meal === '0');
  const isLabel = j.is_label === true || j.is_label === 'true' || j.is_label === 1;
  const confRaw = String(j.confidence || '').toLowerCase();
  const confidence = ['high', 'medium', 'low'].indexOf(confRaw) >= 0 ? confRaw : 'medium';

  return {
    isMeal,
    isLabel,
    type,
    items,
    calories,
    carbs,
    protein,
    fat,
    fiber,
    sugar,
    sodium,
    satfat,
    transfat,
    note: oneLine(j.note || ''),
    confidence,
  };
}

/** 拼装系统提示：基础提示 + 进阶营养 + 用户补充要求 + 个人食物库 */
function buildSystemPrompt(settings, dictionary) {
  let p = SYSTEM_PROMPT;
  if (settings.advancedNutrients) p += ADVANCED_PROMPT;
  if (settings.extraPrompt) p += `\n\n补充要求：\n${settings.extraPrompt}`;
  if (dictionary) {
    p += `\n\n【个人食物库】\n下面是我常吃食物的精确营养数据（我自己整理，优先级高于通用估值）：\n${dictionary}`;
  }
  return p;
}

/** 读取用户指定的食物字典笔记，截断防止把上下文撑爆 */
async function loadFoodDict(app, settings) {
  const path = String((settings && settings.foodDictPath) || '').trim();
  if (!path) return '';
  try {
    const f = app.vault.getAbstractFileByPath(normalizePath(path));
    if (!f || !(f instanceof TFile)) return '';
    const text = await app.vault.read(f);
    const clean = String(text).replace(/^---[\s\S]*?---\s*/, '').trim();
    return clean.slice(0, 4000);
  } catch (e) {
    return '';
  }
}

async function callAI(settings, { images, caption, mealType, dictionary }) {
  const base = String(settings.apiBase || '').replace(/\/+$/, '');
  if (!base) throw new Error('未配置 API 地址');
  if (!settings.apiKey) throw new Error('未配置 API Key');
  if (!settings.model) throw new Error('未指定模型');
  const url = base + '/chat/completions';

  const imgs = (Array.isArray(images) ? images : []).filter((x) => x && x.base64);

  const textParts = [];
  if (mealType) textParts.push(`餐次：${mealType}`);
  if (caption) textParts.push(`补充说明：${caption}`);
  if (imgs.length > 1) {
    textParts.push(`共 ${imgs.length} 张照片，属于同一餐的不同角度或不同部分，请合并去重后一起估算，不要把同一样食物重复计数。`);
  } else if (imgs.length === 1) {
    textParts.push('请分析这张餐食照片，估算营养。');
  } else {
    textParts.push('请根据上面的文字描述估算营养。');
  }

  const userContent = [{ type: 'text', text: textParts.join('\n') }];
  for (const img of imgs) {
    const imageUrl = { url: `data:${img.mime || 'image/jpeg'};base64,${img.base64}` };
    if (settings.imageDetail && settings.imageDetail !== 'auto') imageUrl.detail = settings.imageDetail;
    userContent.push({ type: 'image_url', image_url: imageUrl });
  }

  const buildBody = (withJsonMode) => {
    const body = {
      model: settings.model,
      temperature: 0.2,
      messages: [
        { role: 'system', content: buildSystemPrompt(settings, dictionary) },
        { role: 'user', content: userContent },
      ],
    };
    if (withJsonMode) body.response_format = { type: 'json_object' };
    return body;
  };

  const send = async (withJsonMode) => {
    const res = await requestUrl({
      url,
      method: 'POST',
      contentType: 'application/json',
      headers: { Authorization: `Bearer ${settings.apiKey}` },
      body: JSON.stringify(buildBody(withJsonMode)),
      throw: false,
    });
    return res;
  };

  let res = await send(!!settings.useJsonMode);
  // 部分兼容接口不支持 response_format，降级重试一次
  if (res.status >= 400 && settings.useJsonMode && /response_format|json_object|unknown.*param/i.test(res.text || '')) {
    res = await send(false);
  }
  if (res.status >= 400) {
    let msg = res.text || `HTTP ${res.status}`;
    try {
      const ej = JSON.parse(res.text);
      msg = (ej.error && (ej.error.message || ej.error.code)) || msg;
    } catch (e) {
      /* keep */
    }
    msg = String(msg);
    // 聚合平台（AiMixHub / OpenRouter 等）常见的两类坑，给一句能落地的提示
    if (/cannot be served|not (found|exist)|no such model|model.*(unavailable|invalid|not supported)|does not exist/i.test(msg)) {
      msg += '\n\n→ 该模型 ID 在你选的平台上不可用或未开通。去平台官网的模型列表确认准确 ID，' +
        '或换一个名字里带 vl / vision / 4v 的视觉模型。';
    } else if (/\b(401|403)\b|unauthor|invalid.*key|api.?key/i.test(msg)) {
      msg += '\n\n→ 检查 API Key 是否填错、是否多了空格，以及该 Key 是否有这个模型的权限。';
    }
    throw new Error(truncate(msg, 400));
  }

  const data = res.json || {};
  const content =
    data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (!content) throw new Error('AI 未返回内容');
  return normalizeResult(extractJson(typeof content === 'string' ? content : JSON.stringify(content)), mealType);
}

/** 从服务商的 /models 拉可用模型（OpenAI 兼容接口大多支持） */
async function fetchModelList(settings) {
  const base = String(settings.apiBase || '').replace(/\/+$/, '');
  if (!base) throw new Error('先填接口地址');
  if (!settings.apiKey) throw new Error('先填 API Key');
  const res = await requestUrl({
    url: base + '/models',
    method: 'GET',
    headers: { Authorization: `Bearer ${settings.apiKey}` },
    throw: false,
  });
  if (res.status >= 400) {
    throw new Error(`HTTP ${res.status}，该服务商可能不支持自动获取，手动填模型名即可`);
  }
  const data = res.json || {};
  const arr = Array.isArray(data.data) ? data.data : Array.isArray(data.models) ? data.models : [];
  const ids = arr
    .map((m) => (typeof m === 'string' ? m : m.id || m.name || m.model))
    .filter((x) => typeof x === 'string' && x);
  // 把看着支持视觉的排前面：聚合平台动辄几百个模型，混在一起根本挑不出来
  const visionScore = (id) => (/vl|vision|4v|4\.\d?v|omni|multimodal|image|gpt-4o|gemini|claude/i.test(id) ? 1 : 0);
  return ids.sort((a, b) => visionScore(b) - visionScore(a) || a.localeCompare(b));
}

/* ==================================================================
 * 记录一餐（核心写入流程）
 * ================================================================== */

async function logMeal(plugin, payload) {
  const settings = plugin.settings;
  const app = plugin.app;

  // ---- 第一道关：本地规则 ----
  const imgs = (Array.isArray(payload.images) ? payload.images : []).filter((x) => x && x.base64);
  const cl = classifyMessage(payload.caption, imgs.length > 0);
  if (!cl.log) {
    return { skipped: true, reason: cl.reason };
  }

  if (!settings.apiKey) {
    notify('请先在「设置 → 餐食日记」中填写 API Key');
    throw new Error('missing api key');
  }

  const ts = payload.ts ? moment(payload.ts) : moment();
  const dateStr = ts.format('YYYY-MM-DD');
  const timeStr = ts.format('HH:mm');
  const type = payload.type || guessMealType(payload.caption) || guessMealTypeByHour(ts.hour() + ts.minute() / 60);

  const dictionary = await loadFoodDict(app, settings);
  const result = await callAI(settings, {
    images: imgs,
    caption: payload.caption,
    mealType: type,
    dictionary,
  });

  // ---- 第二道关：AI 复核 ----
  // 用户明确说"记录"时以用户为准，其余情况尊重 AI 的判断
  if (!result.isMeal && !cl.forced) {
    return { skipped: true, reason: 'AI 判断这不是一餐' + (result.note ? `：${result.note}` : '') };
  }

  // 存图（多张都存）。没图就什么都不建 —— 之前会无条件生成空的 _images 文件夹
  const imagePaths = [];
  if (settings.saveImages && imgs.length) {
    try {
      for (let i = 0; i < imgs.length; i++) {
        const img = imgs[i];
        if (!img.dataUrl) continue;
        const suffix = imgs.length > 1 ? `-${i + 1}` : '';
        const stamp = `${dateStr}-${timeStr.replace(':', '')}${suffix}-${Math.random().toString(36).slice(2, 6)}`;
        const p = await resolveImageTarget(app, settings, `${stamp}.jpg`);
        const dir = p.split('/').slice(0, -1).join('/');
        if (dir) await ensureFolder(app, dir);
        await app.vault.createBinary(p, dataUrlToArrayBuffer(img.dataUrl));
        imagePaths.push(p);
      }
    } catch (e) {
      console.error('[meal-journal] 保存图片失败', e);
    }
  }

  const entry = {
    id: `${ts.valueOf()}-${Math.random().toString(36).slice(2, 7)}`,
    ts: ts.toISOString(),
    date: dateStr,
    time: timeStr,
    type: result.type,
    items: result.items,
    calories: round(result.calories),
    carbs: round(result.carbs),
    protein: round(result.protein),
    fat: round(result.fat),
    fiber: round(result.fiber),
    sugar: round(result.sugar),
    sodium: round(result.sodium),
    satfat: round(result.satfat),
    transfat: round(result.transfat),
    note: result.note,
    confidence: result.confidence,
    label: result.isLabel,
    caption: oneLine(payload.caption || ''),
    images: imagePaths,
    image: imagePaths[0] || null,
    source: payload.source || 'local',
  };

  const day = await readDayPayload(app, plugin, dateStr);
  day.entries = [...day.entries, entry];
  const path = await writeDay(app, settings, dateStr, day);
  return { entry, path, totals: sumTotals(day.entries), entries: day.entries };
}

/* ==================================================================
 * 按天写入：录入和删除共用这一条路径，保证两种操作产生的文件完全一致
 * ================================================================== */

async function readDayEntriesFrom(app, plugin, dateStr) {
  const path = plugin.dayPath(dateStr);
  const f = app.vault.getAbstractFileByPath(path);
  if (!f || !(f instanceof TFile)) return [];
  try {
    return parseEntries(await app.vault.read(f));
  } catch (e) {
    return [];
  }
}

/** 读出当天的完整数据：餐次 + 饮水 + 咖啡因 + 补剂 */
async function readDayPayload(app, plugin, dateStr) {
  const settings = plugin.settings || {};
  const base = {
    v: 2,
    date: dateStr,
    targets: settings.targets || DEFAULT_SETTINGS.targets,
    entries: [],
    water: 0,
    caffeine: 0,
    supps: {},
  };
  const path = plugin.dayPath(dateStr);
  const f = app.vault.getAbstractFileByPath(path);
  if (!f || !(f instanceof TFile)) return base;
  try {
    const text = await app.vault.read(f);
    const fence = text.match(/```meal-log\s*\r?\n([\s\S]*?)\r?\n```/);
    if (fence) {
      const obj = JSON.parse(fence[1]) || {};
      return Object.assign(base, {
        targets: obj.targets || base.targets,
        entries: Array.isArray(obj.entries) ? obj.entries : [],
        water: num(obj.water),
        caffeine: num(obj.caffeine),
        supps: obj.supps && typeof obj.supps === 'object' ? obj.supps : {},
      });
    }
    return Object.assign(base, { entries: parseEntries(text) });
  } catch (e) {
    return base;
  }
}

async function writeDay(app, settings, dateStr, payload) {
  const day = payload || {};
  const entries = Array.isArray(day.entries) ? day.entries : Array.isArray(payload) ? payload : [];
  // 模板被清空时回退到默认路径，绝不能让 path 变成空字符串
  const tpl = String(settings ? settings.fileTemplate : '').trim() || DEFAULT_SETTINGS.fileTemplate;
  const path = normalizePath(applyTemplate(tpl, moment(dateStr, 'YYYY-MM-DD')));
  const folder = path.split('/').slice(0, -1).join('/');
  await ensureFolder(app, folder);

  const file = app.vault.getAbstractFileByPath(path);
  let content = '';
  if (file && file instanceof TFile) {
    content = await app.vault.read(file);
  } else {
    content = skeleton(dateStr, !!settings.writeFrontmatter);
  }

  const totals = sumTotals(entries);

  // 注意：如果用户把 fileTemplate 指到了自己的日记文件，绝不能覆盖原有内容，
  // 这里只在文件为空时铺骨架，其余情况一律"追加受管区块"。
  let next = content;
  if (!next.trim()) next = skeleton(dateStr, !!settings.writeFrontmatter);
  next = setNoteBlock(next, {
    v: 2,
    date: dateStr,
    targets: settings.targets,
    entries,
    water: round(num(day.water)),
    caffeine: round(num(day.caffeine)),
    supps: day.supps && typeof day.supps === 'object' ? day.supps : {},
  });
  if (settings.writeFrontmatter) {
    next = setFrontmatter(next, {
      date: dateStr,
      calories: round(totals.calories),
      carbs_g: round(totals.carbs),
      protein_g: round(totals.protein),
      fat_g: round(totals.fat),
      meal_count: entries.length,
      tags: ['meal-log'],
    });
  } else {
    next = stripManagedFrontmatter(next);
  }

  if (file && file instanceof TFile) {
    await app.vault.modify(file, next);
  } else {
    await app.vault.create(path, next);
  }
  return path;
}

/** 模板直写：不调模型，按模板里存好的营养值秒写一条 */
async function logFromTemplate(plugin, tpl, type) {
  const ts = moment();
  const dateStr = ts.format('YYYY-MM-DD');
  const items = JSON.parse(JSON.stringify(tpl.items || []));
  const t = sumTotals(items);
  const entry = {
    id: `${ts.valueOf()}-${Math.random().toString(36).slice(2, 7)}`,
    ts: ts.toISOString(),
    date: dateStr,
    time: ts.format('HH:mm'),
    type: type || tpl.type || guessMealTypeByHour(ts.hour() + ts.minute() / 60),
    items,
    calories: round(t.calories),
    carbs: round(t.carbs),
    protein: round(t.protein),
    fat: round(t.fat),
    fiber: round(t.fiber),
    sugar: round(t.sugar),
    sodium: round(t.sodium),
    satfat: round(t.satfat),
    transfat: round(t.transfat),
    note: '',
    confidence: 'high',
    label: false,
    caption: `模板：${tpl.name}`,
    images: [],
    image: null,
    source: 'template',
  };

  const day = await readDayPayload(plugin.app, plugin, dateStr);
  day.entries = [...day.entries, entry];
  await writeDay(plugin.app, plugin.settings, dateStr, day);
  notify(`已记录「${tpl.name}」${energyText(t.calories, plugin.settings)}`, 1600);
  plugin.refreshDashboard();
  return entry;
}

/* ==================================================================
 * 笔记内渲染：```meal-log 代码块 → 卡片式 UI
 * ================================================================== */

/**
 * 含卡片的笔记要隐藏顶部的内联标题（那行只有日期）。
 * 不能直接把类加在视图容器上 —— Obsidian 会用同一个容器打开别的笔记，类会残留。
 * 用 MarkdownRenderChild：它的 onunload 在区块卸载时触发，正好用来清理。
 */
class NoteHostMarker extends MarkdownRenderChild {
  /** 打类 + 隐藏标题。任一环节没就绪就返回 false，交给下面的重试 */
  _hide() {
    try {
      const host = this.containerEl.closest('.markdown-preview-view, .markdown-source-view');
      if (!host) return false;
      host.classList.add('mj-note-host');

      const title = host.querySelector('.inline-title');
      if (!title) return false;

      // 切换阅读/编辑模式后标题元素会被重建，旧引用要还原再接管新的
      if (this._title && this._title !== title) {
        this._title.style.display = this._prevDisplay || '';
      }
      this._title = title;
      this._prevDisplay = title.style.display;
      title.style.display = 'none';
      return true;
    } catch (e) {
      return false;
    }
  }

  onload() {
    if (this._hide()) return;
    // 标题有时比代码块晚一帧渲染，补两次尝试
    this._timers = [
      window.setTimeout(() => this._hide(), 60),
      window.setTimeout(() => this._hide(), 300),
    ];
  }

  onunload() {
    (this._timers || []).forEach((t) => window.clearTimeout(t));
    this._timers = [];
    try {
      const host = this.containerEl.closest('.markdown-preview-view, .markdown-source-view');
      if (host) host.classList.remove('mj-note-host');
      if (this._title) {
        this._title.style.display = this._prevDisplay || '';
        this._title = null;
      }
    } catch (e) {
      /* ignore */
    }
  }
}

/** 详情区换内容时播一次进场动画（重启动画靠强制回流） */
function playDetailIn(box) {
  try {
    box.classList.remove('mj-detail-in');
    void box.offsetWidth;
    box.classList.add('mj-detail-in');
  } catch (e) {
    /* ignore */
  }
}

/** 点开大图：全屏遮罩 + 居中图片，点空白处或按 Esc 关闭 */
function openImagePreview(app, path) {
  let src = '';
  try {
    src = app.vault.adapter.getResourcePath(path);
  } catch (e) {
    return;
  }
  if (!src) return;

  const ov = document.createElement('div');
  ov.className = 'mj-modal mj-lightbox';
  const img = document.createElement('img');
  img.src = src;
  img.alt = '';
  ov.appendChild(img);
  document.body.appendChild(ov);

  const close = () => {
    ov.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => {
    if (e.key === 'Escape') close();
  };
  ov.addEventListener('click', close);
  document.addEventListener('keydown', onKey);
}

function renderNoteCards(el, data, plugin) {
  const entries = Array.isArray(data && data.entries) ? data.entries : [];
  const tg = (data && data.targets) || (plugin && plugin.settings && plugin.settings.targets) || DEFAULT_SETTINGS.targets;
  const t = sumTotals(entries);
  const app = plugin && plugin.app;
  const st = (plugin && plugin.settings) || DEFAULT_SETTINGS;

  el.empty();
  el.addClass('mj-note');
  applyScale(el, plugin && plugin.settings);

  const hero = el.createDiv({ cls: 'mj-note-hero' });

  const ringWrap = hero.createDiv({ cls: 'mj-note-ring' });
  const pct = tg.calories > 0 ? Math.min(100, (t.calories / tg.calories) * 100) : 0;
  ringWrap.appendChild(
    buildRingSvg(pct, 'var(--mj-good)', { track: 'mj-note-ring-track', prog: 'mj-note-ring-prog' })
  );
  const rt = ringWrap.createDiv({ cls: 'mj-note-ring-text' });
  const flame = rt.createSpan({ cls: 'mj-note-flame' });
  setIcon(flame, 'flame');
  ensureIcon(flame, 'flame');
  rt.createDiv({ cls: 'mj-note-kcal', text: String(energyVal(t.calories, st)) });
  rt.createDiv({ cls: 'mj-note-sub', text: `/ ${energyVal(tg.calories, st)} ${energyUnit(st)}` });

  const macros = hero.createDiv({ cls: 'mj-note-macros' });
  const defs = [
    { label: '碳水', val: t.carbs, target: tg.carbs, icon: 'wheat', tone: 'c' },
    { label: '蛋白', val: t.protein, target: tg.protein, icon: 'drumstick', tone: 'p' },
    { label: '脂肪', val: t.fat, target: tg.fat, icon: 'droplet', tone: 'f' },
  ];
  for (const d of defs) {
    const row = macros.createDiv({ cls: `mj-note-macro mj-tone-${d.tone}` });
    const head = row.createDiv({ cls: 'mj-note-macro-head' });
    const chip = head.createSpan({ cls: 'mj-note-chip' });
    setIcon(chip, d.icon);
    ensureIcon(chip, d.icon);
    head.createSpan({ cls: 'mj-note-macro-label', text: d.label });

    const val = head.createSpan({ cls: 'mj-note-macro-val' });
    val.createSpan({ cls: 'mj-note-macro-num', text: String(round(d.val)) });
    val.createSpan({ cls: 'mj-note-macro-target', text: ` / ${round(d.target)}g` });

    const bar = row.createDiv({ cls: 'mj-note-bar' });
    const fill = bar.createDiv({ cls: 'mj-note-bar-fill' });
    const p = d.target > 0 ? Math.min(100, (d.val / d.target) * 100) : 0;
    fill.style.width = `${p.toFixed(1)}%`;
  }

  // 进阶营养：只在开启且确实有数时显示
  const advDefs = [
    { k: 'fiber', label: '纤维', unit: 'g' },
    { k: 'sugar', label: '糖', unit: 'g' },
    { k: 'sodium', label: '钠', unit: 'mg' },
    { k: 'satfat', label: '饱和脂肪', unit: 'g' },
    { k: 'transfat', label: '反式脂肪', unit: 'g' },
  ];
  const showAdv = plugin && plugin.settings && plugin.settings.advancedNutrients;
  if (showAdv) {
    const hasAdv = advDefs.some((d) => num(t[d.k]) > 0);
    if (hasAdv) {
      const adv = el.createDiv({ cls: 'mj-note-adv' });
      for (const d of advDefs) {
        if (!num(t[d.k])) continue;
        const cell = adv.createDiv({ cls: 'mj-note-adv-cell' });
        cell.createSpan({ cls: 'mj-note-adv-label', text: d.label });
        cell.createSpan({ cls: 'mj-note-adv-val', text: `${round(t[d.k])}${d.unit}` });
      }
    }
  }

  // 饮水与补剂
  const water = num(data && data.water);
  const supps = (data && data.supps) || {};
  const suppNames = Object.keys(supps).filter((k) => supps[k]);
  if (water > 0 || suppNames.length) {
    const habit = el.createDiv({ cls: 'mj-note-habit' });
    if (water > 0) {
      const w = habit.createDiv({ cls: 'mj-note-habit-item' });
      const ic = w.createSpan({ cls: 'mj-note-habit-ico' });
      setIcon(ic, 'droplets');
      ensureIcon(ic, 'droplets');
      w.createSpan({ text: `${round(water)} ml` });
    }
    for (const name of suppNames) {
      const c = habit.createDiv({ cls: 'mj-note-habit-item is-on' });
      const ic = c.createSpan({ cls: 'mj-note-habit-ico' });
      setIcon(ic, 'check');
      ensureIcon(ic, 'check');
      c.createSpan({ text: name });
    }
  }

  if (!entries.length) {
    el.createDiv({ cls: 'mj-note-empty', text: '这天还没有记录' });
    return;
  }

  const sect = el.createDiv({ cls: 'mj-note-sect' });
  sect.createSpan({ cls: 'mj-note-sect-title', text: '今日餐次' });
  sect.createSpan({ cls: 'mj-note-badge', text: `${entries.length} 餐` });

  const list = el.createDiv({ cls: 'mj-note-meals' });
  for (const e of entries.slice().sort(byTime)) {
    const card = list.createDiv({ cls: 'mj-note-meal' });

    const head = card.createDiv({ cls: 'mj-note-meal-head' });
    const left = head.createDiv({ cls: 'mj-note-meal-time' });
    const iconName =
      e.type === '早餐' ? 'sunrise' : e.type === '晚餐' ? 'moon' : e.type === '加餐' ? 'cookie' : 'sun';
    const ic = left.createSpan({ cls: 'mj-note-meal-icon' });
    setIcon(ic, iconName);
    ensureIcon(ic, iconName);
    left.createSpan({ cls: 'mj-note-meal-title', text: `${e.time || '--:--'} ${e.type || ''}`.trim() });
    head.createSpan({ cls: 'mj-note-kcal-pill', text: energyText(e.calories, st) });

    // 图片单独一行放，不跟文字挤在一起：多张也能都看到，字也有整行宽度
    const entryImgs = (Array.isArray(e.images) && e.images.length ? e.images : e.image ? [e.image] : []).filter(Boolean);
    if (entryImgs.length && app) {
      const media = card.createDiv({ cls: 'mj-note-media' });
      for (const p of entryImgs.slice(0, 4)) {
        try {
          const thumb = media.createDiv({ cls: 'mj-note-thumb' });
          const img = thumb.createEl('img');
          img.src = app.vault.adapter.getResourcePath(p);
          img.alt = '';
          thumb.setAttribute('role', 'button');
          thumb.setAttribute('aria-label', '查看大图');
          thumb.addEventListener('click', () => openImagePreview(app, p));
        } catch (err) {
          /* 图片被删了就不显示，不影响其它内容 */
        }
      }
      if (entryImgs.length > 4) {
        media.createDiv({ cls: 'mj-note-more', text: `+${entryImgs.length - 4}` });
      }
    }

    const foods = card.createDiv({ cls: 'mj-note-foods' });
    for (const it of e.items || []) {
      const row = foods.createDiv({ cls: 'mj-note-food' });
      const main = row.createDiv({ cls: 'mj-note-food-main' });
      main.createSpan({ cls: 'mj-note-food-name', text: it.name || '食物' });
      main.createSpan({ cls: 'mj-note-food-kcal', text: energyText(it.calories, st) });

      const sub = row.createDiv({ cls: 'mj-note-food-sub' });
      if (it.portion) sub.createSpan({ cls: 'mj-note-food-portion', text: it.portion });

      const pills = sub.createDiv({ cls: 'mj-note-pills' });
      const pill = (tone, k, v) => {
        const p = pills.createSpan({ cls: `mj-note-pill mj-tone-${tone}` });
        p.createSpan({ cls: 'mj-note-pill-k', text: k });
        p.createSpan({ text: String(round(v)) });
      };
      pill('c', 'C', it.carbs);
      pill('p', 'P', it.protein);
      pill('f', 'F', it.fat);
    }

    if (st.showTips && e.note) {
      const tip = card.createDiv({ cls: 'mj-note-tip' });
      const ti = tip.createSpan({ cls: 'mj-note-tip-icon' });
      setIcon(ti, 'lightbulb');
      ensureIcon(ti, 'lightbulb');
      tip.createSpan({ cls: 'mj-note-tip-text', text: oneLine(e.note) });
    }
    if (st.showCaptions && e.caption) {
      card.createDiv({ cls: 'mj-note-caption', text: `备注：${oneLine(e.caption)}` });
    }
  }
}

/* ==================================================================
 * 录入弹窗
 * ================================================================== */

class CaptureModal extends Modal {
  constructor(app, plugin, presetType) {
    super(app);
    this.plugin = plugin;
    this.presetType = presetType || null;
    this.type = presetType || guessMealTypeByHour(moment().hour() + moment().minute() / 60);
    this.files = [];
  }

  onOpen() {
    const { contentEl, modalEl } = this;
    modalEl.addClass('mj-modal-shell');
    modalEl.addClass('mj-capture');
    contentEl.empty();
    applyScale(contentEl, this.plugin.settings);
    contentEl.addClass('mj-modal');
    const syncVH = bindViewport(modalEl, this);
    attachSheetDrag(this, modalEl, contentEl, syncVH);

    contentEl.createEl('h2', { text: '记录这一餐' });

    const tpls = this.plugin.settings.templates || [];
    if (tpls.length) {
      const tplRow = contentEl.createDiv({ cls: 'mj-tpl-row' });
      const tplBtn = tplRow.createEl('button', { cls: 'mj-tpl-btn' });
      const ti = tplBtn.createSpan({ cls: 'mj-tpl-ico' });
      setIcon(ti, 'bookmark');
      ensureIcon(ti, 'bookmark');
      tplBtn.createSpan({ text: '常用模板' });
      tplBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const menu = new Menu();
        for (const t of tpls) {
          const kcalTxt = energyText(sumTotals(t.items || []).calories, this.plugin.settings);
          menu.addItem((it) =>
            it
              .setTitle(`${t.name}　${kcalTxt}`)
              .setIcon('bookmark')
              .onClick(async () => {
                try {
                  await logFromTemplate(this.plugin, t, this.type);
                  closeSmoothly(this);
                } catch (e) {
                  notify('失败：' + (e && e.message ? e.message : e), 4000);
                }
              })
          );
        }
        menu.showAtMouseEvent(ev);
      });
    }

    // 餐次选择：Apple 的分段控件
    const typeRow = contentEl.createDiv({ cls: 'mj-types' });
    typeRow.setAttribute('role', 'group');
    typeRow.setAttribute('aria-label', '选择餐次');
    for (const t of MEAL_TYPES) {
      const btn = typeRow.createEl('button', { text: t, cls: 'mj-chip' });
      btn.setAttribute('aria-pressed', t === this.type ? 'true' : 'false');
      if (t === this.type) btn.addClass('is-active');
      btn.addEventListener('click', () => {
        this.type = t;
        typeRow.findAll('button').forEach((b) => {
          b.removeClass('is-active');
          b.setAttribute('aria-pressed', 'false');
        });
        btn.addClass('is-active');
        btn.setAttribute('aria-pressed', 'true');
      });
    }

    // 选图区（支持多张：全景 + 特写 + 饮料单拍，一起送去判断）
    const MAX_IMAGES = 4;
    this.files = [];

    const drop = contentEl.createDiv({ cls: 'mj-drop' });
    drop.setAttribute('role', 'button');
    drop.setAttribute('tabindex', '0');
    drop.setAttribute('aria-label', '添加餐食照片');
    const dropIcon = drop.createDiv({ cls: 'mj-drop-icon' });
    setIcon(dropIcon, 'camera');
    const dropText = drop.createDiv({ cls: 'mj-drop-text', text: '拍照，或从相册选' });
    drop.createDiv({ cls: 'mj-drop-hint', text: '最多 4 张，同一餐的可以一起拍；也可以只写文字' });

    const picker = drop.createEl('input', { attr: { type: 'file', accept: 'image/*', multiple: '' } });
    picker.addClass('mj-hidden-input');
    const cam = drop.createEl('input', {
      attr: { type: 'file', accept: 'image/*', capture: 'environment' },
    });
    cam.addClass('mj-hidden-input');

    const thumbs = contentEl.createDiv({ cls: 'mj-thumbs' });

    const renderThumbs = () => {
      thumbs.empty();
      if (!this.files.length) {
        thumbs.removeClass('is-ready');
        drop.removeClass('is-picked');
        dropText.textContent = '拍照，或从相册选';
        return;
      }
      thumbs.addClass('is-ready');
      drop.addClass('is-picked');
      dropText.textContent =
        this.files.length >= MAX_IMAGES ? `已选 ${this.files.length} 张（上限）` : `再添一张（${this.files.length}/${MAX_IMAGES}）`;

      this.files.forEach((f, i) => {
        const cell = thumbs.createDiv({ cls: 'mj-thumb' });
        const img = cell.createEl('img');
        img.src = URL.createObjectURL(f);
        const del = cell.createEl('button', { cls: 'mj-thumb-del', text: '×' });
        del.setAttribute('aria-label', '移除这张');
        del.addEventListener('click', (e) => {
          e.stopPropagation();
          this.files.splice(i, 1);
          renderThumbs();
        });
      });
    };

    const addFiles = (list) => {
      const arr = Array.prototype.slice.call(list || []);
      let added = 0;
      for (const f of arr) {
        if (!f || !f.type || f.type.indexOf('image/') !== 0) continue;
        if (this.files.length >= MAX_IMAGES) {
          notify(`最多 ${MAX_IMAGES} 张`);
          break;
        }
        this.files.push(f);
        added++;
      }
      if (added) renderThumbs();
    };

    const choose = (capture) => (capture ? cam : picker).click();
    drop.addEventListener('click', (ev) => {
      if (ev.target === picker || ev.target === cam) return;
      choose(false);
    });
    drop.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        choose(false);
      }
    });
    drop.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      choose(true);
    });

    picker.addEventListener('change', () => {
      addFiles(picker.files);
      picker.value = '';
    });
    cam.addEventListener('change', () => {
      addFiles(cam.files);
      cam.value = '';
    });

    // 桌面端：拖拽 / 粘贴
    drop.addEventListener('dragover', (e) => {
      e.preventDefault();
      drop.addClass('is-drag');
    });
    drop.addEventListener('dragleave', () => drop.removeClass('is-drag'));
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      drop.removeClass('is-drag');
      addFiles(e.dataTransfer && e.dataTransfer.files);
    });
    this.pasteHandler = (e) => {
      const items = (e.clipboardData && e.clipboardData.items) || [];
      const picked = [];
      for (const it of items) {
        if (it.type && it.type.indexOf('image/') === 0) {
          const f = it.getAsFile();
          if (f) picked.push(f);
        }
      }
      if (picked.length) {
        addFiles(picked);
        e.preventDefault();
      }
    };
    document.addEventListener('paste', this.pasteHandler);

    // 备注。iOS 键盘弹起后布局视口不变，输入框会被盖住，
    // 所以聚焦后等键盘动画结束再把输入框滚到可见区；另给一个「完成」收起键盘。
    const capWrap = contentEl.createDiv({ cls: 'mj-caption-wrap' });
    const capHead = capWrap.createDiv({ cls: 'mj-caption-head' });
    capHead.createSpan({ cls: 'mj-caption-label', text: '补充说明（可选）' });
    const capDone = capHead.createEl('button', { cls: 'mj-caption-done', text: '完成' });
    capDone.setAttribute('aria-label', '收起键盘');
    const cap = capWrap.createEl('textarea', { cls: 'mj-caption' });
    cap.placeholder = '比如「米饭 150g」「三个鸡翅」';
    cap.rows = 3;
    this.captionEl = cap;

    capDone.addEventListener('click', () => cap.blur());
    // 键盘只会盖住屏幕下半部分。把输入框直接排到标题下面，
    // 不再去猜键盘多高 —— 它天生就在上半屏，怎么弹都盖不到。
    const firstBlock = contentEl.children[1];
    if (firstBlock) contentEl.insertBefore(capWrap, firstBlock);

    // 滚动由 attachSheetDrag 的统一委托处理，这里只负责「完成」按钮的显隐
    cap.addEventListener('focus', () => capWrap.addClass('is-focused'));
    cap.addEventListener('blur', () => capWrap.removeClass('is-focused'));

    // 操作
    const actions = contentEl.createDiv({ cls: 'mj-actions' });
    const cancel = actions.createEl('button', { text: '取消', cls: 'mj-btn' });
    cancel.addEventListener('click', () => closeSmoothly(this));
    const ok = actions.createEl('button', { text: '保存并识别', cls: 'mj-btn mj-btn-primary' });
    this.okBtn = ok;

    ok.addEventListener('click', async () => {
      const text = cap.value.trim();
      const files = this.files.slice();
      if (!files.length && !text) {
        notify('拍张照，或者写一句吃了什么（如：馒头 100g）');
        return;
      }
      ok.disabled = true;
      cancel.disabled = true;
      ok.setText('识别中…');
      const notice = notify(files.length ? '正在压缩图片…' : 'AI 正在估算…', 1200);
      try {
        const images = [];
        for (let i = 0; i < files.length; i++) {
          if (files.length > 1) notice.setMessage(`正在压缩 ${i + 1}/${files.length}…`);
          const c = await compressImage(files[i]);
          images.push({ base64: c.base64, dataUrl: c.dataUrl, mime: c.mime });
        }
        if (images.length) notice.setMessage(images.length > 1 ? `AI 正在看这 ${images.length} 张…` : 'AI 正在看这餐…');
        const r = await logMeal(this.plugin, {
          images,
          caption: text,
          type: this.type,
        });
        notice.hide();
        if (r && r.skipped) {
          notify('没有写入：' + r.reason, 6000);
          ok.disabled = false;
          cancel.disabled = false;
          ok.setText('保存并识别');
          return;
        }
        const lowTip = r.entry.confidence === 'low' ? ' · 置信度低，建议核对' : '';
        notify(
          `已记录 ${r.entry.type}：${energyText(r.entry.calories, this.plugin.settings)}（今日 ${energyText(r.totals.calories, this.plugin.settings)}）${lowTip}`,
          lowTip ? 4000 : 2000
        );
        this.plugin.refreshDashboard();
        closeSmoothly(this);
      } catch (e) {
        notice.hide();
        console.error(e);
        notify('失败：' + (e && e.message ? e.message : e), 8000);
        ok.disabled = false;
        cancel.disabled = false;
        ok.setText('保存并识别');
      }
    });

    // 桌面端可直接回车提交
    cap.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) ok.click();
    });
  }

  onClose() {
    if (this.pasteHandler) document.removeEventListener('paste', this.pasteHandler);
    if (this._vpCleanup) this._vpCleanup();
    this.contentEl.empty();
  }
}

/** 关闭弹窗时先淡出再真正关闭，避免"啪"地消失 */
function closeSmoothly(modal) {
  try {
    if (!modal || !modal.modalEl) {
      if (modal) modal.close();
      return;
    }
    if (modal.modalEl.classList.contains('mj-closing')) return;
    modal.modalEl.classList.add('mj-closing');
    setTimeout(() => modal.close(), 150);
  } catch (e) {
    try {
      modal.close();
    } catch (err) {
      /* ignore */
    }
  }
}

/**
 * 键盘弹起时 iOS 的布局视口不变，只有视觉视口（visualViewport）缩小，
 * 所以 vh 单位算出来的高度还是整屏，弹窗底部照样被键盘盖住。
 * 这里把真实的视觉高度写成 --mj-vh，CSS 用它算 max-height。
 */
/**
 * 键盘遮挡的根治办法。
 *
 * 之前的做法是给弹窗父级加 padding-bottom（猜键盘高度），失败的原因是：
 * 那个父级 height:auto，加 padding 只会把它撑高，内容照样溢出到键盘下面。
 *
 * 现在换个思路：不去猜键盘多高，而是把「弹窗外层容器」直接钉在
 * visualViewport 上——键盘弹起时 visualViewport 会缩小，容器跟着缩，
 * 于是容器本身就是「键盘上沿以上」那块可见区域。弹窗贴在容器底部，
 * 就永远在键盘上方。
 */
function bindViewport(el, host) {
  const container = (el.closest && el.closest('.modal-container')) || el.parentElement;

  const apply = () => {
    if (!container) return;
    const vv = window.visualViewport;
    const h = Math.round((vv && vv.height) || window.innerHeight || 0);
    const top = Math.round((vv && vv.offsetTop) || 0);
    try {
      container.style.setProperty('--mj-vvh', `${h}px`);
      container.style.setProperty('--mj-vtop', `${top}px`);
      container.classList.add('mj-vv-host');
    } catch (e) {
      /* ignore */
    }
  };

  apply();

  const vv = window.visualViewport;
  const onResize = () => apply();
  try {
    if (vv && vv.addEventListener) {
      vv.addEventListener('resize', onResize);
      vv.addEventListener('scroll', onResize);
    }
    window.addEventListener('resize', onResize);
  } catch (e) {
    /* ignore */
  }

  host._vpCleanup = () => {
    try {
      if (vv && vv.removeEventListener) {
        vv.removeEventListener('resize', onResize);
        vv.removeEventListener('scroll', onResize);
      }
      window.removeEventListener('resize', onResize);
      if (container) {
        container.classList.remove('mj-vv-host');
        container.style.removeProperty('--mj-vvh');
        container.style.removeProperty('--mj-vtop');
      }
    } catch (e) {
      /* ignore */
    }
  };

  return apply;
}

/**
 * 把弹窗变成可下拉关闭的 sheet（按 gestures 的两段式）：
 * - track 阶段：1:1 跟手，直接写 transform，不加任何过渡
 * - release 阶段：过距离或速度阈值就滑下关闭，否则回弹
 * 关闭与回弹都用 transition，不用 keyframe —— 手指随时能抓住
 */
function attachSheetDrag(modal, modalEl, contentEl, applyViewport) {
  if (!modalEl || !contentEl) return;

  // 拖拽把手：视觉只有 4px，热区靠 ::after 撑到 46px
  const grip = document.createElement('div');
  grip.className = 'mj-sheet-grip';
  grip.setAttribute('role', 'button');
  grip.setAttribute('aria-label', '下拉关闭');
  const bar = document.createElement('span');
  bar.className = 'mj-sheet-grip-bar';
  grip.appendChild(bar);
  try {
    if (contentEl.parentElement === modalEl) modalEl.insertBefore(grip, contentEl);
    else modalEl.insertBefore(grip, modalEl.firstChild);
  } catch (e) {
    try {
      modalEl.appendChild(grip);
    } catch (err) {
      /* ignore */
    }
  }

  let dragging = false;
  let startY = 0;
  let dy = 0;
  let lastY = 0;
  let lastT = 0;
  let vel = 0;

  const setY = (y) => {
    modalEl.style.transform = y ? `translateY(${y}px)` : '';
  };

  grip.addEventListener('pointerdown', (e) => {
    dragging = true;
    startY = e.clientY;
    lastY = e.clientY;
    lastT = performance.now();
    vel = 0;
    dy = 0;
    modalEl.classList.add('is-dragging');
    try {
      grip.setPointerCapture(e.pointerId);
    } catch (err) {
      /* ignore */
    }
    e.preventDefault();
  });

  grip.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const now = performance.now();
    const dt = now - lastT;
    if (dt > 0) vel = (e.clientY - lastY) / dt;
    lastY = e.clientY;
    lastT = now;
    // 只允许向下拖：向上没有内容，硬顶住比橡皮筋更自然
    dy = Math.max(0, e.clientY - startY);
    setY(dy);
  });

  const finish = () => {
    if (!dragging) return;
    dragging = false;
    modalEl.classList.remove('is-dragging');
    const h = modalEl.offsetHeight || 420;
    // 距离或速度任一达标就关：只判距离会让快速一甩被忽略
    const shouldClose = dy > h * 0.3 || vel > 0.5;
    if (shouldClose) {
      modalEl.classList.add('is-sheet-closing');
      setY(h + 60);
      setTimeout(() => {
        try {
          modal.close();
        } catch (e) {
          /* ignore */
        }
      }, 240);
    } else {
      setY(0);
    }
    dy = 0;
    vel = 0;
  };

  grip.addEventListener('pointerup', finish);
  grip.addEventListener('pointercancel', finish);

  // 所有输入框获得焦点时，等键盘动画结束再把它滚到可见区中间。
  // 用事件委托，CaptureModal / EditEntryModal 里新增的输入框都能覆盖。
  contentEl.addEventListener('focusin', (e) => {
    const t = e.target;
    if (!t || (t.tagName !== 'INPUT' && t.tagName !== 'TEXTAREA')) return;
    setTimeout(() => {
      if (typeof applyViewport === 'function') applyViewport();
      // 输入框都排在内容前部，多数情况下不用滚。矮屏上如果仍超出
      // 「容器高度 60%」这条安全线（键盘大约就从这里开始），就把它滚进来。
      // 只看元素自己的几何位置，不依赖键盘高度，也不依赖视觉视口是否准确。
      try {
        const box = contentEl.getBoundingClientRect();
        const r = t.getBoundingClientRect();
        const safeBottom = box.top + box.height * 0.45;
        if (r.bottom > safeBottom) {
          contentEl.scrollTop += Math.ceil(r.bottom - safeBottom + 12);
        }
      } catch (err) {
        /* ignore */
      }
    }, 140);
  });
}

/** 把 vault 里的图片读成 base64，供重新识别用 */
function arrayBufferToBase64(buf) {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function vaultImageToBase64(app, path) {
  try {
    const f = app.vault.getAbstractFileByPath(path);
    if (!f) return null;
    const buf = await app.vault.readBinary(f);
    const ext = String(path).toLowerCase().split('.').pop();
    const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
    return { base64: arrayBufferToBase64(buf), mime };
  } catch (e) {
    return null;
  }
}

/* ==================================================================
 * 输入命名的弹窗（存模板用）
 * ================================================================== */

class PromptModal extends Modal {
  constructor(app, opts) {
    super(app);
    this.opts = opts || {};
    this.resolve = null;
  }

  openAndWait() {
    return new Promise((resolve) => {
      this.resolve = resolve;
      this.open();
    });
  }

  onOpen() {
    const { contentEl, modalEl } = this;
    modalEl.addClass('mj-modal-shell');
    contentEl.empty();
    contentEl.addClass('mj-modal');
    contentEl.createEl('h2', { text: this.opts.title || '命名' });
    const input = contentEl.createEl('input', { attr: { type: 'text' }, cls: 'mj-prompt-input' });
    input.value = this.opts.value || '';
    input.placeholder = this.opts.placeholder || '';
    const actions = contentEl.createDiv({ cls: 'mj-actions' });
    const cancel = actions.createEl('button', { text: '取消', cls: 'mj-btn' });
    cancel.addEventListener('click', () => this.finish(null));
    const ok = actions.createEl('button', { text: this.opts.cta || '保存', cls: 'mj-btn mj-btn-primary' });
    ok.addEventListener('click', () => this.finish(input.value.trim()));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.finish(input.value.trim());
    });
    setTimeout(() => {
      try {
        input.focus();
      } catch (e) {
        /* ignore */
      }
    }, 80);
  }

  finish(v) {
    if (this.resolve) {
      const r = this.resolve;
      this.resolve = null;
      r(v);
    }
    this.close();
  }

  onClose() {
    this.contentEl.empty();
    this.finish(null);
  }
}

/* ==================================================================
 * 编辑某一餐（图片 + 文字，可重新识别）
 * ================================================================== */

class EditEntryModal extends Modal {
  constructor(app, plugin, dateStr, entry) {
    super(app);
    this.plugin = plugin;
    this.dateStr = dateStr;
    this.entry = JSON.parse(JSON.stringify(entry));
    this.keep = Array.isArray(this.entry.images) ? this.entry.images.slice() : this.entry.image ? [this.entry.image] : [];
    this.added = [];
    this.busy = false;
  }

  onOpen() {
    const { contentEl, modalEl } = this;
    modalEl.addClass('mj-modal-shell');
    modalEl.addClass('mj-capture');
    contentEl.empty();
    contentEl.addClass('mj-modal');
    applyScale(contentEl, this.plugin.settings);
    const syncVH = bindViewport(modalEl, this);
    attachSheetDrag(this, modalEl, contentEl, syncVH);

    contentEl.createEl('h2', { text: '编辑这一餐' });

    const head = contentEl.createDiv({ cls: 'mj-edit-head' });
    this.type = this.entry.type || guessMealTypeByHour(moment().hour() + moment().minute() / 60);
    const headTime = head.createSpan({ cls: 'mj-edit-time', text: `${this.entry.time || '--:--'} ${this.type}` });
    head.createSpan({ cls: 'mj-edit-kcal', text: energyText(this.entry.calories, this.plugin.settings) });

    const names = (this.entry.items || []).map((i) => i.name).filter(Boolean).join('、');

    // 餐次可改：AI 按时间猜错了，或者这顿其实算加餐
    const typeRow = contentEl.createDiv({ cls: 'mj-types' });
    typeRow.setAttribute('role', 'group');
    typeRow.setAttribute('aria-label', '选择餐次');
    for (const t of MEAL_TYPES) {
      const btn = typeRow.createEl('button', { text: t, cls: 'mj-chip' });
      btn.setAttribute('aria-pressed', t === this.type ? 'true' : 'false');
      if (t === this.type) btn.addClass('is-active');
      btn.addEventListener('click', () => {
        this.type = t;
        typeRow.findAll('button').forEach((b) => {
          b.removeClass('is-active');
          b.setAttribute('aria-pressed', 'false');
        });
        btn.addClass('is-active');
        btn.setAttribute('aria-pressed', 'true');
        headTime.textContent = `${this.entry.time || '--:--'} ${this.type}`;
      });
    }

    // 数值微调：AI 估偏了直接在这里改，不用去翻 JSON
    const numGrid = contentEl.createDiv({ cls: 'mj-num-grid' });
    this.numEls = [];
    const nst = this.plugin.settings;
    for (const [k, label, unit] of [
      ['calories', '热量', 'kcal'],
      ['carbs', '碳水', 'g'],
      ['protein', '蛋白', 'g'],
      ['fat', '脂肪', 'g'],
    ]) {
      const isEnergy = k === 'calories';
      const cell = numGrid.createDiv({ cls: 'mj-num-cell' });
      cell.createDiv({ cls: 'mj-num-label', text: label });
      const input = cell.createEl('input', {
        cls: 'mj-num-input',
        attr: { type: 'number', inputmode: 'numeric', min: '0' },
      });
      input.setAttribute('data-k', k);
      // 内部存 kcal，输入框按用户选的单位显示
      input.value = String(isEnergy ? energyVal(this.entry[k], nst) : round(this.entry[k]));
      this.numEls.push(input);
      cell.createDiv({ cls: 'mj-num-unit', text: isEnergy ? energyUnit(nst) : unit });
    }

    // 食物名只是展示信息，放到输入区之后，别占走键盘上方的位置
    if (names) contentEl.createEl('p', { cls: 'mj-edit-items', text: names });

    this.mediaEl = contentEl.createDiv({ cls: 'mj-edit-media' });
    this.renderMedia();

    const capWrap = contentEl.createDiv({ cls: 'mj-caption-wrap' });
    const capHead = capWrap.createDiv({ cls: 'mj-caption-head' });
    capHead.createSpan({ cls: 'mj-caption-label', text: '文字说明' });
    const done = capHead.createEl('button', { cls: 'mj-caption-done', text: '完成' });
    this.capEl = capWrap.createEl('textarea', { cls: 'mj-caption' });
    this.capEl.value = this.entry.caption || '';
    this.capEl.placeholder = '比如「米饭 150g」「三个鸡翅」';
    this.capEl.rows = 3;
    done.addEventListener('click', () => this.capEl.blur());
    // 顺序为「餐次 → 备注 → 数值」：备注最常用，放在最上面保证一定可见；
    // 数值格靠下一点，聚焦时会由 focusin 的安全线把它滚进来
    contentEl.insertBefore(capWrap, numGrid);

    this.capEl.addEventListener('focus', () => capWrap.addClass('is-focused'));
    this.capEl.addEventListener('blur', () => capWrap.removeClass('is-focused'));

    const tplLink = contentEl.createEl('button', { cls: 'mj-edit-tpl', text: '存为常用模板' });
    tplLink.addEventListener('click', () => this.plugin.saveTemplateFromEntry(this.entry));

    const actions = contentEl.createDiv({ cls: 'mj-actions' });
    const cancel = actions.createEl('button', { text: '取消', cls: 'mj-btn' });
    cancel.addEventListener('click', () => closeSmoothly(this));
    this.rerunBtn = actions.createEl('button', { text: '重新识别', cls: 'mj-btn' });
    this.saveBtn = actions.createEl('button', { text: '保存', cls: 'mj-btn mj-btn-primary' });
    this.rerunBtn.addEventListener('click', () => this.commit(true));
    this.saveBtn.addEventListener('click', () => this.commit(false));
  }

  renderMedia() {
    const el = this.mediaEl;
    el.empty();

    for (const p of this.keep) {
      const tile = el.createDiv({ cls: 'mj-edit-tile' });
      try {
        const img = tile.createEl('img');
        img.src = this.app.vault.adapter.getResourcePath(p);
        img.alt = '';
      } catch (e) {
        /* 图片丢了就留空块 */
      }
      const del = tile.createEl('button', { cls: 'mj-edit-del', text: '×' });
      del.setAttribute('aria-label', '移除这张');
      del.addEventListener('click', () => {
        this.keep = this.keep.filter((x) => x !== p);
        this.renderMedia();
      });
    }

    for (const a of this.added) {
      const tile = el.createDiv({ cls: 'mj-edit-tile' });
      const img = tile.createEl('img');
      img.src = a.url;
      img.alt = '';
      const del = tile.createEl('button', { cls: 'mj-edit-del', text: '×' });
      del.setAttribute('aria-label', '移除这张');
      del.addEventListener('click', () => {
        this.added = this.added.filter((x) => x !== a);
        this.renderMedia();
      });
    }

    if (this.keep.length + this.added.length < 4) {
      const add = el.createDiv({ cls: 'mj-edit-add' });
      add.createSpan({ text: '+' });
      const picker = add.createEl('input', { attr: { type: 'file', accept: 'image/*', multiple: '' } });
      picker.addClass('mj-hidden-input');
      add.addEventListener('click', (ev) => {
        if (ev.target !== picker) picker.click();
      });
      picker.addEventListener('change', () => {
        const fs = Array.prototype.slice.call(picker.files || []);
        for (const f of fs) {
          if (this.keep.length + this.added.length >= 4) {
            notify('最多 4 张', 1200);
            break;
          }
          if (!f.type || f.type.indexOf('image/') !== 0) continue;
          this.added.push({ file: f, url: URL.createObjectURL(f) });
        }
        picker.value = '';
        this.renderMedia();
      });
    }
  }

  setBusy(b) {
    this.busy = b;
    [this.saveBtn, this.rerunBtn].forEach((x) => {
      if (x) x.disabled = b;
    });
  }

  readNumbers() {
    const st = this.plugin.settings;
    const out = {};
    for (const el of this.numEls || []) {
      const key = el.getAttribute('data-k');
      if (!key) continue;
      const raw = Math.max(0, Number(el.value) || 0);
      out[key] = key === 'calories' ? toKcal(raw, st) : raw;
    }
    return out;
  }

  fillNumbers(src) {
    const st = this.plugin.settings;
    for (const el of this.numEls || []) {
      const key = el.getAttribute('data-k');
      if (!key || !src || src[key] == null) continue;
      el.value = String(key === 'calories' ? energyVal(src[key], st) : round(src[key]));
    }
  }

  /** 把新加的照片落盘，落完清空待处理队列，避免重复写入 */
  async flushImages() {
    const paths = [];
    for (const a of this.added) {
      const c = await compressImage(a.file);
      const stamp = `${this.dateStr}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const p = await resolveImageTarget(this.app, this.plugin.settings, `${stamp}.jpg`);
      const dir = p.split('/').slice(0, -1).join('/');
      if (dir) await ensureFolder(this.app, dir);
      await this.app.vault.createBinary(p, dataUrlToArrayBuffer(c.dataUrl));
      paths.push(p);
    }
    if (paths.length) {
      this.keep = this.keep.concat(paths);
      this.added = [];
      this.renderMedia();
    }
    return this.keep;
  }

  async commit(rerun) {
    if (this.busy) return;
    this.setBusy(true);
    const notice = notify(rerun ? '正在重新识别…' : '保存中…', 0);
    try {
      const images = await this.flushImages();
      const caption = this.capEl.value.trim();

      if (rerun) {
        const imgs = [];
        for (const p of images) {
          const b = await vaultImageToBase64(this.app, p);
          if (b) imgs.push(b);
        }
        if (!imgs.length && !caption) throw new Error('没有图片也没有文字，无法识别');
        const dictionary = await loadFoodDict(this.app, this.plugin.settings);
        const r = await callAI(this.plugin.settings, {
          images: imgs,
          caption,
          mealType: this.entry.type,
          dictionary,
        });
        if (!r.isMeal) throw new Error('AI 判断这不是一餐' + (r.note ? '：' + r.note : ''));

        // 只把结果填进输入框，不直接落盘：先让用户看一眼、能改再保存
        this.aiPatch = {
          items: r.items,
          note: r.note,
          confidence: r.confidence,
          label: r.isLabel,
        };
        this.fillNumbers(r);
        notice.hide();
        this.setBusy(false);
        notify('已重新识别，数值可微调后再保存', 2600);
        return;
      }

      const nums = this.readNumbers();
      const patch = Object.assign(
        { images, image: images[0] || null, caption, type: this.type },
        this.aiPatch || {},
        nums
      );

      const day = await readDayPayload(this.app, this.plugin, this.dateStr);
      day.entries = day.entries.map((e) => (e.id === this.entry.id ? Object.assign({}, e, patch) : e));
      await writeDay(this.app, this.plugin.settings, this.dateStr, day);

      notice.hide();
      notify('已保存', 1200);
      this.plugin.refreshDashboard();
      closeSmoothly(this);
    } catch (e) {
      notice.hide();
      notify('失败：' + (e && e.message ? e.message : e), 6000);
      this.setBusy(false);
    }
  }

  onClose() {
    if (this._vpCleanup) this._vpCleanup();
    this.contentEl.empty();
  }
}

/* ==================================================================
 * 确认弹窗（删除用）
 * ================================================================== */

class ConfirmModal extends Modal {
  constructor(app, opts, plugin) {
    super(app);
    this.opts = opts || {};
    this.plugin = plugin || null;
    this.resolve = null;
  }

  openAndWait() {
    return new Promise((resolve) => {
      this.resolve = resolve;
      this.open();
    });
  }

  onOpen() {
    const { contentEl, modalEl } = this;
    modalEl.addClass('mj-modal-shell');
    contentEl.empty();
    applyScale(contentEl, this.plugin && this.plugin.settings);
    contentEl.addClass('mj-modal');
    contentEl.createEl('h2', { text: this.opts.title || '确认' });
    if (this.opts.body) contentEl.createEl('p', { cls: 'mj-confirm-body', text: this.opts.body });
    const actions = contentEl.createDiv({ cls: 'mj-actions' });
    const cancel = actions.createEl('button', { text: '取消', cls: 'mj-btn' });
    cancel.addEventListener('click', () => this.finish(false));
    const ok = actions.createEl('button', { text: this.opts.cta || '确定', cls: 'mj-btn mj-btn-danger' });
    ok.addEventListener('click', () => this.finish(true));
  }

  finish(v) {
    if (this.resolve) {
      const r = this.resolve;
      this.resolve = null;
      r(v);
    }
    this.close();
  }

  onClose() {
    this.contentEl.empty();
    this.finish(false);
  }
}

/* ==================================================================
 * 统计日历（GitHub 贡献图那种）
 * ================================================================== */

class CalendarModal extends Modal {
  constructor(app, plugin) {
    super(app);
    this.plugin = plugin;
    this.mode = 'month';
    this.lastMode = 'month';
    this.metric = 'calories';
    this.range = 30;
    this.cursor = moment();
    this.selectedDs = '';
    this.ROWS = 6;
    this.currentView = null;
    this._gen = 0;
  }

  async onOpen() {
    const { contentEl, modalEl } = this;
    modalEl.addClass('mj-modal-shell');
    modalEl.addClass('mj-modal-wide');
    contentEl.empty();
    contentEl.addClass('mj-modal');
    applyScale(contentEl, this.plugin.settings);
    contentEl.createEl('h2', { text: '统计' });

    this.data = await this.plugin.collectDailyTotals();

    const head = contentEl.createDiv({ cls: 'mj-cal-head' });
    const seg = head.createDiv({ cls: 'mj-seg' });
    this.segBtns = {};
    for (const [k, label] of [
      ['month', '月'],
      ['year', '年'],
      ['trend', '趋势'],
    ]) {
      const b = seg.createEl('button', { cls: 'mj-seg-btn', text: label });
      b.addEventListener('click', () => {
        if (this.mode === k) return;
        this.mode = k;
        this.render(0);
      });
      this.segBtns[k] = b;
    }

    this.navEl = head.createDiv({ cls: 'mj-cal-nav' });

    // 指标选择：一个按钮，点开是带图标的列表。
    // 以后要加「鱼油 / 维生素 D」之类的补剂，只往 METRIC_KEYS 里加一项就行。
    this.headEl = head;
    this.metrics = buildMetrics(this.plugin.settings);
    this.metricBtn = head.createEl('button', { cls: 'mj-metric-btn' });
    this.metricBtn.setAttribute('aria-label', '选择统计指标');
    this.metricBtnIco = this.metricBtn.createSpan({ cls: 'mj-metric-ico' });
    this.metricBtnLabel = this.metricBtn.createSpan({ cls: 'mj-metric-label' });
    const chev = this.metricBtn.createSpan({ cls: 'mj-metric-chev' });
    setIcon(chev, 'chevron-down');
    this.metricBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.toggleMetricMenu();
    });

    this.bodyEl = contentEl.createDiv({ cls: 'mj-cal-body' });

    const actions = contentEl.createDiv({ cls: 'mj-actions' });
    const close = actions.createEl('button', { text: '关闭', cls: 'mj-btn mj-btn-primary' });
    close.addEventListener('click', () => closeSmoothly(this));

    this.render(0);
  }

  metricTarget() {
    const s = this.plugin.settings || {};
    if (this.metric === 'water') return num(s.waterTarget) || 2000;
    const adv = s.advTargets || {};
    if (adv[this.metric] != null) return num(adv[this.metric]);
    const tg = s.targets || {};
    return num(tg[this.metric]) || num(DEFAULT_SETTINGS.targets[this.metric]) || 0;
  }

  /** 热量按用户选的单位换算，其它指标原样 */
  fmtMetric(v) {
    if (v == null) return 0;
    return this.metric === 'calories' ? energyVal(v, this.plugin.settings) : round(v);
  }

  metricValue(ds) {
    const row = this.data[ds];
    if (!row) return null;
    return num(row[this.metric]);
  }

  level(ds) {
    const v = this.metricValue(ds);
    if (v == null) return 0;
    const target = this.metricTarget();
    if (!target) return 0;
    const r = v / target;
    if (r <= 0) return 0;
    if (r <= 0.4) return 1;
    if (r <= 0.75) return 2;
    if (r <= 1.0) return 3;
    return 4;
  }

  /**
   * dir: 1 向下一月（内容从左滑进）、-1 向上一月、0 不做位移动画
   * 月↔月用左右平移；月↔年高度差大，用淡入淡出 + 高度过渡
   */
  render(dir) {
    this._gen += 1; // 作废还在飞的 showDay
    const body = this.bodyEl;
    const prevH = body.offsetHeight || 0;
    // 用字段记录当前视图。之前用 querySelector('.mj-view') 会拿到
    // 还挂在 DOM 里做离场动画的旧视图，连点几次就会堆叠、卡住不刷新。
    const oldView = this.currentView || null;
    if (this._clearTimer) {
      clearTimeout(this._clearTimer);
      this._clearTimer = null;
    }
    // 清掉遗留的离场视图
    Array.prototype.slice.call(body.querySelectorAll('.mj-view.mj-leaving')).forEach((n) => {
      if (n !== oldView && n.parentNode) n.parentNode.removeChild(n);
    });
    const wasMonth = this.lastMode === 'month';
    this.lastMode = this.mode;

    for (const k of Object.keys(this.segBtns || {})) {
      this.segBtns[k].toggleClass('is-active', this.mode === k);
    }
    this.updateMetricBtn();
    this.renderNav();

    const view = document.createElement('div');
    view.className = `mj-view mj-view-${this.mode}`;
    if (this.mode === 'month') this.buildMonth(view);
    else if (this.mode === 'year') this.buildYear(view);
    else this.buildTrend(view);

    if (!oldView || !oldView.parentNode) {
      body.appendChild(view);
      this.currentView = view;
      return;
    }

    const slide = this.mode === 'month' && wasMonth && (dir === 1 || dir === -1);

    body.style.height = `${prevH}px`;
    oldView.classList.add('mj-leaving');
    // 起始位移必须在插入之前就打上，插入后下一帧再撤掉，过渡才一定会触发
    view.classList.add(slide ? (dir > 0 ? 'mj-from-right' : 'mj-from-left') : 'mj-fade');
    body.appendChild(view);

    requestAnimationFrame(() => {
      view.classList.remove('mj-from-right', 'mj-from-left', 'mj-fade');
      oldView.classList.add(slide ? (dir > 0 ? 'mj-to-left' : 'mj-to-right') : 'mj-fade-out');
      body.style.height = `${view.offsetHeight}px`;
    });

    this.currentView = view;
    this._clearTimer = setTimeout(() => {
      if (oldView && oldView.parentNode) oldView.parentNode.removeChild(oldView);
      body.style.height = '';
      this._clearTimer = null;
    }, 320);
  }

  updateMetricBtn() {
    if (!this.metricBtnIco) return;
    const m = (this.metrics || METRIC_KEYS).find((x) => x.k === this.metric) || METRIC_KEYS[0];
    this.metricBtnIco.empty();
    setIcon(this.metricBtnIco, m.icon);
    ensureIcon(this.metricBtnIco, m.icon);
    if (this.metricBtnLabel) this.metricBtnLabel.textContent = m.label;
  }

  toggleMetricMenu() {
    if (this.metricMenu) {
      this.closeMetricMenu();
      return;
    }
    const menu = this.headEl.createDiv({ cls: 'mj-metric-menu' });
    for (const m of this.metrics) {
      const item = menu.createEl('button', { cls: 'mj-metric-item' });
      if (m.k === this.metric) item.addClass('is-active');
      const ic = item.createSpan({ cls: 'mj-metric-item-ico' });
      setIcon(ic, m.icon);
      ensureIcon(ic, m.icon);
      item.createSpan({ cls: 'mj-metric-item-label', text: m.label });
      item.createSpan({ cls: 'mj-metric-item-unit', text: m.unit });
      item.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (this.metric !== m.k) {
          this.metric = m.k;
          this.closeMetricMenu();
          this.render(0);
        } else {
          this.closeMetricMenu();
        }
      });
    }
    this.metricMenu = menu;
    // 点别处收起
    this._menuOutside = (ev) => {
      if (menu.contains(ev.target) || this.metricBtn.contains(ev.target)) return;
      this.closeMetricMenu();
    };
    setTimeout(() => document.addEventListener('click', this._menuOutside), 0);
  }

  closeMetricMenu() {
    if (this._menuOutside) {
      document.removeEventListener('click', this._menuOutside);
      this._menuOutside = null;
    }
    if (this.metricMenu && this.metricMenu.parentNode) {
      this.metricMenu.parentNode.removeChild(this.metricMenu);
    }
    this.metricMenu = null;
  }

  renderNav() {
    const nav = this.navEl;
    nav.empty();
    const group = (onPrev, label, onNext, prevAria, nextAria) => {
      const g = nav.createDiv({ cls: 'mj-nav-group' });
      const p = g.createEl('button', { cls: 'mj-nav-btn', text: '‹' });
      p.setAttribute('aria-label', prevAria);
      p.addEventListener('click', onPrev);
      g.createSpan({ cls: 'mj-nav-label', text: label });
      const n = g.createEl('button', { cls: 'mj-nav-btn', text: '›' });
      n.setAttribute('aria-label', nextAria);
      n.addEventListener('click', onNext);
    };

    group(
      () => {
        this.cursor = this.cursor.subtract(12, 'months');
        this.render(0);
      },
      this.cursor.format('YYYY'),
      () => {
        this.cursor = this.cursor.subtract(-12, 'months');
        this.render(0);
      },
      '上一年',
      '下一年'
    );

    if (this.mode === 'month') {
      group(
        () => {
          this.cursor = this.cursor.subtract(1, 'months');
          this.render(-1);
        },
        this.cursor.format('M月'),
        () => {
          this.cursor = this.cursor.subtract(-1, 'months');
          this.render(1);
        },
        '上一月',
        '下一月'
      );
    }
  }

  buildMonth(view) {
    const ws = this.plugin.settings.weekStart === 'monday' ? 1 : 0;
    const todayStr = moment().format('YYYY-MM-DD');
    const firstOfMonth = moment(this.cursor.format('YYYY-MM') + '-01');
    const daysInMonth = firstOfMonth.daysInMonth();
    const lead = (firstOfMonth.day() - ws + 7) % 7;

    const dows = [
      ['日', '一', '二', '三', '四', '五', '六'],
      ['一', '二', '三', '四', '五', '六', '日'],
    ][ws];

    const head = view.createDiv({ cls: 'mj-cal-dow-row' });
    for (const d of dows) head.createDiv({ cls: 'mj-cal-dow', text: d });

    const grid = view.createDiv({ cls: 'mj-cal-grid' });
    for (let i = 0; i < lead; i++) grid.createDiv({ cls: 'mj-cal-cell is-blank' });

    for (let d = 1; d <= daysInMonth; d++) {
      const ds = `${firstOfMonth.format('YYYY-MM')}-${String(d).padStart(2, '0')}`;
      const lv = this.level(ds);
      const cell = grid.createEl('button', { cls: `mj-cal-cell lv${lv}` });
      cell.createSpan({ cls: 'mj-cal-day', text: String(d) });
      if (ds === todayStr) cell.addClass('is-today');
      if (ds > todayStr) cell.addClass('is-future');
      const mv = this.metricValue(ds);
      if (mv != null) {
        cell.createSpan({ cls: 'mj-cal-kcal', text: String(this.fmtMetric(mv)) });
      }
      const unit = ((this.metrics || METRIC_KEYS).find((m) => m.k === this.metric) || {}).unit || '';
      const label = mv != null ? `${ds}　${round(mv)} ${unit}` : `${ds}　无记录`;
      cell.title = label;
      cell.setAttribute('aria-label', label);
      cell.addEventListener('click', () => this.showDay(ds, cell));
    }

    // 只补齐到当前这一行结束：多补出来的整行空白很难看。
    // 月份之间高度不同的问题交给 .mj-cal-body 的高度过渡处理。
    const filled = lead + daysInMonth;
    const tail = (7 - (filled % 7)) % 7;
    for (let i = 0; i < tail; i++) grid.createDiv({ cls: 'mj-cal-cell is-blank' });

    this.detailEl = view.createDiv({ cls: 'mj-cal-detail' });
    this.detailEl.createDiv({ cls: 'mj-cal-detail-hint', text: '点某一天查看当天统计' });
    // 点详情区跳到当天笔记（之前只加了样式没绑事件，点了没反应）
    this.detailEl.addEventListener('click', () => {
      if (this.selectedDs) this.openDayFile(this.selectedDs);
    });
    this.selectedDs = '';
  }

  async showDay(ds, cell) {
    if (!this.detailEl) return;
    const box = this.detailEl;
    const gen = ++this._gen; // 本次请求的代号，视图一换就作废
    this.selectedDs = ds;
    try {
      const active = this.bodyEl.querySelector('.mj-cal-cell.is-selected');
      if (active) active.classList.remove('is-selected');
      if (cell) cell.classList.add('is-selected');

      const entries = await this.plugin.readDayEntries(ds);
      // 读文件期间切了月份 / 改了视图，直接丢弃，别把旧日期的内容写进新界面
      if (gen !== this._gen || !box.parentNode) return;
      const bodyEl = this.bodyEl;
      const h0 = bodyEl.offsetHeight;
      box.empty();
      const t = sumTotals(entries);
      const tg = this.plugin.settings.targets;

      const head = box.createDiv({ cls: 'mj-cal-detail-head' });
      head.createDiv({ cls: 'mj-cal-detail-date', text: moment(ds).format('M月D日 dddd') });
      const st = this.plugin.settings;
      head.createDiv({
        cls: 'mj-cal-detail-sum',
        text: `${energyVal(t.calories, st)} / ${energyVal(tg.calories, st)} ${energyUnit(st)}`,
      });

      const nums = box.createDiv({ cls: 'mj-cal-detail-nums' });
      const pair = (label, val, target) => {
        const el = nums.createDiv({ cls: 'mj-cal-detail-num' });
        el.createDiv({ cls: 'mj-cal-detail-val', text: `${round(val)}g` });
        el.createDiv({ cls: 'mj-cal-detail-label', text: `${label} / ${round(target)}` });
      };
      pair('碳水', t.carbs, tg.carbs);
      pair('蛋白', t.protein, tg.protein);
      pair('脂肪', t.fat, tg.fat);

      if (entries.length) {
        const list = box.createDiv({ cls: 'mj-cal-detail-list' });
        for (const e of entries.slice().sort(byTime)) {
          const row = list.createDiv({ cls: 'mj-cal-detail-row' });
          row.createSpan({ cls: 'mj-cal-detail-time', text: e.time || '--:--' });
          row.createSpan({ cls: 'mj-cal-detail-type', text: e.type || '' });
          row.createSpan({
            cls: 'mj-cal-detail-names',
            text: (e.items || []).map((i) => i.name).filter(Boolean).join('、') || '—',
          });
          row.createSpan({ cls: 'mj-cal-detail-cal', text: String(round(e.calories)) });
        }
      } else {
        box.createDiv({ cls: 'mj-cal-detail-hint', text: '这天没有记录' });
      }

      const jump = box.createSpan({ cls: 'mj-cal-detail-jump' });
      jump.setAttribute('aria-label', '打开当天笔记');
      setIcon(jump, 'corner-right-up');
      ensureIcon(jump, 'corner-right-up');
      box.classList.add('is-clickable');
      box.title = '点击打开当天笔记';

      // 详情变高时让整个弹窗平滑长高，而不是一下子跳出来
      const h1 = bodyEl.offsetHeight;
      bodyEl.style.height = `${h0}px`;
      requestAnimationFrame(() => {
        bodyEl.style.height = `${h1}px`;
      });
      setTimeout(() => {
        bodyEl.style.height = '';
      }, 300);

      playDetailIn(box);
    } catch (e) {
      box.empty();
      box.createDiv({ cls: 'mj-cal-detail-hint', text: '读取失败：' + (e.message || e) });
      playDetailIn(box);
    }
  }

  async openDayFile(ds) {
    if (!ds) return;
    const path = this.plugin.dayPath(ds);
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!file || !(file instanceof TFile)) {
      notify('这天还没有记录文件');
      return;
    }
    try {
      this.modalEl.addClass('mj-closing');
    } catch (e) {
      /* ignore */
    }
    setTimeout(() => {
      this.close();
      const leaf = this.app.workspace.getLeaf(false);
      if (leaf && leaf.openFile) leaf.openFile(file);
    }, 160);
  }

  /** 趋势：近 N 天的折线，看波动 */
  buildTrend(view) {
    const list = this.metrics || METRIC_KEYS;
    const meta = list.find((m) => m.k === this.metric) || METRIC_KEYS[0];
    const range = this.range || 30;

    const seg = view.createDiv({ cls: 'mj-seg mj-seg-range' });
    for (const r of [7, 30, 90]) {
      const b = seg.createEl('button', { cls: `mj-seg-btn${range === r ? ' is-active' : ''}`, text: `${r} 天` });
      b.addEventListener('click', () => {
        if (this.range === r) return;
        this.range = r;
        this.render(0);
      });
    }

    const pts = [];
    for (let i = range - 1; i >= 0; i--) {
      const ds = moment().subtract(i, 'days').format('YYYY-MM-DD');
      const v = this.metricValue(ds);
      pts.push({ ds, v: v == null ? 0 : num(v), has: v != null });
    }

    const recorded = pts.filter((p) => p.has);
    const sum = recorded.reduce((a, p) => a + p.v, 0);
    const avg = recorded.length ? sum / recorded.length : 0;
    const peak = recorded.reduce((a, p) => Math.max(a, p.v), 0);

    const head = view.createDiv({ cls: 'mj-trend-head' });
    const stat = (label, value, unit) => {
      const cell = head.createDiv({ cls: 'mj-trend-stat' });
      cell.createDiv({ cls: 'mj-trend-stat-val', text: `${value}${unit}` });
      cell.createDiv({ cls: 'mj-trend-stat-label', text: label });
    };
    const isEnergy = this.metric === 'calories';
    const eu = isEnergy ? ` ${energyUnit(this.plugin.settings)}` : meta.unit;
    stat('平均', isEnergy ? energyVal(avg, this.plugin.settings) : round(avg), eu);
    stat('最高', isEnergy ? energyVal(peak, this.plugin.settings) : round(peak), eu);
    stat('记录', recorded.length, ' 天');

    const W = 320;
    const H = 150;
    const PAD = 12;
    const target = this.metricTarget();
    const maxV = Math.max(peak, target, 1);
    const x = (i) => PAD + (i * (W - PAD * 2)) / Math.max(1, pts.length - 1);
    const y = (v) => H - PAD - (v / maxV) * (H - PAD * 2);

    let line = '';
    let area = `M ${x(0).toFixed(1)} ${(H - PAD).toFixed(1)}`;
    pts.forEach((p, i) => {
      const px = x(i).toFixed(1);
      const py = y(p.v).toFixed(1);
      line += `${i ? 'L' : 'M'} ${px} ${py} `;
      area += ` L ${px} ${py}`;
    });
    area += ` L ${x(pts.length - 1).toFixed(1)} ${(H - PAD).toFixed(1)} Z`;

    const ty = y(target).toFixed(1);
    this.trendLabelEl = view.createDiv({ cls: 'mj-trend-pick', text: '点折线上的圆点看当天数值' });
    const chart = view.createDiv({ cls: 'mj-trend-chart' });
    // 逐个建 SVG 元素，不用 innerHTML。社区审核把 innerHTML 当 XSS 风险点，
    // 即便这里的数据全是自己算出来的数字，也一律按规范来。
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('class', 'mj-trend-svg');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', `${meta.label}趋势`);

    const addPath = (d, cls) => {
      const el = document.createElementNS(NS, 'path');
      el.setAttribute('d', d);
      el.setAttribute('class', cls);
      svg.appendChild(el);
    };

    addPath(area, 'mj-trend-area');

    const tline = document.createElementNS(NS, 'line');
    tline.setAttribute('x1', String(PAD));
    tline.setAttribute('y1', ty);
    tline.setAttribute('x2', String(W - PAD));
    tline.setAttribute('y2', ty);
    tline.setAttribute('class', 'mj-trend-target');
    svg.appendChild(tline);

    addPath(line, 'mj-trend-line');

    pts.forEach((p, i) => {
      if (!p.has) return;
      const dot = document.createElementNS(NS, 'circle');
      dot.setAttribute('cx', x(i).toFixed(1));
      dot.setAttribute('cy', y(p.v).toFixed(1));
      dot.setAttribute('r', '8');
      dot.setAttribute('class', 'mj-trend-hit');
      dot.addEventListener('click', () => {
        if (this.trendLabelEl) this.trendLabelEl.textContent = `${p.ds}　${round(p.v)} ${meta.unit}`;
      });
      svg.appendChild(dot);
    });

    chart.appendChild(svg);

    const axis = view.createDiv({ cls: 'mj-trend-axis' });
    const first = pts[0];
    const last = pts[pts.length - 1];
    axis.createSpan({ text: moment(first.ds).format('M月D日') });
    axis.createSpan({ text: `目标 ${round(target)}${meta.unit}` });
    axis.createSpan({ text: moment(last.ds).format('M月D日') });
  }

  buildYear(view) {
    const weeks = 52;
    const unit = ((this.metrics || METRIC_KEYS).find((m) => m.k === this.metric) || {}).unit || '';
    const ws = this.plugin.settings.weekStart === 'monday' ? 1 : 0;
    const todayStr = moment().format('YYYY-MM-DD');
    const offset = ((moment().day() - ws + 7) % 7) + (weeks - 1) * 7;

    const wrap = view.createDiv({ cls: 'mj-heat' });
    const monthsRow = wrap.createDiv({ cls: 'mj-heat-months' });
    const body = wrap.createDiv({ cls: 'mj-heat-body' });
    const wd = body.createDiv({ cls: 'mj-heat-weekdays' });
    const dows = [
      ['', '一', '', '三', '', '五', ''],
      ['一', '', '三', '', '五', '', '日'],
    ][ws];
    dows.forEach((t) => wd.createDiv({ cls: 'mj-heat-wd', text: t }));
    const grid = body.createDiv({ cls: 'mj-heat-grid' });

    let lastMonth = '';
    for (let w = 0; w < weeks; w++) {
      const firstDay = moment().subtract(offset - w * 7, 'days');
      const mLabel = firstDay.format('M月');
      const cell = monthsRow.createDiv({ cls: 'mj-heat-month' });
      if (mLabel !== lastMonth) {
        cell.textContent = mLabel;
        lastMonth = mLabel;
      }
      const col = grid.createDiv({ cls: 'mj-heat-week' });
      for (let i = 0; i < 7; i++) {
        const d = moment().subtract(offset - (w * 7 + i), 'days');
        const ds = d.format('YYYY-MM-DD');
        const c = col.createDiv({ cls: `mj-heat-cell lv${this.level(ds)}` });
        if (ds === todayStr) c.addClass('is-today');
        if (ds > todayStr) c.addClass('is-future');
        const mv = this.metricValue(ds);
        c.title = mv != null ? `${ds}　${this.fmtMetric(mv)} ${unit}` : `${ds}　无记录`;
      }
    }

    wrap.scrollLeft = wrap.scrollWidth;
    setTimeout(() => {
      wrap.scrollLeft = wrap.scrollWidth;
    }, 0);

    const legend = view.createDiv({ cls: 'mj-cal-legend' });
    legend.createSpan({ text: '少' });
    for (let i = 0; i <= 4; i++) legend.createDiv({ cls: `mj-heat-cell lv${i}` });
    legend.createSpan({ text: '多' });
  }

  onClose() {
    this.contentEl.empty();
  }
}

/* ==================================================================
 * 面板视图
 * ================================================================== */

class MealDashboardView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.remainMode = false;
    // 渲染代次：并发 render 时只有最后一次的结果能落到 DOM
    this._renderGen = 0;
  }

  getViewType() {
    return VIEW_TYPE;
  }

  getDisplayText() {
    return '饮食面板';
  }

  getIcon() {
    return 'utensils';
  }

  async onOpen() {
    await this.render();
  }

  /** 加完水只更新条和数字，不重建面板（重建会打断进度条的过渡） */
  setWater(v) {
    // 如果期间发生过整页重渲染，手里的节点已经脱离文档，
    // 再改它的 width 是不会显示出来的 —— 这时直接重绘一次
    if (!this._waterFill || !this._waterFill.isConnected) {
      this.render();
      return;
    }
    const target = num(this.plugin.settings.waterTarget) || 2000;
    const pct = target > 0 ? Math.min(100, (num(v) / target) * 100) : 0;
    this._waterFill.style.width = `${pct.toFixed(1)}%`;
    if (this._waterNum) {
      this._waterNum.textContent = `${round(v)} / ${round(target)} ml`;
    }
  }

  async render() {
    // 并发保护：读文件是异步的，期间可能又触发一次 render。
    // 之前没有这道锁，两次渲染各自 empty 后各自 append，侧栏就会出现两份/三份重复内容。
    const gen = ++this._renderGen;
    const root = this.contentEl;
    root.empty();
    root.addClass('mj-dash');
    applyScale(root, this.plugin.settings);

    // 动画标记在同步段就置位：否则并发渲染都会判定自己是"首次"，点一次按钮四个环重播一遍
    const animateRings = !this._ringsDone;
    this._ringsDone = true;

    const today = moment().format('YYYY-MM-DD');
    const dayData = await readDayPayload(this.app, this.plugin, today);
    if (gen !== this._renderGen) return;

    const entries = dayData.entries;
    const totals = sumTotals(entries);
    const tg = this.plugin.settings.targets;
    const cfg = this.plugin.settings;

    // 头部
    const head = root.createDiv({ cls: 'mj-dash-head' });
    const titleBox = head.createDiv({ cls: 'mj-dash-title' });
    titleBox.createDiv({ cls: 'mj-dash-day', text: moment().format('M月D日 dddd') });
    titleBox.createDiv({ cls: 'mj-dash-sub', text: `${entries.length} 餐 · 今日进度` });
    const headActions = head.createDiv({ cls: 'mj-head-actions' });
    const statBtn = headActions.createEl('button', { cls: 'mj-stat-btn' });
    statBtn.setAttribute('aria-label', '统计日历');
    statBtn.title = '统计日历';
    setIcon(statBtn, 'calendar-days');
    statBtn.addEventListener('click', () => this.plugin.openCalendar());

    const addBtn = headActions.createEl('button', { cls: 'mj-add-btn' });
    addBtn.setAttribute('aria-label', '记录这一餐');
    setIcon(addBtn, 'plus');
    addBtn.createSpan({ text: '记一餐' });
    addBtn.addEventListener('click', () => this.plugin.openCapture());

    // 环形指标
    // 四项指标：2×2 卡片（图标 + 单位 + 大数字 + 右侧小环）
    const stats = root.createDiv({ cls: 'mj-stats' });
    const statDefs = [
      { key: 'cal', label: '热量', val: totals.calories, target: tg.calories, unit: energyUnit(cfg), color: 'var(--mj-good)', icon: 'flame', energy: true },
      { key: 'carb', label: '碳水', val: totals.carbs, target: tg.carbs, unit: 'g', color: 'var(--mj-c)', icon: 'wheat' },
      { key: 'prot', label: '蛋白', val: totals.protein, target: tg.protein, unit: 'g', color: 'var(--mj-p)', icon: 'drumstick' },
      { key: 'fat', label: '脂肪', val: totals.fat, target: tg.fat, unit: 'g', color: 'var(--mj-f)', icon: 'droplet' },
    ];
    for (const r of statDefs) {
      const pct = r.target > 0 ? Math.round((r.val / r.target) * 100) : 0;
      const card = stats.createDiv({ cls: `mj-stat mj-stat-${r.key}` });
      card.setAttribute('aria-label', `${r.label}：${round(r.val)} / ${round(r.target)} ${r.unit}，${pct}%`);

      const top = card.createDiv({ cls: 'mj-stat-top' });
      const chip = top.createSpan({ cls: 'mj-stat-icon' });
      chip.style.color = r.color;
      setIcon(chip, r.icon);
      ensureIcon(chip, r.icon);
      top.createSpan({ cls: 'mj-stat-name', text: r.label });

      const remain = Math.max(0, num(r.target) - num(r.val));
      const shown = this.remainMode ? remain : r.val;
      const shownOut = r.energy ? energyVal(shown, cfg) : round(shown);
      const bodyEl = card.createDiv({ cls: 'mj-stat-body' });
      const figs = bodyEl.createDiv({ cls: 'mj-stat-figs' });
      figs.createDiv({ cls: 'mj-stat-unit', text: this.remainMode ? '剩余' : r.unit });
      figs.createDiv({ cls: 'mj-stat-val', text: String(shownOut) });

      const valText = r.energy ? energyText(r.val, cfg) : `${round(r.val)} ${r.unit}`;
      const remainText = r.energy ? energyText(remain, cfg) : `${round(remain)} ${r.unit}`;

      card.setAttribute('role', 'button');
      card.setAttribute('tabindex', '0');
      card.title = this.remainMode
        ? `已摄入 ${valText}，点一下看已摄入`
        : `还差 ${remainText}，点一下看剩余`;
      const flip = () => {
        this.remainMode = !this.remainMode;
        this.render();
      };
      card.addEventListener('click', flip);
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          flip();
        }
      });

      const wrap = bodyEl.createDiv({ cls: 'mj-ring-wrap mj-ring-sm' });
      const svg = buildRingSvg(pct, r.color, null, animateRings);
      wrap.appendChild(svg);
      if (cfg.showPercent !== false) {
        const pctEl = wrap.createDiv({ cls: 'mj-ring-pct', text: `${pct}%` });
        pctEl.style.color = r.color;
      }
    }

    // 进阶营养（可选）
    if (cfg.advancedNutrients) {
      const advDefs = [
        { k: 'fiber', label: '纤维', unit: 'g' },
        { k: 'sugar', label: '糖', unit: 'g' },
        { k: 'sodium', label: '钠', unit: 'mg' },
        { k: 'satfat', label: '饱和脂肪', unit: 'g' },
        { k: 'transfat', label: '反式脂肪', unit: 'g' },
      ];
      const adv = root.createDiv({ cls: 'mj-adv' });
      for (const d of advDefs) {
        const cell = adv.createDiv({ cls: 'mj-adv-cell' });
        cell.createDiv({ cls: 'mj-adv-val', text: `${round(totals[d.k])}${d.unit}` });
        cell.createDiv({ cls: 'mj-adv-label', text: d.label });
      }
    }

    // 饮水与补剂
    if (cfg.trackHabits) {
      const habit = root.createDiv({ cls: 'mj-habit' });
      const hTop = habit.createDiv({ cls: 'mj-habit-top' });
      const hTitle = hTop.createDiv({ cls: 'mj-habit-title' });
      const hIco = hTitle.createSpan({ cls: 'mj-habit-ico' });
      setIcon(hIco, 'droplets');
      ensureIcon(hIco, 'droplets');
      hTitle.createSpan({ text: '饮水' });
      this._waterNum = hTop.createSpan({
        cls: 'mj-habit-num',
        text: `${round(dayData.water)} / ${round(cfg.waterTarget)} ml`,
      });

      const bar = habit.createDiv({ cls: 'mj-habit-bar' });
      const fill = bar.createDiv({ cls: 'mj-habit-fill' });
      this._waterFill = fill;
      const pct = cfg.waterTarget > 0 ? Math.min(100, (num(dayData.water) / num(cfg.waterTarget)) * 100) : 0;
      fill.style.width = `${pct.toFixed(1)}%`;

      const btns = habit.createDiv({ cls: 'mj-habit-btns' });
      // 连点会并发读同一个旧值，导致写入丢失；用一条链串起来
      this._habitChain = this._habitChain || Promise.resolve();
      const addWater = (ml) => {
        this._habitChain = this._habitChain
          .then(() => this.plugin.bumpWater(ml))
          .then((v) => this.setWater(v))
          .catch((err) => {
            notify('保存失败：' + (err && err.message ? err.message : err), 5000);
          });
        return this._habitChain;
      };
      for (const ml of [200, 300, 500]) {
        const b = btns.createEl('button', { cls: 'mj-habit-btn', text: `+${ml}` });
        b.addEventListener('click', () => addWater(ml));
      }
      const undo = btns.createEl('button', { cls: 'mj-habit-btn is-ghost', text: '撤回' });
      undo.addEventListener('click', () => addWater(-250));

      const suppNames = this.plugin.supplementNames();
      if (suppNames.length) {
        const chips = habit.createDiv({ cls: 'mj-habit-chips' });
        for (const name of suppNames) {
          const on = !!(dayData.supps && dayData.supps[name]);
          const chip = chips.createEl('button', { cls: `mj-supp${on ? ' is-on' : ''}` });
          const ci = chip.createSpan({ cls: 'mj-supp-ico' });
          setIcon(ci, on ? 'check' : 'plus');
          ensureIcon(ci, on ? 'check' : 'plus');
          chip.createSpan({ text: name });
          chip.addEventListener('click', () => {
            this._habitChain = this._habitChain || Promise.resolve();
            this._habitChain = this._habitChain
              .then(() => this.plugin.toggleSupp(name))
              .then((onNow) => {
                if (!chip.isConnected) {
                  this.render();
                  return;
                }
                chip.classList.toggle('is-on', !!onNow);
                const ico = chip.querySelector('.mj-supp-ico');
                if (ico) {
                  ico.empty();
                  setIcon(ico, onNow ? 'check' : 'plus');
                  ensureIcon(ico, onNow ? 'check' : 'plus');
                }
              })
              .catch((err) => {
                notify('打卡失败：' + (err && err.message ? err.message : err), 5000);
              });
          });
        }
      }
    }

    // 今日餐次列表
    const listBox = root.createDiv({ cls: 'mj-meals' });
    if (!entries.length) {
      listBox.createDiv({ cls: 'mj-empty', text: '今天还没有记录，点右上角「记一餐」。' });
    } else {
      for (const e of [...entries].sort(byTime)) {
        const row = listBox.createDiv({ cls: 'mj-meal-row' });
        const left = row.createDiv({ cls: 'mj-meal-left' });
        left.createDiv({ cls: 'mj-meal-time', text: e.time || '--:--' });
        left.createDiv({ cls: 'mj-meal-type', text: e.type || '' });
        const mid = row.createDiv({ cls: 'mj-meal-mid' });
        const names = (e.items || []).map((i) => i.name).join('、') || '未识别';
        mid.createDiv({ cls: 'mj-meal-names', text: truncate(names, 40) });
        mid.createDiv({
          cls: 'mj-meal-macros',
          text: `C${round(e.carbs)} · P${round(e.protein)} · F${round(e.fat)}`,
        });
        const right = row.createDiv({ cls: 'mj-meal-cal' });
        right.createDiv({ cls: 'mj-meal-cal-val', text: String(energyVal(e.calories, cfg)) });
        right.createDiv({ cls: 'mj-meal-cal-unit', text: energyUnit(cfg) });
        const editBtn = row.createEl('button', { cls: 'mj-meal-del mj-meal-edit' });
        setIcon(editBtn, 'pencil');
        editBtn.setAttribute('aria-label', `编辑 ${e.time || ''} 这条记录`);
        editBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          this.plugin.askEdit(today, e);
        });

        const delBtn = row.createEl('button', { cls: 'mj-meal-del' });
        setIcon(delBtn, 'trash-2');
        delBtn.setAttribute('aria-label', `删除 ${e.time || ''} 这条记录`);
        delBtn.addEventListener('click', async (ev) => {
          ev.stopPropagation();
          await this.plugin.askDelete(today, e);
        });
      }
    }

    // 本周热量（起始日可设置：周日 / 周一）
    const week = root.createDiv({ cls: 'mj-week' });
    week.createDiv({ cls: 'mj-week-title', text: '本周热量' });
    const bars = week.createDiv({ cls: 'mj-week-bars' });
    const days = [];
    const weekList = weekDays(this.plugin.settings.weekStart);
    for (const w of weekList) {
      const ents = w.date === today ? entries : await this.plugin.readDayEntries(w.date);
      days.push({ ds: w.date, label: w.label, cal: sumTotals(ents).calories, isToday: w.date === today });
    }
    const maxCal = Math.max(tg.calories, ...days.map((d) => d.cal)) || 1;
    for (const d of days) {
      const col = bars.createDiv({ cls: 'mj-week-col' });
      if (d.isToday) col.addClass('is-today');
      const track = col.createDiv({ cls: 'mj-week-track' });
      const fill = track.createDiv({ cls: 'mj-week-fill' });
      fill.style.height = `${Math.round((d.cal / maxCal) * 100)}%`;
      if (d.cal > tg.calories) fill.addClass('is-over');
      col.createDiv({ cls: 'mj-week-label', text: d.label });
      col.title = `${d.ds}　${energyText(d.cal, cfg)}`;
    }
  }
}

/* ==================================================================
 * 设置页
 * ================================================================== */

class MealJournalSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  /** 把「可选模型」下拉渲染进占位容器；animate=true 时带一段淡入上浮 */
  renderModelPicker(el, s, animate) {
    if (!el) return;
    el.empty();
    const ids = Array.isArray(this.plugin.modelCache) ? this.plugin.modelCache : [];
    if (!ids.length) return;
    const setting = new Setting(el)
      .setName('可选模型')
      .setDesc(`服务商返回 ${ids.length} 个，选中即填到上面的输入框。`)
      .addDropdown((dd) => {
        dd.addOption('', '— 选择一个 —');
        for (const id of ids.slice(0, 400)) dd.addOption(id, id);
        dd.setValue(ids.indexOf(s.model) >= 0 ? s.model : '');
        dd.onChange(async (v) => {
          if (!v) return;
          s.model = v;
          await this.plugin.saveSettings();
          // 只更新输入框，不整页重渲染，避免滚动位置丢失
          if (this._modelInputEl) this._modelInputEl.value = v;
        });
      });
    if (animate) setting.settingEl.addClass('mj-picker-in');
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass('mj-settings');
    const s = this.plugin.settings;
    applyScale(containerEl, s);

    // 面板找不回来是高频问题（重启 / 更新插件后右栏空了），
    // 设置页首屏就给一个明确的入口，比命令面板好找。
    new Setting(containerEl)
      .setName('饮食面板')
      .setDesc('面板固定在右侧边栏。如果被关掉了，点这里重新打开。')
      .addButton((b) =>
        b
          .setButtonText('打开面板')
          .setCta()
          .onClick(() => this.plugin.activateView())
      );

    /**
     * 折叠组：标题行本身就是一条原生 Setting，按钮在右侧，
     * 展开后的子项仍旧是原生 Setting —— 这样主题的卡片样式、字号、对齐全部沿用，
     * 不用自己画网格（自己画就会飘到卡片外面去）。
     */
    const group = (title, desc, open, build) => {
      const head = new Setting(containerEl).setName(title);
      if (desc) head.setDesc(desc);
      const body = containerEl.createDiv({ cls: 'mj-group-body' });
      let shown = !!open;
      const paint = () => {
        body.empty();
        body.toggleClass('is-hidden', !shown);
        if (shown) build(body);
        head.setDesc(desc ? desc : '');
        btn.textContent = shown ? '收起' : '展开';
      };
      const btn = head.controlEl.createEl('button', { cls: 'mj-group-btn' });
      btn.addEventListener('click', () => {
        shown = !shown;
        paint();
      });
      if (shown) build(body);
      btn.textContent = shown ? '收起' : '展开';
      return body;
    };

    /* ================= 1. AI 识别 ================= */
    containerEl.createEl('h3', { text: 'AI 识别' });

    new Setting(containerEl)
      .setName('快速预设')
      .setDesc('选中会自动填好接口地址和模型，仍需自己填 Key。')
      .addDropdown((dd) => {
        dd.addOption('', '— 选择服务商 —');
        for (const [k, v] of Object.entries(PROVIDER_PRESETS)) dd.addOption(k, v.label);
        dd.setValue(detectPreset(s.apiBase));
        dd.onChange(async (v) => {
          const preset = PROVIDER_PRESETS[v];
          if (!preset) return;
          s.apiBase = preset.base;
          s.model = preset.model;
          await this.plugin.saveSettings();
          this.display();
        });
      });

    new Setting(containerEl)
      .setName('API Key')
      .setDesc('只保存在本机 data.json，粘贴时的首尾空格会自动去掉。')
      .addText((t) => {
        t.setPlaceholder('sk-...')
          .setValue(s.apiKey)
          .onChange(async (v) => {
            s.apiKey = v.trim();
            await this.plugin.saveSettings();
          });
        t.inputEl.setAttribute('type', 'password');
      });

    new Setting(containerEl)
      .setName('模型')
      .setDesc('必须支持图像输入。可点「获取模型」拉取服务商的可用列表。')
      .addText((t) => {
        t.setPlaceholder('qwen-vl-max-latest')
          .setValue(s.model)
          .onChange(async (v) => {
            s.model = v.trim();
            await this.plugin.saveSettings();
          });
        t.inputEl.setAttribute('list', 'mj-model-options');
        this._modelInputEl = t.inputEl;
      })
      .addButton((btn) => {
        btn.setButtonText('获取模型').onClick(async () => {
          const statusEl = containerEl.querySelector('.mj-model-status');
          const say = (txt, color) => {
            if (!statusEl) return;
            statusEl.textContent = txt;
            statusEl.style.color = color || 'var(--text-muted)';
          };
          btn.setDisabled(true);
          btn.setButtonText('拉取中…');
          say('正在读取模型列表…');
          try {
            const ids = await fetchModelList(s);
            if (!ids.length) {
              say('接口返回为空，手动填模型名', 'var(--color-orange)');
            } else {
              this.plugin.modelCache = ids;
              this.renderModelPicker(this._modelPickerEl, s, true);
              say(`拿到 ${ids.length} 个模型，下面选一个`, 'var(--color-green)');
            }
          } catch (e) {
            say('获取失败：' + (e && e.message ? e.message : e), 'var(--color-red)');
          } finally {
            btn.setDisabled(false);
            btn.setButtonText('获取模型');
          }
        });
      });

    containerEl.createEl('datalist', { attr: { id: 'mj-model-options' } });
    this._modelPickerEl = containerEl.createDiv({ cls: 'mj-model-picker' });
    this.renderModelPicker(this._modelPickerEl, s, false);
    containerEl.createEl('p', { cls: 'setting-item-description mj-model-status', text: '' });

    new Setting(containerEl)
      .setName('测试连接')
      .setDesc('用当前配置发一次极小的纯文字请求，确认 Key 和模型能用。')
      .addButton((btn) => {
        btn
          .setButtonText('测试')
          .setCta()
          .onClick(async () => {
            const status = containerEl.querySelector('.mj-test-status');
            const setStatus = (txt, ok) => {
              if (!status) return;
              status.textContent = txt;
              status.style.color = ok ? 'var(--color-green)' : 'var(--color-red)';
            };
            if (!this.plugin.settings.apiKey) {
              setStatus('还没填 API Key', false);
              return;
            }
            btn.setDisabled(true);
            btn.setButtonText('测试中…');
            setStatus('正在请求…', true);
            const n = notify('正在测试 AI 连接…', 1200);
            const t0 = Date.now();
            try {
              const r = await callAI(this.plugin.settings, { caption: '一个鸡蛋', mealType: '早餐' });
              const ms = Date.now() - t0;
              const names = (r.items || []).map((i) => i.name).join('、') || '（未列出食物）';
              const summary = `${names} ${energyText(r.calories, this.plugin.settings)} · C${round(r.carbs)} P${round(r.protein)} F${round(r.fat)}`;
              n.hide();
              notify(`连接正常（${ms}ms）\n${summary}`, 4000);
              setStatus(`✓ 正常 · ${ms}ms · ${summary}`, true);
            } catch (e) {
              n.hide();
              setStatus('✗ ' + (e && e.message ? e.message : e), false);
              notify('测试失败：' + (e && e.message ? e.message : e), 10000);
            } finally {
              btn.setDisabled(false);
              btn.setButtonText('测试');
            }
          });
      });

    containerEl.createEl('p', { cls: 'setting-item-description mj-test-status', text: '' });

    new Setting(containerEl)
      .setName('个人食物字典')
      .setDesc('填一篇笔记路径（如 MealLog/FoodDict.md）。每次识别前自动读取并拼进提示词。')
      .addText((t) =>
        t
          .setPlaceholder('MealLog/FoodDict.md')
          .setValue(s.foodDictPath || '')
          .onChange(async (v) => {
            s.foodDictPath = v.trim();
            await this.plugin.saveSettings();
          })
      );

    group('高级识别参数', '接口地址、图片精度等，一般不用动。', false, (box) => {
      new Setting(box)
        .setName('接口地址')
        .setDesc('OpenAI 兼容格式的 base URL，选了预设就不需要改。')
        .addText((t) =>
          t
            .setPlaceholder('https://.../v1')
            .setValue(s.apiBase)
            .onChange(async (v) => {
              s.apiBase = v.trim() || DEFAULT_SETTINGS.apiBase;
              await this.plugin.saveSettings();
            })
        );

      new Setting(box)
        .setName('图片精度')
        .setDesc('auto 省事；low 更省钱；high 更准但更贵。')
        .addDropdown((dd) =>
          dd
            .addOptions({ low: 'low（省）', auto: 'auto（默认）', high: 'high（准）' })
            .setValue(s.imageDetail || 'auto')
            .onChange(async (v) => {
              s.imageDetail = v;
              await this.plugin.saveSettings();
            })
        );

      new Setting(box)
        .setName('JSON 模式')
        .setDesc('部分第三方接口不支持 response_format，报错就关掉。')
        .addToggle((t) =>
          t.setValue(s.useJsonMode).onChange(async (v) => {
            s.useJsonMode = v;
            await this.plugin.saveSettings();
          })
        );

      new Setting(box)
        .setName('追加提示词')
        .setDesc('例如「我是减脂期，油脂按少油估算」。')
        .addTextArea((t) =>
          t
            .setPlaceholder('可留空')
            .setValue(s.extraPrompt)
            .onChange(async (v) => {
              s.extraPrompt = v;
              await this.plugin.saveSettings();
            })
        );
    });

    /* ================= 2. 每日目标与追踪 ================= */
    containerEl.createEl('h3', { text: '每日目标与追踪' });

    new Setting(containerEl)
      .setName('能量单位')
      .setDesc('只影响显示和输入，数据仍按 kcal 存。切到 kJ 后目标值会一起换算。')
      .addDropdown((dd) =>
        dd
          .addOptions({ kcal: 'kcal（千卡）', kj: 'kJ（千焦）' })
          .setValue(s.energyUnit === 'kj' ? 'kj' : 'kcal')
          .onChange(async (v) => {
            s.energyUnit = v;
            await this.plugin.saveSettings();
            this.plugin.refreshDashboard();
            this.display();
          })
      );

    const tgRow = new Setting(containerEl)
      .setName('每日目标')
      .setDesc('用于面板进度环与统计的分级。');
    tgRow.settingEl.addClass('mj-setting-block');
    const tgBox = tgRow.controlEl.createDiv({ cls: 'mj-target-row' });
    for (const [key, label, unit] of [
      ['calories', '热量', 'kcal'],
      ['carbs', '碳水', 'g'],
      ['protein', '蛋白', 'g'],
      ['fat', '脂肪', 'g'],
    ]) {
      const isEnergy = key === 'calories';
      const cell = tgBox.createDiv({ cls: 'mj-target-cell' });
      cell.createSpan({ cls: 'mj-target-label', text: label });
      const input = cell.createEl('input', {
        // text-input 是 Obsidian 自己的输入框类，带上它才能吃到主题的
        // 背景/边框/圆角/深色配色，不再需要我们自绘
        cls: 'mj-target-input text-input',
        attr: { type: 'number', inputmode: 'numeric', min: '0' },
      });
      const stored = s.targets && s.targets[key] != null ? num(s.targets[key]) : null;
      input.value = stored == null ? '' : String(isEnergy ? energyVal(stored, s) : stored);
      input.addEventListener('change', async () => {
        const typed = Math.max(0, Number(input.value) || 0);
        s.targets = Object.assign({}, s.targets, { [key]: isEnergy ? toKcal(typed, s) : typed });
        await this.plugin.saveSettings();
        this.plugin.refreshDashboard();
      });
      cell.createSpan({ cls: 'mj-target-unit', text: isEnergy ? energyUnit(s) : unit });
    }

    new Setting(containerEl)
      .setName('进阶营养层')
      .setDesc('额外估算膳食纤维、糖、钠、饱和脂肪、反式脂肪。会多花一点输出 token。')
      .addToggle((t) =>
        t.setValue(!!s.advancedNutrients).onChange(async (v) => {
          s.advancedNutrients = v;
          await this.plugin.saveSettings();
          this.plugin.refreshDashboard();
        })
      );

    new Setting(containerEl)
      .setName('补剂与水分')
      .setDesc('在面板里记录每天的饮水量和补剂打卡。')
      .addToggle((t) =>
        t.setValue(!!s.trackHabits).onChange(async (v) => {
          s.trackHabits = v;
          await this.plugin.saveSettings();
          this.plugin.refreshDashboard();
          this.display();
        })
      );

    if (s.trackHabits) {
      new Setting(containerEl)
        .setName('每日饮水目标')
        .setDesc('单位毫升。')
        .addText((t) =>
          t.setValue(String(s.waterTarget || 2000)).onChange(async (v) => {
            s.waterTarget = Math.max(0, Number(v) || 0);
            await this.plugin.saveSettings();
            this.plugin.refreshDashboard();
          })
        );

      new Setting(containerEl)
        .setName('补剂清单')
        .setDesc('用逗号分隔，面板里按这个列表生成打卡按钮。')
        .addText((t) =>
          t
            .setValue(s.supplementList || '')
            .setPlaceholder('肌酸,鱼油,维生素D')
            .onChange(async (v) => {
              s.supplementList = v;
              await this.plugin.saveSettings();
              this.plugin.refreshDashboard();
            })
        );
    }

    const tpls = s.templates || [];
    new Setting(containerEl)
      .setName('常用模板')
      .setDesc(tpls.length ? `已存 ${tpls.length} 个。` : '在编辑某一餐时点「存为常用模板」。');

    for (const t of tpls) {
      new Setting(containerEl)
        .setName(t.name)
        .setDesc(`${energyText(sumTotals(t.items || []).calories, s)} · ${(t.items || []).length} 样`)
        .addButton((b) =>
          b.setButtonText('删除').onClick(async () => {
            s.templates = (s.templates || []).filter((x) => x.id !== t.id);
            await this.plugin.saveSettings();
            this.display();
          })
        );
    }

    /* ================= 3. 存储与外观 ================= */
    containerEl.createEl('h3', { text: '存储与外观' });

    // 显示选项：都是渲染层的开关，不影响存储的数据
    new Setting(containerEl)
      .setName('显示进度百分比')
      .setDesc('面板四项指标环中间的数字。')
      .addToggle((t) =>
        t.setValue(s.showPercent !== false).onChange(async (v) => {
          s.showPercent = v;
          await this.plugin.saveSettings();
          this.plugin.refreshDashboard();
        })
      );

    new Setting(containerEl)
      .setName('显示 AI 建议')
      .setDesc('笔记卡片里的提示条（💡）。')
      .addToggle((t) =>
        t.setValue(s.showTips !== false).onChange(async (v) => {
          s.showTips = v;
          await this.plugin.saveSettings();
          this.plugin.refreshDashboard();
        })
      );

    new Setting(containerEl)
      .setName('显示备注')
      .setDesc('笔记卡片里的灰色斜体备注。')
      .addToggle((t) =>
        t.setValue(s.showCaptions !== false).onChange(async (v) => {
          s.showCaptions = v;
          await this.plugin.saveSettings();
          this.plugin.refreshDashboard();
        })
      );

    new Setting(containerEl)
      .setName('文件路径模板')
      .setDesc('支持 {{date:格式}} 与 {{time}}。')
      .addText((t) =>
        t
          .setPlaceholder('MealLog/{{date:YYYY-MM-DD}}.md')
          .setValue(s.fileTemplate)
          .onChange(async (v) => {
            s.fileTemplate = v.trim() || DEFAULT_SETTINGS.fileTemplate;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName('保存餐食照片')
      .setDesc('把压缩后的照片存进 vault，便于回看。')
      .addToggle((t) =>
        t.setValue(!!s.saveImages).onChange(async (v) => {
          s.saveImages = v;
          await this.plugin.saveSettings();
          this.display();
        })
      );

    if (s.saveImages) {
      new Setting(containerEl)
        .setName('图片存放位置')
        .setDesc('默认跟随 Obsidian 的「附件默认位置」。')
        .addDropdown((dd) =>
          dd
            .addOptions({ attachment: '跟随附件设置', custom: '指定文件夹' })
            .setValue(s.imageMode || 'attachment')
            .onChange(async (v) => {
              s.imageMode = v;
              await this.plugin.saveSettings();
              this.display();
            })
        );

      if ((s.imageMode || 'attachment') === 'custom') {
        new Setting(containerEl)
          .setName('图片文件夹')
          .setDesc('不存在会自动创建。')
          .addText((t) =>
            t
              .setPlaceholder('MealLog/_images')
              .setValue(s.attachmentsFolder)
              .onChange(async (v) => {
                s.attachmentsFolder = v.trim() || 'MealLog/_images';
                await this.plugin.saveSettings();
              })
          );
      }
    }

    new Setting(containerEl)
      .setName('界面字号')
      .setDesc('放大面板与弹窗里的文字和图标。')
      .addDropdown((dd) =>
        dd
          .addOptions({ '0.9': '小', '1': '标准', '1.12': '大', '1.25': '特大' })
          .setValue(String(s.fontScale || 1))
          .onChange(async (v) => {
            s.fontScale = Number(v) || 1;
            await this.plugin.saveSettings();
            applyScale(containerEl, s);
            this.plugin.refreshDashboard();
          })
      );

    group('存储与数据高级选项', 'frontmatter 与一周起始日。', false, (box) => {
      new Setting(box)
        .setName('写入笔记属性')
        .setDesc('把总计写进 frontmatter（笔记顶部属性面板）。关掉更清爽，但 Dataview 就查不了。')
        .addToggle((t) =>
          t.setValue(!!s.writeFrontmatter).onChange(async (v) => {
            s.writeFrontmatter = v;
            await this.plugin.saveSettings();
          })
        );

      new Setting(box)
        .setName('一周从哪天开始')
        .setDesc('只影响柱状图与月历排布。')
        .addDropdown((dd) =>
          dd
            .addOptions({ sunday: '周日', monday: '周一' })
            .setValue(s.weekStart || 'sunday')
            .onChange(async (v) => {
              s.weekStart = v;
              await this.plugin.saveSettings();
              this.plugin.refreshDashboard();
            })
        );
    });

    /* ================= 4. 云端收件箱 ================= */
    containerEl.createEl('h3', { text: '云端收件箱（可选）' });

    group('微信 / QQ 中转收件箱', s.relayUrl ? '已配置。' : '不用就保持收起。', !!s.relayUrl, (box) => {
      new Setting(box)
        .setName('中转地址')
        .setDesc('自己部署的 relay 服务地址。')
        .addText((t) =>
          t
            .setPlaceholder('https://your-relay.vercel.app')
            .setValue(s.relayUrl || '')
            .onChange(async (v) => {
              s.relayUrl = v.trim();
              await this.plugin.saveSettings();
            })
        );

      new Setting(box)
        .setName('令牌')
        .setDesc('relay 的访问令牌。')
        .addText((t) => {
          t.setValue(s.relayToken || '').onChange(async (v) => {
            s.relayToken = v.trim();
            await this.plugin.saveSettings();
          });
          t.inputEl.setAttribute('type', 'password');
        });

      new Setting(box)
        .setName('轮询间隔')
        .setDesc('每多少分钟拉一次。')
        .addText((t) =>
          t.setValue(String(s.pollMinutes || 5)).onChange(async (v) => {
            s.pollMinutes = Math.max(1, Number(v) || 5);
            await this.plugin.saveSettings();
          })
        );

    });

    // 版本 + 检查更新。
    // Obsidian 的政策明确禁止插件「安装或更新自己」（Install or update themselves），
    // 所以这里只查 GitHub 上的版本号并给出指引，绝不下载、不覆盖任何文件。
    const curVer = (this.plugin.manifest && this.plugin.manifest.version) || '';
    new Setting(containerEl)
      .setName('版本')
      .setDesc(`Meal Journal v${curVer}`)
      .addButton((btn) => {
        btn.setButtonText('检查更新').onClick(async () => {
          const hint = containerEl.querySelector('.mj-update-status');
          const say = (txt, color) => {
            if (!hint) return;
            hint.textContent = txt;
            hint.style.color = color || 'var(--text-muted)';
          };
          btn.setDisabled(true);
          btn.setButtonText('检查中…');
          say('正在查询 GitHub…');
          try {
            const res = await requestUrl({
              url: 'https://api.github.com/repos/rshift123/obsidian_plugin_meal_journal/releases/latest',
              headers: { Accept: 'application/vnd.github+json' },
            });
            const latest = String((res.json && res.json.tag_name) || '');
            if (!latest) throw new Error('没有拿到版本号');
            if (compareVersion(latest, curVer) > 0) {
              say(`有新版本 ${latest}（当前 ${curVer}）。到「设置 → 第三方插件」点右上角检查更新即可。`, 'var(--color-orange)');
            } else {
              say(`已是最新（${curVer}）`, 'var(--color-green)');
            }
          } catch (e) {
            say('查询失败：' + (e && e.message ? e.message : e), 'var(--color-red)');
          } finally {
            btn.setDisabled(false);
            btn.setButtonText('检查更新');
          }
        });
      });

    containerEl.createEl('p', { cls: 'setting-item-description mj-update-status', text: '' });
  }
}

/* ==================================================================
 * 插件主体
 * ================================================================== */

class MealJournalPlugin extends Plugin {
  async onload() {
    await this.loadSettings();
    this.modelCache = [];

    this.registerView(VIEW_TYPE, (leaf) => new MealDashboardView(leaf, this));

    // 让 iOS 快捷指令 / 控制中心能直接拉起拍照：obsidian://meal-journal?action=capture
    this.registerObsidianProtocolHandler('meal-journal', (params) => {
      const action = (params && params.action) || '';
      if (action === 'capture') this.openCapture();
      else this.activateView();
    });

    this.registerMarkdownCodeBlockProcessor('meal-log', (source, el, ctx) => {
      let data = null;
      try {
        data = JSON.parse(source);
      } catch (e) {
        data = null;
      }
      if (!data) {
        el.createEl('pre', { text: source });
        return;
      }
      renderNoteCards(el, data, this);
      try {
        ctx.addChild(new NoteHostMarker(el));
      } catch (e) {
        /* 老版本没有 addChild，靠 :has() 那条规则兜底 */
      }
    });

    const ribbonEl = this.addRibbonIcon('utensils', '记一餐', () => this.openCapture());
    // 图标 id 在个别 Obsidian 版本里可能不存在，setIcon 会留下一个空 <svg>，
    // 表现就是「图标位置有个看不见的空档」。ensureIcon 会兜底成文字字形。
    ensureIcon(ribbonEl, 'utensils');

    // 面板的固定入口。面板一旦被关掉，之前只能去命令面板找「打开饮食面板」，
    // 大多数人根本想不到，于是就觉得「面板不见了」。给它一个常驻图标。
    const dashEl = this.addRibbonIcon('layout-dashboard', '饮食面板', () => this.activateView());
    ensureIcon(dashEl, 'layout-dashboard');

    this.addCommand({ id: 'capture', name: '记一餐（拍照/选图）', callback: () => this.openCapture() });
    this.addCommand({
      id: 'capture-breakfast',
      name: '记早餐',
      callback: () => this.openCapture('早餐'),
    });
    this.addCommand({ id: 'capture-lunch', name: '记午餐', callback: () => this.openCapture('午餐') });
    this.addCommand({ id: 'capture-dinner', name: '记晚餐', callback: () => this.openCapture('晚餐') });
    this.addCommand({ id: 'dashboard', name: '打开饮食面板', callback: () => this.activateView() });
    this.addCommand({ id: 'calendar', name: '打开统计日历', callback: () => this.openCalendar() });
    this.addCommand({
      id: 'rebuild-notes',
      name: '重建全部笔记卡片（升级旧格式）',
      callback: () => this.rebuildAllNotes(),
    });
    this.addCommand({
      id: 'undo-last',
      name: '删除今日最后一餐',
      callback: async () => {
        const today = moment().format('YYYY-MM-DD');
        const entries = await this.readDayEntries(today);
        if (!entries.length) {
          notify('今天还没有记录');
          return;
        }
        const last = [...entries].sort(byTime).pop();
        await this.askDelete(today, last);
      },
    });
    this.addCommand({ id: 'pull-inbox', name: '从云端收件箱拉取', callback: () => this.pullInbox(true) });

    this.addSettingTab(new MealJournalSettingTab(this.app, this));

    this.app.workspace.onLayoutReady(async () => {
      this.setupPolling();
      if (this.settings.relayUrl) this.pullInbox(false);

      // 面板自动打开一次：
      //  - panelOpenedOnce：首次安装，手机上 ribbon 图标容易被忽略，自动开一次；
      //  - panelRestored：0.12.1 之前 onunload 会 detach 面板，更新完就「不见了」，
      //    这里做一次性恢复，之后就完全尊重用户自己的开关。
      const hasLeaf = this.app.workspace.getLeavesOfType(VIEW_TYPE).length > 0;
      const firstRun = !this.settings.panelOpenedOnce;
      const needRestore = !this.settings.panelRestored;
      if (!hasLeaf && (firstRun || needRestore)) {
        try {
          await this.activateView();
        } catch (e) {
          console.error('[meal-journal] 自动打开面板失败', e);
        }
      }
      if (firstRun || needRestore) {
        this.settings.panelOpenedOnce = true;
        this.settings.panelRestored = true;
        await this.saveSettings();
      }
    });
  }

  onunload() {
    if (this.pollTimer) window.clearInterval(this.pollTimer);
    // 注意：这里不要 detachLeavesOfType。
    // Obsidian 更新 / 重载插件时也会走 onunload，一 detach 用户放在右栏的
    // 面板就被关掉了，而 panelOpenedOnce 早已是 true，不会再自动打开，
    // 表现就是「更新完面板不见了」。视图的清理交给 registerView 自己处理。
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    this.settings.targets = Object.assign({}, DEFAULT_SETTINGS.targets, this.settings.targets || {});
    this.settings.seenIds = Array.isArray(this.settings.seenIds) ? this.settings.seenIds : [];
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  dayPath(dateStr) {
    const tpl = String(this.settings.fileTemplate || '').trim() || DEFAULT_SETTINGS.fileTemplate;
    return normalizePath(applyTemplate(tpl, moment(dateStr, 'YYYY-MM-DD')));
  }

  async readDayEntries(dateStr) {
    const path = this.dayPath(dateStr);
    const f = this.app.vault.getAbstractFileByPath(path);
    if (!f || !(f instanceof TFile)) return [];
    try {
      const content = await this.app.vault.read(f);
      return parseEntries(content);
    } catch (e) {
      return [];
    }
  }

  /** 扫描记录文件夹，返回 { 'YYYY-MM-DD': {calories, carbs, protein, fat} } */
  async collectDailyTotals() {
    const sample = this.dayPath('2000-01-01');
    const folder = sample.split('/').slice(0, -1).join('/');
    const map = {};
    let files = [];
    try {
      files = this.app.vault.getMarkdownFiles();
    } catch (e) {
      return map;
    }
    for (const f of files) {
      if (folder) {
        if (f.path.indexOf(folder + '/') !== 0) continue;
      } else if (f.path.indexOf('/') >= 0) {
        continue;
      }
      const cache = this.app.metadataCache.getFileCache(f);
      const fm = (cache && cache.frontmatter) || {};
      let date = fm.date ? String(fm.date).slice(0, 10) : '';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        const m = f.basename.match(/(\d{4}-\d{2}-\d{2})/);
        date = m ? m[1] : '';
      }
      if (!date) continue;

      let row = null;
      try {
        const body = await this.app.vault.cachedRead(f);
        const fence = body.match(/```meal-log\s*\r?\n([\s\S]*?)\r?\n```/);
        if (fence) {
          const obj = JSON.parse(fence[1]) || {};
          const t = sumTotals(Array.isArray(obj.entries) ? obj.entries : []);
          row = {
            calories: t.calories,
            carbs: t.carbs,
            protein: t.protein,
            fat: t.fat,
            fiber: t.fiber,
            sugar: t.sugar,
            sodium: t.sodium,
            satfat: t.satfat,
            transfat: t.transfat,
            water: num(obj.water),
          };
        }
      } catch (e) {
        row = null;
      }
      // 旧格式兜底：只有 frontmatter 没有代码块
      if (!row && fm.calories != null) {
        row = {
          calories: num(fm.calories),
          carbs: num(fm.carbs_g),
          protein: num(fm.protein_g),
          fat: num(fm.fat_g),
          fiber: 0,
          sugar: 0,
          sodium: 0,
          satfat: 0,
          transfat: 0,
          water: 0,
        };
      }
      if (row) map[date] = row;
    }
    return map;
  }

  /** 兼容旧调用 */
  async collectDailyCalories() {
    const all = await this.collectDailyTotals();
    const out = {};
    for (const [d, v] of Object.entries(all)) out[d] = v.calories;
    return out;
  }

  openCalendar() {
    new CalendarModal(this.app, this).open();
  }

  /** 把旧的 Markdown 表格记录就地升级成 meal-log 代码块 */
  async rebuildAllNotes() {
    const folder = this.dayPath('2000-01-01').split('/').slice(0, -1).join('/');
    let done = 0;
    let failed = 0;
    let files = [];
    try {
      files = this.app.vault.getMarkdownFiles();
    } catch (e) {
      return;
    }
    for (const f of files) {
      if (folder) {
        if (f.path.indexOf(folder + '/') !== 0) continue;
      } else if (f.path.indexOf('/') >= 0) {
        continue;
      }
      try {
        const content = await this.app.vault.read(f);
        const entries = parseEntries(content);
        if (!entries.length) continue;
        const m = f.basename.match(/(\d{4}-\d{2}-\d{2})/);
        const dateStr = m ? m[1] : (entries[0] && entries[0].date) || '';
        if (!dateStr) continue;

        const totals = sumTotals(entries);
        const prev = await readDayPayload(this.app, this, dateStr);
        let next = setNoteBlock(content, {
          v: 2,
          date: dateStr,
          targets: this.settings.targets,
          entries,
          water: prev.water,
          caffeine: prev.caffeine,
          supps: prev.supps,
        });
        if (this.settings.writeFrontmatter) {
          next = setFrontmatter(next, {
            date: dateStr,
            calories: round(totals.calories),
            carbs_g: round(totals.carbs),
            protein_g: round(totals.protein),
            fat_g: round(totals.fat),
            meal_count: entries.length,
          });
        } else {
          next = stripManagedFrontmatter(next);
        }
        await this.app.vault.modify(f, next);
        done++;
      } catch (e) {
        failed++;
        console.error('[meal-journal] 重建失败', f.path, e);
      }
    }
    notify(`已重建 ${done} 篇${failed ? `，${failed} 篇失败` : ''}`, 4000);
  }

  /** 删掉一餐：确认后从当天的 meal-log 块里移除并重写整篇，数字自动回算 */
  async deleteEntry(dateStr, id) {
    const day = await readDayPayload(this.app, this, dateStr);
    const before = day.entries.length;
    day.entries = day.entries.filter((e) => e.id !== id);
    if (day.entries.length === before) {
      // 笔记被手改过、或这一餐已经不在文件里了，不要静默失败
      notify('这条记录已经不在笔记里了，刷新一下面板', 3000);
      this.refreshDashboard();
      return false;
    }
    await writeDay(this.app, this.settings, dateStr, day);
    notify('已删除这条记录');
    this.refreshDashboard();
    return true;
  }

  /** 今日饮水 +N 毫升 */
  async bumpWater(delta) {
    const today = moment().format('YYYY-MM-DD');
    const day = await readDayPayload(this.app, this, today);
    day.water = Math.max(0, Math.round(num(day.water) + num(delta)));
    await writeDay(this.app, this.settings, today, day);
    return day.water;
  }

  /** 补剂打卡：今天吃了就点一下 */
  async toggleSupp(name) {
    const today = moment().format('YYYY-MM-DD');
    const day = await readDayPayload(this.app, this, today);
    const supps = day.supps && typeof day.supps === 'object' ? day.supps : {};
    supps[name] = !supps[name];
    day.supps = supps;
    await writeDay(this.app, this.settings, today, day);
    return !!supps[name];
  }

  supplementNames() {
    return String(this.settings.supplementList || '')
      .split(/[,，、\s]+/)
      .map((x) => x.trim())
      .filter(Boolean);
  }

  /** 把某一餐存成常用模板 */
  async saveTemplateFromEntry(entry) {
    const names = (entry.items || []).map((i) => i.name).filter(Boolean);
    const name = await new PromptModal(this.app, {
      title: '存为常用模板',
      value: names.slice(0, 2).join('+'),
      placeholder: '例如：睡前奶昔',
      cta: '保存',
    }).openAndWait();
    if (!name) return;
    const tpl = {
      id: `t${Date.now()}`,
      name,
      type: entry.type || '',
      items: JSON.parse(JSON.stringify(entry.items || [])),
      createdAt: new Date().toISOString(),
    };
    this.settings.templates = [...(this.settings.templates || []), tpl];
    await this.saveSettings();
    notify(`已保存模板「${name}」`, 1600);
  }

  askEdit(dateStr, entry) {
    new EditEntryModal(this.app, this, dateStr, entry).open();
  }

  async askDelete(dateStr, entry) {
    const names = (entry.items || []).map((i) => i.name).filter(Boolean).join('、');
    const head = `${entry.time || ''} ${entry.type || ''}`.trim();
    const ok = await new ConfirmModal(
      this.app,
      {
        title: '删除这条记录？',
        body: `${head} · ${energyText(entry.calories, this.settings)}\n${names || '（未识别食物）'}`,
        cta: '删除',
      },
      this
    ).openAndWait();
    if (!ok) return;
    await this.deleteEntry(dateStr, entry.id);
  }

  openCapture(presetType) {
    new CaptureModal(this.app, this, presetType).open();
  }

  async activateView() {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (leaf && !(leaf.view instanceof MealDashboardView)) {
      // 插件被更新过：leaf 还在，里面挂的却是上一份代码的旧视图
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    if (!leaf) {
      // 优先塞进右栏；右栏没有可用位置时退回主区新标签页
      leaf = workspace.getRightLeaf(false) || workspace.getLeaf(true);
      if (leaf) await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    if (!leaf) {
      notify('无法打开面板，请先打开一个笔记');
      return;
    }
    // 右栏被折叠起来时，leaf 是存在的但用户看不见 —— 必须显式展开
    try {
      if (workspace.rightSplit && workspace.rightSplit.collapsed) workspace.rightSplit.expand();
    } catch (e) {
      /* 老版本没有 rightSplit，忽略 */
    }
    workspace.revealLeaf(leaf);
    if (leaf.view instanceof MealDashboardView) leaf.view.render();
  }

  refreshDashboard() {
    const leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (leaf && leaf.view instanceof MealDashboardView) leaf.view.render();
  }

  /* ---------------------- 云端收件箱拉取 ---------------------- */

  setupPolling() {
    if (this.pollTimer) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    const url = (this.settings.relayUrl || '').trim();
    if (!url) return;
    const ms = Math.max(1, num(this.settings.pollMinutes) || 5) * 60 * 1000;
    this.pollTimer = window.setInterval(() => this.pullInbox(false), ms);
  }

  async pullInbox(manual) {
    const settings = this.settings;
    const base = (settings.relayUrl || '').replace(/\/+$/, '');
    if (!base) {
      if (manual) notify('还没设置中转服务地址');
      return;
    }
    if (this.pulling) return;
    this.pulling = true;
    const progress = manual ? notify('正在拉取…', 1200) : null;

    try {
      const res = await requestUrl({
        url: `${base}/pending`,
        method: 'GET',
        headers: { Authorization: `Bearer ${settings.relayToken || ''}` },
        throw: false,
      });
      if (res.status >= 400) throw new Error(res.text || `HTTP ${res.status}`);
      const data = res.json || {};
      const items = Array.isArray(data.items) ? data.items : [];
      const acked = [];
      let written = 0;
      let skipped = 0;
      let lastSkip = '';

      for (const it of items) {
        if (!it || !it.id) continue;
        if (settings.seenIds.includes(it.id)) {
          acked.push(it.id);
          continue;
        }
        try {
          const rawImgs =
            Array.isArray(it.images) && it.images.length ? it.images : it.imageDataUrl ? [it.imageDataUrl] : [];
          const images = rawImgs
            .map((d) => {
              const du = String(d || '');
              const b64 = du.indexOf(',') >= 0 ? du.split(',')[1] : du;
              const mime = (du.match(/^data:([^;]+)/) || [null, 'image/jpeg'])[1];
              return { base64: b64, dataUrl: du.indexOf('data:') === 0 ? du : '', mime };
            })
            .filter((x) => x.base64);
          const mealType = it.mealType || guessMealType(it.caption) || null;
          const r = await logMeal(this, {
            images,
            caption: it.caption || '',
            type: mealType,
            ts: it.createdAt || undefined,
            source: 'relay',
          });
          if (r && r.skipped) {
            skipped++;
            lastSkip = r.reason;
          } else {
            written++;
          }
          settings.seenIds.push(it.id);
          acked.push(it.id);
        } catch (e) {
          console.error('[meal-journal] 处理收件失败', it.id, e);
          if (manual) notify(`一条处理失败：${e.message || e}`, 6000);
        }
      }

      // 只保留最近 500 个 id
      if (settings.seenIds.length > 500) settings.seenIds = settings.seenIds.slice(-500);
      await this.saveSettings();

      if (acked.length) {
        await requestUrl({
          url: `${base}/ack`,
          method: 'POST',
          contentType: 'application/json',
          headers: { Authorization: `Bearer ${settings.relayToken || ''}` },
          body: JSON.stringify({ ids: acked }),
          throw: false,
        }).catch(() => {});
      }

      if (written || skipped) {
        const parts = [];
        if (written) parts.push(`已写入 ${written} 条`);
        if (skipped) parts.push(`跳过 ${skipped} 条${lastSkip ? `（${lastSkip}）` : ''}`);
        notify(parts.join('，'), skipped ? 3000 : 2000);
        if (written) this.refreshDashboard();
      } else if (manual) {
        notify('收件箱是空的');
      }
    } catch (e) {
      if (manual) notify('拉取失败：' + (e.message || e), 6000);
    } finally {
      if (progress) progress.hide();
      this.pulling = false;
    }
  }
}

module.exports = MealJournalPlugin;
