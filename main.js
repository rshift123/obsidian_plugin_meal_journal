'use strict';

/*
 * Meal Journal 餐食日记 — Obsidian 插件
 * ------------------------------------------------------------------
 * 设计约束：
 * 1) 兼容桌面与移动端（iOS / Android 无 Node.js）：
 *    - 网络请求一律走 Obsidian 的 requestUrl
 *    - 不依赖桌面端专属模块，文件读写全部走 vault API
 *    - 全部通过原生 DOM API 与 createElementNS 安全构建节点
 * 2) 纯原生单文件 JS，无需打包构建，开箱即用。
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
  deepseek: { label: 'DeepSeek（带视觉）', base: 'https://api.deepseek.com/v1', model: 'deepseek-flash' },
  zhipu: { label: '智谱 GLM（免费额度）', base: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4v-flash' },
  dashscope: { label: '阿里通义千问 VL', base: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-vl-max-latest' },
  siliconflow: { label: '硅基流动', base: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-VL-72B-Instruct' },
  volcengine: { label: '火山方舟（豆包）', base: 'https://ark.cn-beijing.volces.com/api/v3', model: '' },
  moonshot: { label: '月之暗面 Kimi', base: 'https://api.moonshot.com/v1', model: '' },
  hunyuan: { label: '腾讯混元', base: 'https://api.hunyuan.cloud.tencent.com/v1', model: '' },
  qianfan: { label: '百度千帆', base: 'https://qianfan.baidubce.com/v2', model: '' },
  minimax: { label: 'MiniMax', base: 'https://api.minimax.chat/v1', model: '' },
  stepfun: { label: '阶跃星辰', base: 'https://api.stepfun.com/v1', model: '' },
  openai: { label: 'OpenAI', base: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  aimixhub: { label: 'AiMixHub（聚合）', base: 'https://aihubmix.com/v1', model: '' },
  gemini: { label: 'Google Gemini', base: 'https://generativelanguage.googleapis.com/v1beta/openai/', model: '' },
  openrouter: { label: 'OpenRouter（聚合）', base: 'https://openrouter.ai/api/v1', model: '' },
};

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
  previewBeforeSave: true,

  // ---- 写入位置与外观 ----
  fileTemplate: 'MealLog/{{date:YYYY-MM-DD}}.md',
  imageMode: 'attachment',
  attachmentsFolder: 'MealLog/_images',
  saveImages: true,
  weekStart: 'sunday',
  energyUnit: 'kcal',
  styleTheme: 'botanical',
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
 * 小工具与外观辅助
 * ================================================================== */

/** 把字号缩放与配色风格（温润手账 / 跟随主题）同步到容器 */
function applyScale(el, settings) {
  try {
    if (!el) return;
    const raw = Number(settings && settings.fontScale);
    const k = Number.isFinite(raw) && raw > 0 ? raw : 1;
    if (el.style) el.style.setProperty('--mj-scale', String(k));
    const useObs = settings && settings.styleTheme === 'obsidian';
    el.classList.toggle('mj-theme-obsidian', !!useObs);
  } catch (e) {
    /* ignore */
  }
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

const NOTICE_MS = 1400;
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
    /* ignore */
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

/** 分段控制器挂载平滑滑动胶囊底块 */
function attachSegThumb(container, count, activeIndex) {
  try {
    container.classList.add('has-thumb');
    const thumb = document.createElement('div');
    thumb.className = 'mj-seg-thumb';
    thumb.style.width = `calc((100% - 6px) / ${Math.max(1, count)})`;
    thumb.style.transform = `translateX(${Math.max(0, activeIndex) * 100}%)`;
    container.insertBefore(thumb, container.firstChild);
    return (nextIndex) => {
      thumb.style.transform = `translateX(${Math.max(0, nextIndex) * 100}%)`;
    };
  } catch (e) {
    return () => {};
  }
}

/* ------------------------------------------------------------------
 * 消息判定
 * ------------------------------------------------------------------ */

const FOOD_WORDS =
  /米饭|面条|面|粉|馒头|包子|饺子|馄饨|粥|面包|吐司|鸡蛋|蛋|牛奶|豆浆|酸奶|芝士|咖啡|奶茶|茶|可乐|果汁|啤酒|酒|鸡|鸭|鱼|虾|蟹|牛|猪|羊|肉|排骨|豆腐|豆干|菜|汤|沙拉|汉堡|披萨|薯条|炸鸡|寿司|饭团|水果|苹果|香蕉|橙|西瓜|葡萄|草莓|坚果|饼|糕|巧克力|零食|外卖|食堂|早餐|午餐|晚餐|夜宵|rice|noodle|bread|egg|milk|coffee|chicken|beef|fish|salad|burger/i;

const QTY_WORDS =
  /(\d+(\.\d+)?\s*(g|克|kg|ml|毫升|l|升|两|斤|个|只|碗|份|杯|盒|瓶|片|块|根|串|勺|包|袋|颗|粒))|半[碗杯个份瓶盒块]|一[碗杯个份瓶盒串根块片]/i;

const FOODISH_WORDS =
  /串|烤|炒|炖|卤|煎|蒸|煮|炸|拌|涮|火锅|麻辣烫|烧烤|盖饭|炒饭|米线|米粉|拌面|拉面|套餐|快餐|便当|盒饭|小吃|甜品|奶茶|咖啡|果汁|炖汤|卤味/i;

function classifyMessage(caption, hasImage) {
  const t = String(caption || '').trim();
  if (!t && !hasImage) return { log: false, reason: '空消息', forced: false };
  if (/别记|不用记|不要记|别写|不算|取消记录|删掉|ignore|skip/i.test(t)) {
    return { log: false, reason: '你说了不记', forced: false };
  }
  if (/^\/(help|start|status|menu)\b/i.test(t) || /^(help|在吗|你好|hi|hello)$/i.test(t)) {
    return { log: false, reason: '指令或寒暄', forced: false };
  }
  if (/(没吃|不吃|没拍|忘了吃|减肥中|好饿|饿了|想吃)/.test(t) && !FOOD_WORDS.test(t)) {
    return { log: false, reason: '没有在描述吃了什么', forced: false };
  }
  if (/记录|记一下|记一餐|记一顿|打卡|#记|#meal/i.test(t)) {
    return { log: true, reason: '你要求记录', forced: true };
  }
  if (hasImage) return { log: true, reason: '带图片', forced: false };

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
  return { log: true, reason: '交给 AI 判断', forced: false };
}

/** 指定基准日所在周的 7 天 */
function weekDays(weekStart, refDateStr) {
  const base = refDateStr ? moment(refDateStr, 'YYYY-MM-DD') : moment();
  const ws = weekStart === 'monday' ? 1 : 0;
  const offset = (base.day() - ws + 7) % 7;
  const out = [];
  for (let i = 0; i < 7; i++) {
    const d = base.clone().subtract(offset - i, 'days');
    out.push({ date: d.format('YYYY-MM-DD'), label: d.format('dd') });
  }
  return out;
}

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

const ICON_FALLBACK = {
  flame: '🔥', wheat: '🌾', drumstick: '🍗', droplet: '💧',
  sunrise: '🌅', sun: '☀️', moon: '🌙', cookie: '🍪', lightbulb: '💡',
  droplets: '💧', check: '✓', leaf: '🌿', candy: '🍬', salt: '🧂',
  'corner-right-up': '↱', utensils: '🍴', 'layout-dashboard': '📊',
  bookmark: '☆', pencil: '✎', camera: '📷', image: '🖼️',
};
function ensureIcon(el, name) {
  const svg = el.querySelector && el.querySelector('svg');
  if (svg && svg.childElementCount) return;
  el.empty();
  el.createSpan({ text: ICON_FALLBACK[name] || '•' });
}

/**
 * 环形进度 SVG：采用 stroke-dashoffset 驱动，支持后续原地平滑过渡而不销毁节点。
 */
function buildRingSvg(pct, colorVar, cls, animate) {
  const NS = 'http://www.w3.org/2000/svg';
  const r = 41;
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
  prog.style.strokeDasharray = c.toFixed(2);

  const targetOffset = (c * (1 - p / 100)).toFixed(2);
  if (animate === false) {
    prog.style.strokeDashoffset = targetOffset;
  } else {
    prog.style.strokeDashoffset = c.toFixed(2);
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        prog.style.strokeDashoffset = targetOffset;
      });
    } else {
      prog.style.strokeDashoffset = targetOffset;
    }
  }

  svg.appendChild(track);
  svg.appendChild(prog);
  svg._track = track;
  svg._prog = prog;
  svg._circ = c;
  return svg;
}

/** 从 portion 字符串里提取克数（用于餐盘单品克数微调） */
function extractGrams(portionStr) {
  const m = String(portionStr || '').match(/(\d+(?:\.\d+)?)\s*(?:g|克|ml|毫升)\b/i);
  return m ? Math.max(1, Math.round(Number(m[1]))) : 0;
}

/** 更新 portion 字符串里的克数 */
function replaceGrams(portionStr, nextG) {
  const s = String(portionStr || '').trim();
  if (/(\d+(?:\.\d+)?)\s*(g|克|ml|毫升)\b/i.test(s)) {
    return s.replace(/(\d+(?:\.\d+)?)\s*(g|克|ml|毫升)\b/i, `${Math.round(nextG)}$2`);
  }
  return s ? `${s} · ${Math.round(nextG)}g` : `${Math.round(nextG)}g`;
}

/**
 * 编辑弹窗改了顶层总数值时，按比例同步缩放 items 单品数值，
 * 避免「卡片头部总热量」和「下方单品热量之和」对不上，也保证存模板拿到准确值。
 */
function syncItemsWithTotals(items, targetNums) {
  const list = Array.isArray(items) ? JSON.parse(JSON.stringify(items)) : [];
  if (!list.length || !targetNums) return list;
  const cur = sumTotals(list);
  for (const k of ['calories', 'carbs', 'protein', 'fat']) {
    if (targetNums[k] == null) continue;
    const goal = Math.max(0, num(targetNums[k]));
    const oldSum = num(cur[k]);
    if (Math.abs(goal - oldSum) < 0.5) continue;
    if (oldSum > 0) {
      const ratio = goal / oldSum;
      list.forEach((it) => {
        it[k] = round(num(it[k]) * ratio);
      });
    } else {
      const share = round(goal / list.length);
      list.forEach((it) => {
        it[k] = share;
      });
    }
  }
  return list;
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
        /* ignore */
      }
    }
  }
}

async function resolveImageTarget(app, settings, filename) {
  const mode = settings.imageMode || 'attachment';
  if (mode === 'attachment') {
    try {
      const p = await app.fileManager.getAvailablePathForAttachment(filename);
      if (p) return normalizePath(p);
    } catch (e) {
      /* fallback */
    }
    return normalizePath(filename);
  }
  const folder = String(settings.attachmentsFolder || '').replace(/^\/+|\/+$/g, '');
  return normalizePath(folder ? `${folder}/${filename}` : filename);
}

async function saveCompressedImages(app, settings, dateStr, timeStr, imgs) {
  const imagePaths = [];
  if (!settings.saveImages || !imgs || !imgs.length) return imagePaths;
  try {
    for (let i = 0; i < imgs.length; i++) {
      const img = imgs[i];
      if (!img || !img.dataUrl) continue;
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
  return imagePaths;
}

function parseEntries(content) {
  const text = String(content);
  const fence = text.match(/```meal-log\s*\r?\n([\s\S]*?)\r?\n```/);
  if (fence) {
    try {
      const obj = JSON.parse(fence[1]);
      if (obj && Array.isArray(obj.entries)) return obj.entries;
    } catch (e) {
      /* fallback */
    }
  }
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
    const reOld = new RegExp(esc(MJ_START) + '[\\s\\S]*?' + esc(MJ_END));
    if (reOld.test(out)) out = out.replace(reOld, () => block);
    else out = out.replace(/\s*$/, '') + '\n\n' + block + '\n';
  }

  out = out.replace(/%%\s*mj-data\s*\r?\n[\s\S]*?\r?\n%%\s*/g, '');
  return out.replace(/\n{3,}/g, '\n\n');
}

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
 * 汇总与 AI 识别
 * ================================================================== */

const ADV_KEYS = ['fiber', 'sugar', 'sodium', 'satfat', 'transfat'];

function sumTotals(entries) {
  const t = { calories: 0, carbs: 0, protein: 0, fat: 0 };
  for (const k of ADV_KEYS) t[k] = 0;
  for (const e of entries || []) {
    t.calories += num(e.calories);
    t.carbs += num(e.carbs);
    t.protein += num(e.protein);
    t.fat += num(e.fat);
    for (const k of ADV_KEYS) t[k] += num(e[k]);
  }
  return t;
}

const byTime = (a, b) => String(a.time || '').localeCompare(String(b.time || ''));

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
  const calories = items.length
    ? items.reduce((a, i) => a + i.calories, 0)
    : num(total.calories != null ? total.calories : j.calories);
  const carbs = items.length
    ? items.reduce((a, i) => a + i.carbs, 0)
    : num(total.carbs_g != null ? total.carbs_g : total.carbs);
  const protein = items.length
    ? items.reduce((a, i) => a + i.protein, 0)
    : num(total.protein_g != null ? total.protein_g : total.protein);
  const fat = items.length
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

function buildSystemPrompt(settings, dictionary) {
  let p = SYSTEM_PROMPT;
  if (settings.advancedNutrients) p += ADVANCED_PROMPT;
  if (settings.extraPrompt) p += `\n\n补充要求：\n${settings.extraPrompt}`;
  if (dictionary) {
    p += `\n\n【个人食物库】\n下面是我常吃食物的精确营养数据（优先级高于通用估值）：\n${dictionary}`;
  }
  return p;
}

/** 读取个人食物字典，大词表优先命中说明里的关键词行，节省 Token */
async function loadFoodDict(app, settings, queryText) {
  const path = String((settings && settings.foodDictPath) || '').trim();
  if (!path) return '';
  try {
    const f = app.vault.getAbstractFileByPath(normalizePath(path));
    if (!f || !(f instanceof TFile)) return '';
    const text = await app.vault.read(f);
    const clean = String(text).replace(/^---[\s\S]*?---\s*/, '').trim();
    if (clean.length <= 3600 || !queryText) return clean.slice(0, 4000);

    const lines = clean.split(/\r?\n/);
    const q = String(queryText).trim();
    const matched = [];
    const others = [];
    for (const ln of lines) {
      if (/^\|?\s*[-:]+\s*\|/.test(ln) || /食物|品名|Food/i.test(ln)) {
        matched.push(ln);
      } else {
        const firstCol = ln.split('|').map((s) => s.trim()).filter(Boolean)[0] || '';
        if (firstCol && q.indexOf(firstCol) >= 0) matched.push(ln);
        else others.push(ln);
      }
    }
    return matched.concat(others).join('\n').slice(0, 4000);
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

  const send = async (withJsonMode) =>
    requestUrl({
      url,
      method: 'POST',
      contentType: 'application/json',
      headers: { Authorization: `Bearer ${settings.apiKey}` },
      body: JSON.stringify(buildBody(withJsonMode)),
      throw: false,
    });

  let res = await send(!!settings.useJsonMode);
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
    if (/cannot be served|not (found|exist)|no such model|model.*(unavailable|invalid|not supported)|does not exist/i.test(msg)) {
      msg += '\n\n→ 该模型 ID 在当前平台上不可用或未开通。请点「获取模型」重选带 vl / vision / 4v 的视觉模型。';
    } else if (/\b(401|403)\b|unauthor|invalid.*key|api.?key/i.test(msg)) {
      msg += '\n\n→ 检查 API Key 是否填错、是否多了空格，以及该 Key 是否有对应模型的权限。';
    }
    throw new Error(truncate(msg, 400));
  }

  const data = res.json || {};
  const content =
    data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (!content) throw new Error('AI 未返回内容');
  return normalizeResult(extractJson(typeof content === 'string' ? content : JSON.stringify(content)), mealType);
}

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
  const visionScore = (id) => (/vl|vision|4v|4\.\d?v|omni|multimodal|image|gpt-4o|gemini|claude/i.test(id) ? 1 : 0);
  return ids.sort((a, b) => visionScore(b) - visionScore(a) || a.localeCompare(b));
}

/* ==================================================================
 * 记录一餐与按天读写
 * ================================================================== */

async function logMeal(plugin, payload) {
  const settings = plugin.settings;
  const app = plugin.app;

  const imgs = (Array.isArray(payload.images) ? payload.images : []).filter((x) => x && x.base64);
  const cl = classifyMessage(payload.caption, imgs.length > 0);
  if (!cl.log) {
    return { skipped: true, reason: cl.reason };
  }

  if (!settings.apiKey) {
    notify('请先在「设置 → Meal Journal」中填写 API Key');
    throw new Error('missing api key');
  }

  const now = payload.ts ? moment(payload.ts) : moment();
  const dateStr = payload.dateStr || now.format('YYYY-MM-DD');
  const timeStr = now.format('HH:mm');
  const type = payload.type || guessMealType(payload.caption) || guessMealTypeByHour(now.hour() + now.minute() / 60);

  const dictionary = await loadFoodDict(app, settings, payload.caption);
  const result = await callAI(settings, {
    images: imgs,
    caption: payload.caption,
    mealType: type,
    dictionary,
  });

  if (!result.isMeal && !cl.forced) {
    return { skipped: true, reason: 'AI 判断这不是一餐' + (result.note ? `：${result.note}` : '') };
  }

  const imagePaths = await saveCompressedImages(app, settings, dateStr, timeStr, imgs);

  const entry = {
    id: `${now.valueOf()}-${Math.random().toString(36).slice(2, 7)}`,
    ts: now.toISOString(),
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

/** 将餐盘暂存区（模板微调 / AI 预览微调结果）直接写入指定日期 */
async function commitPlateEntry(plugin, opts) {
  const now = moment();
  const dateStr = opts.dateStr || now.format('YYYY-MM-DD');
  const timeStr = now.format('HH:mm');
  const items = JSON.parse(JSON.stringify(opts.items || []));
  const t = sumTotals(items);
  const imagePaths = await saveCompressedImages(plugin.app, plugin.settings, dateStr, timeStr, opts.images || []);

  const entry = {
    id: `${now.valueOf()}-${Math.random().toString(36).slice(2, 7)}`,
    ts: now.toISOString(),
    date: dateStr,
    time: timeStr,
    type: opts.type || guessMealTypeByHour(now.hour() + now.minute() / 60),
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
    note: oneLine(opts.note || ''),
    confidence: opts.confidence || 'high',
    label: !!opts.isLabel,
    caption: oneLine(opts.caption || ''),
    images: imagePaths,
    image: imagePaths[0] || null,
    source: opts.source || 'plate',
  };

  const day = await readDayPayload(plugin.app, plugin, dateStr);
  day.entries = [...day.entries, entry];
  const path = await writeDay(plugin.app, plugin.settings, dateStr, day);
  return { entry, path, totals: sumTotals(day.entries) };
}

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

/** 模板 ⚡ 秒记：按 1x 直接写入目标日期 */
async function logFromTemplate(plugin, tpl, type, dateStr) {
  const r = await commitPlateEntry(plugin, {
    dateStr: dateStr || moment().format('YYYY-MM-DD'),
    type: type || tpl.type,
    items: tpl.items || [],
    caption: `模板：${tpl.name}`,
    source: 'template',
  });
  notify(`⚡ 已秒记「${tpl.name}」${energyText(r.entry.calories, plugin.settings)}`, 1600);
  plugin.refreshDashboard();
  return r.entry;
}

/* ==================================================================
 * 笔记内渲染：手账 Bento 拼图 + 清爽排版 + 多图灯箱 + 卡片直达编辑/存模板
 * ================================================================== */

class NoteHostMarker extends MarkdownRenderChild {
  _hide() {
    try {
      const host = this.containerEl.closest('.markdown-preview-view, .markdown-source-view');
      if (!host) return false;
      host.classList.add('mj-note-host');
      const title = host.querySelector('.inline-title');
      if (!title) return false;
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

function playDetailIn(box) {
  try {
    box.classList.remove('mj-detail-in');
    void box.offsetWidth;
    box.classList.add('mj-detail-in');
  } catch (e) {
    /* ignore */
  }
}

/** 多图预览灯箱：支持左右方向键 / 按钮切换与菜名热量字幕 */
function openImagePreview(app, pathsOrSingle, startIndex, captionText) {
  const list = (Array.isArray(pathsOrSingle) ? pathsOrSingle : [pathsOrSingle]).filter(Boolean);
  if (!list.length) return;
  const urls = [];
  for (const p of list) {
    try {
      const u = app.vault.adapter.getResourcePath(p);
      if (u) urls.push(u);
    } catch (e) {
      /* ignore */
    }
  }
  if (!urls.length) return;

  let idx = Math.max(0, Math.min(urls.length - 1, startIndex || 0));

  const ov = document.createElement('div');
  ov.className = 'mj-modal mj-lightbox';

  const stage = document.createElement('div');
  stage.className = 'mj-lb-stage';
  const img = document.createElement('img');
  img.alt = '';
  stage.appendChild(img);
  ov.appendChild(stage);

  const bar = document.createElement('div');
  bar.className = 'mj-lb-bar';
  bar.addEventListener('click', (e) => e.stopPropagation());

  const capEl = document.createElement('span');
  capEl.className = 'mj-lb-caption';
  bar.appendChild(capEl);

  const nav = document.createElement('div');
  nav.className = 'mj-lb-nav';
  if (urls.length > 1) {
    const prev = document.createElement('button');
    prev.className = 'mj-lb-btn';
    prev.textContent = '‹ 上一张';
    prev.addEventListener('click', () => step(-1));
    const next = document.createElement('button');
    next.className = 'mj-lb-btn';
    next.textContent = '下一张 ›';
    next.addEventListener('click', () => step(1));
    nav.appendChild(prev);
    nav.appendChild(next);
  }
  const closeBtn = document.createElement('button');
  closeBtn.className = 'mj-lb-btn';
  closeBtn.textContent = '关闭';
  nav.appendChild(closeBtn);
  bar.appendChild(nav);
  ov.appendChild(bar);

  const sync = () => {
    img.src = urls[idx];
    const countTxt = urls.length > 1 ? `（${idx + 1}/${urls.length}）` : '';
    capEl.textContent = `${captionText || '餐食照片'} ${countTxt}`.trim();
  };

  const step = (d) => {
    idx = (idx + d + urls.length) % urls.length;
    sync();
  };

  const close = () => {
    ov.remove();
    document.removeEventListener('keydown', onKey);
  };

  const onKey = (e) => {
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowLeft' && urls.length > 1) step(-1);
    else if (e.key === 'ArrowRight' && urls.length > 1) step(1);
  };

  closeBtn.addEventListener('click', close);
  ov.addEventListener('click', close);
  document.addEventListener('keydown', onKey);
  sync();
  document.body.appendChild(ov);
}

function renderNoteCards(el, data, plugin) {
  const entries = Array.isArray(data && data.entries) ? data.entries : [];
  const noteDate = (data && data.date) || '';
  const tg = (data && data.targets) || (plugin && plugin.settings && plugin.settings.targets) || DEFAULT_SETTINGS.targets;
  const t = sumTotals(entries);
  const app = plugin && plugin.app;
  const st = (plugin && plugin.settings) || DEFAULT_SETTINGS;

  el.empty();
  el.addClass('mj-note');
  applyScale(el, st);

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
    { label: '碳水化合物', val: t.carbs, target: tg.carbs, tone: 'c' },
    { label: '蛋白质', val: t.protein, target: tg.protein, tone: 'p' },
    { label: '脂肪', val: t.fat, target: tg.fat, tone: 'f' },
  ];
  for (const d of defs) {
    const row = macros.createDiv({ cls: `mj-note-macro mj-tone-${d.tone}` });
    const head = row.createDiv({ cls: 'mj-note-macro-head' });
    head.createSpan({ cls: 'mj-note-dot' });
    head.createSpan({ cls: 'mj-note-macro-label', text: d.label });

    const val = head.createSpan({ cls: 'mj-note-macro-val' });
    val.createSpan({ cls: 'mj-note-macro-num', text: String(round(d.val)) });
    val.createSpan({ cls: 'mj-note-macro-target', text: ` / ${round(d.target)}g` });

    const bar = row.createDiv({ cls: 'mj-note-bar' });
    const fill = bar.createDiv({ cls: 'mj-note-bar-fill' });
    const p = d.target > 0 ? Math.min(100, (d.val / d.target) * 100) : 0;
    fill.style.width = `${p.toFixed(1)}%`;
  }

  const advDefs = [
    { k: 'fiber', label: '纤维', unit: 'g' },
    { k: 'sugar', label: '糖', unit: 'g' },
    { k: 'sodium', label: '钠', unit: 'mg' },
    { k: 'satfat', label: '饱和脂肪', unit: 'g' },
    { k: 'transfat', label: '反式脂肪', unit: 'g' },
  ];
  if (st.advancedNutrients && advDefs.some((d) => num(t[d.k]) > 0)) {
    const adv = el.createDiv({ cls: 'mj-note-adv' });
    for (const d of advDefs) {
      if (!num(t[d.k])) continue;
      const cell = adv.createDiv({ cls: 'mj-note-adv-cell' });
      cell.createSpan({ cls: 'mj-note-adv-label', text: d.label });
      cell.createSpan({ cls: 'mj-note-adv-val', text: `${round(t[d.k])}${d.unit}` });
    }
  }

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
  const sectLeft = sect.createDiv({ cls: 'mj-note-sect-left' });
  sectLeft.createSpan({ cls: 'mj-note-sect-title', text: '餐次记录' });
  sectLeft.createSpan({ cls: 'mj-note-badge', text: `${entries.length} 餐` });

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
    const mealTitleText = `${e.time || '--:--'} ${e.type || ''}`.trim();
    left.createSpan({ cls: 'mj-note-meal-title', text: mealTitleText });

    const right = head.createDiv({ cls: 'mj-note-head-right' });
    if (plugin) {
      const tplBtn = right.createEl('button', { cls: 'mj-note-card-act' });
      tplBtn.title = '存为常用模板';
      tplBtn.setAttribute('aria-label', '存为常用模板');
      setIcon(tplBtn, 'bookmark');
      ensureIcon(tplBtn, 'bookmark');
      tplBtn.addEventListener('click', () => plugin.saveTemplateFromEntry(e));

      const targetDs = noteDate || e.date;
      if (targetDs) {
        const editBtn = right.createEl('button', { cls: 'mj-note-card-act' });
        editBtn.title = '编辑这一餐';
        editBtn.setAttribute('aria-label', '编辑这一餐');
        setIcon(editBtn, 'pencil');
        ensureIcon(editBtn, 'pencil');
        editBtn.addEventListener('click', () => plugin.askEdit(targetDs, e));
      }
    }
    right.createSpan({ cls: 'mj-note-kcal-pill', text: energyText(e.calories, st) });

    // Bento 自适应手账照片网格（1 张宽画幅、2 张双列、3 张主副拼图、4 张四宫格）
    const entryImgs = (Array.isArray(e.images) && e.images.length ? e.images : e.image ? [e.image] : []).filter(Boolean);
    if (entryImgs.length && app) {
      const shownImgs = entryImgs.slice(0, 4);
      const media = card.createDiv({ cls: 'mj-note-media' });
      media.setAttribute('data-count', String(shownImgs.length));
      const dishSummary = (e.items || []).map((i) => i.name).filter(Boolean).join('、');
      const lbCaption = `${mealTitleText} · ${dishSummary || '餐食'} · ${energyText(e.calories, st)}`;

      shownImgs.forEach((p, idx) => {
        try {
          const thumb = media.createDiv({ cls: 'mj-note-thumb' });
          const img = thumb.createEl('img');
          img.src = app.vault.adapter.getResourcePath(p);
          img.alt = '';
          thumb.setAttribute('role', 'button');
          thumb.setAttribute('aria-label', '查看大图');
          thumb.addEventListener('click', () => openImagePreview(app, entryImgs, idx, lbCaption));
        } catch (err) {
          /* ignore */
        }
      });
    }

    // 清爽单品排版（去掉每道菜底下的花哨彩色胶囊块）
    const foods = card.createDiv({ cls: 'mj-note-foods' });
    for (const it of e.items || []) {
      const row = foods.createDiv({ cls: 'mj-note-food' });
      const fl = row.createDiv({ cls: 'mj-note-food-left' });
      fl.createSpan({ cls: 'mj-note-food-name', text: it.name || '食物' });
      if (it.portion) fl.createSpan({ cls: 'mj-note-food-portion', text: it.portion });

      const fr = row.createDiv({ cls: 'mj-note-food-right' });
      fr.createDiv({ cls: 'mj-note-food-kcal', text: energyText(it.calories, st) });
      const mi = fr.createDiv({ cls: 'mj-note-macros-inline' });
      const mk = (cls, letter, v) => {
        const sp = mi.createSpan();
        sp.createSpan({ cls, text: letter });
        sp.createSpan({ text: `${round(v)}g` });
      };
      mk('mj-mk-c', 'C', it.carbs);
      mk('mj-mk-p', 'P', it.protein);
      mk('mj-mk-f', 'F', it.fat);
    }

    if (st.showTips && e.note) {
      const tip = card.createDiv({ cls: 'mj-note-tip', text: oneLine(e.note) });
      tip.setAttribute('aria-label', '饮食建议');
    }
    if (st.showCaptions && e.caption) {
      card.createDiv({ cls: 'mj-note-caption', text: `备注：${oneLine(e.caption)}` });
    }
  }
}

/* ==================================================================
 * 录入弹窗：滑动分段条 + 快捷模板/常吃 + 双入口拍照 + 餐盘倍率微调
 * ================================================================== */

class CaptureModal extends Modal {
  constructor(app, plugin, presetType, targetDateStr) {
    super(app);
    this.plugin = plugin;
    this.dateStr = targetDateStr || moment().format('YYYY-MM-DD');
    this.type = presetType || guessMealTypeByHour(moment().hour() + moment().minute() / 60);
    this.files = [];
    this._blobUrls = [];
    this.plate = null; // { title, scale, baseItems, images, note, confidence, isLabel, source }
    this.yesterdayEntries = [];
  }

  _trackBlob(url) {
    this._blobUrls.push(url);
    return url;
  }

  _clearBlobs() {
    (this._blobUrls || []).forEach((u) => {
      try {
        URL.revokeObjectURL(u);
      } catch (e) {
        /* ignore */
      }
    });
    this._blobUrls = [];
  }

  async onOpen() {
    const { contentEl, modalEl } = this;
    modalEl.addClass('mj-modal-shell');
    modalEl.addClass('mj-capture');
    modalEl.addClass('mj-sheet-entering');
    modalEl.addEventListener('animationend', () => modalEl.removeClass('mj-sheet-entering'), { once: true });

    contentEl.empty();
    contentEl.addClass('mj-modal');
    applyScale(contentEl, this.plugin.settings);
    const syncVH = bindViewport(modalEl, this);
    attachSheetDrag(this, modalEl, contentEl, syncVH);

    const isToday = this.dateStr === moment().format('YYYY-MM-DD');
    const topRow = contentEl.createDiv({ cls: 'mj-modal-toprow' });
    topRow.createEl('h2', {
      text: isToday ? '记录这一餐' : `补记 · ${moment(this.dateStr, 'YYYY-MM-DD').format('M月D日')}`,
    });
    this.copyYdayBtn = topRow.createEl('button', { cls: 'mj-copy-yday' });
    this.copyYdayBtn.style.display = 'none';

    // 1. 餐次滑动分段控件
    const typeRow = contentEl.createDiv({ cls: 'mj-types' });
    typeRow.setAttribute('role', 'group');
    typeRow.setAttribute('aria-label', '选择餐次');
    const typeBtns = [];
    MEAL_TYPES.forEach((t, idx) => {
      const btn = typeRow.createEl('button', { text: t, cls: 'mj-chip' });
      const on = t === this.type;
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      if (on) btn.addClass('is-active');
      btn.addEventListener('click', () => {
        this.type = t;
        typeBtns.forEach((b, bi) => {
          b.toggleClass('is-active', bi === idx);
          b.setAttribute('aria-pressed', bi === idx ? 'true' : 'false');
        });
        moveThumb(idx);
        this.updateYesterdayBtn();
      });
      typeBtns.push(btn);
    });
    const moveThumb = attachSegThumb(typeRow, MEAL_TYPES.length, Math.max(0, MEAL_TYPES.indexOf(this.type)));

    // 2. 快捷模板与近期高频餐食胶囊条
    this.tplHost = contentEl.createDiv({ cls: 'mj-tpl-section' });
    this.tplHost.style.display = 'none';

    // 3. 拍照与选图区（回归视觉中心，明确拆出「直接拍照」与「相册/粘贴」）
    const MAX_IMAGES = 4;
    const drop = contentEl.createDiv({ cls: 'mj-drop' });
    this.dropEl = drop;
    const dropBtns = drop.createDiv({ cls: 'mj-drop-btns' });

    const camBtn = dropBtns.createEl('button', { cls: 'mj-drop-action', attr: { type: 'button' } });
    const camIco = camBtn.createSpan({ cls: 'mj-drop-action-ico' });
    setIcon(camIco, 'camera');
    ensureIcon(camIco, 'camera');
    const camTxt = camBtn.createSpan({ text: '直接拍照' });

    const albBtn = dropBtns.createEl('button', { cls: 'mj-drop-action', attr: { type: 'button' } });
    const albIco = albBtn.createSpan({ cls: 'mj-drop-action-ico' });
    setIcon(albIco, 'image');
    ensureIcon(albIco, 'image');
    const albTxt = albBtn.createSpan({ text: '相册 / 粘贴' });

    this.dropHintEl = drop.createDiv({
      cls: 'mj-drop-hint',
      text: '同一餐最多 4 张（含营养成分表）；也可以不选图直接写文字',
    });

    const picker = drop.createEl('input', { attr: { type: 'file', accept: 'image/*', multiple: '' } });
    picker.addClass('mj-hidden-input');
    const cam = drop.createEl('input', {
      attr: { type: 'file', accept: 'image/*', capture: 'environment' },
    });
    cam.addClass('mj-hidden-input');

    const thumbs = contentEl.createDiv({ cls: 'mj-thumbs' });
    this.thumbsEl = thumbs;

    const renderThumbs = () => {
      thumbs.empty();
      this._clearBlobs();
      if (!this.files.length) {
        thumbs.removeClass('is-ready');
        drop.removeClass('is-picked');
        camTxt.textContent = '直接拍照';
        albTxt.textContent = '相册 / 粘贴';
        this.syncPrimaryBtn();
        return;
      }
      thumbs.addClass('is-ready');
      drop.addClass('is-picked');
      const full = this.files.length >= MAX_IMAGES;
      camTxt.textContent = full ? '已满 4 张' : '再拍一张';
      albTxt.textContent = full ? `已选 ${this.files.length}/4` : `加图 (${this.files.length}/4)`;

      this.files.forEach((f, i) => {
        const cell = thumbs.createDiv({ cls: 'mj-thumb' });
        const img = cell.createEl('img');
        img.src = this._trackBlob(URL.createObjectURL(f));
        const del = cell.createEl('button', { cls: 'mj-thumb-del', text: '×', attr: { type: 'button' } });
        del.setAttribute('aria-label', '移除这张');
        del.addEventListener('click', (e) => {
          e.stopPropagation();
          this.files.splice(i, 1);
          renderThumbs();
        });
      });
      this.syncPrimaryBtn();
    };
    this.renderThumbs = renderThumbs;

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

    camBtn.addEventListener('click', () => cam.click());
    albBtn.addEventListener('click', () => picker.click());
    picker.addEventListener('change', () => {
      addFiles(picker.files);
      picker.value = '';
    });
    cam.addEventListener('change', () => {
      addFiles(cam.files);
      cam.value = '';
    });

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

    // 4. 餐盘暂存区（装入模板或 AI 识别预览后展示，支持 0.5x~2x 倍率与 ±25g 联动）
    this.plateEl = contentEl.createDiv();

    // 5. 补充说明
    const capWrap = contentEl.createDiv({ cls: 'mj-caption-wrap' });
    const capHead = capWrap.createDiv({ cls: 'mj-caption-head' });
    capHead.createSpan({ cls: 'mj-caption-label', text: '补充说明 / 纯文字记录（可选）' });
    const capDone = capHead.createEl('button', { cls: 'mj-caption-done', text: '完成', attr: { type: 'button' } });
    const cap = capWrap.createEl('textarea', { cls: 'mj-caption' });
    cap.placeholder = '如「米饭 150g」「两个人分吃」「去皮少油」';
    cap.rows = 2;
    this.captionEl = cap;

    capDone.addEventListener('click', () => cap.blur());
    cap.addEventListener('focus', () => capWrap.addClass('is-focused'));
    cap.addEventListener('blur', () => capWrap.removeClass('is-focused'));
    cap.addEventListener('input', () => this.syncPrimaryBtn());

    // 6. 底部操作栏
    const actions = contentEl.createDiv({ cls: 'mj-actions' });
    const cancel = actions.createEl('button', { text: '取消', cls: 'mj-btn', attr: { type: 'button' } });
    this.cancelBtn = cancel;
    cancel.addEventListener('click', () => closeSmoothly(this));

    const ok = actions.createEl('button', { text: '保存并识别', cls: 'mj-btn mj-btn-primary', attr: { type: 'button' } });
    this.okBtn = ok;
    this.syncPrimaryBtn();

    ok.addEventListener('click', () => this.handleSubmit());
    cap.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) ok.click();
    });

    // 异步加载昨日同餐与快捷模板/常吃，不阻塞弹窗首帧打开
    this.loadShortcuts();
  }

  async loadShortcuts() {
    try {
      const ydayStr = moment(this.dateStr, 'YYYY-MM-DD').subtract(1, 'days').format('YYYY-MM-DD');
      this.yesterdayEntries = await this.plugin.readDayEntries(ydayStr);
      this.updateYesterdayBtn();

      const savedTpls = (this.plugin.settings.templates || []).map((t) => ({
        id: t.id,
        name: t.name,
        type: t.type,
        items: t.items || [],
        recent: false,
      }));
      const recentMeals = await this.plugin.getRecentFrequentMeals(savedTpls);
      const all = savedTpls.concat(recentMeals);
      if (!all.length || !this.tplHost) return;

      this.tplHost.empty();
      this.tplHost.style.display = '';
      this.tplHost.createDiv({ cls: 'mj-tpl-hint', text: '快捷餐盘：点名称装入微调份量，点 ⚡ 直接秒记' });
      const strip = this.tplHost.createDiv({ cls: 'mj-tpl-strip' });

      for (const t of all) {
        const cal = sumTotals(t.items).calories;
        const pill = strip.createDiv({ cls: 'mj-tpl-pill' });
        const main = pill.createEl('button', { cls: 'mj-tpl-pill-main', attr: { type: 'button' } });
        main.createSpan({ text: t.recent ? `↻ ${truncate(t.name, 12)}` : truncate(t.name, 14) });
        main.createSpan({ cls: 'mj-tpl-pill-kcal', text: String(energyVal(cal, this.plugin.settings)) });
        main.title = '装入下方餐盘微调份量或混搭';
        main.addEventListener('click', () => {
          this.loadIntoPlate(t.name, t.items, { source: 'template' });
        });

        const zap = pill.createEl('button', { cls: 'mj-tpl-pill-zap', text: '⚡', attr: { type: 'button' } });
        zap.title = '按 1x 直接写入并关闭';
        zap.setAttribute('aria-label', `秒记 ${t.name}`);
        zap.addEventListener('click', async () => {
          try {
            await logFromTemplate(this.plugin, t, this.type, this.dateStr);
            closeSmoothly(this);
          } catch (err) {
            notify('写入失败：' + (err && err.message ? err.message : err), 4000);
          }
        });
      }
    } catch (e) {
      /* ignore */
    }
  }

  updateYesterdayBtn() {
    if (!this.copyYdayBtn) return;
    const match = (this.yesterdayEntries || []).find((e) => e.type === this.type);
    if (!match || !(match.items || []).length) {
      this.copyYdayBtn.style.display = 'none';
      return;
    }
    this.copyYdayBtn.style.display = '';
    this.copyYdayBtn.textContent = `↺ 同昨日${this.type}`;
    this.copyYdayBtn.onclick = () => {
      this.loadIntoPlate(`昨日${this.type}`, match.items, { source: 'yesterday' });
    };
  }

  loadIntoPlate(title, items, meta) {
    const clean = (items || []).map((it) => {
      const copy = Object.assign({}, it);
      copy._baseG = extractGrams(copy.portion) || 100;
      return copy;
    });
    this.plate = Object.assign(
      {
        title: title || '当前餐盘',
        scale: 1,
        baseItems: clean,
        images: [],
        note: '',
        confidence: 'high',
        isLabel: false,
        source: 'plate',
      },
      meta || {}
    );
    this.renderPlate();
    this.syncPrimaryBtn();
  }

  scaledPlateItems() {
    if (!this.plate || !this.plate.baseItems) return [];
    const sc = this.plate.scale || 1;
    return this.plate.baseItems.map((it) => {
      const out = Object.assign({}, it);
      delete out._baseG;
      if (sc !== 1) {
        const baseG = extractGrams(it.portion);
        if (baseG > 0) out.portion = replaceGrams(it.portion, Math.max(1, Math.round(baseG * sc)));
        else if (it.portion) out.portion = `${it.portion} ×${sc}`;
        else out.portion = `${sc}份`;
      }
      for (const k of ['calories', 'carbs', 'protein', 'fat', 'fiber', 'sugar', 'sodium', 'satfat', 'transfat']) {
        if (out[k] != null) out[k] = round(num(out[k]) * sc);
      }
      return out;
    });
  }

  renderPlate() {
    if (!this.plateEl) return;
    this.plateEl.empty();
    if (!this.plate || !this.plate.baseItems || !this.plate.baseItems.length) {
      this.plate = null;
      this.syncPrimaryBtn();
      return;
    }

    const st = this.plugin.settings;
    const box = this.plateEl.createDiv({ cls: 'mj-plate' });
    const head = box.createDiv({ cls: 'mj-plate-head' });
    head.createSpan({ cls: 'mj-plate-title', text: `餐盘微调 · ${this.plate.title}` });

    const scales = head.createDiv({ cls: 'mj-plate-scales' });
    for (const sc of [0.5, 1, 1.5, 2]) {
      const b = scales.createEl('button', {
        cls: `mj-scale-btn${this.plate.scale === sc ? ' is-active' : ''}`,
        text: `${sc}x`,
        attr: { type: 'button' },
      });
      b.addEventListener('click', () => {
        this.plate.scale = sc;
        this.renderPlate();
      });
    }
    const clr = scales.createEl('button', { cls: 'mj-plate-clear', text: '清空', attr: { type: 'button' } });
    clr.addEventListener('click', () => {
      this.plate = null;
      this.renderPlate();
    });

    const listEl = box.createDiv({ cls: 'mj-plate-list' });
    const scaled = this.scaledPlateItems();

    scaled.forEach((it, idx) => {
      const row = listEl.createDiv({ cls: 'mj-plate-row' });
      const info = row.createDiv({ cls: 'mj-plate-info' });
      info.createDiv({ cls: 'mj-plate-name', text: it.name || '食物' });
      const portionPrefix = it.portion ? `${it.portion} · ` : '';
      info.createDiv({
        cls: 'mj-plate-sub',
        text: `${portionPrefix}C${round(it.carbs)} P${round(it.protein)} F${round(it.fat)}`,
      });

      const ctrl = row.createDiv({ cls: 'mj-plate-ctrl' });
      const minus = ctrl.createEl('button', { cls: 'mj-plate-step', text: '−', attr: { type: 'button' } });
      ctrl.createSpan({ cls: 'mj-plate-kcal', text: energyText(it.calories, st) });
      const plus = ctrl.createEl('button', { cls: 'mj-plate-step', text: '+', attr: { type: 'button' } });
      const rm = ctrl.createEl('button', { cls: 'mj-plate-rm', text: '×', attr: { type: 'button' } });
      rm.title = '移除这项';

      const stepItem = (dir) => {
        const raw = this.plate.baseItems[idx];
        if (!raw) return;
        const sc = this.plate.scale || 1;
        const curG = extractGrams(raw.portion);
        let factor = dir > 0 ? 1.2 : 0.8;
        if (curG > 0) {
          const displayedG = Math.round(curG * sc);
          const stepG = displayedG <= 60 ? 10 : 25;
          const nextDisplayed = Math.max(5, displayedG + dir * stepG);
          factor = nextDisplayed / Math.max(1, displayedG);
          raw.portion = replaceGrams(raw.portion, Math.max(5, Math.round(nextDisplayed / sc)));
        }
        for (const k of ['calories', 'carbs', 'protein', 'fat', 'fiber', 'sugar', 'sodium', 'satfat', 'transfat']) {
          if (raw[k] != null) raw[k] = Math.max(0, num(raw[k]) * factor);
        }
        this.renderPlate();
      };

      minus.addEventListener('click', () => stepItem(-1));
      plus.addEventListener('click', () => stepItem(1));
      rm.addEventListener('click', () => {
        this.plate.baseItems.splice(idx, 1);
        this.renderPlate();
      });
    });

    const totals = sumTotals(scaled);
    const foot = box.createDiv({ cls: 'mj-plate-foot' });
    foot.createSpan({
      cls: 'mj-plate-macros',
      text: `碳水 ${round(totals.carbs)}g · 蛋白 ${round(totals.protein)}g · 脂肪 ${round(totals.fat)}g`,
    });
    foot.createSpan({
      cls: 'mj-plate-total',
      text: `合计 ${energyText(totals.calories, st)}`,
    });
  }

  syncPrimaryBtn() {
    if (!this.okBtn) return;
    const hasFiles = this.files && this.files.length > 0;
    const hasPlate = !!(this.plate && this.plate.baseItems && this.plate.baseItems.length);
    if (hasPlate && !hasFiles) {
      this.okBtn.setText('确认写入笔记');
    } else if (this.plugin.settings.previewBeforeSave !== false) {
      this.okBtn.setText(hasPlate ? '识别新图并合并' : '识别餐食');
    } else {
      this.okBtn.setText('保存并识别');
    }
  }

  setScanningUI(scanning, stepText) {
    if (!this.dropEl) return;
    const oldShimmer = this.dropEl.querySelector('.mj-shimmer');
    if (scanning) {
      if (!oldShimmer) this.dropEl.createDiv({ cls: 'mj-shimmer' });
      if (this.thumbsEl) {
        this.thumbsEl.findAll('.mj-thumb').forEach((t) => {
          if (!t.querySelector('.mj-shimmer')) t.createDiv({ cls: 'mj-shimmer' });
        });
      }
      if (this.dropHintEl && stepText) this.dropHintEl.textContent = stepText;
    } else {
      if (oldShimmer) oldShimmer.remove();
      if (this.thumbsEl) {
        this.thumbsEl.findAll('.mj-shimmer').forEach((s) => s.remove());
      }
      if (this.dropHintEl) {
        this.dropHintEl.textContent = '同一餐最多 4 张（含营养成分表）；也可以不选图直接写文字';
      }
    }
  }

  async handleSubmit() {
    const text = (this.captionEl && this.captionEl.value.trim()) || '';
    const files = this.files.slice();
    const hasPlate = !!(this.plate && this.plate.baseItems && this.plate.baseItems.length);

    // 情况 A：餐盘已有内容且没有未识别的新照片 → 零 Token 直接落盘
    if (hasPlate && !files.length) {
      this.okBtn.disabled = true;
      try {
        const r = await commitPlateEntry(this.plugin, {
          dateStr: this.dateStr,
          type: this.type,
          items: this.scaledPlateItems(),
          images: this.plate.images || [],
          note: this.plate.note || '',
          confidence: this.plate.confidence || 'high',
          isLabel: this.plate.isLabel,
          caption: text || (this.plate.source === 'template' ? `模板：${this.plate.title}` : ''),
          source: this.plate.source || 'plate',
        });
        notify(
          `已记录 ${r.entry.type}：${energyText(r.entry.calories, this.plugin.settings)}（当日 ${energyText(r.totals.calories, this.plugin.settings)}）`,
          2000
        );
        this.plugin.refreshDashboard();
        closeSmoothly(this);
      } catch (e) {
        notify('保存失败：' + (e && e.message ? e.message : e), 5000);
        this.okBtn.disabled = false;
      }
      return;
    }

    // 情况 B：需要调用 AI 识别照片或纯文字
    if (!files.length && !text) {
      notify('请拍照/选图、点选上方模板，或写一句吃了什么');
      return;
    }
    if (!this.plugin.settings.apiKey) {
      notify('请先在「设置 → Meal Journal」中填写 API Key', 3500);
      return;
    }

    this.okBtn.disabled = true;
    this.cancelBtn.disabled = true;
    this.okBtn.setText('识别中…');
    // 常驻进度提示（duration = 0），直到识别完成才关闭，修复之前 1.2 秒提前消失的 Bug
    const notice = notify(files.length ? '① 正在压缩餐食照片…' : 'AI 正在估算营养素…', 0);
    this.setScanningUI(true, files.length ? '① 正在压缩照片…' : 'AI 正在拆解食物与份量…');

    try {
      const images = [];
      for (let i = 0; i < files.length; i++) {
        if (files.length > 1) {
          const msg = `① 正在压缩照片 ${i + 1}/${files.length}…`;
          notice.setMessage(msg);
          this.setScanningUI(true, msg);
        }
        const c = await compressImage(files[i]);
        images.push({ base64: c.base64, dataUrl: c.dataUrl, mime: c.mime });
      }

      const aiMsg = images.length > 1 ? `② AI 正在合并识别这 ${images.length} 张照片…` : '② AI 正在识别菜品与克重…';
      notice.setMessage(aiMsg);
      this.setScanningUI(true, aiMsg);

      // 若用户在设置中开启了「识别后先预览微调」（默认开启），先填入餐盘供确认克数
      if (this.plugin.settings.previewBeforeSave !== false) {
        const dictionary = await loadFoodDict(this.app, this.plugin.settings, text);
        const result = await callAI(this.plugin.settings, {
          images,
          caption: text,
          mealType: this.type,
          dictionary,
        });
        notice.hide();
        this.setScanningUI(false);

        const cl = classifyMessage(text, images.length > 0);
        if (!result.isMeal && !cl.forced) {
          notify('没有识别到餐食：' + (result.note || '请换个角度或补充文字说明'), 5000);
          this.okBtn.disabled = false;
          this.cancelBtn.disabled = false;
          this.syncPrimaryBtn();
          return;
        }

        // 支持把新识别出的菜品与餐盘里已选的模板合并
        const prevItems = hasPlate ? this.scaledPlateItems() : [];
        const prevImgs = hasPlate && this.plate.images ? this.plate.images : [];
        const mergedItems = prevItems.concat(result.items || []);

        this.files = [];
        this.renderThumbs();
        this.loadIntoPlate(hasPlate ? `${this.plate.title} + AI 识别` : 'AI 识别结果（可微调克数）', mergedItems, {
          images: prevImgs.concat(images),
          note: result.note || '',
          confidence: result.confidence || 'medium',
          isLabel: result.isLabel,
          source: 'local',
        });

        this.okBtn.disabled = false;
        this.cancelBtn.disabled = false;
        this.syncPrimaryBtn();
        const lowTip = result.confidence === 'low' ? '（置信度偏低，建议核对克数）' : '';
        notify(`✓ 已拆解 ${mergedItems.length} 项食物${lowTip}，确认无误点右下角写入`, 2600);
        return;
      }

      // 静默直写模式
      const r = await logMeal(this.plugin, {
        images,
        caption: text,
        type: this.type,
        dateStr: this.dateStr,
      });
      notice.hide();
      this.setScanningUI(false);

      if (r && r.skipped) {
        notify('没有写入：' + r.reason, 6000);
        this.okBtn.disabled = false;
        this.cancelBtn.disabled = false;
        this.syncPrimaryBtn();
        return;
      }
      const lowTip = r.entry.confidence === 'low' ? ' · 置信度低，建议核对' : '';
      notify(
        `已记录 ${r.entry.type}：${energyText(r.entry.calories, this.plugin.settings)}（当日 ${energyText(r.totals.calories, this.plugin.settings)}）${lowTip}`,
        lowTip ? 4000 : 2000
      );
      this.plugin.refreshDashboard();
      closeSmoothly(this);
    } catch (e) {
      notice.hide();
      this.setScanningUI(false);
      console.error(e);
      notify('失败：' + (e && e.message ? e.message : e), 8000);
      this.okBtn.disabled = false;
      this.cancelBtn.disabled = false;
      this.syncPrimaryBtn();
    }
  }

  onClose() {
    if (this.pasteHandler) document.removeEventListener('paste', this.pasteHandler);
    if (this._vpCleanup) this._vpCleanup();
    this._clearBlobs();
    this.contentEl.empty();
  }
}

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

function attachSheetDrag(modal, modalEl, contentEl, applyViewport) {
  if (!modalEl || !contentEl) return;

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
    modalEl.classList.remove('mj-sheet-entering');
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
    dy = Math.max(0, e.clientY - startY);
    setY(dy);
  });

  const finish = () => {
    if (!dragging) return;
    dragging = false;
    modalEl.classList.remove('is-dragging');
    const h = modalEl.offsetHeight || 420;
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
      }, 220);
    } else {
      setY(0);
    }
    dy = 0;
    vel = 0;
  };

  grip.addEventListener('pointerup', finish);
  grip.addEventListener('pointercancel', finish);

  contentEl.addEventListener('focusin', (e) => {
    const t = e.target;
    if (!t || (t.tagName !== 'INPUT' && t.tagName !== 'TEXTAREA')) return;
    setTimeout(() => {
      if (typeof applyViewport === 'function') applyViewport();
      try {
        const box = contentEl.getBoundingClientRect();
        const r = t.getBoundingClientRect();
        const safeBottom = box.top + box.height * 0.48;
        if (r.bottom > safeBottom) {
          contentEl.scrollTop += Math.ceil(r.bottom - safeBottom + 12);
        }
      } catch (err) {
        /* ignore */
      }
    }, 140);
  });
}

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
 * 命名弹窗与编辑弹窗（修复数值修改后单品与模板不同步的问题）
 * ================================================================== */

class PromptModal extends Modal {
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
    contentEl.addClass('mj-modal');
    applyScale(contentEl, this.plugin && this.plugin.settings);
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
    modalEl.addClass('mj-sheet-entering');
    modalEl.addEventListener('animationend', () => modalEl.removeClass('mj-sheet-entering'), { once: true });

    contentEl.empty();
    contentEl.addClass('mj-modal');
    applyScale(contentEl, this.plugin.settings);
    const syncVH = bindViewport(modalEl, this);
    attachSheetDrag(this, modalEl, contentEl, syncVH);

    contentEl.createEl('h2', { text: '编辑这一餐' });

    const head = contentEl.createDiv({ cls: 'mj-edit-head' });
    this.type = this.entry.type || guessMealTypeByHour(moment().hour() + moment().minute() / 60);
    const headTime = head.createSpan({ cls: 'mj-edit-time', text: `${this.entry.time || '--:--'} ${this.type}` });
    this.headKcalEl = head.createSpan({
      cls: 'mj-edit-kcal',
      text: energyText(this.entry.calories, this.plugin.settings),
    });

    const typeRow = contentEl.createDiv({ cls: 'mj-types' });
    typeRow.setAttribute('role', 'group');
    typeRow.setAttribute('aria-label', '选择餐次');
    const typeBtns = [];
    MEAL_TYPES.forEach((t, idx) => {
      const btn = typeRow.createEl('button', { text: t, cls: 'mj-chip' });
      const on = t === this.type;
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      if (on) btn.addClass('is-active');
      btn.addEventListener('click', () => {
        this.type = t;
        typeBtns.forEach((b, bi) => {
          b.toggleClass('is-active', bi === idx);
          b.setAttribute('aria-pressed', bi === idx ? 'true' : 'false');
        });
        moveThumb(idx);
        headTime.textContent = `${this.entry.time || '--:--'} ${this.type}`;
      });
      typeBtns.push(btn);
    });
    const moveThumb = attachSegThumb(typeRow, MEAL_TYPES.length, Math.max(0, MEAL_TYPES.indexOf(this.type)));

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
      input.value = String(isEnergy ? energyVal(this.entry[k], nst) : round(this.entry[k]));
      if (isEnergy) {
        input.addEventListener('input', () => {
          const kcal = toKcal(Math.max(0, Number(input.value) || 0), nst);
          if (this.headKcalEl) this.headKcalEl.textContent = energyText(kcal, nst);
        });
      }
      this.numEls.push(input);
      cell.createDiv({ cls: 'mj-num-unit', text: isEnergy ? energyUnit(nst) : unit });
    }

    const names = (this.entry.items || []).map((i) => i.name).filter(Boolean).join('、');
    if (names) contentEl.createEl('p', { cls: 'mj-edit-items', text: names });

    this.mediaEl = contentEl.createDiv({ cls: 'mj-edit-media' });
    this.renderMedia();

    const capWrap = contentEl.createDiv({ cls: 'mj-caption-wrap' });
    const capHead = capWrap.createDiv({ cls: 'mj-caption-head' });
    capHead.createSpan({ cls: 'mj-caption-label', text: '文字说明' });
    const done = capHead.createEl('button', { cls: 'mj-caption-done', text: '完成' });
    this.capEl = capWrap.createEl('textarea', { cls: 'mj-caption' });
    this.capEl.value = this.entry.caption || '';
    this.capEl.placeholder = '如「米饭 150g」「三个鸡翅」';
    this.capEl.rows = 2;
    done.addEventListener('click', () => this.capEl.blur());
    this.capEl.addEventListener('focus', () => capWrap.addClass('is-focused'));
    this.capEl.addEventListener('blur', () => capWrap.removeClass('is-focused'));

    // 存为模板时读取当前编辑框里的最新数值，并同步缩放单品
    const tplLink = contentEl.createEl('button', { cls: 'mj-edit-tpl', text: '☆ 存为常用模板' });
    tplLink.addEventListener('click', () => {
      const nums = this.readNumbers();
      const baseItems = (this.aiPatch && this.aiPatch.items) || this.entry.items || [];
      const syncedItems = baseItems.length
        ? syncItemsWithTotals(baseItems, nums)
        : [{ name: this.capEl.value.trim() || this.type, portion: '1份', ...nums }];
      this.plugin.saveTemplateFromEntry(
        Object.assign({}, this.entry, nums, { type: this.type, items: syncedItems })
      );
    });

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
        /* ignore */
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
        try {
          URL.revokeObjectURL(a.url);
        } catch (err) {
          /* ignore */
        }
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
    if (this.headKcalEl && src && src.calories != null) {
      this.headKcalEl.textContent = energyText(src.calories, st);
    }
  }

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
      try {
        URL.revokeObjectURL(a.url);
      } catch (e) {
        /* ignore */
      }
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
        const dictionary = await loadFoodDict(this.app, this.plugin.settings, caption);
        const r = await callAI(this.plugin.settings, {
          images: imgs,
          caption,
          mealType: this.type,
          dictionary,
        });
        if (!r.isMeal) throw new Error('AI 判断这不是一餐' + (r.note ? '：' + r.note : ''));

        this.aiPatch = {
          items: r.items,
          note: r.note,
          confidence: r.confidence,
          label: r.isLabel,
        };
        this.fillNumbers(r);
        notice.hide();
        this.setBusy(false);
        notify('已重新识别，数值可微调后再保存', 2400);
        return;
      }

      const nums = this.readNumbers();
      const rawItems = (this.aiPatch && this.aiPatch.items) || this.entry.items || [];
      const syncedItems = syncItemsWithTotals(rawItems, nums);

      const patch = Object.assign(
        { images, image: images[0] || null, caption, type: this.type },
        this.aiPatch || {},
        nums,
        {
          calories: round(nums.calories),
          carbs: round(nums.carbs),
          protein: round(nums.protein),
          fat: round(nums.fat),
          items: syncedItems,
        }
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
    (this.added || []).forEach((a) => {
      try {
        URL.revokeObjectURL(a.url);
      } catch (e) {
        /* ignore */
      }
    });
    if (this._vpCleanup) this._vpCleanup();
    this.contentEl.empty();
  }
}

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
 * 统计弹窗：黄金达标区月历 + 漏记虚线跨接与滑动游标趋势图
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
    contentEl.createEl('h2', { text: '饮食统计' });

    this.data = await this.plugin.collectDailyTotals();

    const head = contentEl.createDiv({ cls: 'mj-cal-head' });
    const seg = head.createDiv({ cls: 'mj-seg' });
    this.segBtns = {};
    const modes = [
      ['month', '月历'],
      ['year', '年度'],
      ['trend', '趋势'],
    ];
    modes.forEach(([k, label], idx) => {
      const b = seg.createEl('button', { cls: 'mj-seg-btn', text: label });
      b.addEventListener('click', () => {
        if (this.mode === k) return;
        this.mode = k;
        this._moveModeThumb(idx);
        this.render(0);
      });
      this.segBtns[k] = b;
    });
    this._moveModeThumb = attachSegThumb(seg, modes.length, 0);

    this.navEl = head.createDiv({ cls: 'mj-cal-nav' });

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

  fmtMetric(v) {
    if (v == null) return 0;
    return this.metric === 'calories' ? energyVal(v, this.plugin.settings) : round(v);
  }

  metricValue(ds) {
    const row = this.data[ds];
    if (!row) return null;
    return num(row[this.metric]);
  }

  /** lv3 为 80%~108% 黄金达标区，lv4 为超出目标 >8% 的柔和暖琥珀提示 */
  level(ds) {
    const v = this.metricValue(ds);
    if (v == null) return 0;
    const target = this.metricTarget();
    if (!target) return 0;
    const r = v / target;
    if (r <= 0) return 0;
    if (r < 0.45) return 1;
    if (r < 0.80) return 2;
    if (r <= 1.08) return 3;
    return 4;
  }

  render(dir) {
    this._gen += 1;
    const body = this.bodyEl;
    const prevH = body.offsetHeight || 0;
    const oldView = this.currentView || null;
    if (this._clearTimer) {
      clearTimeout(this._clearTimer);
      this._clearTimer = null;
    }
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
    }, 250);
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
    if (this.mode === 'trend') {
      nav.style.display = 'none';
      return;
    }
    nav.style.display = '';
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

    const unit = ((this.metrics || METRIC_KEYS).find((m) => m.k === this.metric) || {}).unit || '';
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
      const label = mv != null ? `${ds}　${this.fmtMetric(mv)} ${unit}` : `${ds}　无记录`;
      cell.title = label;
      cell.setAttribute('aria-label', label);
      cell.addEventListener('click', () => this.showDay(ds, cell));
    }

    const filled = lead + daysInMonth;
    const tail = (7 - (filled % 7)) % 7;
    for (let i = 0; i < tail; i++) grid.createDiv({ cls: 'mj-cal-cell is-blank' });

    this.detailEl = view.createDiv({ cls: 'mj-cal-detail' });
    this.detailEl.createDiv({ cls: 'mj-cal-detail-hint', text: '点选某天查看明细；再点详情框跳转至当天笔记' });
    this.detailEl.addEventListener('click', () => {
      if (this.selectedDs) this.openDayFile(this.selectedDs);
    });
    this.selectedDs = '';
  }

  async showDay(ds, cell) {
    if (!this.detailEl) return;
    const box = this.detailEl;
    const gen = ++this._gen;
    this.selectedDs = ds;
    try {
      const active = this.bodyEl.querySelector('.mj-cal-cell.is-selected');
      if (active) active.classList.remove('is-selected');
      if (cell) cell.classList.add('is-selected');

      const entries = await this.plugin.readDayEntries(ds);
      if (gen !== this._gen || !box.parentNode) return;
      const bodyEl = this.bodyEl;
      const h0 = bodyEl.offsetHeight;
      box.empty();
      const t = sumTotals(entries);
      const tg = this.plugin.settings.targets;
      const st = this.plugin.settings;

      const head = box.createDiv({ cls: 'mj-cal-detail-head' });
      head.createDiv({ cls: 'mj-cal-detail-date', text: moment(ds).format('M月D日 dddd') });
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
          row.createSpan({ cls: 'mj-cal-detail-cal', text: energyText(e.calories, st) });
        }
      } else {
        box.createDiv({ cls: 'mj-cal-detail-hint', text: '当天未记录（点此可跳转或从面板补记）' });
      }

      const jump = box.createSpan({ cls: 'mj-cal-detail-jump' });
      jump.setAttribute('aria-label', '打开当天笔记');
      setIcon(jump, 'corner-right-up');
      ensureIcon(jump, 'corner-right-up');
      box.classList.add('is-clickable');
      box.title = '点击打开当天笔记';

      const h1 = bodyEl.offsetHeight;
      bodyEl.style.height = `${h0}px`;
      requestAnimationFrame(() => {
        bodyEl.style.height = `${h1}px`;
      });
      setTimeout(() => {
        bodyEl.style.height = '';
      }, 240);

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
    }, 150);
  }

  /**
   * 趋势视图：
   * 1) 漏记日不再归零造成断崖，改用虚线跨接相邻有效记录点
   * 2) 支持手指/鼠标横向滑动游标（Scrubber）实时查看每日数值与目标差值
   * 3) 统一 kJ / kcal 能量单位换算
   */
  buildTrend(view) {
    const list = this.metrics || METRIC_KEYS;
    const meta = list.find((m) => m.k === this.metric) || METRIC_KEYS[0];
    const range = this.range || 30;
    const ranges = [7, 30, 90];

    const seg = view.createDiv({ cls: 'mj-seg mj-seg-range' });
    ranges.forEach((r, idx) => {
      const b = seg.createEl('button', { cls: `mj-seg-btn${range === r ? ' is-active' : ''}`, text: `${r} 天` });
      b.addEventListener('click', () => {
        if (this.range === r) return;
        this.range = r;
        moveRangeThumb(idx);
        this.render(0);
      });
    });
    const moveRangeThumb = attachSegThumb(seg, ranges.length, Math.max(0, ranges.indexOf(range)));

    const pts = [];
    for (let i = range - 1; i >= 0; i--) {
      const ds = moment().subtract(i, 'days').format('YYYY-MM-DD');
      const v = this.metricValue(ds);
      pts.push({ ds, v: v == null ? null : num(v), has: v != null });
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
    const unitTxt = ` ${meta.unit}`;
    stat('有效日均', this.fmtMetric(avg), unitTxt);
    stat('最高单日', this.fmtMetric(peak), unitTxt);
    stat('记录天数', recorded.length, ' 天');

    const W = 480;
    const H = 165;
    const PADX = 14;
    const PADY = 16;
    const target = this.metricTarget();
    const minRaw = recorded.length ? Math.min(...recorded.map((p) => p.v), target > 0 ? target : Infinity) : 0;
    const minV = minRaw > 0 && Number.isFinite(minRaw) ? minRaw * 0.72 : 0;
    const maxV = Math.max(peak, target, minV + 1, 1) * 1.06;
    const spanV = Math.max(1, maxV - minV);
    const x = (i) => PADX + (i * (W - PADX * 2)) / Math.max(1, pts.length - 1);
    const y = (v) => H - PADY - (Math.max(0, v - minV) / spanV) * (H - PADY * 2);

    const topBar = view.createDiv({ cls: 'mj-trend-bar-top' });
    this.trendLabelEl = topBar.createDiv({ cls: 'mj-trend-pick', text: '在图表上滑动查看每日数值' });
    const lgd = topBar.createDiv({ cls: 'mj-trend-legend' });
    lgd.createSpan({ text: '— 实测' });
    lgd.createSpan({ text: '--- 漏记跨接 / 目标线' });

    const chart = view.createDiv({ cls: 'mj-trend-chart' });
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('class', 'mj-trend-svg');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', `${meta.label}趋势`);

    // 目标参考虚线
    if (target > 0) {
      const ty = y(target).toFixed(1);
      const tline = document.createElementNS(NS, 'line');
      tline.setAttribute('x1', String(PADX));
      tline.setAttribute('y1', ty);
      tline.setAttribute('x2', String(W - PADX));
      tline.setAttribute('y2', ty);
      tline.setAttribute('class', 'mj-trend-target');
      svg.appendChild(tline);
    }

    // 按有效记录分段：连续有记录画实线与浅底面积；跨漏记日画虚线桥接
    const segments = [];
    let curSeg = [];
    let lastValid = null;

    pts.forEach((p, i) => {
      if (p.has) {
        const node = { i, px: x(i), py: y(p.v), v: p.v, ds: p.ds };
        if (lastValid && lastValid.i < i - 1) {
          const bridge = document.createElementNS(NS, 'line');
          bridge.setAttribute('x1', lastValid.px.toFixed(1));
          bridge.setAttribute('y1', lastValid.py.toFixed(1));
          bridge.setAttribute('x2', node.px.toFixed(1));
          bridge.setAttribute('y2', node.py.toFixed(1));
          bridge.setAttribute('class', 'mj-trend-bridge');
          svg.appendChild(bridge);
        }
        curSeg.push(node);
        lastValid = node;
      } else if (curSeg.length) {
        segments.push(curSeg);
        curSeg = [];
      }
    });
    if (curSeg.length) segments.push(curSeg);

    segments.forEach((segNodes) => {
      if (segNodes.length >= 2) {
        const lineD = segNodes.map((n, idx) => `${idx ? 'L' : 'M'} ${n.px.toFixed(1)} ${n.py.toFixed(1)}`).join(' ');
        const areaD = `${lineD} L ${segNodes[segNodes.length - 1].px.toFixed(1)} ${(H - PADY).toFixed(1)} L ${segNodes[0].px.toFixed(1)} ${(H - PADY).toFixed(1)} Z`;

        const areaEl = document.createElementNS(NS, 'path');
        areaEl.setAttribute('d', areaD);
        areaEl.setAttribute('class', 'mj-trend-area');
        svg.appendChild(areaEl);

        const lineEl = document.createElementNS(NS, 'path');
        lineEl.setAttribute('d', lineD);
        lineEl.setAttribute('class', 'mj-trend-line');
        svg.appendChild(lineEl);
      }
    });

    // 游标竖线
    const cursorLine = document.createElementNS(NS, 'line');
    cursorLine.setAttribute('y1', String(PADY - 6));
    cursorLine.setAttribute('y2', String(H - PADY));
    cursorLine.setAttribute('class', 'mj-trend-cursor');
    svg.appendChild(cursorLine);

    // 实体圆点（点数过多如 90 天时缩小半径保持清爽）
    const baseR = range >= 90 ? '2' : '3.2';
    const activeR = range >= 90 ? '4.5' : '5.2';
    const dotEls = [];
    pts.forEach((p, i) => {
      if (!p.has) return;
      const dot = document.createElementNS(NS, 'circle');
      dot.setAttribute('cx', x(i).toFixed(1));
      dot.setAttribute('cy', y(p.v).toFixed(1));
      dot.setAttribute('r', baseR);
      dot.setAttribute('class', 'mj-trend-dot');
      svg.appendChild(dot);
      dotEls[i] = dot;
    });

    const selectIdx = (idx) => {
      const clamped = Math.max(0, Math.min(pts.length - 1, idx));
      const p = pts[clamped];
      const cx = x(clamped).toFixed(1);
      cursorLine.setAttribute('x1', cx);
      cursorLine.setAttribute('x2', cx);

      dotEls.forEach((d, di) => {
        if (!d) return;
        const on = di === clamped;
        d.setAttribute('r', on ? activeR : baseR);
        d.classList.toggle('is-active', on);
      });

      if (!this.trendLabelEl) return;
      const dateTxt = moment(p.ds, 'YYYY-MM-DD').format('M月D日');
      if (!p.has) {
        this.trendLabelEl.textContent = `${dateTxt}　未记录`;
      } else {
        const shownVal = this.fmtMetric(p.v);
        const shownTarget = this.fmtMetric(target);
        const diff = shownVal - shownTarget;
        const diffTxt =
          shownTarget > 0
            ? Math.abs(diff) <= shownTarget * 0.08
              ? ' · 达标'
              : diff > 0
              ? ` · 超 ${diff} ${meta.unit}`
              : ` · 差 ${Math.abs(diff)} ${meta.unit}`
            : '';
        this.trendLabelEl.textContent = `${dateTxt}　${shownVal} ${meta.unit}${diffTxt}`;
      }
    };

    // 默认选中最近一个有效日
    let initIdx = pts.length - 1;
    for (let i = pts.length - 1; i >= 0; i--) {
      if (pts[i].has) {
        initIdx = i;
        break;
      }
    }
    selectIdx(initIdx);

    const scrub = (clientX) => {
      const rect = svg.getBoundingClientRect();
      if (!rect.width) return;
      const ratio = (clientX - rect.left) / rect.width;
      selectIdx(Math.round(ratio * (pts.length - 1)));
    };
    svg.addEventListener('pointermove', (e) => scrub(e.clientX));
    svg.addEventListener('pointerdown', (e) => scrub(e.clientX));

    chart.appendChild(svg);

    const axis = view.createDiv({ cls: 'mj-trend-axis' });
    axis.createSpan({ text: moment(pts[0].ds).format('M月D日') });
    axis.createSpan({ text: `目标 ${this.fmtMetric(target)} ${meta.unit}` });
    axis.createSpan({ text: moment(pts[pts.length - 1].ds).format('M月D日') });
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
    legend.createSpan({ text: '偏少' });
    for (let i = 0; i <= 3; i++) legend.createDiv({ cls: `mj-heat-cell lv${i}` });
    legend.createSpan({ text: '达标' });
    legend.createDiv({ cls: 'mj-heat-cell lv4' });
    legend.createSpan({ text: '略超' });
  }

  onClose() {
    this.closeMetricMenu();
    this.contentEl.empty();
  }
}

/* ==================================================================
 * 侧边栏面板：原地圆环翻转 + 左右切天补记 + 饮水真实撤回栈 + 目标参考虚线
 * ================================================================== */

class MealDashboardView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.remainMode = false;
    this.viewDate = moment().format('YYYY-MM-DD');
    this._waterStacks = {};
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
    this.viewDate = moment().format('YYYY-MM-DD');
    await this.render();
  }

  _stackFor(ds) {
    if (!this._waterStacks[ds]) this._waterStacks[ds] = [];
    return this._waterStacks[ds];
  }

  setWater(v) {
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
    if (this._waterUndoBtn) {
      const st = this._stackFor(this.viewDate);
      const last = st[st.length - 1];
      this._waterUndoBtn.textContent = last ? `撤回 -${last}` : '撤回';
      this._waterUndoBtn.disabled = num(v) <= 0;
    }
  }

  /** 原地更新四张指标卡与圆弧，不销毁 DOM、不重读磁盘、不闪烁 */
  updateStatsInPlace() {
    if (!this._statRefs || !this._statRefs.length) return;
    const cfg = this.plugin.settings;
    if (this._subLabelEl) {
      const prefix = `${this._entryCount || 0} 餐`;
      this._subLabelEl.textContent = `${prefix} · ${this.remainMode ? '剩余差值' : '已摄入'}`;
    }

    for (const ref of this._statRefs) {
      const r = ref.def;
      const remain = Math.max(0, num(r.target) - num(r.val));
      const pct = r.target > 0 ? Math.round((r.val / r.target) * 100) : 0;
      const ringPct = this.remainMode ? Math.max(0, 100 - Math.min(100, pct)) : Math.min(100, pct);
      const shownVal = this.remainMode ? remain : r.val;
      const shownOut = r.energy ? energyVal(shownVal, cfg) : round(shownVal);
      const targetOut = r.energy ? energyVal(r.target, cfg) : round(r.target);
      const valOut = r.energy ? energyVal(r.val, cfg) : round(r.val);

      ref.tagEl.textContent = this.remainMode ? '还差' : r.unit;
      ref.valEl.textContent = String(shownOut);
      ref.valEl.classList.remove('mj-num-swap');
      void ref.valEl.offsetWidth;
      ref.valEl.classList.add('mj-num-swap');

      ref.subEl.textContent = this.remainMode ? `已吃 ${valOut}` : `/ ${targetOut}${r.unit}`;

      if (ref.svg && ref.svg._prog) {
        const c = ref.svg._circ;
        ref.svg._prog.style.strokeDashoffset = (c * (1 - ringPct / 100)).toFixed(2);
        ref.svg._track.setAttribute('stroke-dasharray', this.remainMode ? '4 3.5' : 'none');
      }
      if (ref.pctEl) {
        ref.pctEl.textContent = `${this.remainMode ? Math.max(0, 100 - pct) : pct}%`;
      }

      const valText = r.energy ? energyText(r.val, cfg) : `${round(r.val)} ${r.unit}`;
      const remainText = r.energy ? energyText(remain, cfg) : `${round(remain)} ${r.unit}`;
      ref.card.title = this.remainMode
        ? `已摄入 ${valText}，点击切回已摄入`
        : `还差 ${remainText}，点击切换剩余差值`;
    }
  }

  async render() {
    const gen = ++this._renderGen;
    const root = this.contentEl;
    root.empty();
    root.addClass('mj-dash');
    applyScale(root, this.plugin.settings);

    const animateRings = !this._ringsDone;
    this._ringsDone = true;

    const realToday = moment().format('YYYY-MM-DD');
    if (!this.viewDate || this.viewDate > realToday) this.viewDate = realToday;
    const curDate = this.viewDate;
    const isToday = curDate === realToday;

    const dayData = await readDayPayload(this.app, this.plugin, curDate);
    if (gen !== this._renderGen) return;

    const entries = dayData.entries;
    this._entryCount = entries.length;
    const totals = sumTotals(entries);
    const tg = this.plugin.settings.targets;
    const cfg = this.plugin.settings;

    // 1. 头部：支持 `< 日期 >` 切天查看或补记历史餐次
    const head = root.createDiv({ cls: 'mj-dash-head' });
    const titleBox = head.createDiv({ cls: 'mj-dash-title' });
    const switcher = titleBox.createDiv({ cls: 'mj-day-switcher' });

    const prevDayBtn = switcher.createEl('button', { cls: 'mj-day-arrow', text: '‹' });
    prevDayBtn.title = '前一天';
    prevDayBtn.setAttribute('aria-label', '前一天');
    prevDayBtn.addEventListener('click', () => {
      this.viewDate = moment(curDate, 'YYYY-MM-DD').subtract(1, 'days').format('YYYY-MM-DD');
      this.render();
    });

    switcher.createSpan({
      cls: 'mj-dash-day',
      text: moment(curDate, 'YYYY-MM-DD').format('M月D日 dddd'),
    });

    const nextDayBtn = switcher.createEl('button', { cls: 'mj-day-arrow', text: '›' });
    nextDayBtn.title = '后一天';
    nextDayBtn.setAttribute('aria-label', '后一天');
    nextDayBtn.disabled = isToday;
    nextDayBtn.addEventListener('click', () => {
      const next = moment(curDate, 'YYYY-MM-DD').add(1, 'days').format('YYYY-MM-DD');
      this.viewDate = next > realToday ? realToday : next;
      this.render();
    });

    const subRow = titleBox.createDiv({ cls: 'mj-dash-sub' });
    this._subLabelEl = subRow.createSpan({
      text: `${entries.length} 餐 · ${this.remainMode ? '剩余差值' : '已摄入'}`,
    });
    if (!isToday) {
      const backBtn = subRow.createEl('button', { cls: 'mj-today-pill', text: '回今天' });
      backBtn.addEventListener('click', () => {
        this.viewDate = moment().format('YYYY-MM-DD');
        this.render();
      });
    }

    const headActions = head.createDiv({ cls: 'mj-head-actions' });
    const statBtn = headActions.createEl('button', { cls: 'mj-stat-btn' });
    statBtn.setAttribute('aria-label', '统计日历');
    statBtn.title = '统计日历';
    setIcon(statBtn, 'calendar-days');
    statBtn.addEventListener('click', () => this.plugin.openCalendar());

    const addBtn = headActions.createEl('button', { cls: 'mj-add-btn' });
    addBtn.setAttribute('aria-label', isToday ? '记录这一餐' : '补记这一天');
    setIcon(addBtn, 'plus');
    addBtn.createSpan({ text: isToday ? '记一餐' : '补记' });
    addBtn.addEventListener('click', () => this.plugin.openCapture(null, curDate));

    // 2. 四项指标卡片（支持原地无闪烁切换已摄入 / 剩余差值）
    const stats = root.createDiv({ cls: 'mj-stats' });
    const statDefs = [
      { key: 'cal', label: '热量', val: totals.calories, target: tg.calories, unit: energyUnit(cfg), color: 'var(--mj-good)', icon: 'flame', energy: true },
      { key: 'carb', label: '碳水', val: totals.carbs, target: tg.carbs, unit: 'g', color: 'var(--mj-c)', icon: 'wheat' },
      { key: 'prot', label: '蛋白', val: totals.protein, target: tg.protein, unit: 'g', color: 'var(--mj-p)', icon: 'drumstick' },
      { key: 'fat', label: '脂肪', val: totals.fat, target: tg.fat, unit: 'g', color: 'var(--mj-f)', icon: 'droplet' },
    ];
    this._statRefs = [];

    const flipMode = () => {
      this.remainMode = !this.remainMode;
      this.updateStatsInPlace();
    };

    for (const r of statDefs) {
      const pct = r.target > 0 ? Math.round((r.val / r.target) * 100) : 0;
      const ringPct = this.remainMode ? Math.max(0, 100 - Math.min(100, pct)) : Math.min(100, pct);
      const card = stats.createDiv({ cls: `mj-stat mj-stat-${r.key}` });
      card.setAttribute('role', 'button');
      card.setAttribute('tabindex', '0');

      const top = card.createDiv({ cls: 'mj-stat-top' });
      const topLeft = top.createDiv({ cls: 'mj-stat-head-left' });
      const chip = topLeft.createSpan({ cls: 'mj-stat-icon' });
      chip.style.color = r.color;
      setIcon(chip, r.icon);
      ensureIcon(chip, r.icon);
      topLeft.createSpan({ cls: 'mj-stat-name', text: r.label });
      const tagEl = top.createSpan({ cls: 'mj-stat-tag' });

      const bodyEl = card.createDiv({ cls: 'mj-stat-body' });
      const figs = bodyEl.createDiv({ cls: 'mj-stat-figs' });
      const valEl = figs.createDiv({ cls: 'mj-stat-val' });
      const subEl = figs.createDiv({ cls: 'mj-stat-sub' });

      const wrap = bodyEl.createDiv({ cls: 'mj-ring-wrap mj-ring-sm' });
      const svg = buildRingSvg(ringPct, r.color, null, animateRings);
      if (this.remainMode && svg._track) svg._track.setAttribute('stroke-dasharray', '4 3.5');
      wrap.appendChild(svg);

      let pctEl = null;
      if (cfg.showPercent !== false) {
        pctEl = wrap.createDiv({ cls: 'mj-ring-pct' });
        pctEl.style.color = r.color;
      }

      card.addEventListener('click', flipMode);
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          flipMode();
        }
      });

      this._statRefs.push({ def: r, card, tagEl, valEl, subEl, svg, pctEl });
    }
    this.updateStatsInPlace();

    // 3. 进阶营养（可选）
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

    // 4. 饮水与补剂（带真实操作撤回栈）
    if (cfg.trackHabits) {
      const habit = root.createDiv({ cls: 'mj-habit' });
      const hTop = habit.createDiv({ cls: 'mj-habit-top' });
      const hTitle = hTop.createDiv({ cls: 'mj-habit-title' });
      const hIco = hTitle.createSpan({ cls: 'mj-habit-ico' });
      setIcon(hIco, 'droplets');
      ensureIcon(hIco, 'droplets');
      hTitle.createSpan({ text: '水分与补剂' });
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
      this._habitChain = this._habitChain || Promise.resolve();
      const stack = this._stackFor(curDate);

      const applyWaterDelta = (ml, isUndo) => {
        if (!isUndo && ml > 0) stack.push(ml);
        this._habitChain = this._habitChain
          .then(() => this.plugin.bumpWater(ml, curDate))
          .then((v) => this.setWater(v))
          .catch((err) => {
            notify('保存失败：' + (err && err.message ? err.message : err), 5000);
          });
        return this._habitChain;
      };

      for (const ml of [200, 300, 500]) {
        const b = btns.createEl('button', { cls: 'mj-habit-btn', text: `+${ml}` });
        b.addEventListener('click', () => applyWaterDelta(ml, false));
      }

      const lastAdded = stack[stack.length - 1];
      const undo = btns.createEl('button', {
        cls: 'mj-habit-btn is-ghost',
        text: lastAdded ? `撤回 -${lastAdded}` : '撤回',
      });
      undo.disabled = num(dayData.water) <= 0;
      this._waterUndoBtn = undo;
      undo.addEventListener('click', () => {
        const popAmt = stack.length ? stack.pop() : 200;
        applyWaterDelta(-popAmt, true);
      });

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
              .then(() => this.plugin.toggleSupp(name, curDate))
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

    // 5. 当日餐次列表
    const listBox = root.createDiv({ cls: 'mj-meals' });
    if (!entries.length) {
      listBox.createDiv({
        cls: 'mj-empty',
        text: isToday ? '今天还没有记录，点右上角「记一餐」。' : '当天没有饮食记录，点右上角「补记」可添加。',
      });
    } else {
      for (const e of [...entries].sort(byTime)) {
        const row = listBox.createDiv({ cls: 'mj-meal-row' });
        const left = row.createDiv({ cls: 'mj-meal-left' });
        left.createDiv({ cls: 'mj-meal-time', text: e.time || '--:--' });
        left.createDiv({ cls: 'mj-meal-type', text: e.type || '' });

        const mid = row.createDiv({ cls: 'mj-meal-mid' });
        const names = (e.items || []).map((i) => i.name).join('、') || '未识别';
        mid.createDiv({ cls: 'mj-meal-names', text: truncate(names, 40) });

        const macRow = mid.createDiv({ cls: 'mj-meal-macros' });
        for (const [colorVar, val] of [
          ['var(--mj-c)', e.carbs],
          ['var(--mj-p)', e.protein],
          ['var(--mj-f)', e.fat],
        ]) {
          const sp = macRow.createSpan();
          const dot = sp.createSpan({ cls: 'mj-macro-dot' });
          dot.style.background = colorVar;
          sp.createSpan({ text: `${round(val)}g` });
        }

        const right = row.createDiv({ cls: 'mj-meal-cal' });
        right.createDiv({ cls: 'mj-meal-cal-val', text: String(energyVal(e.calories, cfg)) });
        right.createDiv({ cls: 'mj-meal-cal-unit', text: energyUnit(cfg) });

        const editBtn = row.createEl('button', { cls: 'mj-meal-del mj-meal-edit' });
        setIcon(editBtn, 'pencil');
        editBtn.setAttribute('aria-label', `编辑 ${e.time || ''} 这条记录`);
        editBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          this.plugin.askEdit(curDate, e);
        });

        const delBtn = row.createEl('button', { cls: 'mj-meal-del' });
        setIcon(delBtn, 'trash-2');
        delBtn.setAttribute('aria-label', `删除 ${e.time || ''} 这条记录`);
        delBtn.addEventListener('click', async (ev) => {
          ev.stopPropagation();
          await this.plugin.askDelete(curDate, e);
        });
      }
    }

    // 6. 当周热量柱状图（带目标参考虚线与点击查看某天）
    const week = root.createDiv({ cls: 'mj-week' });
    const weekHead = week.createDiv({ cls: 'mj-week-head' });
    weekHead.createSpan({ cls: 'mj-week-title', text: '当周摄入' });
    const weekReadout = weekHead.createSpan({
      cls: 'mj-week-readout',
      text: `目标 ${energyText(tg.calories, cfg)}`,
    });

    const stage = week.createDiv({ cls: 'mj-week-stage' });
    const days = [];
    const weekList = weekDays(cfg.weekStart, curDate);
    for (const w of weekList) {
      const ents = w.date === curDate ? entries : await this.plugin.readDayEntries(w.date);
      days.push({ ds: w.date, label: w.label, cal: sumTotals(ents).calories, isCur: w.date === curDate });
    }
    if (gen !== this._renderGen) return;

    const maxCal = Math.max(tg.calories * 1.12, ...days.map((d) => d.cal), 1);
    if (tg.calories > 0) {
      const targetLine = stage.createDiv({ cls: 'mj-week-target-line' });
      // 柱条区域扣除底部星期文字高度（约 18px），按比例定位参考虚线
      const ratio = Math.min(1, tg.calories / maxCal);
      targetLine.style.bottom = `calc(18px + (100% - 18px) * ${ratio.toFixed(3)})`;
    }

    const bars = stage.createDiv({ cls: 'mj-week-bars' });
    for (const d of days) {
      const col = bars.createDiv({ cls: 'mj-week-col' });
      if (d.isCur) col.addClass('is-today');
      const track = col.createDiv({ cls: 'mj-week-track' });
      const fill = track.createDiv({ cls: 'mj-week-fill' });
      fill.style.height = `${Math.round((d.cal / maxCal) * 100)}%`;
      if (d.cal > tg.calories * 1.08) fill.addClass('is-over');
      col.createDiv({ cls: 'mj-week-label', text: d.label });
      const summaryTxt = `${moment(d.ds).format('M/D')} ${d.label} · ${energyText(d.cal, cfg)}`;
      col.title = summaryTxt;
      col.addEventListener('click', () => {
        weekReadout.textContent = summaryTxt;
        if (d.ds <= realToday && d.ds !== this.viewDate) {
          this.viewDate = d.ds;
          this.render();
        }
      });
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

    new Setting(containerEl)
      .setName('饮食面板')
      .setDesc('面板默认停靠在右侧边栏。若被关闭，点此重新打开。')
      .addButton((b) =>
        b
          .setButtonText('打开面板')
          .setCta()
          .onClick(() => this.plugin.activateView())
      );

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
      .setDesc('选中会自动填好接口地址和推荐视觉模型，仍需填入你自己的 API Key。')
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
      .setDesc('仅保存在本地仓库 data.json 中，首尾空格自动去除。')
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
      .setDesc('需支持图像输入。可点「获取模型」拉取可用列表。')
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
              say('接口返回为空，请手动填模型名', 'var(--color-orange)');
            } else {
              this.plugin.modelCache = ids;
              this.renderModelPicker(this._modelPickerEl, s, true);
              say(`拿到 ${ids.length} 个模型，请在下方选择`, 'var(--color-green)');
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
      .setDesc('发一次极小请求验证 API Key 与模型是否就绪。')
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
            const n = notify('正在测试 AI 连接…', 0);
            const t0 = Date.now();
            try {
              const r = await callAI(this.plugin.settings, { caption: '一个鸡蛋', mealType: '早餐' });
              const ms = Date.now() - t0;
              const names = (r.items || []).map((i) => i.name).join('、') || '（未列出食物）';
              const summary = `${names} ${energyText(r.calories, this.plugin.settings)} · C${round(r.carbs)} P${round(r.protein)} F${round(r.fat)}`;
              n.hide();
              notify(`连接正常（${ms}ms）\n${summary}`, 3500);
              setStatus(`✓ 正常 · ${ms}ms · ${summary}`, true);
            } catch (e) {
              n.hide();
              setStatus('✗ ' + (e && e.message ? e.message : e), false);
              notify('测试失败：' + (e && e.message ? e.message : e), 8000);
            } finally {
              btn.setDisabled(false);
              btn.setButtonText('测试');
            }
          });
      });

    containerEl.createEl('p', { cls: 'setting-item-description mj-test-status', text: '' });

    new Setting(containerEl)
      .setName('识别后先在餐盘预览')
      .setDesc('开启后，AI 识别结果会先装入弹窗餐盘，可微调克数或倍率再保存；关闭则识别完立即写入。')
      .addToggle((t) =>
        t.setValue(s.previewBeforeSave !== false).onChange(async (v) => {
          s.previewBeforeSave = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName('个人食物字典')
      .setDesc('指定一篇笔记路径（如 MealLog/FoodDict.md），用表格维护常吃食物精确营养值，识别时优先命中。')
      .addText((t) =>
        t
          .setPlaceholder('MealLog/FoodDict.md')
          .setValue(s.foodDictPath || '')
          .onChange(async (v) => {
            s.foodDictPath = v.trim();
            await this.plugin.saveSettings();
          })
      );

    group('高级识别参数', '接口地址、图片精度、JSON 模式与追加提示词。', false, (box) => {
      new Setting(box)
        .setName('接口地址')
        .setDesc('OpenAI 兼容格式 Base URL。')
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
        .setDesc('auto 省心；low 更省额度；high 更准但消耗更多 token。')
        .addDropdown((dd) =>
          dd
            .addOptions({ low: 'low（省流）', auto: 'auto（默认）', high: 'high（精细）' })
            .setValue(s.imageDetail || 'auto')
            .onChange(async (v) => {
              s.imageDetail = v;
              await this.plugin.saveSettings();
            })
        );

      new Setting(box)
        .setName('JSON 模式')
        .setDesc('部分兼容接口不支持 response_format，报错可关闭。')
        .addToggle((t) =>
          t.setValue(s.useJsonMode).onChange(async (v) => {
            s.useJsonMode = v;
            await this.plugin.saveSettings();
          })
        );

      new Setting(box)
        .setName('追加提示词')
        .setDesc('例如「食堂炒菜默认按中油估算」。')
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
      .setDesc('仅影响界面显示与输入，底层数据统一按 kcal 存储。')
      .addDropdown((dd) =>
        dd
          .addOptions({ kcal: 'kcal（千卡）', kj: 'kJ（千焦）' })
          .setValue(s.energyUnit === 'kj' ? 'kj' : 'kcal')
          .onChange(async (v) => {
            s.energyUnit = v;
            await this.plugin.saveSettings();
            this.plugin.refreshAllViews();
            this.display();
          })
      );

    const tgRow = new Setting(containerEl)
      .setName('每日目标')
      .setDesc('用于进度环、参考虚线与月历达标分级。');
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
        cls: 'mj-target-input text-input',
        attr: { type: 'number', inputmode: 'numeric', min: '0' },
      });
      const stored = s.targets && s.targets[key] != null ? num(s.targets[key]) : null;
      input.value = stored == null ? '' : String(isEnergy ? energyVal(stored, s) : stored);
      input.addEventListener('change', async () => {
        const typed = Math.max(0, Number(input.value) || 0);
        s.targets = Object.assign({}, s.targets, { [key]: isEnergy ? toKcal(typed, s) : typed });
        await this.plugin.saveSettings();
        this.plugin.refreshAllViews();
      });
      cell.createSpan({ cls: 'mj-target-unit', text: isEnergy ? energyUnit(s) : unit });
    }

    new Setting(containerEl)
      .setName('进阶营养层')
      .setDesc('额外估算膳食纤维、糖、钠、饱和脂肪与反式脂肪。')
      .addToggle((t) =>
        t.setValue(!!s.advancedNutrients).onChange(async (v) => {
          s.advancedNutrients = v;
          await this.plugin.saveSettings();
          this.plugin.refreshAllViews();
        })
      );

    new Setting(containerEl)
      .setName('补剂与水分')
      .setDesc('在面板记录每日饮水量与补剂打卡。')
      .addToggle((t) =>
        t.setValue(!!s.trackHabits).onChange(async (v) => {
          s.trackHabits = v;
          await this.plugin.saveSettings();
          this.plugin.refreshAllViews();
          this.display();
        })
      );

    if (s.trackHabits) {
      new Setting(containerEl)
        .setName('每日饮水目标')
        .setDesc('单位毫升（ml）。')
        .addText((t) =>
          t.setValue(String(s.waterTarget || 2000)).onChange(async (v) => {
            s.waterTarget = Math.max(0, Number(v) || 0);
            await this.plugin.saveSettings();
            this.plugin.refreshDashboard();
          })
        );

      new Setting(containerEl)
        .setName('补剂清单')
        .setDesc('用逗号分隔，在面板生成胶囊打卡按钮。')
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
      .setDesc(
        tpls.length
          ? `已保存 ${tpls.length} 个模板（在「记一餐」弹窗可调 0.5x~2x 倍率或 ⚡ 秒记）。`
          : '可在笔记卡片右上角点 ☆，或在编辑某一餐时点「存为常用模板」。'
      );

    for (const t of tpls) {
      const sum = sumTotals(t.items || []);
      new Setting(containerEl)
        .setName(t.name)
        .setDesc(
          `${energyText(sum.calories, s)} · C${round(sum.carbs)}g P${round(sum.protein)}g F${round(sum.fat)}g · ${(t.items || []).length} 项`
        )
        .addButton((b) =>
          b.setButtonText('重命名').onClick(async () => {
            const nextName = await new PromptModal(
              this.app,
              { title: '重命名模板', value: t.name, cta: '保存' },
              this.plugin
            ).openAndWait();
            if (!nextName) return;
            t.name = nextName;
            await this.plugin.saveSettings();
            this.display();
          })
        )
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

    new Setting(containerEl)
      .setName('配色风格')
      .setDesc('「温润手账」采用暖纸层次与低饱和食材色系；「跟随主题」沿用当前 Obsidian 主题强调色。')
      .addDropdown((dd) =>
        dd
          .addOptions({ botanical: '温润自然手账（默认）', obsidian: '跟随 Obsidian 主题色' })
          .setValue(s.styleTheme === 'obsidian' ? 'obsidian' : 'botanical')
          .onChange(async (v) => {
            s.styleTheme = v;
            await this.plugin.saveSettings();
            applyScale(containerEl, s);
            this.plugin.refreshAllViews();
          })
      );

    new Setting(containerEl)
      .setName('界面字号')
      .setDesc('等比缩放面板、卡片与弹窗中的文字和图标。')
      .addDropdown((dd) =>
        dd
          .addOptions({ '0.9': '小', '1': '标准', '1.12': '大', '1.25': '特大' })
          .setValue(String(s.fontScale || 1))
          .onChange(async (v) => {
            s.fontScale = Number(v) || 1;
            await this.plugin.saveSettings();
            applyScale(containerEl, s);
            this.plugin.refreshAllViews();
          })
      );

    new Setting(containerEl)
      .setName('显示进度百分比')
      .setDesc('面板四项指标环中央的百分比数字。')
      .addToggle((t) =>
        t.setValue(s.showPercent !== false).onChange(async (v) => {
          s.showPercent = v;
          await this.plugin.saveSettings();
          this.plugin.refreshDashboard();
        })
      );

    new Setting(containerEl)
      .setName('显示 AI 建议')
      .setDesc('笔记卡片底部的饮食点评便签条。')
      .addToggle((t) =>
        t.setValue(s.showTips !== false).onChange(async (v) => {
          s.showTips = v;
          await this.plugin.saveSettings();
          this.plugin.refreshAllViews();
        })
      );

    new Setting(containerEl)
      .setName('显示备注')
      .setDesc('笔记卡片底部的斜体补充说明。')
      .addToggle((t) =>
        t.setValue(s.showCaptions !== false).onChange(async (v) => {
          s.showCaptions = v;
          await this.plugin.saveSettings();
          this.plugin.refreshAllViews();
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
      .setDesc('把压缩后的照片存进仓库，在笔记卡片中自动拼成手账网格。')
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

    group('存储与数据高级选项', 'frontmatter 属性写入与一周起始日。', false, (box) => {
      new Setting(box)
        .setName('写入笔记属性')
        .setDesc('把每日汇总写进 frontmatter，供 Dataview 查询。')
        .addToggle((t) =>
          t.setValue(!!s.writeFrontmatter).onChange(async (v) => {
            s.writeFrontmatter = v;
            await this.plugin.saveSettings();
          })
        );

      new Setting(box)
        .setName('一周从哪天开始')
        .setDesc('影响柱状图与月历排布。')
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

    group('微信 / QQ 中转收件箱', s.relayUrl ? '已配置。' : '不用保持收起即可。', !!s.relayUrl, (box) => {
      new Setting(box)
        .setName('中转地址')
        .setDesc('自建 relay 服务地址。')
        .addText((t) =>
          t
            .setPlaceholder('https://your-relay.vercel.app')
            .setValue(s.relayUrl || '')
            .onChange(async (v) => {
              s.relayUrl = v.trim();
              await this.plugin.saveSettings();
              this.plugin.setupPolling();
            })
        );

      new Setting(box)
        .setName('令牌')
        .setDesc('relay 访问令牌。')
        .addText((t) => {
          t.setValue(s.relayToken || '').onChange(async (v) => {
            s.relayToken = v.trim();
            await this.plugin.saveSettings();
          });
          t.inputEl.setAttribute('type', 'password');
        });

      new Setting(box)
        .setName('轮询间隔')
        .setDesc('每隔多少分钟自动拉取一次。')
        .addText((t) =>
          t.setValue(String(s.pollMinutes || 5)).onChange(async (v) => {
            s.pollMinutes = Math.max(1, Number(v) || 5);
            await this.plugin.saveSettings();
            this.plugin.setupPolling();
          })
        );
    });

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
              say(`发现新版本 ${latest}（当前 ${curVer}）。可前往「设置 → 第三方插件」检查更新。`, 'var(--color-orange)');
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
      if (!data.date && ctx && ctx.sourcePath) {
        const m = String(ctx.sourcePath).match(/(\d{4}-\d{2}-\d{2})/);
        if (m) data.date = m[1];
      }
      renderNoteCards(el, data, this);
      try {
        ctx.addChild(new NoteHostMarker(el));
      } catch (e) {
        /* ignore */
      }
    });

    const ribbonEl = this.addRibbonIcon('utensils', '记一餐', () => this.openCapture());
    ensureIcon(ribbonEl, 'utensils');

    const dashEl = this.addRibbonIcon('layout-dashboard', '饮食面板', () => this.activateView());
    ensureIcon(dashEl, 'layout-dashboard');

    this.addCommand({ id: 'capture', name: '记一餐（拍照/选图/模板）', callback: () => this.openCapture() });
    this.addCommand({ id: 'capture-breakfast', name: '记早餐', callback: () => this.openCapture('早餐') });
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

  /** 自动提取近 14 天高频常吃组合，作为免配置快捷餐盘候选 */
  async getRecentFrequentMeals(existingTpls) {
    const taken = new Set((existingTpls || []).map((t) => String(t.name || '').trim()));
    const counts = new Map();
    for (let i = 1; i <= 14; i++) {
      const ds = moment().subtract(i, 'days').format('YYYY-MM-DD');
      const ents = await this.readDayEntries(ds);
      for (const e of ents) {
        if (!Array.isArray(e.items) || !e.items.length) continue;
        const key = e.items.map((x) => x.name).filter(Boolean).slice(0, 2).join('+');
        if (!key || taken.has(key)) continue;
        const prev = counts.get(key);
        if (prev) prev.n += 1;
        else counts.set(key, { n: 1, name: key, type: e.type || '', items: e.items, recent: true });
      }
    }
    return Array.from(counts.values())
      .filter((x) => x.n >= 2)
      .sort((a, b) => b.n - a.n)
      .slice(0, 3);
  }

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

  async collectDailyCalories() {
    const all = await this.collectDailyTotals();
    const out = {};
    for (const [d, v] of Object.entries(all)) out[d] = v.calories;
    return out;
  }

  openCalendar() {
    new CalendarModal(this.app, this).open();
  }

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

  async deleteEntry(dateStr, id) {
    const day = await readDayPayload(this.app, this, dateStr);
    const before = day.entries.length;
    day.entries = day.entries.filter((e) => e.id !== id);
    if (day.entries.length === before) {
      notify('这条记录已不在笔记里，已刷新面板', 2600);
      this.refreshDashboard();
      return false;
    }
    await writeDay(this.app, this.settings, dateStr, day);
    notify('已删除这条记录');
    this.refreshDashboard();
    return true;
  }

  async bumpWater(delta, dateStr) {
    const ds = dateStr || moment().format('YYYY-MM-DD');
    const day = await readDayPayload(this.app, this, ds);
    day.water = Math.max(0, Math.round(num(day.water) + num(delta)));
    await writeDay(this.app, this.settings, ds, day);
    return day.water;
  }

  async toggleSupp(name, dateStr) {
    const ds = dateStr || moment().format('YYYY-MM-DD');
    const day = await readDayPayload(this.app, this, ds);
    const supps = day.supps && typeof day.supps === 'object' ? day.supps : {};
    supps[name] = !supps[name];
    day.supps = supps;
    await writeDay(this.app, this.settings, ds, day);
    return !!supps[name];
  }

  supplementNames() {
    return String(this.settings.supplementList || '')
      .split(/[,，、\s]+/)
      .map((x) => x.trim())
      .filter(Boolean);
  }

  async saveTemplateFromEntry(entry) {
    const names = (entry.items || []).map((i) => i.name).filter(Boolean);
    const name = await new PromptModal(
      this.app,
      {
        title: '存为常用模板',
        value: names.slice(0, 2).join('+'),
        placeholder: '例如：减脂固定早餐',
        cta: '保存',
      },
      this
    ).openAndWait();
    if (!name) return;
    const synced = syncItemsWithTotals(entry.items || [], entry);
    const tpl = {
      id: `t${Date.now()}`,
      name,
      type: entry.type || '',
      items: synced.length
        ? synced
        : [
            {
              name,
              portion: '1份',
              calories: round(entry.calories),
              carbs: round(entry.carbs),
              protein: round(entry.protein),
              fat: round(entry.fat),
            },
          ],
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

  openCapture(presetType, dateStr) {
    new CaptureModal(this.app, this, presetType, dateStr).open();
  }

  async activateView() {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (leaf && !(leaf.view instanceof MealDashboardView)) {
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    if (!leaf) {
      leaf = workspace.getRightLeaf(false) || workspace.getLeaf(true);
      if (leaf) await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    if (!leaf) {
      notify('无法打开面板，请先打开一个笔记');
      return;
    }
    try {
      if (workspace.rightSplit && workspace.rightSplit.collapsed) workspace.rightSplit.expand();
    } catch (e) {
      /* ignore */
    }
    workspace.revealLeaf(leaf);
    if (leaf.view instanceof MealDashboardView) leaf.view.render();
  }

  refreshDashboard() {
    const leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (leaf && leaf.view instanceof MealDashboardView) leaf.view.render();
  }

  /** 外观/单位/目标改动后，同步刷新面板及当前打开笔记里的卡片样式 */
  refreshAllViews() {
    this.refreshDashboard();
    try {
      document.querySelectorAll('.mj-note').forEach((el) => applyScale(el, this.settings));
      this.app.workspace.iterateAllLeaves((leaf) => {
        if (leaf.view && leaf.view.previewMode && typeof leaf.view.previewMode.rerender === 'function') {
          try {
            leaf.view.previewMode.rerender(true);
          } catch (e) {
            /* ignore */
          }
        }
      });
    } catch (e) {
      /* ignore */
    }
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
    const progress = manual ? notify('正在拉取…', 0) : null;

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
