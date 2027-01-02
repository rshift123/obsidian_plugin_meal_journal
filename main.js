'use strict';

/*
 * Meal Journal 餐食日记 — Obsidian 插件
 * ------------------------------------------------------------------
 * 设计约束：
 * 1) 兼容桌面与移动端（iOS / Android 没有 Node 运行时）：
 *    - 网络请求一律走 Obsidian 的 requestUrl
 *    - 不依赖桌面端专属模块，文件读写全部走 vault API
 *    - 全部通过原生 DOM API 与 createElementNS 安全构建节点
 * 2) 纯原生单文件 JS，无需打包构建，开箱即用。
 * 3) 界面文案中英双语：tr(中文, English)，按设置或 Obsidian 语言切换。
 *    数据层（餐次、JSON 字段）始终保持中文键，切换语言不影响历史笔记。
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

/* ==================================================================
 * 多语言
 * ================================================================== */

let LANG = 'zh';

function resolveLang(pref) {
  if (pref === 'zh' || pref === 'en') return pref;
  let ui = '';
  try {
    ui = String((moment && moment.locale && moment.locale()) || '');
  } catch (e) {
    ui = '';
  }
  if (!ui) {
    try {
      ui = String((document && document.documentElement && document.documentElement.lang) || (navigator && navigator.language) || '');
    } catch (e) {
      ui = '';
    }
  }
  return /^zh/i.test(ui) ? 'zh' : 'en';
}

function setLang(pref) {
  LANG = resolveLang(pref);
  return LANG;
}

function tr(zh, en) {
  return LANG === 'en' ? en : zh;
}

/** 餐次在数据里永远存中文，只在显示时翻译 */
const MEAL_TYPES = ['早餐', '午餐', '晚餐', '加餐'];
const MEAL_EN = { 早餐: 'Breakfast', 午餐: 'Lunch', 晚餐: 'Dinner', 加餐: 'Snack' };
function mealLabel(t) {
  if (!t) return '';
  return LANG === 'en' ? MEAL_EN[t] || t : t;
}

const WD_ZH = ['日', '一', '二', '三', '四', '五', '六'];
const WD_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WD_EN_1 = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const MON_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function pad2(n) {
  return String(Math.floor(Math.abs(Number(n) || 0))).padStart(2, '0');
}

function mdate(ds) {
  return moment(ds, 'YYYY-MM-DD');
}

function wdLabel(i) {
  return LANG === 'en' ? WD_EN[i] : WD_ZH[i];
}

function wdTiny(i) {
  return LANG === 'en' ? WD_EN_1[i] : WD_ZH[i];
}

function fmtDayTitle(ds) {
  const m = mdate(ds);
  const d = m.day();
  return LANG === 'en'
    ? `${WD_EN[d]}, ${MON_EN[m.month()]} ${m.date()}`
    : `${m.month() + 1}月${m.date()}日 星期${WD_ZH[d]}`;
}

function fmtMonthDay(ds) {
  const m = mdate(ds);
  return LANG === 'en' ? `${MON_EN[m.month()]} ${m.date()}` : `${m.month() + 1}月${m.date()}日`;
}

function fmtMonthName(m) {
  return LANG === 'en' ? MON_EN[m.month()] : `${m.month() + 1}月`;
}

/* ==================================================================
 * 常量与默认设置
 * ================================================================== */

const METRIC_KEYS = [
  { k: 'calories', zh: '热量', en: 'Energy', unit: 'kcal', icon: 'flame' },
  { k: 'carbs', zh: '碳水', en: 'Carbs', unit: 'g', icon: 'wheat' },
  { k: 'protein', zh: '蛋白', en: 'Protein', unit: 'g', icon: 'drumstick' },
  { k: 'fat', zh: '脂肪', en: 'Fat', unit: 'g', icon: 'droplet' },
];

const ADV_DEFS = [
  { k: 'fiber', zh: '纤维', en: 'Fiber', unit: 'g', icon: 'leaf' },
  { k: 'sugar', zh: '糖', en: 'Sugar', unit: 'g', icon: 'candy' },
  { k: 'sodium', zh: '钠', en: 'Sodium', unit: 'mg', icon: 'salt' },
  { k: 'satfat', zh: '饱和脂肪', en: 'Sat. fat', unit: 'g', icon: 'droplet' },
  { k: 'transfat', zh: '反式脂肪', en: 'Trans fat', unit: 'g', icon: 'droplet' },
];

const ADV_KEYS = ADV_DEFS.map((d) => d.k);
const NUTRI_KEYS = ['calories', 'carbs', 'protein', 'fat'].concat(ADV_KEYS);

/** 按设置组装可统计的指标（进阶营养、饮水按需追加） */
function buildMetrics(settings) {
  const list = METRIC_KEYS.map((m) => ({
    k: m.k,
    label: tr(m.zh, m.en),
    unit: m.k === 'calories' ? energyUnit(settings) : m.unit,
    icon: m.icon,
  }));
  if (settings.advancedNutrients) {
    for (const d of ADV_DEFS.slice(0, 3)) {
      list.push({ k: d.k, label: tr(d.zh, d.en), unit: d.unit, icon: d.icon });
    }
  }
  if (settings.trackHabits) {
    list.push({ k: 'water', label: tr('饮水', 'Water'), unit: 'ml', icon: 'droplets' });
    list.push({ k: 'supps', label: tr('打卡', 'Check-ins'), unit: tr('习惯', 'Habits'), icon: 'check-circle' });
  }
  if (!settings.modules || settings.modules.pomodoro !== false) {
    list.push({ k: 'focus', label: tr('专注', 'Focus'), unit: tr('分钟', 'min'), icon: 'clock' });
  }
  if (!settings.modules || settings.modules.fitness !== false) {
    const wUnit = settings.fitnessWeightUnit === 'lb' ? 'lb' : 'kg';
    list.push({ k: 'weight', label: tr('体重', 'Weight'), unit: wUnit, icon: 'scale' });
    list.push({ k: 'workout', label: tr('运动', 'Workout'), unit: tr('项', 'items'), icon: 'activity' });
  }
  return list;
}

const VIEW_TYPE = 'meal-journal-dashboard';
const MJ_START = '<!-- MJ:MANAGED:START -->';
const MJ_END = '<!-- MJ:MANAGED:END -->';

const LEGACY_TEMPLATE = 'MealLog/{{date:YYYY-MM-DD}}.md';
const NEW_TEMPLATE = 'MealLog/{{date:YYYY}}/{{date:MM}}/{{date:YYYY-MM-DD}}.md';

const ADVANCED_PROMPT = `

进阶营养（本次要输出）：
在 items 的每一项里，除了上面那些字段，再加这五个：
"fiber_g"（膳食纤维，克）、"sugar_g"（糖，克）、"sodium_mg"（钠，毫克）、
"satfat_g"（饱和脂肪，克）、"transfat_g"（反式脂肪，克）。
数值按《中国食物成分表》口径尽量估准；包装食品以标签为准。没有数据就给 0，不要瞎猜。`;

const EN_OUTPUT_PROMPT = `

Output language: write every "name", "count", "basis" and "note" value in English.
Keep "meal_type" as one of the exact Chinese values listed above (早餐|午餐|晚餐|加餐).`;

const PROVIDER_PRESETS = {
  deepseek: { zh: 'DeepSeek（带视觉）', en: 'DeepSeek (vision)', base: 'https://api.deepseek.com/v1', model: 'deepseek-flash' },
  zhipu: { zh: '智谱 GLM（免费额度）', en: 'Zhipu GLM (free tier)', base: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4v-flash' },
  dashscope: { zh: '阿里通义千问 VL', en: 'Alibaba Qwen VL', base: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-vl-max-latest' },
  siliconflow: { zh: '硅基流动', en: 'SiliconFlow', base: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-VL-72B-Instruct' },
  volcengine: { zh: '火山方舟（豆包）', en: 'Volcengine Ark (Doubao)', base: 'https://ark.cn-beijing.volces.com/api/v3', model: '' },
  moonshot: { zh: '月之暗面 Kimi', en: 'Moonshot Kimi', base: 'https://api.moonshot.cn/v1', model: '' },
  hunyuan: { zh: '腾讯混元', en: 'Tencent Hunyuan', base: 'https://api.hunyuan.cloud.tencent.com/v1', model: '' },
  qianfan: { zh: '百度千帆', en: 'Baidu Qianfan', base: 'https://qianfan.baidubce.com/v2', model: '' },
  minimax: { zh: 'MiniMax', en: 'MiniMax', base: 'https://api.minimax.chat/v1', model: '' },
  stepfun: { zh: '阶跃星辰', en: 'StepFun', base: 'https://api.stepfun.com/v1', model: '' },
  openai: { zh: 'OpenAI', en: 'OpenAI', base: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  aimixhub: { zh: 'AiMixHub（聚合）', en: 'AiMixHub (aggregator)', base: 'https://aihubmix.com/v1', model: '' },
  gemini: { zh: 'Google Gemini', en: 'Google Gemini', base: 'https://generativelanguage.googleapis.com/v1beta/openai/', model: '' },
  openrouter: { zh: 'OpenRouter（聚合）', en: 'OpenRouter (aggregator)', base: 'https://openrouter.ai/api/v1', model: '' },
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
  // ---- 界面 ----
  language: 'auto',
  iconStyle: 'emoji',
  soundEffects: true,

  // ---- AI ----
  apiBase: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  apiKey: '',
  model: 'qwen-vl-max-latest',
  imageDetail: 'auto',
  useJsonMode: true,
  extraPrompt: '',
  previewBeforeSave: true,
  mealAdvice: true,
  dailySummaryEnabled: true,

  // ---- 个人档案与目标 ----
  userProfile: {
    goal: 'maintain',
    gender: 'other',
    heightCm: 170,
    weightKg: 65,
    age: 26,
    activity: 'light',
    dietNote: '',
  },
  targetMode: 'custom',
  aiTargetReason: '',

  // ---- 写入位置与外观 ----
  fileTemplate: NEW_TEMPLATE,
  layoutPrompted: false,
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

  // ---- 生活模块中心（Life Hub）----
  modules: {
    pomodoro: true,
    fitness: true,
  },
  pomodoroWorkMin: 25,
  pomodoroShortMin: 5,
  pomodoroLongMin: 15,
  pomodoroLongEvery: 4,
  pomodoroDailyTargetMin: 120,
  pomodoroAutoBreak: false,
  pomodoroSound: true,
  fitnessWeightUnit: 'kg',
  fitnessWeeklyGoalDays: 4,

  // ---- 个人食物字典 ----
  foodDictPath: '',

  // ---- 常用食物（模板）----
  templates: [],

  // ---- 条码查询缓存（Open Food Facts）----
  barcodeCache: {},

  // ---- 内置成分表校准 ----
  useFoodTable: true,

  // ---- 月索引 ----
  monthIndex: true,

  // ---- Pro 预留（当前版本不启用）----
  proLicense: '',

  // ---- 云端收件箱（微信/QQ 中转）----
  relayUrl: '',
  relayToken: '',
  pollMinutes: 5,
  panelOpenedOnce: false,
  panelRestored: false,
  seenIds: [],
};

/** Pro 预留：后续接入云端增值服务时在这里校验授权，当前版本始终返回 false */
function isProEnabled() {
  return false;
}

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

const BARCODE_PROMPT = `You read retail product barcodes from photos.
Find the EAN-13 / EAN-8 / UPC number (the digits printed under the bars).
Output JSON only: {"barcode":"<digits only, or empty string if unreadable>"}`;

/* ==================================================================
 * 小工具
 * ================================================================== */

/** 把字号缩放与配色风格同步到容器 */
function applyScale(el, settings) {
  try {
    if (!el) return;
    const raw = Number(settings && settings.fontScale);
    const k = Number.isFinite(raw) && raw > 0 ? raw : 1;
    if (el.style) el.style.setProperty('--mj-scale', String(k));
    el.classList.toggle('mj-theme-obsidian', !!(settings && settings.styleTheme === 'obsidian'));
    el.classList.toggle('mj-lang-en', LANG === 'en');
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

function errMsg(e) {
  return e && e.message ? e.message : String(e);
}

function round(v) {
  return Math.round(num(v));
}

function round1(v) {
  return Math.round(num(v) * 10) / 10;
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

/** 模板里第一个占位符之前的那段目录，就是插件管理的根目录 */
function templateRoot(tpl) {
  const t = String(tpl || '').trim() || DEFAULT_SETTINGS.fileTemplate;
  const idx = t.indexOf('{{');
  const head = idx >= 0 ? t.slice(0, idx) : t;
  const slash = head.lastIndexOf('/');
  return slash >= 0 ? head.slice(0, slash).replace(/^\/+|\/+$/g, '') : '';
}

function detectFolderLayout(tpl) {
  const t = String(tpl || '').trim();
  const root = templateRoot(t);
  if (!root) return 'custom';
  if (t === `${root}/{{date:YYYY}}/{{date:MM}}/{{date:YYYY-MM-DD}}.md`) return 'ymd';
  if (t === `${root}/{{date:YYYY}}/{{date:YYYY-MM-DD}}.md`) return 'yd';
  if (t === `${root}/{{date:YYYY-MM-DD}}.md`) return 'flat';
  return 'custom';
}

function buildFolderTemplate(root, layout) {
  const r = String(root || 'MealLog').trim().replace(/^\/+|\/+$/g, '') || 'MealLog';
  if (layout === 'ymd') return `${r}/{{date:YYYY}}/{{date:MM}}/{{date:YYYY-MM-DD}}.md`;
  if (layout === 'yd') return `${r}/{{date:YYYY}}/{{date:YYYY-MM-DD}}.md`;
  return `${r}/{{date:YYYY-MM-DD}}.md`;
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

function nowMealType() {
  const m = moment();
  return guessMealTypeByHour(m.hour() + m.minute() / 60);
}

/** 分段控制器挂载滑动胶囊底块。文字颜色与底块用同一条缓动曲线，保证同步连贯 */
function attachSegThumb(container, count, activeIndex) {
  try {
    container.classList.add('has-thumb');
    const thumb = document.createElement('div');
    thumb.className = 'mj-seg-thumb';
    thumb.style.width = `calc((100% - 6px) / ${Math.max(1, count)})`;
    thumb.style.transform = `translateX(${Math.max(0, activeIndex) * 100}%)`;
    container.insertBefore(thumb, container.firstChild);

    /*
     * 用像素位移，不用百分比。
     * absolute 元素上的百分比 transform 在部分 WebKit 里不触发过渡，
     * 表现就是「白块瞬移过去」——文字颜色渐变，白块却跳。
     * 这里在拿到实际宽度后换成 px，过渡就稳定了。
     */
    let step = 0;
    let lastW = -1;
    const measure = () => {
      const w = thumb.getBoundingClientRect().width;
      if (w > 0) step = w;
    };
    const apply = (i) => {
      const cw = container.clientWidth;
      if (cw !== lastW) {
        lastW = cw;
        measure();
      }
      const idx = Math.max(0, i);
      thumb.style.transform = step > 0 ? `translateX(${idx * step}px)` : `translateX(${idx * 100}%)`;
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(measure);

    return apply;
  } catch (e) {
    return () => {};
  }
}

/* ------------------------------------------------------------------
 * 消息判定（本地规则 + AI 复核）
 * ------------------------------------------------------------------ */

const FOOD_WORDS =
  /米饭|面条|面|粉|馒头|包子|饺子|馄饨|粥|面包|吐司|鸡蛋|蛋|牛奶|豆浆|酸奶|芝士|咖啡|奶茶|茶|可乐|果汁|啤酒|酒|鸡|鸭|鱼|虾|蟹|牛|猪|羊|肉|排骨|豆腐|豆干|菜|汤|沙拉|汉堡|披萨|薯条|炸鸡|寿司|饭团|水果|苹果|香蕉|橙|西瓜|葡萄|草莓|坚果|饼|糕|巧克力|零食|外卖|食堂|早餐|午餐|晚餐|夜宵|rice|noodle|bread|egg|milk|coffee|chicken|beef|fish|salad|burger|pizza|oat|yogurt|banana|apple|toast|sandwich|pasta|steak|shake/i;

const QTY_WORDS =
  /(\d+(\.\d+)?\s*(g|克|kg|ml|毫升|l|升|两|斤|个|只|碗|份|杯|盒|瓶|片|块|根|串|勺|包|袋|颗|粒|oz|cup|cups|slice|slices|pcs|bowl))|半[碗杯个份瓶盒块]|一[碗杯个份瓶盒串根块片]/i;

const FOODISH_WORDS =
  /串|烤|炒|炖|卤|煎|蒸|煮|炸|拌|涮|火锅|麻辣烫|烧烤|盖饭|炒饭|米线|米粉|拌面|拉面|套餐|快餐|便当|盒饭|小吃|甜品|奶茶|咖啡|果汁|炖汤|卤味|grilled|fried|roast|boiled|baked/i;

function classifyMessage(caption, hasImage) {
  const t = String(caption || '').trim();
  if (!t && !hasImage) return { log: false, reason: tr('空消息', 'empty message'), forced: false };
  if (/别记|不用记|不要记|别写|不算|取消记录|删掉|ignore|skip|don't log/i.test(t)) {
    return { log: false, reason: tr('你说了不记', 'you asked not to log it'), forced: false };
  }
  if (/^\/(help|start|status|menu)\b/i.test(t) || /^(help|在吗|你好|hi|hello)$/i.test(t)) {
    return { log: false, reason: tr('指令或寒暄', 'a command or greeting'), forced: false };
  }
  if (/(没吃|不吃|没拍|忘了吃|减肥中|好饿|饿了|想吃)/.test(t) && !FOOD_WORDS.test(t)) {
    return { log: false, reason: tr('没有在描述吃了什么', 'not describing food that was eaten'), forced: false };
  }
  if (/记录|记一下|记一餐|记一顿|打卡|#记|#meal|log this/i.test(t)) {
    return { log: true, reason: tr('你要求记录', 'you asked to log it'), forced: true };
  }
  if (hasImage) return { log: true, reason: tr('带图片', 'has photo'), forced: false };

  const mealKw = guessMealType(t);
  const food = FOOD_WORDS.test(t);
  const qty = QTY_WORDS.test(t);

  if (mealKw && (food || qty || t.length <= 10)) {
    return { log: true, reason: tr(`含餐次关键词「${mealKw}」`, 'contains a meal keyword'), forced: false };
  }
  if (food && qty) return { log: true, reason: tr('食物＋份量', 'food + amount'), forced: false };
  if ((food || FOODISH_WORDS.test(t)) && t.length <= 40 && !/[?？]/.test(t)) {
    return { log: true, reason: tr('像食物描述', 'looks like food'), forced: false };
  }
  return { log: true, reason: tr('交给 AI 判断', 'left to the AI'), forced: false };
}

/** 指定基准日所在周的 7 天 */
function weekDays(weekStart, refDateStr) {
  const base = refDateStr ? mdate(refDateStr) : moment();
  const ws = weekStart === 'monday' ? 1 : 0;
  const offset = (base.day() - ws + 7) % 7;
  const out = [];
  for (let i = 0; i < 7; i++) {
    const d = base.clone().subtract(offset - i, 'days');
    out.push({ date: d.format('YYYY-MM-DD'), dow: d.day() });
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

let ICON_STYLE = 'emoji';
const FOOD_EMOJI_ICONS = {
  flame: '🔥',
  wheat: '🌾',
  drumstick: '🍗',
  droplet: '🥑',
  sunrise: '🌅',
  sun: '☀️',
  moon: '🌙',
  cookie: '🍪',
  lightbulb: '💡',
  droplets: '💧',
  leaf: '🥬',
  candy: '🍬',
  salt: '🧂',
  pill: '💊',
  'check-circle': '✅',
};

let SOUND_ON = true;
let _mjAudioCtx = null;

/** Bencho 风格极简 Web Audio 触感微音效（零外部音频文件） */
function playUiSound(kind) {
  if (!SOUND_ON) return;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!_mjAudioCtx) _mjAudioCtx = new AC();
    const ctx = _mjAudioCtx;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    const now = ctx.currentTime;
    const tone = (freq0, freq1, dur, gainPeak, delay, type) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = type || 'sine';
      const t0 = now + (delay || 0);
      osc.frequency.setValueAtTime(freq0, t0);
      if (freq1 && freq1 !== freq0) osc.frequency.exponentialRampToValueAtTime(freq1, t0 + dur);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(gainPeak, t0 + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + dur + 0.015);
    };
    if (kind === 'check') {
      tone(520, 660, 0.055, 0.045, 0, 'sine');
      tone(740, 880, 0.07, 0.04, 0.042, 'triangle');
    } else if (kind === 'uncheck') {
      tone(440, 290, 0.055, 0.035, 0, 'sine');
    } else if (kind === 'bloom') {
      tone(523.25, 523.25, 0.11, 0.032, 0, 'sine');
      tone(659.25, 659.25, 0.12, 0.03, 0.035, 'sine');
      tone(783.99, 783.99, 0.14, 0.028, 0.07, 'triangle');
    } else {
      tone(560, 360, 0.032, 0.032, 0, 'triangle');
    }
  } catch (e) {
    /* AudioContext 不可用时静默降级 */
  }
}

const ICON_FALLBACK = {
  flame: '🔥', wheat: '🌾', drumstick: '🍗', droplet: '🥑',
  sunrise: '🌅', sun: '☀️', moon: '🌙', cookie: '🍪', lightbulb: '💡',
  droplets: '💧', check: '✓', leaf: '🥬', candy: '🍬', salt: '🧂', pill: '💊', 'check-circle': '✅',
  'corner-right-up': '↱', utensils: '🍴', 'layout-dashboard': '📊',
  bookmark: '☆', pencil: '✎', camera: '📷', image: '🖼️', 'scan-barcode': '▥',
  'trash-2': '🗑', plus: '+', 'calendar-days': '📅', 'chevron-down': '▾',
  sparkles: '✨',
};
function ensureIcon(el, name) {
  const svg = el.querySelector && el.querySelector('svg');
  if (svg && svg.childElementCount) return;
  el.empty();
  el.createSpan({ cls: 'mj-emoji-ico', text: ICON_FALLBACK[name] || '•' });
}

function iconTo(el, name) {
  if (ICON_STYLE === 'emoji' && FOOD_EMOJI_ICONS[name]) {
    el.empty();
    el.createSpan({ cls: 'mj-emoji-ico', text: FOOD_EMOJI_ICONS[name] });
    return;
  }
  setIcon(el, name);
  ensureIcon(el, name);
}

/**
 * 环形进度 SVG（stroke-dashoffset 驱动）。
 * animate：false 直接到位；true 从 0 长出来；数字 = 从这个百分比平滑过渡到目标值。
 * 用两帧 rAF + 读一次计算样式，保证起始值先被渲染出来，过渡才一定会触发。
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

  const offsetOf = (x) => (c * (1 - Math.max(0, Math.min(100, x)) / 100)).toFixed(2);
  const target = offsetOf(p);
  const from = animate === true ? 0 : typeof animate === 'number' ? animate : null;

  if (from == null || Math.abs(from - p) < 0.5 || typeof requestAnimationFrame !== 'function') {
    prog.style.strokeDashoffset = target;
  } else {
    prog.style.strokeDashoffset = offsetOf(from);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        try {
          void window.getComputedStyle(prog).strokeDashoffset;
        } catch (e) {
          /* ignore */
        }
        prog.style.strokeDashoffset = target;
      })
    );
  }

  svg.appendChild(track);
  svg.appendChild(prog);
  svg._track = track;
  svg._prog = prog;
  svg._circ = c;
  return svg;
}

/** 从 portion 字符串里提取克数 */
function extractGrams(portionStr) {
  const m = String(portionStr || '').match(/(\d+(?:\.\d+)?)\s*(?:g|克|ml|毫升)(?![a-z])/i);
  return m ? Math.max(0, Math.round(Number(m[1]))) : 0;
}

/** 更新 portion 字符串里的克数 */
function replaceGrams(portionStr, nextG) {
  const s = String(portionStr || '').trim();
  const g = Math.max(0, Math.round(num(nextG)));
  if (/(\d+(?:\.\d+)?)\s*(g|克|ml|毫升)(?![a-z])/i.test(s)) {
    return s.replace(/(\d+(?:\.\d+)?)\s*(g|克|ml|毫升)(?![a-z])/i, `${g}$2`);
  }
  return s ? `${s} · ${g}g` : `${g}g`;
}

/** portion 里去掉克数那一段，只留「1碗」「2片」这类数量描述 */
function portionWithoutGrams(portionStr) {
  return String(portionStr || '')
    .replace(/\s*·?\s*\d+(?:\.\d+)?\s*(?:g|克|ml|毫升)(?![a-z])/i, '')
    .replace(/^\s*·\s*|\s*·\s*$/g, '')
    .trim();
}

/** 按系数缩放一项食物的全部营养素 */
function scaleNutrients(item, factor) {
  const f = num(factor);
  for (const k of NUTRI_KEYS) {
    if (item[k] != null) item[k] = Math.max(0, num(item[k]) * f);
  }
  return item;
}

function cleanItem(it) {
  const out = { name: oneLine(it.name || tr('食物', 'Food')), portion: oneLine(it.portion || '') };
  for (const k of NUTRI_KEYS) {
    if (it[k] != null && it[k] !== '') out[k] = round1(it[k]);
  }
  if (it.barcode) out.barcode = String(it.barcode);
  return out;
}

/**
 * 编辑弹窗改了顶层总数值时，按比例同步缩放 items 单品数值，
 * 避免卡片头部总热量和下方单品热量之和对不上，也保证存模板拿到准确值。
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
      reject(new Error(tr('图片解码失败', 'Could not decode the image')));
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

/** 用背景图而不是 <img>：避免和「图片放大」类插件抢点击，导致要关两层 */
function setBgImage(el, src) {
  if (!el || !src) return;
  el.style.backgroundImage = `url("${String(src).replace(/"/g, '\\"')}")`;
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
    console.error('[meal-journal] save image failed', e);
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
  const title = tr(`# ${dateStr} 饮食记录`, `# ${dateStr} Meal log`);
  const hint = tr(
    '<!-- 下面的 meal-log 代码块由插件渲染成卡片，改数字请改块里的 JSON -->',
    '<!-- The meal-log block below is rendered as cards by Meal Journal. Edit the JSON to change numbers. -->'
  );
  return `${fm}${title}

${hint}

`;
}

/* ==================================================================
 * 汇总与 AI 识别
 * ================================================================== */

function sumTotals(entries) {
  const t = {};
  for (const k of NUTRI_KEYS) t[k] = 0;
  for (const e of entries || []) {
    for (const k of NUTRI_KEYS) t[k] += num(e[k]);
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
  throw new Error(tr('AI 返回的不是合法 JSON', 'The AI did not return valid JSON'));
}

/* ------------------------------------------------------------------
 * 内置精简食物成分表（每 100g 可食部）
 * ------------------------------------------------------------------
 * 列：名称 / kcal / 碳水 g / 蛋白 g / 脂肪 g / 别名（逗号分隔，中英都可）
 *
 * 只收「单一食材」。复合菜（红烧肉、宫保鸡丁）刻意不收 —— 同一道菜
 * 不同馆子的油盐能差一倍，按表算反而比 AI 看图估得更离谱。
 *
 * 数值参考《中国食物成分表》常见值，用于「AI 明显估歪时」的兜底校正，
 * 不追求实验室精度。
 */
const FOOD_TABLE = [
  // 主食
  ['米饭', 116, 25.9, 2.6, 0.3, '白米饭,大米饭,蒸米饭,rice,white rice,steamed rice'],
  ['糙米饭', 112, 23, 2.6, 0.9, 'brown rice'],
  ['白粥', 46, 9.9, 1.1, 0.2, '大米粥,稀饭,congee,rice porridge'],
  ['馒头', 223, 47, 7, 1.1, 'steamed bun,mantou'],
  ['面条', 110, 24, 3.9, 0.4, 'noodles,boiled noodles'],
  ['挂面', 346, 75, 11, 0.7, 'dry noodles'],
  ['白面包', 312, 58, 8, 3.5, '吐司,toast,white bread'],
  ['全麦面包', 246, 45, 9, 3.3, 'whole wheat bread'],
  ['燕麦片', 367, 61, 15, 6.7, 'oatmeal,oats'],
  ['玉米', 112, 22.8, 4, 1.2, '甜玉米,corn,sweet corn'],
  ['红薯', 86, 20, 1.6, 0.2, '地瓜,sweet potato'],
  ['土豆', 77, 17.2, 2, 0.2, '马铃薯,potato'],
  ['米粉', 109, 24, 1.8, 0.2, '米线,河粉,rice noodles'],

  // 蛋奶
  ['鸡蛋', 144, 2.8, 13.3, 8.8, '水煮蛋,煎蛋,egg,boiled egg'],
  ['牛奶', 54, 3.4, 3, 3.2, 'milk,whole milk'],
  ['脱脂牛奶', 34, 5, 3.4, 0.3, 'skim milk,nonfat milk'],
  ['酸奶', 72, 9.3, 2.5, 2.7, 'yogurt'],
  ['豆浆', 31, 1.2, 3, 1.6, 'soy milk,soymilk'],
  ['奶酪', 328, 3.5, 25, 26, '芝士,cheese'],

  // 肉禽
  ['鸡胸肉', 133, 2.5, 19.4, 5, 'chicken breast'],
  ['鸡腿', 181, 0, 16, 13, 'chicken leg,chicken thigh'],
  ['猪瘦肉', 143, 1.5, 20.3, 6.2, '瘦猪肉,pork,lean pork'],
  ['五花肉', 508, 0, 7.7, 53, 'pork belly'],
  ['牛肉', 106, 1.2, 20.2, 2.3, '瘦牛肉,beef,lean beef'],
  ['羊肉', 118, 0.2, 20.5, 3.9, 'lamb,mutton'],

  // 水产
  ['三文鱼', 139, 0, 17.2, 7.8, 'salmon'],
  ['鲈鱼', 105, 0, 18.6, 3.4, 'seabass,sea bass'],
  ['虾', 93, 2.8, 18.6, 0.8, 'shrimp,prawn'],
  ['金枪鱼', 116, 0, 26, 1, 'tuna'],

  // 豆制品
  ['豆腐', 98, 2, 12.2, 4.8, '北豆腐,老豆腐,tofu,firm tofu'],
  ['嫩豆腐', 57, 3.4, 6.2, 2.5, '南豆腐,soft tofu,silken tofu'],
  ['豆干', 140, 6, 16, 6, '香干,dried tofu'],
  ['腐竹', 459, 22, 44, 21, 'yuba,tofu skin'],

  // 蔬菜
  ['西兰花', 36, 4.3, 4.1, 0.6, 'broccoli'],
  ['菠菜', 28, 4.5, 2.6, 0.3, 'spinach'],
  ['生菜', 15, 2, 1.3, 0.3, 'lettuce'],
  ['番茄', 20, 4, 0.9, 0.2, '西红柿,tomato'],
  ['黄瓜', 16, 2.9, 0.8, 0.2, 'cucumber'],
  ['胡萝卜', 39, 8.8, 1, 0.2, 'carrot'],
  ['大白菜', 17, 3.2, 1.5, 0.1, '白菜,napa cabbage,chinese cabbage'],
  ['蘑菇', 24, 4.1, 2.7, 0.1, '香菇,口蘑,mushroom'],

  // 水果
  ['苹果', 53, 13.5, 0.2, 0.2, 'apple'],
  ['香蕉', 93, 22, 1.4, 0.2, 'banana'],
  ['橙子', 48, 11.1, 0.8, 0.2, '橙,orange'],
  ['葡萄', 45, 10.3, 0.5, 0.2, 'grape,grapes'],
  ['西瓜', 31, 7.9, 0.6, 0.1, 'watermelon'],
  ['草莓', 32, 7.1, 1, 0.2, 'strawberry'],
  ['蓝莓', 57, 14.5, 0.7, 0.3, 'blueberry'],

  // 坚果
  ['杏仁', 578, 19.7, 21.2, 50.6, 'almond,almonds'],
  ['核桃', 646, 19.1, 14.9, 58.8, 'walnut,walnuts'],
  ['腰果', 559, 41.6, 17.3, 36.7, 'cashew,cashews'],
  ['花生', 574, 21.7, 24.8, 44.3, 'peanut,peanuts'],

  // 油糖与饮品
  ['橄榄油', 899, 0, 0, 99.9, 'olive oil'],
  ['白砂糖', 400, 99.9, 0, 0, '糖,sugar'],
  ['黄油', 717, 0.9, 0.7, 81, 'butter'],
  ['可乐', 43, 10.6, 0, 0, 'coke,cola'],
  ['啤酒', 32, 2.9, 0.3, 0, 'beer'],
  ['美式咖啡', 1, 0, 0.1, 0, 'americano,black coffee'],
  ['拿铁', 50, 4.8, 2.7, 2.5, 'latte'],
];

/** 打字输入实时匹配：优先命中常用食物，其次命中内置 59 种单一食材库（支持解析克数/个数，0 Token 直装餐盘） */
function parseQuickLocalMatches(text, templates) {
  const raw = String(text || '').trim();
  if (!raw || raw.length < 1) return [];
  const low = raw.toLowerCase();
  const out = [];
  const seen = new Set();

  // 1. 常用食物模糊命中
  for (const t of Array.isArray(templates) ? templates : []) {
    const nm = String((t && t.name) || '').trim();
    if (!nm || seen.has(nm)) continue;
    if (low.indexOf(nm.toLowerCase()) >= 0 || (raw.length >= 2 && nm.toLowerCase().indexOf(low) >= 0)) {
      const sum = sumTotals(t.items || []);
      out.push({
        label: nm,
        cal: round(sum.calories),
        items: (t.items || []).map(cleanItem),
        source: 'template',
      });
      seen.add(nm);
      if (out.length >= 3) break;
    }
  }

  // 2. 内置食材表命中 + 自动解析克数 / 常见单位
  const gMatch = raw.match(/(\d+(?:\.\d+)?)\s*(?:g|克|ml|毫升)/i);
  const cntMatch = raw.match(/(\d+(?:\.\d+)?)\s*(?:个|颗|片|碗|杯|份)/);
  for (const row of FOOD_TABLE) {
    if (out.length >= 3) break;
    const baseName = row[0];
    if (seen.has(baseName)) continue;
    const aliases = [baseName].concat(String(row[5] || '').split(',').map((x) => x.trim()).filter(Boolean));
    let hit = false;
    for (const a of aliases) {
      const al = a.toLowerCase();
      if (al.length >= 2 && (low.indexOf(al) >= 0 || (raw.length >= 2 && al.indexOf(low) >= 0))) {
        hit = true;
        break;
      }
      if (al.length === 1 && low.indexOf(al) >= 0 && raw.length <= 8) {
        hit = true;
        break;
      }
    }
    if (!hit) continue;
    let grams = 100;
    let portion = '100g';
    if (gMatch) {
      grams = Math.max(5, Math.min(2000, Number(gMatch[1]) || 100));
      portion = `${round(grams)}g`;
    } else if (cntMatch) {
      const c = Math.max(0.5, Math.min(20, Number(cntMatch[1]) || 1));
      const unitG = /鸡蛋|水煮蛋|煎蛋/.test(baseName) ? 55 : /米饭|糙米饭|面条|米粉/.test(baseName) ? 150 : /面包|吐司/.test(baseName) ? 40 : /牛奶|豆浆|拿铁|可乐|美式/.test(baseName) ? 250 : /苹果|香蕉|橙子/.test(baseName) ? 150 : 100;
      grams = round(c * unitG);
      portion = `${c}份 · ${grams}g`;
    }
    const factor = grams / 100;
    const item = cleanItem({
      name: baseName,
      portion,
      grams,
      calories: round(row[1] * factor),
      carbs: round(row[2] * factor),
      protein: round(row[3] * factor),
      fat: round(row[4] * factor),
    });
    out.push({
      label: `${baseName} ${portion}`,
      cal: item.calories,
      items: [item],
      source: 'local',
    });
    seen.add(baseName);
  }
  return out;
}

/** 用内置表匹配单一食材；精确名优先，其次最长的别名命中 */
function matchFoodTable(name) {
  const s = String(name || '')
    .replace(/[\s（）()·]/g, '')
    .toLowerCase();
  if (!s) return null;
  let best = null;
  for (const row of FOOD_TABLE) {
    const names = [row[0]].concat(String(row[5] || '').split(','));
    for (const raw of names) {
      const nm = String(raw || '')
        .replace(/[\s（）()·]/g, '')
        .toLowerCase();
      if (!nm) continue;
      if (s === nm) return row;
      if (s.indexOf(nm) >= 0 && (!best || nm.length > best.len)) best = { row, len: nm.length };
    }
  }
  return best ? best.row : null;
}

let FOOD_TABLE_ON = true;

/**
 * 二次算术校准：AI 给了克数、又能在表里对上单一食材时，按表重算一遍。
 *
 * 只在偏差超过 25% 时才改 —— 差一点点很可能是 AI 已经按实际做法
 * （多油、多加糖）调过了，硬掰回标准值反而失真。
 */
function calibrateItems(items) {
  if (!FOOD_TABLE_ON) return items;
  for (const it of items) {
    const row = matchFoodTable(it.name);
    if (!row) continue;
    const g = extractGrams(it.portion);
    if (!g || g <= 0 || g > 3000) continue;
    const k = g / 100;
    const cal = row[1] * k;
    const carb = row[2] * k;
    const pro = row[3] * k;
    const fat = row[4] * k;
    if (it.calories > 0) {
      const diff = Math.abs(cal - it.calories) / it.calories;
      if (diff < 0.25) continue;
    }
    it.calories = round(cal);
    it.carbs = round1(carb);
    it.protein = round1(pro);
    it.fat = round1(fat);
    it.calibrated = true;
  }
  return items;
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
      name: oneLine(it.name || it.food || tr('食物', 'Food')),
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

  // 用内置成分表兜底校正（原地修改；下面的总计是从 items 求和出来的，会跟着变）
  calibrateItems(items);

  const total = j.total || {};
  const sumOr = (key, fallback) => (items.length ? items.reduce((a, i) => a + num(i[key]), 0) : num(fallback));
  const calories = sumOr('calories', total.calories != null ? total.calories : j.calories);
  const carbs = sumOr('carbs', total.carbs_g != null ? total.carbs_g : total.carbs);
  const protein = sumOr('protein', total.protein_g != null ? total.protein_g : total.protein);
  const fat = sumOr('fat', total.fat_g != null ? total.fat_g : total.fat);
  const fiber = sumOr('fiber', total.fiber_g);
  const sugar = sumOr('sugar', total.sugar_g);
  const sodium = sumOr('sodium', total.sodium_mg);
  const satfat = sumOr('satfat', total.satfat_g);
  const transfat = sumOr('transfat', total.transfat_g);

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

const PROFILE_GOALS = {
  cut: { zh: '减脂', en: 'Fat loss' },
  bulk: { zh: '增肌', en: 'Muscle gain' },
  maintain: { zh: '维持体重', en: 'Maintain' },
  health: { zh: '健康饮食', en: 'Healthy eating' },
  none: { zh: '不设目标', en: 'Not set' },
};

const PROFILE_GENDERS = {
  male: { zh: '男', en: 'Male' },
  female: { zh: '女', en: 'Female' },
  other: { zh: '保密', en: 'Prefer not to say' },
};

const PROFILE_ACTIVITIES = {
  sedentary: { zh: '久坐（很少运动）', en: 'Sedentary', factor: 1.2 },
  light: { zh: '轻度活动（每周 1–3 次）', en: 'Light (1–3x/wk)', factor: 1.375 },
  moderate: { zh: '中度运动（每周 3–5 次）', en: 'Moderate (3–5x/wk)', factor: 1.55 },
  high: { zh: '高强度训练（每周 6–7 次）', en: 'Very active (6–7x/wk)', factor: 1.725 },
};

function buildProfileContext(settings) {
  const p = (settings && settings.userProfile) || {};
  const parts = [];
  if (p.goal && p.goal !== 'none' && PROFILE_GOALS[p.goal]) {
    parts.push(`${tr('目标', 'Goal')}: ${tr(PROFILE_GOALS[p.goal].zh, PROFILE_GOALS[p.goal].en)}`);
  }
  if (p.gender && p.gender !== 'other' && PROFILE_GENDERS[p.gender]) {
    parts.push(tr(PROFILE_GENDERS[p.gender].zh, PROFILE_GENDERS[p.gender].en));
  }
  if (num(p.heightCm) > 0) parts.push(`${round(p.heightCm)}cm`);
  if (num(p.weightKg) > 0) parts.push(`${round(p.weightKg)}kg`);
  if (num(p.age) > 0) parts.push(`${round(p.age)}${tr('岁', 'yo')}`);
  if (p.activity && PROFILE_ACTIVITIES[p.activity]) {
    parts.push(tr(PROFILE_ACTIVITIES[p.activity].zh, PROFILE_ACTIVITIES[p.activity].en));
  }
  const note = String(p.dietNote || '').trim();
  if (!parts.length && !note) return '';
  let out = `【用户自身情况】\n${parts.join(' · ')}`;
  if (note) out += `\n饮食偏好/忌口：${note}`;
  return out;
}

/** 根据个人档案用 Mifflin-St Jeor 公式给出科学推荐每日目标 */
function calcRecommendedTargets(profile) {
  const p = Object.assign({}, DEFAULT_SETTINGS.userProfile, profile || {});
  const w = Math.max(30, Math.min(200, num(p.weightKg) || 65));
  const h = Math.max(120, Math.min(230, num(p.heightCm) || 170));
  const age = Math.max(14, Math.min(90, num(p.age) || 26));
  const genderOffset = p.gender === 'male' ? 5 : p.gender === 'female' ? -161 : -78;
  const bmr = 10 * w + 6.25 * h - 5 * age + genderOffset;
  const factor = (PROFILE_ACTIVITIES[p.activity] && PROFILE_ACTIVITIES[p.activity].factor) || 1.375;
  let kcal = bmr * factor;
  let pPerKg = 1.6;
  let fatRatio = 0.27;
  if (p.goal === 'cut') {
    kcal -= 400;
    pPerKg = 1.9;
    fatRatio = 0.25;
  } else if (p.goal === 'bulk') {
    kcal += 300;
    pPerKg = 1.8;
    fatRatio = 0.25;
  } else if (p.goal === 'health') {
    pPerKg = 1.4;
    fatRatio = 0.28;
  }
  kcal = Math.max(1200, Math.round(kcal / 50) * 50);
  const protein = Math.round(w * pPerKg);
  const fat = Math.round((kcal * fatRatio) / 9);
  const carbs = Math.max(60, Math.round((kcal - protein * 4 - fat * 9) / 4));
  const goalName = PROFILE_GOALS[p.goal] ? tr(PROFILE_GOALS[p.goal].zh, PROFILE_GOALS[p.goal].en) : '';
  const reason = tr(
    `基于 ${h}cm / ${w}kg / ${age}岁 · ${goalName} 科学估算`,
    `Estimated from ${h}cm / ${w}kg / ${age}yo · ${goalName}`
  );
  return { calories: kcal, carbs, protein, fat, reason };
}

/** 调用当前 AI 模型，根据个人档案给出定制化每日目标推荐 */
async function suggestTargetsByAI(settings) {
  const ctx = buildProfileContext(settings);
  const sys =
    '你是一位专业注册营养师。根据用户档案，给出合理的每日热量(kcal)与三大营养素(克)目标。只输出 JSON，不要 Markdown 代码块：{"calories":2000,"carbs":220,"protein":130,"fat":65,"reason":"30字以内的中文或英文理由"}。';
  const userMsg = `${ctx || '通用健康成年人'}\n请按${LANG === 'en' ? '英文' : '中文'}输出 reason。`;
  const raw = await postChat(settings, sys, userMsg);
  const parsed = extractJson(raw);
  const fallback = calcRecommendedTargets(settings.userProfile);
  const calories = Math.max(1000, Math.min(6000, round(num(parsed.calories) || fallback.calories)));
  const carbs = Math.max(40, Math.min(900, round(num(parsed.carbs) || fallback.carbs)));
  const protein = Math.max(30, Math.min(400, round(num(parsed.protein) || fallback.protein)));
  const fat = Math.max(20, Math.min(250, round(num(parsed.fat) || fallback.fat)));
  const reason = oneLine(parsed.reason || fallback.reason);
  return { calories, carbs, protein, fat, reason };
}

/** 调用 AI 生成整日饮食总结（24:00 自动或手动触发） */
async function generateDailySummaryText(settings, dateStr, dayData) {
  const entries = Array.isArray(dayData && dayData.entries) ? dayData.entries : [];
  const totals = sumTotals(entries);
  const tg = (dayData && dayData.targets) || settings.targets || DEFAULT_SETTINGS.targets;
  const ctx = buildProfileContext(settings);
  const mealLines = entries
    .slice()
    .sort(byTime)
    .map((e) => {
      const names = (e.items || []).map((i) => i.name).filter(Boolean).join('、');
      return `- ${e.time || ''} ${e.type || ''}: ${names} (${round(e.calories)} kcal, C ${round(e.carbs)}g, P ${round(e.protein)}g, F ${round(e.fat)}g)`;
    })
    .join('\n');
  const supps = Object.keys((dayData && dayData.supps) || {}).filter((k) => dayData.supps[k]);
  const sys =
    LANG === 'en'
      ? 'You are a warm, concise nutritionist. Summarize the user’s full day of eating in 2–3 practical sentences (under 65 words), tailored to their profile and targets. Return JSON only: {"summary":"..."}'
      : '你是一位温和严谨的营养师。请结合用户自身情况与目标，用 2–3 句话（不超过 110 字）总结今天的饮食亮点、不足与明天一个小建议。只输出 JSON，不要 Markdown 代码块：{"summary":"..."}';
  const userMsg = [
    ctx,
    `日期：${dateStr}`,
    `全天合计：热量 ${round(totals.calories)} / ${round(tg.calories)} kcal，碳水 ${round(totals.carbs)} / ${round(tg.carbs)}g，蛋白 ${round(totals.protein)} / ${round(tg.protein)}g，脂肪 ${round(totals.fat)} / ${round(tg.fat)}g`,
    dayData && num(dayData.water) > 0 ? `饮水：${round(dayData.water)} / ${round(settings.waterTarget || 2000)} ml` : '',
    supps.length ? `已打卡补剂：${supps.join('、')}` : '',
    `餐次明细：\n${mealLines}`,
  ]
    .filter(Boolean)
    .join('\n');
  const raw = await postChat(settings, sys, userMsg);
  try {
    const j = extractJson(raw);
    if (j && j.summary) return oneLine(j.summary);
  } catch (e) {
    /* fallback to plain text */
  }
  return oneLine(String(raw || '').replace(/^```[\w-]*\s*|\s*```$/g, ''));
}

function buildSystemPrompt(settings, dictionary) {
  let p = SYSTEM_PROMPT;
  if (settings.advancedNutrients) p += ADVANCED_PROMPT;
  if (LANG === 'en') p += EN_OUTPUT_PROMPT;
  const prof = buildProfileContext(settings);
  if (prof) p += `\n\n${prof}`;
  if (settings.mealAdvice === false) {
    p += '\n\n点评要求：用户已关闭每餐建议，请将 "note" 设为 ""（空字符串）。';
  } else if (prof) {
    p += '\n\n点评要求：请结合上面的【用户自身情况】，在 "note" 中给出一句 30 字以内、针对性强的实用饮食建议。';
  }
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

/** OpenAI 兼容 chat/completions 的通用请求，返回 content 字符串 */
async function postChat(settings, systemPrompt, userContent) {
  const base = String(settings.apiBase || '').replace(/\/+$/, '');
  if (!base) throw new Error(tr('未配置 API 地址', 'API base URL is not set'));
  if (!settings.apiKey) throw new Error(tr('未配置 API Key', 'API key is not set'));
  if (!settings.model) throw new Error(tr('未指定模型', 'Model is not set'));
  const url = base + '/chat/completions';

  const buildBody = (withJsonMode) => {
    const body = {
      model: settings.model,
      temperature: 0.2,
      messages: [
        { role: 'system', content: systemPrompt },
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
      msg += tr(
        '\n\n→ 该模型 ID 在当前平台上不可用或未开通。请点「获取模型」重选带 vl / vision / 4v 的视觉模型。',
        '\n\n→ This model ID is unavailable on the provider. Use "Fetch models" and pick a vision model (vl / vision / 4v).'
      );
    } else if (/\b(401|403)\b|unauthor|invalid.*key|api.?key/i.test(msg)) {
      msg += tr(
        '\n\n→ 检查 API Key 是否填错、是否多了空格，以及该 Key 是否有对应模型的权限。',
        '\n\n→ Check that the API key is correct, has no extra spaces and can access this model.'
      );
    }
    throw new Error(truncate(msg, 400));
  }

  const data = res.json || {};
  const content =
    data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (!content) throw new Error(tr('AI 未返回内容', 'The AI returned nothing'));
  return typeof content === 'string' ? content : JSON.stringify(content);
}

async function callAI(settings, { images, caption, mealType, dictionary }) {
  const imgs = (Array.isArray(images) ? images : []).filter((x) => x && x.base64);

  const textParts = [];
  if (mealType) textParts.push(`餐次：${mealType}`);
  if (caption) textParts.push(tr(`补充说明：${caption}`, `User note: ${caption}`));
  if (imgs.length > 1) {
    textParts.push(
      tr(
        `共 ${imgs.length} 张照片，属于同一餐的不同角度或不同部分，请合并去重后一起估算，不要把同一样食物重复计数。`,
        `${imgs.length} photos of the same meal (different angles or parts). Merge and de-duplicate before estimating.`
      )
    );
  } else if (imgs.length === 1) {
    textParts.push(tr('请分析这张餐食照片，估算营养。', 'Analyse this meal photo and estimate its nutrition.'));
  } else {
    textParts.push(tr('请根据上面的文字描述估算营养。', 'Estimate the nutrition from the description above.'));
  }

  const userContent = [{ type: 'text', text: textParts.join('\n') }];
  for (const img of imgs) {
    const imageUrl = { url: `data:${img.mime || 'image/jpeg'};base64,${img.base64}` };
    if (settings.imageDetail && settings.imageDetail !== 'auto') imageUrl.detail = settings.imageDetail;
    userContent.push({ type: 'image_url', image_url: imageUrl });
  }

  const content = await postChat(settings, buildSystemPrompt(settings, dictionary), userContent);
  return normalizeResult(extractJson(content), mealType);
}

async function fetchModelList(settings) {
  const base = String(settings.apiBase || '').replace(/\/+$/, '');
  if (!base) throw new Error(tr('先填接口地址', 'Fill in the API base URL first'));
  if (!settings.apiKey) throw new Error(tr('先填 API Key', 'Fill in the API key first'));
  const res = await requestUrl({
    url: base + '/models',
    method: 'GET',
    headers: { Authorization: `Bearer ${settings.apiKey}` },
    throw: false,
  });
  if (res.status >= 400) {
    throw new Error(
      tr(
        `HTTP ${res.status}，该服务商可能不支持自动获取，手动填模型名即可`,
        `HTTP ${res.status}. This provider may not list models — type the model name manually.`
      )
    );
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
 * 商品条码：本地识别（BarcodeDetector）→ 视觉模型读数字兜底 → Open Food Facts 查询
 * ================================================================== */

async function decodeBarcodeFromFile(file, settings) {
  try {
    if (typeof window !== 'undefined' && 'BarcodeDetector' in window) {
      const det = new window.BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128'] });
      const img = await loadImageElement(file);
      const found = await det.detect(img);
      const hit = (found || []).find((r) => /^\d{6,14}$/.test(String(r.rawValue || '')));
      if (hit) return { code: String(hit.rawValue), via: 'native' };
    }
  } catch (e) {
    /* 当前平台不支持本地条码识别，走 AI 兜底 */
  }
  if (!settings.apiKey) return { code: '', via: 'none' };
  const c = await compressImage(file, 1280, 0.9);
  const content = await postChat(settings, BARCODE_PROMPT, [
    { type: 'text', text: 'Read the barcode number in this photo.' },
    { type: 'image_url', image_url: { url: `data:${c.mime};base64,${c.base64}` } },
  ]);
  const j = extractJson(content);
  const code = String((j && j.barcode) || '').replace(/\D/g, '');
  return { code: /^\d{6,14}$/.test(code) ? code : '', via: 'ai' };
}

const OFF_FIELDS = 'code,product_name,product_name_zh,product_name_en,brands,nutriments,serving_quantity,serving_size,quantity';

async function lookupBarcode(plugin, code) {
  const clean = String(code || '').replace(/\D/g, '');
  if (!/^\d{6,14}$/.test(clean)) {
    throw new Error(tr('条码格式不正确（应为 8–14 位数字）', 'Invalid barcode (expected 8–14 digits)'));
  }
  const cache = plugin.settings.barcodeCache && typeof plugin.settings.barcodeCache === 'object' ? plugin.settings.barcodeCache : {};
  if (cache[clean]) return cache[clean];

  const ver = (plugin.manifest && plugin.manifest.version) || 'dev';
  let res;
  try {
    res = await requestUrl({
      url: `https://world.openfoodfacts.org/api/v2/product/${clean}.json?fields=${OFF_FIELDS}`,
      method: 'GET',
      headers: { 'User-Agent': `MealJournal-Obsidian/${ver} (https://github.com/rshift123/obsidian_plugin_meal_journal)` },
      throw: false,
    });
  } catch (e) {
    throw new Error(tr('无法连接 Open Food Facts：', 'Cannot reach Open Food Facts: ') + errMsg(e));
  }
  if (res.status === 404) return null;
  if (res.status >= 400) throw new Error(`Open Food Facts HTTP ${res.status}`);
  const data = res.json || {};
  if (!data.product || data.status === 0) return null;

  const p = data.product;
  const n = p.nutriments || {};
  const pick = (...keys) => {
    for (const k of keys) {
      const v = n[k];
      if (v != null && v !== '' && Number.isFinite(Number(v))) return Number(v);
    }
    return null;
  };
  let kcal = pick('energy-kcal_100g');
  if (kcal == null) {
    const kj = pick('energy-kj_100g', 'energy_100g');
    if (kj != null) kcal = kj / KJ_PER_KCAL;
  }
  let sodiumG = pick('sodium_100g');
  if (sodiumG == null) {
    const salt = pick('salt_100g');
    if (salt != null) sodiumG = salt / 2.5;
  }
  const per100 = {
    calories: kcal || 0,
    carbs: pick('carbohydrates_100g') || 0,
    protein: pick('proteins_100g') || 0,
    fat: pick('fat_100g') || 0,
    fiber: pick('fiber_100g') || 0,
    sugar: pick('sugars_100g') || 0,
    sodium: sodiumG != null ? sodiumG * 1000 : 0,
    satfat: pick('saturated-fat_100g') || 0,
    transfat: pick('trans-fat_100g') || 0,
  };
  const hasData = kcal != null || per100.carbs > 0 || per100.protein > 0 || per100.fat > 0;
  const rawName =
    (LANG === 'en' ? p.product_name_en || p.product_name : p.product_name_zh || p.product_name) ||
    p.product_name_en ||
    p.product_name_zh ||
    '';
  const out = {
    code: clean,
    name: oneLine(rawName) || tr('包装食品', 'Packaged food'),
    brand: oneLine(String(p.brands || '').split(',')[0] || ''),
    per100,
    hasData,
    servingG: num(p.serving_quantity) || 0,
    servingText: oneLine(p.serving_size || ''),
    ts: Date.now(),
  };

  const keys = Object.keys(cache);
  if (keys.length >= 80) {
    keys
      .sort((a, b) => num(cache[a].ts) - num(cache[b].ts))
      .slice(0, keys.length - 79)
      .forEach((k) => delete cache[k]);
  }
  cache[clean] = out;
  plugin.settings.barcodeCache = cache;
  await plugin.saveSettings();
  return out;
}

function barcodeItem(prod, grams) {
  const g = Math.max(1, num(grams) || 100);
  const f = g / 100;
  const brandPrefix = prod.brand && prod.name.indexOf(prod.brand) < 0 ? `${prod.brand} ` : '';
  const it = { name: `${brandPrefix}${prod.name}`, portion: `${round(g)}g`, barcode: prod.code };
  for (const k of NUTRI_KEYS) it[k] = round1(num(prod.per100[k]) * f);
  return it;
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
    notify(tr('请先在「设置 → Meal Journal」中填写 API Key', 'Add your API key in Settings → Meal Journal first'));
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
    return {
      skipped: true,
      reason: tr('AI 判断这不是一餐', 'the AI decided this is not a meal') + (result.note ? `: ${result.note}` : ''),
    };
  }

  const imagePaths = await saveCompressedImages(app, settings, dateStr, timeStr, imgs);

  const entry = {
    id: `${now.valueOf()}-${Math.random().toString(36).slice(2, 7)}`,
    ts: now.toISOString(),
    date: dateStr,
    time: timeStr,
    type: result.type,
    items: result.items,
    note: result.note,
    confidence: result.confidence,
    label: result.isLabel,
    caption: oneLine(payload.caption || ''),
    images: imagePaths,
    image: imagePaths[0] || null,
    source: payload.source || 'local',
  };
  for (const k of NUTRI_KEYS) entry[k] = round(result[k]);

  const day = await readDayPayload(app, plugin, dateStr);
  day.entries = [...day.entries, entry];
  const path = await writeDay(app, settings, dateStr, day);
  return { entry, path, totals: sumTotals(day.entries), entries: day.entries };
}

/** 将餐盘（模板 / 条码 / AI 预览微调结果）直接写入指定日期 */
async function commitPlateEntry(plugin, opts) {
  const now = moment();
  const dateStr = opts.dateStr || now.format('YYYY-MM-DD');
  const timeStr = now.format('HH:mm');
  const items = (opts.items || []).map(cleanItem);
  const t = sumTotals(items);
  const imagePaths = await saveCompressedImages(plugin.app, plugin.settings, dateStr, timeStr, opts.images || []);

  const entry = {
    id: `${now.valueOf()}-${Math.random().toString(36).slice(2, 7)}`,
    ts: now.toISOString(),
    date: dateStr,
    time: timeStr,
    type: opts.type || nowMealType(),
    items,
    note: oneLine(opts.note || ''),
    confidence: opts.confidence || 'high',
    label: !!opts.isLabel,
    caption: oneLine(opts.caption || ''),
    images: imagePaths,
    image: imagePaths[0] || null,
    source: opts.source || 'plate',
  };
  for (const k of NUTRI_KEYS) entry[k] = round(t[k]);

  const day = await readDayPayload(plugin.app, plugin, dateStr);
  day.entries = [...day.entries, entry];
  const path = await writeDay(plugin.app, plugin.settings, dateStr, day);
  playUiSound('bloom');
  return { entry, path, totals: sumTotals(day.entries) };
}

function normalizeFocus(raw) {
  const sessions = raw && Array.isArray(raw.sessions) ? raw.sessions : [];
  return {
    sessions: sessions
      .filter((s) => s && typeof s === 'object' && num(s.minutes) > 0)
      .map((s) => ({
        id: String(s.id || ''),
        start: String(s.start || ''),
        end: String(s.end || ''),
        minutes: Math.max(1, round(num(s.minutes))),
        label: String(s.label || '').slice(0, 60),
        mode: s.mode === 'short' || s.mode === 'long' ? s.mode : 'work',
      })),
  };
}

function sumFocusMinutes(raw) {
  const norm = normalizeFocus(raw);
  const work = norm.sessions.filter((s) => !s.mode || s.mode === 'work');
  return {
    minutes: work.reduce((acc, s) => acc + num(s.minutes), 0),
    count: work.length,
  };
}

function normalizeFitness(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const wKg = src.weightKg != null && src.weightKg !== '' && num(src.weightKg) > 0 ? round1(num(src.weightKg)) : null;
  const list = Array.isArray(src.workouts) ? src.workouts : [];
  const workouts = list
    .filter((w) => w && typeof w === 'object' && String(w.name || '').trim())
    .map((w) => ({
      id: String(w.id || `fit_${Date.now()}`),
      time: String(w.time || ''),
      kind: w.kind === 'cardio' ? 'cardio' : 'strength',
      name: String(w.name || '').trim().slice(0, 40),
      sets: Math.max(0, round(num(w.sets))),
      reps: Math.max(0, round(num(w.reps))),
      weight: Math.max(0, round1(num(w.weight))),
      durationMin: Math.max(0, round(num(w.durationMin))),
      distanceKm: Math.max(0, round1(num(w.distanceKm))),
      calories: Math.max(0, round(num(w.calories))),
    }));
  return { weightKg: wKg, workouts };
}

function calcFitnessStats(raw) {
  const fit = normalizeFitness(raw);
  let volume = 0;
  let strengthCount = 0;
  let cardioMin = 0;
  let cardioCount = 0;
  for (const w of fit.workouts) {
    if (w.kind === 'cardio') {
      cardioCount += 1;
      cardioMin += num(w.durationMin);
    } else {
      strengthCount += 1;
      const s = Math.max(1, num(w.sets) || 1);
      const r = Math.max(1, num(w.reps) || 1);
      volume += s * r * num(w.weight);
    }
  }
  return {
    weightKg: fit.weightKg,
    totalCount: fit.workouts.length,
    strengthCount,
    cardioCount,
    volume: round(volume),
    cardioMin: round(cardioMin),
  };
}

function hasFitnessData(raw) {
  const fit = normalizeFitness(raw);
  return fit.weightKg != null || fit.workouts.length > 0;
}

/**
 * 计算每个习惯截至 refDateStr 的当前连续打卡天数（Streak）与历史最长连胜。
 * 当 refDateStr 当天尚未打卡时，从前一天起算并标记 pendingToday=true，提示用户今日打卡即可延续连胜。
 */
function calcHabitStreaks(dayMap, names, refDateStr) {
  const ref = refDateStr || moment().format('YYYY-MM-DD');
  const map = dayMap && typeof dayMap === 'object' ? dayMap : {};
  const list = Array.isArray(names) ? names : [];
  const res = {};

  const isDoneOn = (ds, name) => {
    const row = map[ds];
    if (!row || typeof row !== 'object') return false;
    const supps = row.supps && typeof row.supps === 'object' ? row.supps : row;
    return !!supps[name];
  };

  const allDates = Object.keys(map)
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();

  for (const name of list) {
    const doneToday = isDoneOn(ref, name);
    let prevStreak = 0;
    for (let i = 1; i <= 366; i++) {
      const ds = mdate(ref).subtract(i, 'days').format('YYYY-MM-DD');
      if (isDoneOn(ds, name)) prevStreak += 1;
      else break;
    }
    const current = doneToday ? prevStreak + 1 : prevStreak;
    const pendingToday = !doneToday && prevStreak > 0;

    let best = current;
    let run = 0;
    let lastDs = '';
    for (const ds of allDates) {
      if (!isDoneOn(ds, name)) continue;
      if (lastDs && mdate(ds).diff(mdate(lastDs), 'days') === 1) {
        run += 1;
      } else {
        run = 1;
      }
      if (run > best) best = run;
      lastDs = ds;
    }
    res[name] = { current, best, prevStreak, pendingToday };
  }
  return res;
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
    focus: { sessions: [] },
    fitness: { weightKg: null, workouts: [] },
    summary: '',
    summaryAt: '',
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
        focus: normalizeFocus(obj.focus),
        fitness: normalizeFitness(obj.fitness),
        summary: String(obj.summary || ''),
        summaryAt: String(obj.summaryAt || ''),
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
  const path = normalizePath(applyTemplate(tpl, mdate(dateStr)));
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
  const focusNorm = normalizeFocus(day.focus);
  const fitnessNorm = normalizeFitness(day.fitness);
  const blockData = {
    v: 2,
    date: dateStr,
    targets: settings.targets,
    entries,
    water: round(num(day.water)),
    caffeine: round(num(day.caffeine)),
    supps: day.supps && typeof day.supps === 'object' ? day.supps : {},
    summary: String(day.summary || ''),
    summaryAt: String(day.summaryAt || ''),
  };
  if (focusNorm.sessions.length) blockData.focus = focusNorm;
  if (hasFitnessData(fitnessNorm)) blockData.fitness = fitnessNorm;
  next = setNoteBlock(next, blockData);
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
    // 创建时间设为「那一天」：补记的旧日期不会因为今天才创建而排到最前面
    const nowMs = Date.now();
    const dayEnd = mdate(dateStr).valueOf() + 86399000;
    await app.vault.create(path, next, { ctime: Math.min(nowMs, dayEnd), mtime: nowMs });
  }
  await updateMonthIndex(app, settings, dateStr);
  return path;
}

/**
 * 月索引。
 *
 * Obsidian 的文件树只能按名称排（升序时 12-03 会排在 12-06 上面），
 * 插件改不了它的排序。所以在每个月文件夹里放一篇 `00-Index.md`：
 * 名称以 00 开头，永远排在日期文件之前；点进去就是按日期倒序的列表，
 * 今天那条置顶并标注。等于用「进文件夹先看索引」换掉了「翻文件找今天」。
 */
async function updateMonthIndex(app, settings, dateStr) {
  if (settings && settings.monthIndex === false) return;
  try {
    const tpl = String((settings && settings.fileTemplate) || '').trim() || DEFAULT_SETTINGS.fileTemplate;
    const dayPath = normalizePath(applyTemplate(tpl, mdate(dateStr)));
    const parts = dayPath.split('/');
    if (parts.length < 2) return; // 扁平目录（老的 MealLog/2026-12-06.md）不建索引
    const folder = parts.slice(0, -1).join('/');
    const days = app.vault
      .getFiles()
      .filter((f) => f.parent && f.parent.path === folder && /^\d{4}-\d{2}-\d{2}\.md$/.test(f.name))
      .map((f) => f.name.replace(/\.md$/, ''))
      .sort((a, b) => b.localeCompare(a));
    if (!days.length) return;

    const today = moment().format('YYYY-MM-DD');
    const head = days[0];
    const y = head.slice(0, 4);
    const m = String(Number(head.slice(5, 7)));
    const layout = detectFolderLayout(tpl);
    let title;
    if (layout === 'ymd') {
      title = LANG === 'en' ? `${y} / ${head.slice(5, 7)}` : `${y} 年 ${m} 月`;
    } else if (layout === 'yd') {
      title = LANG === 'en' ? y : `${y} 年`;
    } else if (layout === 'flat') {
      title = tr('饮食记录索引', 'Meal Log Index');
    } else {
      title = parts[parts.length - 2] || tr('饮食记录索引', 'Meal Log Index');
    }

    const lines = [`# ${title}`, ''];
    lines.push(tr('> 每天一篇，最新的在最上面。', '> One note per day, newest first.'));
    lines.push('');
    for (const ds of days) {
      lines.push(`- [[${ds}]]${ds === today ? tr(' · 今天', ' · today') : ''}`);
    }
    const body = lines.join('\n') + '\n';

    const indexPath = normalizePath(`${folder}/00-Index.md`);
    const f = app.vault.getAbstractFileByPath(indexPath);
    if (f && f instanceof TFile) {
      const old = await app.vault.read(f);
      if (old !== body) await app.vault.modify(f, body);
    } else {
      await app.vault.create(indexPath, body);
    }
  } catch (e) {
    /* 索引是锦上添花，失败不影响记录本身 */
  }
}

/** 常用食物 ⚡ 秒记：按 1x 直接写入目标日期 */
async function logFromTemplate(plugin, tpl, type, dateStr) {
  const r = await commitPlateEntry(plugin, {
    dateStr: dateStr || moment().format('YYYY-MM-DD'),
    type: type || tpl.type || nowMealType(),
    items: tpl.items || [],
    caption: tr(`常用：${tpl.name}`, `Favorite: ${tpl.name}`),
    source: 'template',
  });
  notify(tr(`⚡ 已记录「${tpl.name}」${energyText(r.entry.calories, plugin.settings)}`, `⚡ Logged "${tpl.name}" · ${energyText(r.entry.calories, plugin.settings)}`), 1600);
  plugin.refreshDashboard();
  return r.entry;
}

/* ==================================================================
 * 笔记内渲染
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

/**
 * 图片大图预览（一体式暗色手账相框 + 原生 Obsidian Modal）。
 *
 * 1) 继承原生 Modal：安卓返回键 / Esc / 点背景遮罩由 Obsidian 弹窗栈统一处理，一次退出。
 * 2) 一体式暗色卡片：上方居中高清图，下方紧贴两行信息栏（主标题 + 张数/提示）与切换/关闭按钮。
 * 3) 点图片不误关；多图支持按钮、键盘左右键、移动端左右滑动手势切换。
 */
class ImageLightbox extends Modal {
  constructor(app, urls, startIndex, caption) {
    super(app);
    this.urls = urls;
    this.idx = Math.max(0, Math.min(urls.length - 1, startIndex || 0));
    this.caption = caption || '';
  }

  onOpen() {
    const { containerEl, modalEl, contentEl } = this;
    if (containerEl) containerEl.addClass('mj-lb-container');
    modalEl.addClass('mj-lb-shell');
    contentEl.addClass('mj-modal');
    contentEl.addClass('mj-lb-content');
    contentEl.empty();

    const card = contentEl.createDiv({ cls: 'mj-lb-card' });
    card.addEventListener('click', (e) => e.stopPropagation());

    const stage = card.createDiv({ cls: 'mj-lb-stage' });
    this.imgEl = stage.createEl('img', { cls: 'mj-lb-photo' });
    this.imgEl.alt = this.caption || tr('餐食照片', 'Meal photo');

    // 移动端左右滑动切图
    let swipeX = 0;
    stage.addEventListener(
      'touchstart',
      (e) => {
        if (e.touches && e.touches.length === 1) swipeX = e.touches[0].clientX;
      },
      { passive: true }
    );
    stage.addEventListener(
      'touchend',
      (e) => {
        if (!swipeX || this.urls.length < 2) return;
        const endX = e.changedTouches && e.changedTouches[0] ? e.changedTouches[0].clientX : swipeX;
        const dx = endX - swipeX;
        swipeX = 0;
        if (Math.abs(dx) > 42) this.step(dx < 0 ? 1 : -1);
      },
      { passive: true }
    );

    const bar = card.createDiv({ cls: 'mj-lb-bar' });
    const info = bar.createDiv({ cls: 'mj-lb-info' });
    this.capEl = info.createDiv({ cls: 'mj-lb-caption' });
    this.subEl = info.createDiv({ cls: 'mj-lb-sub' });

    const nav = bar.createDiv({ cls: 'mj-lb-nav' });
    if (this.urls.length > 1) {
      const prev = nav.createEl('button', { cls: 'mj-lb-btn', text: tr('‹ 上一张', '‹ Prev'), attr: { type: 'button' } });
      prev.addEventListener('click', () => this.step(-1));
      const next = nav.createEl('button', { cls: 'mj-lb-btn', text: tr('下一张 ›', 'Next ›'), attr: { type: 'button' } });
      next.addEventListener('click', () => this.step(1));
    }
    const closeBtn = nav.createEl('button', { cls: 'mj-lb-btn mj-lb-close', text: tr('关闭', 'Close'), attr: { type: 'button' } });
    closeBtn.addEventListener('click', () => this.close());

    this.keyHandler = (e) => {
      if (this.urls.length < 2) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        this.step(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        this.step(1);
      }
    };
    document.addEventListener('keydown', this.keyHandler);

    this.sync();
  }

  step(d) {
    if (!this.urls.length) return;
    this.idx = (this.idx + d + this.urls.length) % this.urls.length;
    this.sync();
  }

  sync() {
    const u = this.urls[this.idx];
    if (u) this.imgEl.src = u;
    this.capEl.textContent = this.caption || tr('餐食照片', 'Meal photo');
    this.subEl.textContent =
      this.urls.length > 1
        ? tr(`${this.idx + 1} / ${this.urls.length} 张 · 支持左右切换`, `${this.idx + 1} / ${this.urls.length} · Swipe or arrow keys`)
        : tr('点击空白处或按 Esc 关闭', 'Click outside or press Esc to close');
  }

  onClose() {
    if (this.keyHandler) document.removeEventListener('keydown', this.keyHandler);
    this.contentEl.empty();
  }
}

function openImagePreview(app, pathsOrSingle, startIndex, captionText) {
  const list = (Array.isArray(pathsOrSingle) ? pathsOrSingle : [pathsOrSingle]).filter(Boolean);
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
  new ImageLightbox(app, urls, startIndex, captionText).open();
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
    buildRingSvg(pct, 'var(--mj-good)', { track: 'mj-note-ring-track', prog: 'mj-note-ring-prog' }, true)
  );
  const rt = ringWrap.createDiv({ cls: 'mj-note-ring-text' });
  const flame = rt.createSpan({ cls: 'mj-note-flame' });
  iconTo(flame, 'flame');
  rt.createDiv({ cls: 'mj-note-kcal', text: String(energyVal(t.calories, st)) });
  rt.createDiv({ cls: 'mj-note-sub', text: `/ ${energyVal(tg.calories, st)} ${energyUnit(st)}` });

  const macros = hero.createDiv({ cls: 'mj-note-macros' });
  const defs = [
    { label: tr('碳水化合物', 'Carbs'), val: t.carbs, target: tg.carbs, tone: 'c', icon: 'wheat' },
    { label: tr('蛋白质', 'Protein'), val: t.protein, target: tg.protein, tone: 'p', icon: 'drumstick' },
    { label: tr('脂肪', 'Fat'), val: t.fat, target: tg.fat, tone: 'f', icon: 'droplet' },
  ];
  for (const d of defs) {
    const row = macros.createDiv({ cls: `mj-note-macro mj-tone-${d.tone}` });
    const head = row.createDiv({ cls: 'mj-note-macro-head' });
    if (ICON_STYLE === 'emoji') {
      const mi = head.createSpan({ cls: 'mj-note-macro-ico' });
      iconTo(mi, d.icon);
    } else {
      head.createSpan({ cls: 'mj-note-dot' });
    }
    head.createSpan({ cls: 'mj-note-macro-label', text: d.label });

    const val = head.createSpan({ cls: 'mj-note-macro-val' });
    val.createSpan({ cls: 'mj-note-macro-num', text: String(round(d.val)) });
    val.createSpan({ cls: 'mj-note-macro-target', text: ` / ${round(d.target)}g` });

    const bar = row.createDiv({ cls: 'mj-note-bar' });
    const fill = bar.createDiv({ cls: 'mj-note-bar-fill' });
    const p = d.target > 0 ? Math.min(100, (d.val / d.target) * 100) : 0;
    fill.style.width = `${p.toFixed(1)}%`;
  }

  if (st.advancedNutrients && ADV_DEFS.some((d) => num(t[d.k]) > 0)) {
    const adv = el.createDiv({ cls: 'mj-note-adv' });
    for (const d of ADV_DEFS) {
      if (!num(t[d.k])) continue;
      const cell = adv.createDiv({ cls: 'mj-note-adv-cell' });
      cell.createSpan({ cls: 'mj-note-adv-label', text: tr(d.zh, d.en) });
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
      const ic = w.createSpan({ cls: 'mj-note-habit-ico mj-ico-water' });
      iconTo(ic, 'droplets');
      w.createSpan({ text: `${round(water)} ml` });
    }
    for (const name of suppNames) {
      const c = habit.createDiv({ cls: 'mj-note-habit-item is-on' });
      const ic = c.createSpan({ cls: 'mj-note-habit-ico' });
      iconTo(ic, 'check');
      c.createSpan({ text: name });
    }
  }

  if (!entries.length) {
    el.createDiv({ cls: 'mj-note-empty', text: tr('这天还没有记录', 'Nothing logged this day') });
    return;
  }

  const sect = el.createDiv({ cls: 'mj-note-sect' });
  const sectLeft = sect.createDiv({ cls: 'mj-note-sect-left' });
  sectLeft.createSpan({ cls: 'mj-note-sect-title', text: tr('餐次记录', 'Meals') });
  sectLeft.createSpan({
    cls: 'mj-note-badge',
    text: tr(`${entries.length} 餐`, `${entries.length} ${entries.length === 1 ? 'meal' : 'meals'}`),
  });

  const list = el.createDiv({ cls: 'mj-note-meals' });
  for (const e of entries.slice().sort(byTime)) {
    const card = list.createDiv({ cls: 'mj-note-meal' });

    const head = card.createDiv({ cls: 'mj-note-meal-head' });
    const left = head.createDiv({ cls: 'mj-note-meal-time' });
    const iconName =
      e.type === '早餐' ? 'sunrise' : e.type === '晚餐' ? 'moon' : e.type === '加餐' ? 'cookie' : 'sun';
    const ic = left.createSpan({ cls: 'mj-note-meal-icon' });
    iconTo(ic, iconName);
    const mealTitleText = `${e.time || '--:--'} ${mealLabel(e.type)}`.trim();
    left.createSpan({ cls: 'mj-note-meal-title', text: mealTitleText });

    const right = head.createDiv({ cls: 'mj-note-head-right' });
    if (plugin) {
      const tplBtn = right.createEl('button', { cls: 'mj-note-card-act' });
      tplBtn.title = tr('存为常用食物', 'Save as favorite');
      tplBtn.setAttribute('aria-label', tplBtn.title);
      iconTo(tplBtn, 'bookmark');
      tplBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        plugin.saveTemplateFromEntry(e);
      });

      const targetDs = noteDate || e.date;
      if (targetDs) {
        const editBtn = right.createEl('button', { cls: 'mj-note-card-act' });
        editBtn.title = tr('编辑这一餐', 'Edit this meal');
        editBtn.setAttribute('aria-label', editBtn.title);
        iconTo(editBtn, 'pencil');
        editBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          plugin.askEdit(targetDs, e);
        });
      }
    }
    right.createSpan({ cls: 'mj-note-kcal-pill', text: energyText(e.calories, st) });

    const entryImgs = (Array.isArray(e.images) && e.images.length ? e.images : e.image ? [e.image] : []).filter(Boolean);
    if (entryImgs.length && app) {
      const shownImgs = entryImgs.slice(0, 4);
      const media = card.createDiv({ cls: 'mj-note-media' });
      media.setAttribute('data-count', String(shownImgs.length));
      const dishSummary = (e.items || []).map((i) => i.name).filter(Boolean).join(tr('、', ', '));
      const lbCaption = `${mealTitleText} · ${dishSummary || tr('餐食', 'Meal')} · ${energyText(e.calories, st)}`;

      shownImgs.forEach((p, idx) => {
        try {
          const thumb = media.createDiv({ cls: 'mj-note-thumb' });
          const img = thumb.createDiv({ cls: 'mj-note-thumb-img' });
          setBgImage(img, app.vault.adapter.getResourcePath(p));
          thumb.setAttribute('role', 'button');
          thumb.setAttribute('aria-label', tr('查看大图', 'View photo'));
          thumb.addEventListener('click', (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            openImagePreview(app, entryImgs, idx, lbCaption);
          });
        } catch (err) {
          /* ignore */
        }
      });
    }

    const foods = card.createDiv({ cls: 'mj-note-foods' });
    for (const it of e.items || []) {
      const row = foods.createDiv({ cls: 'mj-note-food' });
      const fl = row.createDiv({ cls: 'mj-note-food-left' });
      fl.createSpan({ cls: 'mj-note-food-name', text: it.name || tr('食物', 'Food') });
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

    if (st.showTips && st.mealAdvice !== false && e.note) {
      card.createDiv({ cls: 'mj-note-tip', text: oneLine(e.note) });
    }
    if (st.showCaptions && e.caption) {
      card.createDiv({ cls: 'mj-note-caption', text: `${tr('备注：', 'Note: ')}${oneLine(e.caption)}` });
    }
  }

  const summaryText = String((data && data.summary) || '').trim();
  if (summaryText) {
    const sumBox = el.createDiv({ cls: 'mj-note-summary' });
    const sumHead = sumBox.createDiv({ cls: 'mj-note-summary-head' });
    sumHead.createSpan({ cls: 'mj-note-summary-title', text: tr('✨ AI 每日饮食总结', '✨ AI Daily Summary') });
    if (plugin && noteDate) {
      const regen = sumHead.createEl('button', { cls: 'mj-note-summary-btn', text: tr('重新生成', 'Refresh') });
      regen.addEventListener('click', (ev) => {
        ev.stopPropagation();
        plugin.generateDaySummary(noteDate, true);
      });
    }
    sumBox.createDiv({ cls: 'mj-note-summary-body', text: summaryText });
  }
}

/* ==================================================================
 * 弹窗公共能力
 * ================================================================== */

/** 直接交给 Obsidian 自带的关闭动画，避免自定义淡出叠加造成「闪一下」 */
function closeSmoothly(modal) {
  try {
    if (modal) modal.close();
  } catch (e) {
    /* ignore */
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
  grip.setAttribute('aria-label', tr('下拉关闭', 'Drag down to close'));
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

/** 弹窗统一外壳：sheet（移动端）+ 键盘视口适配 */
function setupSheet(modal, extraCls) {
  const { contentEl, modalEl } = modal;
  modalEl.addClass('mj-modal-shell');
  modalEl.addClass('mj-capture');
  if (extraCls) modalEl.addClass(extraCls);
  contentEl.empty();
  contentEl.addClass('mj-modal');
  applyScale(contentEl, modal.plugin && modal.plugin.settings);
  const syncVH = bindViewport(modalEl, modal);
  attachSheetDrag(modal, modalEl, contentEl, syncVH);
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

/** 常用食物胶囊：点名称 = onLoad，点 ⚡ = onZap */
function renderTplPill(strip, t, settings, onLoad, onZap) {
  const cal = sumTotals(t.items || []).calories;
  const pill = strip.createDiv({ cls: `mj-tpl-pill${t.recent ? ' is-recent' : ''}` });
  const main = pill.createEl('button', { cls: 'mj-tpl-pill-main', attr: { type: 'button' } });
  main.createSpan({ cls: 'mj-tpl-pill-name', text: t.recent ? `↻ ${truncate(t.name, 12)}` : truncate(t.name, 14) });
  main.createSpan({ cls: 'mj-tpl-pill-kcal', text: String(energyVal(cal, settings)) });
  main.title = tr('带入餐盘，可调份量', 'Add to plate and adjust');
  main.addEventListener('click', onLoad);

  const zap = pill.createEl('button', { cls: 'mj-tpl-pill-zap', text: '⚡', attr: { type: 'button' } });
  zap.title = tr('按 1 份直接记录', 'Log one serving now');
  zap.setAttribute('aria-label', zap.title);
  zap.addEventListener('click', onZap);
  return pill;
}

/* ==================================================================
 * 录入弹窗：滑动分段条 + 常用食物 + 拍照/相册/条码 + 餐盘可编辑输入
 * ================================================================== */

class CaptureModal extends Modal {
  constructor(app, plugin, presetType, targetDateStr, preload) {
    super(app);
    this.plugin = plugin;
    this.dateStr = targetDateStr || moment().format('YYYY-MM-DD');
    this.type = presetType || (preload && preload.type) || nowMealType();
    this.preload = preload || null;
    this.files = [];
    this._blobUrls = [];
    this.plate = null;
    this.yesterdayEntries = [];
    this._plateRefs = [];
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

  onOpen() {
    setupSheet(this);
    const { contentEl } = this;
    const st = this.plugin.settings;

    const isToday = this.dateStr === moment().format('YYYY-MM-DD');
    const topRow = contentEl.createDiv({ cls: 'mj-modal-toprow' });
    topRow.createEl('h2', {
      text: isToday ? tr('记录这一餐', 'Log a meal') : tr(`补记 · ${fmtMonthDay(this.dateStr)}`, `Backfill · ${fmtMonthDay(this.dateStr)}`),
    });
    this.copyYdayBtn = topRow.createEl('button', { cls: 'mj-copy-yday', attr: { type: 'button' } });
    this.copyYdayBtn.style.visibility = 'hidden';

    // 1. 餐次滑动分段控件
    const typeRow = contentEl.createDiv({ cls: 'mj-types' });
    typeRow.setAttribute('role', 'group');
    const typeBtns = [];
    MEAL_TYPES.forEach((t, idx) => {
      const btn = typeRow.createEl('button', { text: mealLabel(t), cls: 'mj-chip', attr: { type: 'button' } });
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

    // 2. 常用食物（同步渲染已存的，避免弹窗打开后再「蹦」出一行）
    const tplSec = contentEl.createDiv({ cls: 'mj-tpl-section' });
    const tplHead = tplSec.createDiv({ cls: 'mj-tpl-head' });
    tplHead.createSpan({ cls: 'mj-tpl-title', text: tr('常用食物', 'Favorites') });
    tplHead.createSpan({ cls: 'mj-tpl-hint', text: tr('点名称带入可调份量 · ⚡ 直接记录', 'Tap to adjust · ⚡ to log now') });
    this.tplStrip = tplSec.createDiv({ cls: 'mj-tpl-strip' });
    for (const t of st.templates || []) this.addTplPill(t);
    const newChip = this.tplStrip.createEl('button', {
      cls: 'mj-tpl-new',
      text: tr('+ 新建常用', '+ New favorite'),
      attr: { type: 'button' },
    });
    newChip.addEventListener('click', () => {
      this.plugin.openTemplateEditor(null, (saved) => {
        if (saved) this.addTplPill(saved, newChip);
      });
    });
    this.tplNewChip = newChip;

    // 3. 拍照 / 相册 / 条码
    const MAX_IMAGES = 4;
    const drop = contentEl.createDiv({ cls: 'mj-drop' });
    this.dropEl = drop;
    const dropBtns = drop.createDiv({ cls: 'mj-drop-btns' });

    const mkAction = (icon, text) => {
      const b = dropBtns.createEl('button', { cls: 'mj-drop-action', attr: { type: 'button' } });
      const ico = b.createSpan({ cls: 'mj-drop-action-ico' });
      iconTo(ico, icon);
      const label = b.createSpan({ cls: 'mj-drop-action-label', text });
      return { b, label };
    };
    const camA = mkAction('camera', tr('直接拍照', 'Camera'));
    const albA = mkAction('image', tr('相册 / 粘贴', 'Gallery'));
    const barA = mkAction('scan-barcode', tr('扫条码', 'Barcode'));

    this.dropHintEl = drop.createDiv({ cls: 'mj-drop-hint' });
    const hintIdle = tr(
      '同一餐最多 4 张（含营养成分表）；包装食品可扫条码；也可以只写文字',
      'Up to 4 photos of one meal (labels too). Scan packaged food, or just type below.'
    );
    this.dropHintEl.textContent = hintIdle;
    this._hintIdle = hintIdle;

    const picker = drop.createEl('input', { attr: { type: 'file', accept: 'image/*', multiple: '' } });
    picker.addClass('mj-hidden-input');
    const cam = drop.createEl('input', { attr: { type: 'file', accept: 'image/*', capture: 'environment' } });
    cam.addClass('mj-hidden-input');

    const thumbs = contentEl.createDiv({ cls: 'mj-thumbs' });
    this.thumbsEl = thumbs;

    const renderThumbs = () => {
      thumbs.empty();
      this._clearBlobs();
      if (!this.files.length) {
        thumbs.removeClass('is-ready');
        drop.removeClass('is-picked');
        camA.label.textContent = tr('直接拍照', 'Camera');
        albA.label.textContent = tr('相册 / 粘贴', 'Gallery');
        this.syncPrimaryBtn();
        return;
      }
      thumbs.addClass('is-ready');
      drop.addClass('is-picked');
      const full = this.files.length >= MAX_IMAGES;
      camA.label.textContent = full ? tr('已满 4 张', 'Max 4') : tr('再拍一张', 'Add photo');
      albA.label.textContent = `${tr('相册', 'Gallery')} ${this.files.length}/4`;

      this.files.forEach((f, i) => {
        const cell = thumbs.createDiv({ cls: 'mj-thumb' });
        const img = cell.createEl('img');
        img.src = this._trackBlob(URL.createObjectURL(f));
        const del = cell.createEl('button', { cls: 'mj-thumb-del', text: '×', attr: { type: 'button' } });
        del.setAttribute('aria-label', tr('移除这张', 'Remove'));
        del.addEventListener('click', (e) => {
          e.stopPropagation();
          this.files.splice(i, 1);
          renderThumbs();
        });
      });
      this.syncPrimaryBtn();
    };
    this.renderThumbs = renderThumbs;

    const addFiles = (listIn) => {
      const arr = Array.prototype.slice.call(listIn || []);
      let added = 0;
      for (const f of arr) {
        if (!f || !f.type || f.type.indexOf('image/') !== 0) continue;
        if (this.files.length >= MAX_IMAGES) {
          notify(tr(`最多 ${MAX_IMAGES} 张`, `Up to ${MAX_IMAGES} photos`));
          break;
        }
        this.files.push(f);
        added++;
      }
      if (added) renderThumbs();
    };

    camA.b.addEventListener('click', () => cam.click());
    albA.b.addEventListener('click', () => picker.click());
    barA.b.addEventListener('click', () => {
      new BarcodeModal(this.app, this.plugin, (items, prod) => {
        this.appendToPlate(items, prod ? prod.name : tr('条码商品', 'Barcode item'), 'barcode');
      }).open();
    });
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

    // 4. 餐盘
    this.plateEl = contentEl.createDiv();

    // 5. 补充说明（Bencho Label Input 风格 + 打字快捷助填 + 本地食材库 0 Token 联想）
    const capWrap = contentEl.createDiv({ cls: 'mj-caption-wrap mj-bencho-field' });
    const capField = capWrap.createDiv({ cls: 'mj-label-field' });
    const cap = capField.createEl('textarea', { cls: 'mj-caption' });
    cap.placeholder = ' ';
    cap.rows = 2;
    this.captionEl = cap;
    capField.createSpan({
      cls: 'mj-float-label',
      text: tr('打字记一餐 / 补充说明（如：鸡胸肉 150g、两人分吃）', 'Type a meal or note (e.g. 150g chicken, shared by 2)'),
    });
    const capDone = capField.createEl('button', { cls: 'mj-caption-done', text: tr('完成', 'Done'), attr: { type: 'button' } });

    const typeChips = capWrap.createDiv({ cls: 'mj-type-chips' });
    const quickTokens = LANG === 'en'
      ? ['100g', '150g', '200g', '1 bowl', '1 pc', 'half portion', 'shared by 2']
      : ['100g', '150g', '200g', '1碗', '1个', '半份', '两人分吃'];
    for (const tk of quickTokens) {
      const chip = typeChips.createEl('button', { cls: 'mj-type-chip', text: tk, attr: { type: 'button' } });
      chip.addEventListener('click', () => {
        playUiSound('tap');
        const cur = cap.value;
        const sep = cur && !/\s$/.test(cur) ? ' ' : '';
        cap.value = cur + sep + tk;
        cap.focus();
        syncFieldState();
        this.syncPrimaryBtn();
      });
    }

    const suggestBar = capWrap.createDiv({ cls: 'mj-type-suggest' });
    const renderSuggestions = () => {
      suggestBar.empty();
      const matches = parseQuickLocalMatches(cap.value, this.plugin.settings.templates);
      if (!matches.length) {
        suggestBar.toggleClass('is-empty', true);
        return;
      }
      suggestBar.toggleClass('is-empty', false);
      for (const m of matches) {
        const sBtn = suggestBar.createEl('button', { cls: 'mj-suggest-pill', attr: { type: 'button' } });
        sBtn.createSpan({ cls: 'mj-suggest-bolt', text: '⚡' });
        sBtn.createSpan({ cls: 'mj-suggest-name', text: m.label });
        sBtn.createSpan({ cls: 'mj-suggest-cal', text: `${energyText(m.cal, this.plugin.settings)} · ${tr('0 Token 装盘', '0-token add')}` });
        sBtn.addEventListener('click', () => {
          playUiSound('bloom');
          this.appendToPlate(m.items, m.label, m.source);
          cap.value = '';
          syncFieldState();
          this.syncPrimaryBtn();
        });
      }
    };

    const syncFieldState = () => {
      capWrap.toggleClass('has-value', !!cap.value.trim());
      renderSuggestions();
    };

    capDone.addEventListener('click', () => cap.blur());
    cap.addEventListener('focus', () => capWrap.addClass('is-focused'));
    cap.addEventListener('blur', () => capWrap.removeClass('is-focused'));
    cap.addEventListener('input', () => {
      syncFieldState();
      this.syncPrimaryBtn();
    });
    syncFieldState();

    /*
     * 输入框必须排到常用食物前面。
     * 常用食物的条数是浮动的 —— 存了五六个之后这一块会高出一大截，
     * 把输入框顶到屏幕下半部分，键盘一弹就整块盖住。
     * 移到餐次下面之后，它永远在上半屏，跟有没有常用食物无关。
     */
    try {
      contentEl.insertBefore(capWrap, tplSec);
    } catch (e) {
      /* 万一节点已经被移除，保持原顺序即可 */
    }

    // 6. 底部操作栏
    const actions = contentEl.createDiv({ cls: 'mj-actions' });
    const cancel = actions.createEl('button', { text: tr('取消', 'Cancel'), cls: 'mj-btn', attr: { type: 'button' } });
    this.cancelBtn = cancel;
    cancel.addEventListener('click', () => closeSmoothly(this));

    const ok = actions.createEl('button', { text: '', cls: 'mj-btn mj-btn-primary', attr: { type: 'button' } });
    this.okBtn = ok;

    ok.addEventListener('click', () => this.handleSubmit());
    cap.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) ok.click();
    });

    if (this.preload && (this.preload.items || []).length) {
      this.loadIntoPlate(this.preload.name || tr('常用食物', 'Favorite'), this.preload.items, {
        source: this.preload.source || 'template',
      });
    }
    this.syncPrimaryBtn();

    // 后台加载：昨日同餐 + 最近常吃（追加到同一行横向列表里，不改变弹窗高度）
    this.loadShortcuts();
  }

  addTplPill(t, beforeEl) {
    if (!this.tplStrip) return;
    const pill = renderTplPill(
      this.tplStrip,
      t,
      this.plugin.settings,
      () => this.appendToPlate(t.items || [], t.name, 'template'),
      async () => {
        try {
          await logFromTemplate(this.plugin, t, this.type, this.dateStr);
          closeSmoothly(this);
        } catch (err) {
          notify(tr('写入失败：', 'Save failed: ') + errMsg(err), 4000);
        }
      }
    );
    const anchor = beforeEl || this.tplNewChip;
    if (anchor && anchor.parentElement === this.tplStrip) this.tplStrip.insertBefore(pill, anchor);
  }

  async loadShortcuts() {
    try {
      const ydayStr = mdate(this.dateStr).subtract(1, 'days').format('YYYY-MM-DD');
      this.yesterdayEntries = await this.plugin.readDayEntries(ydayStr);
      this.updateYesterdayBtn();

      const recent = await this.plugin.getRecentFrequentMeals(this.plugin.settings.templates || []);
      for (const r of recent) this.addTplPill(r);
    } catch (e) {
      /* ignore */
    }
  }

  updateYesterdayBtn() {
    if (!this.copyYdayBtn) return;
    const match = (this.yesterdayEntries || []).find((e) => e.type === this.type);
    if (!match || !(match.items || []).length) {
      this.copyYdayBtn.style.visibility = 'hidden';
      return;
    }
    this.copyYdayBtn.style.visibility = '';
    this.copyYdayBtn.textContent = tr(`↺ 同昨日${mealLabel(this.type)}`, `↺ Yesterday's ${mealLabel(this.type).toLowerCase()}`);
    this.copyYdayBtn.onclick = () => {
      this.appendToPlate(match.items, tr(`昨日${mealLabel(this.type)}`, `Yesterday's ${mealLabel(this.type).toLowerCase()}`), 'yesterday');
    };
  }

  loadIntoPlate(title, items, meta) {
    this.plate = Object.assign(
      {
        title: title || tr('当前餐盘', 'Plate'),
        scale: 1,
        baseItems: (items || []).map((it) => Object.assign({}, it)),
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

  /** 往餐盘追加：已有餐盘时按当前倍率换算回基准值，保证显示值就是加进来的值 */
  appendToPlate(items, title, source) {
    const list = (items || []).map((it) => Object.assign({}, it));
    if (!list.length) return;
    if (!this.plate || !this.plate.baseItems || !this.plate.baseItems.length) {
      this.loadIntoPlate(title, list, { source: source || 'plate' });
      return;
    }
    const sc = this.plate.scale || 1;
    for (const c of list) {
      if (sc !== 1) {
        scaleNutrients(c, 1 / sc);
        const g = extractGrams(c.portion);
        if (g) c.portion = replaceGrams(c.portion, g / sc);
      }
      this.plate.baseItems.push(c);
    }
    if (title && this.plate.title.indexOf(title) < 0) this.plate.title = `${this.plate.title} + ${title}`;
    if (source && this.plate.source !== source) this.plate.source = 'plate';
    this.renderPlate();
    this.syncPrimaryBtn();
  }

  scaledPlateItems() {
    if (!this.plate || !this.plate.baseItems) return [];
    const sc = this.plate.scale || 1;
    return this.plate.baseItems.map((it) => {
      const out = Object.assign({}, it);
      if (sc !== 1) {
        const baseG = extractGrams(it.portion);
        if (baseG > 0) out.portion = replaceGrams(it.portion, baseG * sc);
        else if (it.portion) out.portion = `${it.portion} ×${sc}`;
        else out.portion = `×${sc}`;
        scaleNutrients(out, sc);
      }
      return out;
    });
  }

  renderPlate() {
    if (!this.plateEl) return;
    this.plateEl.empty();
    this._plateRefs = [];
    if (!this.plate || !this.plate.baseItems || !this.plate.baseItems.length) {
      this.plate = null;
      this.syncPrimaryBtn();
      return;
    }

    const st = this.plugin.settings;
    const box = this.plateEl.createDiv({ cls: 'mj-plate' });
    const head = box.createDiv({ cls: 'mj-plate-head' });
    head.createSpan({ cls: 'mj-plate-title', text: `${tr('餐盘', 'Plate')} · ${truncate(this.plate.title, 28)}` });

    const scales = head.createDiv({ cls: 'mj-plate-scales' });
    for (const sc of [0.5, 1, 1.5, 2]) {
      const b = scales.createEl('button', {
        cls: `mj-scale-btn${this.plate.scale === sc ? ' is-active' : ''}`,
        text: `${sc}x`,
        attr: { type: 'button' },
      });
      b.addEventListener('click', () => {
        this.plate.scale = sc;
        scales.findAll('.mj-scale-btn').forEach((x) => x.toggleClass('is-active', x === b));
        this.syncPlateDisplay();
      });
    }
    const clr = scales.createEl('button', { cls: 'mj-plate-clear', text: tr('清空', 'Clear'), attr: { type: 'button' } });
    clr.addEventListener('click', () => {
      this.plate = null;
      this.renderPlate();
    });

    const colHead = box.createDiv({ cls: 'mj-plate-colhead' });
    colHead.createSpan({ text: tr('食物', 'Food') });
    colHead.createSpan({ cls: 'mj-plate-colhead-r', text: `${tr('克数', 'Grams')} · ${tr('热量', 'Energy')}` });

    const listEl = box.createDiv({ cls: 'mj-plate-list' });
    this.plate.baseItems.forEach((it, idx) => {
      const row = listEl.createDiv({ cls: 'mj-plate-row' });
      const info = row.createDiv({ cls: 'mj-plate-info' });
      info.createDiv({ cls: 'mj-plate-name', text: it.name || tr('食物', 'Food') });
      const sub = info.createDiv({ cls: 'mj-plate-sub' });

      const ctrl = row.createDiv({ cls: 'mj-plate-ctrl' });
      const mkField = (unit, aria) => {
        const wrap = ctrl.createDiv({ cls: 'mj-plate-field' });
        const input = wrap.createEl('input', {
          cls: 'mj-plate-input',
          attr: { type: 'number', inputmode: 'decimal', min: '0', step: '1', 'aria-label': aria },
        });
        wrap.createSpan({ cls: 'mj-plate-unit', text: unit });
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') input.blur();
        });
        input.addEventListener('focus', () => {
          try {
            input.select();
          } catch (e) {
            /* ignore */
          }
        });
        return input;
      };
      const gIn = mkField('g', tr('克数', 'Grams'));
      const kIn = mkField(energyUnit(st), tr('热量', 'Energy'));
      gIn.addEventListener('change', () => this.onPlateGrams(idx, gIn.value));
      kIn.addEventListener('change', () => this.onPlateKcal(idx, kIn.value));

      const rm = ctrl.createEl('button', { cls: 'mj-plate-rm', text: '×', attr: { type: 'button' } });
      rm.title = tr('移除这项', 'Remove');
      rm.addEventListener('click', () => {
        this.plate.baseItems.splice(idx, 1);
        this.renderPlate();
      });

      this._plateRefs.push({ sub, gIn, kIn });
    });

    const foot = box.createDiv({ cls: 'mj-plate-foot' });
    this._plateMacrosEl = foot.createSpan({ cls: 'mj-plate-macros' });
    this._plateTotalEl = foot.createSpan({ cls: 'mj-plate-total' });
    this.syncPlateDisplay();
  }

  /** 只刷新数值，不重建 DOM：输入框焦点、滚动位置都不会丢 */
  syncPlateDisplay() {
    if (!this.plate) return;
    const st = this.plugin.settings;
    const scaled = this.scaledPlateItems();
    scaled.forEach((it, i) => {
      const ref = this._plateRefs[i];
      if (!ref) return;
      const g = extractGrams(it.portion);
      ref.gIn.value = g ? String(g) : '';
      ref.gIn.placeholder = g ? '' : '—';
      ref.kIn.value = String(energyVal(it.calories, st));
      const desc = portionWithoutGrams(it.portion);
      ref.sub.textContent = `${desc ? desc + ' · ' : ''}C${round(it.carbs)} P${round(it.protein)} F${round(it.fat)}`;
    });
    const totals = sumTotals(scaled);
    if (this._plateMacrosEl) {
      this._plateMacrosEl.textContent = tr(
        `碳水 ${round(totals.carbs)}g · 蛋白 ${round(totals.protein)}g · 脂肪 ${round(totals.fat)}g`,
        `Carbs ${round(totals.carbs)}g · Protein ${round(totals.protein)}g · Fat ${round(totals.fat)}g`
      );
    }
    if (this._plateTotalEl) {
      this._plateTotalEl.textContent = `${tr('合计', 'Total')} ${energyText(totals.calories, st)}`;
    }
  }

  onPlateGrams(idx, val) {
    if (!this.plate) return;
    const raw = this.plate.baseItems[idx];
    if (!raw) return;
    const disp = Math.max(0, Number(val) || 0);
    if (!disp) {
      this.syncPlateDisplay();
      return;
    }
    const sc = this.plate.scale || 1;
    const curBase = extractGrams(raw.portion);
    const nextBase = disp / sc;
    if (curBase > 0) scaleNutrients(raw, nextBase / curBase);
    raw.portion = replaceGrams(raw.portion, nextBase);
    this.syncPlateDisplay();
  }

  onPlateKcal(idx, val) {
    if (!this.plate) return;
    const raw = this.plate.baseItems[idx];
    if (!raw) return;
    const sc = this.plate.scale || 1;
    const baseK = toKcal(Math.max(0, Number(val) || 0), this.plugin.settings) / sc;
    const cur = num(raw.calories);
    if (cur > 0) {
      const f = baseK / cur;
      for (const k of NUTRI_KEYS) {
        if (k !== 'calories' && raw[k] != null) raw[k] = num(raw[k]) * f;
      }
    }
    raw.calories = baseK;
    this.syncPlateDisplay();
  }

  syncPrimaryBtn() {
    if (!this.okBtn) return;
    const hasFiles = this.files && this.files.length > 0;
    const hasPlate = !!(this.plate && this.plate.baseItems && this.plate.baseItems.length);
    if (hasPlate && !hasFiles) {
      this.okBtn.setText(tr('确认写入', 'Save'));
    } else if (this.plugin.settings.previewBeforeSave !== false) {
      this.okBtn.setText(hasPlate ? tr('识别并合并', 'Analyze & merge') : tr('识别餐食', 'Analyze'));
    } else {
      this.okBtn.setText(tr('保存并识别', 'Analyze & save'));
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
      if (this.thumbsEl) this.thumbsEl.findAll('.mj-shimmer').forEach((s) => s.remove());
      if (this.dropHintEl) this.dropHintEl.textContent = this._hintIdle || '';
    }
  }

  async handleSubmit() {
    const text = (this.captionEl && this.captionEl.value.trim()) || '';
    const files = this.files.slice();
    const hasPlate = !!(this.plate && this.plate.baseItems && this.plate.baseItems.length);
    const st = this.plugin.settings;

    // A：餐盘已有内容、没有待识别的新照片 → 零 Token 直接写入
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
          caption: text || (this.plate.source === 'template' ? tr(`常用：${this.plate.title}`, `Favorite: ${this.plate.title}`) : ''),
          source: this.plate.source || 'plate',
        });
        notify(
          tr(
            `已记录${mealLabel(r.entry.type)}：${energyText(r.entry.calories, st)}（当日 ${energyText(r.totals.calories, st)}）`,
            `Logged ${mealLabel(r.entry.type).toLowerCase()}: ${energyText(r.entry.calories, st)} (day ${energyText(r.totals.calories, st)})`
          ),
          2000
        );
        this.plugin.refreshDashboard();
        closeSmoothly(this);
      } catch (e) {
        notify(tr('保存失败：', 'Save failed: ') + errMsg(e), 5000);
        this.okBtn.disabled = false;
      }
      return;
    }

    // B：需要调用 AI
    if (!files.length && !text) {
      notify(tr('拍照/选图、扫条码、点选常用食物，或写一句吃了什么', 'Add a photo, scan a barcode, pick a favorite or type what you ate'));
      return;
    }
    if (!st.apiKey) {
      notify(tr('请先在「设置 → Meal Journal」中填写 API Key', 'Add your API key in Settings → Meal Journal first'), 3500);
      return;
    }

    this.okBtn.disabled = true;
    this.cancelBtn.disabled = true;
    this.okBtn.setText(tr('识别中…', 'Analyzing…'));
    const step1 = files.length ? tr('① 正在压缩照片…', '① Compressing photos…') : tr('AI 正在估算营养素…', 'Estimating nutrition…');
    const notice = notify(step1, 0);
    this.setScanningUI(true, step1);

    try {
      const images = [];
      for (let i = 0; i < files.length; i++) {
        if (files.length > 1) {
          const msg = tr(`① 正在压缩照片 ${i + 1}/${files.length}…`, `① Compressing photo ${i + 1}/${files.length}…`);
          notice.setMessage(msg);
          this.setScanningUI(true, msg);
        }
        const c = await compressImage(files[i]);
        images.push({ base64: c.base64, dataUrl: c.dataUrl, mime: c.mime });
      }

      const aiMsg = images.length > 1
        ? tr(`② AI 正在合并识别这 ${images.length} 张照片…`, `② Reading ${images.length} photos…`)
        : tr('② AI 正在识别菜品与克重…', '② Identifying dishes and portions…');
      notice.setMessage(aiMsg);
      this.setScanningUI(true, aiMsg);

      if (st.previewBeforeSave !== false) {
        const dictionary = await loadFoodDict(this.app, st, text);
        const result = await callAI(st, { images, caption: text, mealType: this.type, dictionary });
        notice.hide();
        this.setScanningUI(false);

        const cl = classifyMessage(text, images.length > 0);
        if (!result.isMeal && !cl.forced) {
          notify(tr('没有识别到餐食：', 'No meal found: ') + (result.note || tr('换个角度或补充文字说明', 'try another angle or add a note')), 5000);
          this.okBtn.disabled = false;
          this.cancelBtn.disabled = false;
          this.syncPrimaryBtn();
          return;
        }

        const prevImgs = hasPlate && this.plate.images ? this.plate.images : [];
        this.files = [];
        this.renderThumbs();
        const meta = {
          images: prevImgs.concat(images),
          note: result.note || '',
          confidence: result.confidence || 'medium',
          isLabel: result.isLabel,
          source: 'local',
        };
        if (hasPlate) {
          this.appendToPlate(result.items || [], tr('AI 识别', 'AI'), 'local');
          Object.assign(this.plate, meta, { source: 'plate' });
        } else {
          this.loadIntoPlate(tr('AI 识别结果', 'AI result'), result.items || [], meta);
        }

        this.okBtn.disabled = false;
        this.cancelBtn.disabled = false;
        this.syncPrimaryBtn();
        const lowTip = result.confidence === 'low' ? tr('（置信度偏低，建议核对克数）', ' (low confidence — check the grams)') : '';
        notify(
          tr(`✓ 已拆解 ${(result.items || []).length} 项${lowTip}，确认后点「确认写入」`, `✓ Found ${(result.items || []).length} item(s)${lowTip}. Review, then tap Save.`),
          2600
        );
        return;
      }

      const r = await logMeal(this.plugin, { images, caption: text, type: this.type, dateStr: this.dateStr });
      notice.hide();
      this.setScanningUI(false);

      if (r && r.skipped) {
        notify(tr('没有写入：', 'Not saved: ') + r.reason, 6000);
        this.okBtn.disabled = false;
        this.cancelBtn.disabled = false;
        this.syncPrimaryBtn();
        return;
      }
      const lowTip = r.entry.confidence === 'low' ? tr(' · 置信度低，建议核对', ' · low confidence, please check') : '';
      notify(
        tr(
          `已记录${mealLabel(r.entry.type)}：${energyText(r.entry.calories, st)}（当日 ${energyText(r.totals.calories, st)}）${lowTip}`,
          `Logged ${mealLabel(r.entry.type).toLowerCase()}: ${energyText(r.entry.calories, st)} (day ${energyText(r.totals.calories, st)})${lowTip}`
        ),
        lowTip ? 4000 : 2000
      );
      this.plugin.refreshDashboard();
      closeSmoothly(this);
    } catch (e) {
      notice.hide();
      this.setScanningUI(false);
      console.error(e);
      notify(tr('失败：', 'Failed: ') + errMsg(e), 8000);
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

/* ==================================================================
 * 条码弹窗（Open Food Facts）
 * ================================================================== */

class BarcodeModal extends Modal {
  constructor(app, plugin, onPick) {
    super(app);
    this.plugin = plugin;
    this.onPick = onPick;
    this.prod = null;
  }

  onOpen() {
    setupSheet(this, 'mj-barcode');
    const { contentEl } = this;
    contentEl.createEl('h2', { text: tr('扫描商品条码', 'Scan a barcode') });
    contentEl.createEl('p', {
      cls: 'mj-modal-hint',
      text: tr(
        '数据来自 Open Food Facts 开放食品数据库（免费，无需 Key）。查到后按实际克数加入餐盘，不消耗 AI 额度。',
        'Data from the free Open Food Facts database (no key needed). Found products go into your plate by weight — no AI tokens.'
      ),
    });

    const btns = contentEl.createDiv({ cls: 'mj-drop-btns mj-bc-btns' });
    const mk = (icon, text) => {
      const b = btns.createEl('button', { cls: 'mj-drop-action', attr: { type: 'button' } });
      const ico = b.createSpan({ cls: 'mj-drop-action-ico' });
      iconTo(ico, icon);
      b.createSpan({ cls: 'mj-drop-action-label', text });
      return b;
    };
    const camBtn = mk('camera', tr('拍条码', 'Photo of barcode'));
    const picBtn = mk('image', tr('选图片', 'Choose image'));

    const cam = contentEl.createEl('input', { attr: { type: 'file', accept: 'image/*', capture: 'environment' } });
    cam.addClass('mj-hidden-input');
    const pic = contentEl.createEl('input', { attr: { type: 'file', accept: 'image/*' } });
    pic.addClass('mj-hidden-input');
    camBtn.addEventListener('click', () => cam.click());
    picBtn.addEventListener('click', () => pic.click());
    const onFile = async (input) => {
      const f = input.files && input.files[0];
      input.value = '';
      if (!f) return;
      await this.decodeFile(f);
    };
    cam.addEventListener('change', () => onFile(cam));
    pic.addEventListener('change', () => onFile(pic));

    const manual = contentEl.createDiv({ cls: 'mj-bc-manual' });
    this.codeInput = manual.createEl('input', {
      cls: 'mj-bc-input',
      attr: { type: 'text', inputmode: 'numeric', placeholder: tr('或手动输入条码数字', 'Or type the barcode digits') },
    });
    const go = manual.createEl('button', { cls: 'mj-btn mj-btn-primary mj-bc-go', text: tr('查询', 'Look up'), attr: { type: 'button' } });
    go.addEventListener('click', () => this.lookup(this.codeInput.value));
    this.codeInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.lookup(this.codeInput.value);
    });

    this.statusEl = contentEl.createDiv({ cls: 'mj-bc-status' });
    this.resultEl = contentEl.createDiv({ cls: 'mj-bc-result' });

    const actions = contentEl.createDiv({ cls: 'mj-actions' });
    const cancel = actions.createEl('button', { text: tr('取消', 'Cancel'), cls: 'mj-btn', attr: { type: 'button' } });
    cancel.addEventListener('click', () => closeSmoothly(this));
  }

  say(text, tone) {
    this.statusEl.textContent = text || '';
    this.statusEl.className = `mj-bc-status${tone ? ' is-' + tone : ''}`;
  }

  async decodeFile(f) {
    this.say(tr('正在识别条码…', 'Reading barcode…'));
    try {
      const r = await decodeBarcodeFromFile(f, this.plugin.settings);
      if (!r.code) {
        this.say(
          r.via === 'none'
            ? tr('当前设备无法本地识别条码，请手动输入数字（或先配置 API Key 让 AI 读取）', 'This device cannot decode barcodes locally — type the digits, or add an API key so the AI can read them')
            : tr('没读出条码，请拍清楚条码下方的数字，或手动输入', 'Could not read it — photograph the digits clearly or type them'),
          'warn'
        );
        return;
      }
      this.codeInput.value = r.code;
      await this.lookup(r.code);
    } catch (e) {
      this.say(tr('识别失败：', 'Failed: ') + errMsg(e), 'error');
    }
  }

  async lookup(code) {
    this.resultEl.empty();
    this.prod = null;
    this.say(tr('正在查询 Open Food Facts…', 'Looking up Open Food Facts…'));
    try {
      const prod = await lookupBarcode(this.plugin, code);
      if (!prod) {
        this.say(tr('数据库里暂未收录这个商品。可以拍包装背面的营养成分表，让 AI 直接读数。', 'Not in the database yet. Photograph the nutrition label instead and let the AI read it.'), 'warn');
        return;
      }
      if (!prod.hasData) {
        this.say(tr('找到了商品，但缺少营养数据。建议拍营养成分表识别。', 'Product found but it has no nutrition data. Try photographing the label.'), 'warn');
      } else {
        this.say('');
      }
      this.prod = prod;
      this.renderProduct(prod);
    } catch (e) {
      this.say(errMsg(e), 'error');
    }
  }

  renderProduct(prod) {
    const st = this.plugin.settings;
    const box = this.resultEl.createDiv({ cls: 'mj-bc-card' });
    box.createDiv({ cls: 'mj-bc-name', text: prod.name });
    box.createDiv({ cls: 'mj-bc-meta', text: [prod.brand, prod.code].filter(Boolean).join(' · ') });
    const p = prod.per100;
    box.createDiv({
      cls: 'mj-bc-per',
      text: tr(
        `每 100g：${energyText(p.calories, st)} · 碳水 ${round1(p.carbs)}g · 蛋白 ${round1(p.protein)}g · 脂肪 ${round1(p.fat)}g`,
        `Per 100 g: ${energyText(p.calories, st)} · Carbs ${round1(p.carbs)}g · Protein ${round1(p.protein)}g · Fat ${round1(p.fat)}g`
      ),
    });

    const row = box.createDiv({ cls: 'mj-bc-grams' });
    row.createSpan({ cls: 'mj-bc-grams-label', text: tr('吃了多少', 'Amount eaten') });
    const field = row.createDiv({ cls: 'mj-plate-field' });
    const gIn = field.createEl('input', { cls: 'mj-plate-input', attr: { type: 'number', inputmode: 'decimal', min: '1' } });
    field.createSpan({ cls: 'mj-plate-unit', text: 'g' });
    gIn.value = String(round(prod.servingG || 100));

    const chips = box.createDiv({ cls: 'mj-bc-chips' });
    const preview = box.createDiv({ cls: 'mj-bc-preview' });
    const refresh = () => {
      const it = barcodeItem(prod, gIn.value);
      preview.textContent = `≈ ${energyText(it.calories, st)} · C${round(it.carbs)} P${round(it.protein)} F${round(it.fat)}`;
    };
    const chip = (label, g) => {
      const c = chips.createEl('button', { cls: 'mj-scale-btn', text: label, attr: { type: 'button' } });
      c.addEventListener('click', () => {
        gIn.value = String(round(g));
        refresh();
      });
    };
    chip('100g', 100);
    if (prod.servingG) chip(tr(`1 份 ${round(prod.servingG)}g`, `1 serving ${round(prod.servingG)}g`), prod.servingG);
    gIn.addEventListener('input', refresh);
    refresh();

    const add = box.createEl('button', { cls: 'mj-btn mj-btn-primary mj-bc-add', text: tr('加入餐盘', 'Add to plate'), attr: { type: 'button' } });
    add.addEventListener('click', () => {
      const it = barcodeItem(prod, gIn.value);
      if (typeof this.onPick === 'function') this.onPick([it], prod);
      closeSmoothly(this);
    });
  }

  onClose() {
    if (this._vpCleanup) this._vpCleanup();
    this.contentEl.empty();
  }
}

/* ==================================================================
 * 常用食物编辑器：从零新建 / 编辑单品 / AI 估算 / 扫条码添加
 * ================================================================== */

function blankItem() {
  return { name: '', portion: '', calories: 0, carbs: 0, protein: 0, fat: 0 };
}

class TemplateEditorModal extends Modal {
  constructor(app, plugin, tpl, onSaved) {
    super(app);
    this.plugin = plugin;
    this.onSaved = onSaved;
    const exists = !!(tpl && tpl.id && (plugin.settings.templates || []).some((x) => x.id === tpl.id));
    this.isNew = !exists;
    this.data = {
      id: (tpl && tpl.id) || `t${Date.now()}`,
      name: (tpl && tpl.name) || '',
      type: (tpl && tpl.type) || '',
      items: ((tpl && tpl.items) || []).map((it) => Object.assign(blankItem(), it)),
      createdAt: (tpl && tpl.createdAt) || new Date().toISOString(),
    };
    if (!this.data.items.length) this.data.items.push(blankItem());
  }

  onOpen() {
    setupSheet(this, 'mj-tpl-editor');
    const { contentEl } = this;
    const st = this.plugin.settings;

    contentEl.createEl('h2', { text: this.isNew ? tr('新建常用食物', 'New favorite') : tr('编辑常用食物', 'Edit favorite') });
    contentEl.createEl('p', {
      cls: 'mj-modal-hint',
      text: tr(
        '提前把常吃的食物存好（不用等到今天吃），记一餐时点一下就能带入，不调用 AI。',
        "Save foods you eat often ahead of time — no need to eat them today. Log them later in one tap, no AI call."
      ),
    });

    const top = contentEl.createDiv({ cls: 'mj-te-top' });
    const nameWrap = top.createDiv({ cls: 'mj-te-field mj-te-name' });
    nameWrap.createSpan({ cls: 'mj-te-label', text: tr('名称', 'Name') });
    const nameIn = nameWrap.createEl('input', {
      cls: 'mj-te-input',
      attr: { type: 'text', placeholder: tr('如：减脂早餐、练后奶昔', 'e.g. Usual breakfast, post-workout shake') },
    });
    nameIn.value = this.data.name;
    nameIn.addEventListener('input', () => {
      this.data.name = nameIn.value;
    });
    this.nameIn = nameIn;

    const typeWrap = top.createDiv({ cls: 'mj-te-field mj-te-type' });
    typeWrap.createSpan({ cls: 'mj-te-label', text: tr('默认餐次', 'Meal') });
    const sel = typeWrap.createEl('select', { cls: 'dropdown mj-te-select' });
    const addOpt = (v, label) => {
      const o = sel.createEl('option', { text: label });
      o.value = v;
    };
    addOpt('', tr('不限', 'Any'));
    for (const t of MEAL_TYPES) addOpt(t, mealLabel(t));
    sel.value = this.data.type || '';
    sel.addEventListener('change', () => {
      this.data.type = sel.value;
    });

    const listHead = contentEl.createDiv({ cls: 'mj-te-listhead' });
    listHead.createSpan({ text: tr('包含的食物', 'Items') });
    this.listEl = contentEl.createDiv({ cls: 'mj-te-list' });
    this.renderItems();

    const tools = contentEl.createDiv({ cls: 'mj-te-tools' });
    const mkTool = (text, fn) => {
      const b = tools.createEl('button', { cls: 'mj-te-tool', text, attr: { type: 'button' } });
      b.addEventListener('click', fn);
      return b;
    };
    mkTool(tr('+ 添加一项', '+ Add item'), () => {
      this.data.items.push(blankItem());
      this.renderItems(true);
    });
    mkTool(tr('AI 估算', 'AI estimate'), () => this.toggleAi());
    mkTool(tr('扫条码添加', 'Add by barcode'), () => {
      new BarcodeModal(this.app, this.plugin, (items) => {
        this.data.items = this.data.items.filter((x) => x.name || num(x.calories)).concat(items.map((x) => Object.assign(blankItem(), x)));
        this.renderItems();
      }).open();
    });

    this.aiBox = contentEl.createDiv({ cls: 'mj-te-ai' });
    this.aiBox.style.display = 'none';
    const aiIn = this.aiBox.createEl('input', {
      cls: 'mj-te-input',
      attr: { type: 'text', placeholder: tr('描述一下，如：全麦面包 2 片 + 牛奶 250ml', 'Describe it, e.g. 2 slices whole-wheat toast + 250 ml milk') },
    });
    const aiGo = this.aiBox.createEl('button', { cls: 'mj-btn mj-btn-primary', text: tr('估算', 'Estimate'), attr: { type: 'button' } });
    const runAi = async () => {
      const q = aiIn.value.trim();
      if (!q) return;
      if (!st.apiKey) {
        notify(tr('请先在设置中填写 API Key', 'Add your API key in settings first'));
        return;
      }
      aiGo.disabled = true;
      aiGo.setText(tr('估算中…', 'Estimating…'));
      try {
        const dictionary = await loadFoodDict(this.app, st, q);
        const r = await callAI(st, { images: [], caption: q, mealType: this.data.type || '', dictionary });
        const items = (r.items || []).map((x) => Object.assign(blankItem(), cleanItem(x)));
        if (!items.length) throw new Error(tr('没有估算出食物', 'No items found'));
        this.data.items = this.data.items.filter((x) => x.name || num(x.calories)).concat(items);
        if (!this.data.name.trim()) {
          this.data.name = truncate(items.map((x) => x.name).slice(0, 2).join('+'), 24);
          this.nameIn.value = this.data.name;
        }
        aiIn.value = '';
        this.renderItems();
      } catch (e) {
        notify(tr('估算失败：', 'Estimate failed: ') + errMsg(e), 5000);
      } finally {
        aiGo.disabled = false;
        aiGo.setText(tr('估算', 'Estimate'));
      }
    };
    aiGo.addEventListener('click', runAi);
    aiIn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') runAi();
    });
    this.aiIn = aiIn;

    this.totalEl = contentEl.createDiv({ cls: 'mj-te-total' });
    this.updateTotal();

    const actions = contentEl.createDiv({ cls: 'mj-actions' });
    if (!this.isNew) {
      const del = actions.createEl('button', { text: tr('删除', 'Delete'), cls: 'mj-btn mj-btn-ghost-danger', attr: { type: 'button' } });
      del.addEventListener('click', async () => {
        const ok = await new ConfirmModal(
          this.app,
          { title: tr('删除这个常用食物？', 'Delete this favorite?'), body: this.data.name, cta: tr('删除', 'Delete') },
          this.plugin
        ).openAndWait();
        if (!ok) return;
        this.plugin.settings.templates = (this.plugin.settings.templates || []).filter((x) => x.id !== this.data.id);
        await this.plugin.saveSettings();
        this.plugin.refreshDashboard();
        if (typeof this.onSaved === 'function') this.onSaved(null);
        closeSmoothly(this);
      });
    }
    const cancel = actions.createEl('button', { text: tr('取消', 'Cancel'), cls: 'mj-btn', attr: { type: 'button' } });
    cancel.addEventListener('click', () => closeSmoothly(this));
    const save = actions.createEl('button', { text: tr('保存', 'Save'), cls: 'mj-btn mj-btn-primary', attr: { type: 'button' } });
    save.addEventListener('click', () => this.save());
  }

  toggleAi() {
    const show = this.aiBox.style.display === 'none';
    this.aiBox.style.display = show ? '' : 'none';
    if (show) {
      setTimeout(() => {
        try {
          this.aiIn.focus();
        } catch (e) {
          /* ignore */
        }
      }, 50);
    }
  }

  renderItems(focusLast) {
    const st = this.plugin.settings;
    this.listEl.empty();
    let lastNameInput = null;
    this.data.items.forEach((it, idx) => {
      const row = this.listEl.createDiv({ cls: 'mj-te-item' });
      const line1 = row.createDiv({ cls: 'mj-te-line1' });
      const nameIn = line1.createEl('input', {
        cls: 'mj-te-input mj-te-item-name',
        attr: { type: 'text', placeholder: tr('食物名称', 'Food name') },
      });
      nameIn.value = it.name || '';
      nameIn.addEventListener('input', () => {
        it.name = nameIn.value;
      });
      lastNameInput = nameIn;

      const gField = line1.createDiv({ cls: 'mj-plate-field' });
      const gIn = gField.createEl('input', { cls: 'mj-plate-input', attr: { type: 'number', inputmode: 'decimal', min: '0', placeholder: '—' } });
      gField.createSpan({ cls: 'mj-plate-unit', text: 'g' });
      const g0 = extractGrams(it.portion);
      gIn.value = g0 ? String(g0) : '';

      const rm = line1.createEl('button', { cls: 'mj-plate-rm', text: '×', attr: { type: 'button' } });
      rm.title = tr('移除这项', 'Remove');
      rm.addEventListener('click', () => {
        this.data.items.splice(idx, 1);
        if (!this.data.items.length) this.data.items.push(blankItem());
        this.renderItems();
      });

      const grid = row.createDiv({ cls: 'mj-te-grid' });
      const numInputs = {};
      const cell = (key, label, unit) => {
        const c = grid.createDiv({ cls: 'mj-te-cell' });
        c.createSpan({ cls: 'mj-te-cell-label', text: `${label} ${unit}` });
        const input = c.createEl('input', { cls: 'mj-te-num', attr: { type: 'number', inputmode: 'decimal', min: '0' } });
        const isE = key === 'calories';
        input.value = String(isE ? energyVal(it[key], st) : round1(it[key]));
        input.addEventListener('input', () => {
          const v = Math.max(0, Number(input.value) || 0);
          it[key] = isE ? toKcal(v, st) : v;
          this.updateTotal();
        });
        numInputs[key] = input;
      };
      cell('calories', tr('热量', 'Energy'), energyUnit(st));
      cell('carbs', tr('碳水', 'Carbs'), 'g');
      cell('protein', tr('蛋白', 'Protein'), 'g');
      cell('fat', tr('脂肪', 'Fat'), 'g');

      gIn.addEventListener('change', () => {
        const nextG = Math.max(0, Number(gIn.value) || 0);
        const prevG = extractGrams(it.portion);
        const hasNutri = ['calories', 'carbs', 'protein', 'fat'].some((k) => num(it[k]) > 0);
        if (nextG > 0 && prevG > 0 && hasNutri) {
          scaleNutrients(it, nextG / prevG);
          for (const k of Object.keys(numInputs)) {
            numInputs[k].value = String(k === 'calories' ? energyVal(it[k], st) : round1(it[k]));
          }
        }
        it.portion = nextG > 0 ? replaceGrams(it.portion, nextG) : portionWithoutGrams(it.portion);
        this.updateTotal();
      });
    });
    this.updateTotal();
    if (focusLast && lastNameInput) {
      setTimeout(() => {
        try {
          lastNameInput.focus();
        } catch (e) {
          /* ignore */
        }
      }, 30);
    }
  }

  updateTotal() {
    if (!this.totalEl) return;
    const st = this.plugin.settings;
    const t = sumTotals(this.data.items);
    this.totalEl.textContent = tr(
      `合计 ${energyText(t.calories, st)} · 碳水 ${round(t.carbs)}g · 蛋白 ${round(t.protein)}g · 脂肪 ${round(t.fat)}g`,
      `Total ${energyText(t.calories, st)} · Carbs ${round(t.carbs)}g · Protein ${round(t.protein)}g · Fat ${round(t.fat)}g`
    );
  }

  async save() {
    const name = String(this.data.name || '').trim();
    const items = this.data.items
      .filter((x) => String(x.name || '').trim() || ['calories', 'carbs', 'protein', 'fat'].some((k) => num(x[k]) > 0))
      .map((x) => cleanItem(Object.assign({}, x, { name: String(x.name || '').trim() || name || tr('食物', 'Food') })));
    if (!name) {
      notify(tr('给它起个名字吧', 'Give it a name'));
      try {
        this.nameIn.focus();
      } catch (e) {
        /* ignore */
      }
      return;
    }
    if (!items.length) {
      notify(tr('至少添加一项食物', 'Add at least one item'));
      return;
    }
    const tpl = { id: this.data.id, name, type: this.data.type || '', items, createdAt: this.data.createdAt };
    const list = (this.plugin.settings.templates || []).slice();
    const i = list.findIndex((x) => x.id === tpl.id);
    if (i >= 0) list[i] = tpl;
    else list.push(tpl);
    this.plugin.settings.templates = list;
    await this.plugin.saveSettings();
    notify(tr(`已保存常用食物「${name}」`, `Saved favorite "${name}"`), 1600);
    this.plugin.refreshDashboard();
    if (typeof this.onSaved === 'function') this.onSaved(tpl);
    closeSmoothly(this);
  }

  onClose() {
    if (this._vpCleanup) this._vpCleanup();
    this.contentEl.empty();
  }
}

/* ==================================================================
 * 通用小弹窗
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
    contentEl.createEl('h2', { text: this.opts.title || tr('命名', 'Name') });
    const input = contentEl.createEl('input', { attr: { type: 'text' }, cls: 'mj-prompt-input' });
    input.value = this.opts.value || '';
    input.placeholder = this.opts.placeholder || '';
    const actions = contentEl.createDiv({ cls: 'mj-actions' });
    const cancel = actions.createEl('button', { text: tr('取消', 'Cancel'), cls: 'mj-btn' });
    cancel.addEventListener('click', () => this.finish(null));
    const ok = actions.createEl('button', { text: this.opts.cta || tr('保存', 'Save'), cls: 'mj-btn mj-btn-primary' });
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
    contentEl.createEl('h2', { text: this.opts.title || tr('确认', 'Confirm') });
    if (this.opts.body) contentEl.createEl('p', { cls: 'mj-confirm-body', text: this.opts.body });
    const actions = contentEl.createDiv({ cls: 'mj-actions' });
    const cancel = actions.createEl('button', { text: tr('取消', 'Cancel'), cls: 'mj-btn' });
    cancel.addEventListener('click', () => this.finish(false));
    const ok = actions.createEl('button', {
      text: this.opts.cta || tr('确定', 'OK'),
      cls: this.opts.safe ? 'mj-btn mj-btn-primary' : 'mj-btn mj-btn-danger',
    });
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

/** 0.14 起按「年/月」分文件夹，第一次启动时征求一次同意 */
class FolderMigrationModal extends Modal {
  constructor(app, plugin) {
    super(app);
    this.plugin = plugin;
  }

  onOpen() {
    const { contentEl, modalEl } = this;
    modalEl.addClass('mj-modal-shell');
    contentEl.empty();
    contentEl.addClass('mj-modal');
    applyScale(contentEl, this.plugin.settings);
    contentEl.createEl('h2', { text: tr('按年 / 月整理饮食记录？', 'Organize logs by year / month?') });
    contentEl.createEl('p', {
      cls: 'mj-confirm-body',
      text: tr(
        '新版本把每天的记录放进 MealLog/年/月/ 文件夹，例如 MealLog/2026/12/2026-12-06.md。\n已有文件会被移动过去（双链会自动更新，图片不受影响）。',
        'Daily logs now live in MealLog/year/month/, e.g. MealLog/2026/12/2026-12-06.md.\nExisting files will be moved (links update automatically, photos are untouched).'
      ),
    });

    const opt = contentEl.createEl('label', { cls: 'mj-check-row' });
    const cb = opt.createEl('input', { attr: { type: 'checkbox' } });
    cb.checked = true;
    opt.createSpan({
      text: tr(
        '同时让文件列表「最新的在最上面」（按创建时间倒序，作用于整个库的文件列表）',
        'Also show newest files first in the file explorer (created time, new → old; applies to the whole vault)'
      ),
    });

    const actions = contentEl.createDiv({ cls: 'mj-actions' });
    const later = actions.createEl('button', { text: tr('保持原样', 'Keep as is'), cls: 'mj-btn' });
    later.addEventListener('click', async () => {
      this.plugin.settings.layoutPrompted = true;
      await this.plugin.saveSettings();
      this.close();
    });
    const ok = actions.createEl('button', { text: tr('整理', 'Organize'), cls: 'mj-btn mj-btn-primary' });
    ok.addEventListener('click', async () => {
      ok.disabled = true;
      later.disabled = true;
      this.plugin.settings.layoutPrompted = true;
      await this.plugin.organizeFiles(true);
      if (cb.checked) this.plugin.setExplorerNewestFirst(true);
      this.close();
    });
  }

  onClose() {
    this.contentEl.empty();
  }
}

/* ==================================================================
 * 编辑某一餐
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
    setupSheet(this);
    const { contentEl } = this;

    contentEl.createEl('h2', { text: tr('编辑这一餐', 'Edit meal') });

    const head = contentEl.createDiv({ cls: 'mj-edit-head' });
    this.type = this.entry.type || nowMealType();
    const headTime = head.createSpan({ cls: 'mj-edit-time', text: `${this.entry.time || '--:--'} ${mealLabel(this.type)}` });
    this.headKcalEl = head.createSpan({ cls: 'mj-edit-kcal', text: energyText(this.entry.calories, this.plugin.settings) });

    const typeRow = contentEl.createDiv({ cls: 'mj-types' });
    typeRow.setAttribute('role', 'group');
    const typeBtns = [];
    MEAL_TYPES.forEach((t, idx) => {
      const btn = typeRow.createEl('button', { text: mealLabel(t), cls: 'mj-chip', attr: { type: 'button' } });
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
        headTime.textContent = `${this.entry.time || '--:--'} ${mealLabel(this.type)}`;
      });
      typeBtns.push(btn);
    });
    const moveThumb = attachSegThumb(typeRow, MEAL_TYPES.length, Math.max(0, MEAL_TYPES.indexOf(this.type)));

    const numGrid = contentEl.createDiv({ cls: 'mj-num-grid' });
    this.numEls = [];
    const nst = this.plugin.settings;
    for (const [k, label, unit] of [
      ['calories', tr('热量', 'Energy'), 'kcal'],
      ['carbs', tr('碳水', 'Carbs'), 'g'],
      ['protein', tr('蛋白', 'Protein'), 'g'],
      ['fat', tr('脂肪', 'Fat'), 'g'],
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

    const names = (this.entry.items || []).map((i) => i.name).filter(Boolean).join(tr('、', ', '));
    if (names) contentEl.createEl('p', { cls: 'mj-edit-items', text: names });

    this.mediaEl = contentEl.createDiv({ cls: 'mj-edit-media' });
    this.renderMedia();

    const capWrap = contentEl.createDiv({ cls: 'mj-caption-wrap' });
    const capHead = capWrap.createDiv({ cls: 'mj-caption-head' });
    capHead.createSpan({ cls: 'mj-caption-label', text: tr('文字说明', 'Description') });
    const done = capHead.createEl('button', { cls: 'mj-caption-done', text: tr('完成', 'Done') });
    this.capEl = capWrap.createEl('textarea', { cls: 'mj-caption' });
    this.capEl.value = this.entry.caption || '';
    this.capEl.placeholder = tr('如「米饭 150g」「三个鸡翅」', 'e.g. "150 g rice", "3 chicken wings"');
    this.capEl.rows = 2;
    done.addEventListener('click', () => this.capEl.blur());
    this.capEl.addEventListener('focus', () => capWrap.addClass('is-focused'));
    this.capEl.addEventListener('blur', () => capWrap.removeClass('is-focused'));

    const tplLink = contentEl.createEl('button', { cls: 'mj-edit-tpl', text: tr('☆ 存为常用食物', '☆ Save as favorite') });
    tplLink.addEventListener('click', () => {
      const nums = this.readNumbers();
      const baseItems = (this.aiPatch && this.aiPatch.items) || this.entry.items || [];
      const syncedItems = baseItems.length
        ? syncItemsWithTotals(baseItems, nums)
        : [Object.assign({ name: this.capEl.value.trim() || mealLabel(this.type), portion: '' }, nums)];
      this.plugin.saveTemplateFromEntry(Object.assign({}, this.entry, nums, { type: this.type, items: syncedItems }));
    });

    const actions = contentEl.createDiv({ cls: 'mj-actions' });
    const cancel = actions.createEl('button', { text: tr('取消', 'Cancel'), cls: 'mj-btn' });
    cancel.addEventListener('click', () => closeSmoothly(this));
    this.rerunBtn = actions.createEl('button', { text: tr('重新识别', 'Re-analyze'), cls: 'mj-btn' });
    this.saveBtn = actions.createEl('button', { text: tr('保存', 'Save'), cls: 'mj-btn mj-btn-primary' });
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
      del.setAttribute('aria-label', tr('移除这张', 'Remove'));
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
      del.setAttribute('aria-label', tr('移除这张', 'Remove'));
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
            notify(tr('最多 4 张', 'Up to 4 photos'), 1200);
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
    const notice = notify(rerun ? tr('正在重新识别…', 'Re-analyzing…') : tr('保存中…', 'Saving…'), 0);
    try {
      const images = await this.flushImages();
      const caption = this.capEl.value.trim();

      if (rerun) {
        const imgs = [];
        for (const p of images) {
          const b = await vaultImageToBase64(this.app, p);
          if (b) imgs.push(b);
        }
        if (!imgs.length && !caption) throw new Error(tr('没有图片也没有文字，无法识别', 'No photo or text to analyze'));
        const dictionary = await loadFoodDict(this.app, this.plugin.settings, caption);
        const r = await callAI(this.plugin.settings, { images: imgs, caption, mealType: this.type, dictionary });
        if (!r.isMeal) throw new Error(tr('AI 判断这不是一餐', 'The AI decided this is not a meal') + (r.note ? ': ' + r.note : ''));

        this.aiPatch = { items: r.items, note: r.note, confidence: r.confidence, label: r.isLabel };
        this.fillNumbers(r);
        notice.hide();
        this.setBusy(false);
        notify(tr('已重新识别，数值可微调后再保存', 'Re-analyzed — adjust the numbers, then save'), 2400);
        return;
      }

      const nums = this.readNumbers();
      const rawItems = (this.aiPatch && this.aiPatch.items) || this.entry.items || [];
      const syncedItems = syncItemsWithTotals(rawItems, nums);

      const patch = Object.assign({ images, image: images[0] || null, caption, type: this.type }, this.aiPatch || {}, {
        calories: round(nums.calories),
        carbs: round(nums.carbs),
        protein: round(nums.protein),
        fat: round(nums.fat),
        items: syncedItems,
      });

      const day = await readDayPayload(this.app, this.plugin, this.dateStr);
      day.entries = day.entries.map((e) => (e.id === this.entry.id ? Object.assign({}, e, patch) : e));
      await writeDay(this.app, this.plugin.settings, this.dateStr, day);

      notice.hide();
      notify(tr('已保存', 'Saved'), 1200);
      this.plugin.refreshDashboard();
      closeSmoothly(this);
    } catch (e) {
      notice.hide();
      notify(tr('失败：', 'Failed: ') + errMsg(e), 6000);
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

/* ==================================================================
 * 统计弹窗：数据先算好再打开，打开时不会先空一下再蹦出内容
 * ================================================================== */

class CalendarModal extends Modal {
  constructor(app, plugin, data) {
    super(app);
    this.plugin = plugin;
    this.data = data || {};
    this.mode = 'month';
    this.lastMode = 'month';
    this.metric = 'calories';
    this.selectedSupp = 'all';
    this.range = 30;
    this.cursor = moment();
    this.selectedDs = '';
    this.currentView = null;
    this._gen = 0;
  }

  onOpen() {
    const { contentEl, modalEl } = this;
    modalEl.addClass('mj-modal-shell');
    modalEl.addClass('mj-modal-wide');
    contentEl.empty();
    contentEl.addClass('mj-modal');
    applyScale(contentEl, this.plugin.settings);
    contentEl.createEl('h2', { text: tr('饮食统计', 'Statistics') });

    const head = contentEl.createDiv({ cls: 'mj-cal-head' });
    const seg = head.createDiv({ cls: 'mj-seg' });
    this.segBtns = {};
    const modes = [
      ['month', tr('月历', 'Month')],
      ['year', tr('年度', 'Year')],
      ['trend', tr('趋势', 'Trend')],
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
    this.metricBtn.setAttribute('aria-label', tr('选择统计指标', 'Choose metric'));
    this.metricBtnIco = this.metricBtn.createSpan({ cls: 'mj-metric-ico' });
    this.metricBtnLabel = this.metricBtn.createSpan({ cls: 'mj-metric-label' });
    const chev = this.metricBtn.createSpan({ cls: 'mj-metric-chev' });
    iconTo(chev, 'chevron-down');
    this.metricBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.toggleMetricMenu();
    });

    this.bodyEl = contentEl.createDiv({ cls: 'mj-cal-body' });

    const actions = contentEl.createDiv({ cls: 'mj-actions' });
    const close = actions.createEl('button', { text: tr('关闭', 'Close'), cls: 'mj-btn mj-btn-primary' });
    close.addEventListener('click', () => closeSmoothly(this));

    this.render(0);
  }

  metricTarget() {
    const s = this.plugin.settings || {};
    if (this.metric === 'water') return num(s.waterTarget) || 2000;
    if (this.metric === 'focus') return Math.max(10, num(s.pomodoroDailyTargetMin) || 120);
    if (this.metric === 'weight') {
      const profW = s.userProfile && num(s.userProfile.weightKg);
      return profW > 0 ? round1(profW) : 0;
    }
    if (this.metric === 'workout') return 3;
    const adv = s.advTargets || {};
    if (adv[this.metric] != null) return num(adv[this.metric]);
    const tg = s.targets || {};
    return num(tg[this.metric]) || num(DEFAULT_SETTINGS.targets[this.metric]) || 0;
  }

  fmtMetric(v) {
    if (v == null) return 0;
    if (this.metric === 'calories') return energyVal(v, this.plugin.settings);
    if (this.metric === 'weight') {
      const s = this.plugin.settings || {};
      return s.fitnessWeightUnit === 'lb' ? round1(num(v) * 2.20462) : round1(num(v));
    }
    return round(v);
  }

  metricValue(ds) {
    const row = this.data[ds];
    if (!row) return null;
    if (this.metric === 'focus') {
      const m = num(row.focus);
      return m > 0 ? m : null;
    }
    if (this.metric === 'weight') {
      const w = row.weight != null ? num(row.weight) : 0;
      return w > 0 ? round1(w) : null;
    }
    if (this.metric === 'workout') {
      const c = num(row.workout);
      return c > 0 ? c : null;
    }
    return num(row[this.metric]);
  }

  /**
   * 7 档居中现实色阶（以目标值为中心而非 0~目标线性等分）：
   * lv1(<70% 明显偏少) · lv2(70-83% 偏少) · lv3(83-93% 略少) ·
   * lv4(93-107% 合适达标) ·
   * lv5(107-115% 略多) · lv6(115-125% 偏多) · lv7(>125% 明显超标)
   */
  level(ds) {
    const v = this.metricValue(ds);
    if (v == null) return 0;
    const target = this.metricTarget();
    if (this.metric === 'weight') {
      if (!target) return 4;
      const diff = v - target;
      if (diff <= -3) return 1;
      if (diff <= -1.5) return 2;
      if (diff < -0.5) return 3;
      if (diff <= 0.5) return 4;
      if (diff <= 1.5) return 5;
      if (diff <= 3) return 6;
      return 7;
    }
    if (!target) return 0;
    const r = v / target;
    if (r <= 0) return 0;
    if (r < 0.7) return 1;
    if (r < 0.83) return 2;
    if (r < 0.93) return 3;
    if (r <= 1.07) return 4;
    if (r <= 1.15) return 5;
    if (r <= 1.25) return 6;
    return 7;
  }

  levelLabel(lv) {
    if (this.metric === 'focus') {
      const focusLabels = [
        '',
        tr('轻度专注', 'Light focus'),
        tr('稳步推进', 'Steady'),
        tr('接近目标', 'Near goal'),
        tr('达成目标', 'Goal met'),
        tr('状态极佳', 'Strong'),
        tr('深度专注', 'Deep focus'),
        tr('高能心流', 'Flow state'),
      ];
      return focusLabels[lv] || '';
    }
    if (this.metric === 'workout') {
      const workoutLabels = [
        '',
        tr('轻量热身', 'Light'),
        tr('基础训练', 'Moderate'),
        tr('稳步推进', 'Solid'),
        tr('完成目标', 'On target'),
        tr('进阶强度', 'Strong'),
        tr('高强度训练', 'Intense'),
        tr('极限突破', 'Peak'),
      ];
      return workoutLabels[lv] || '';
    }
    if (this.metric === 'weight') {
      const weightLabels = [
        '',
        tr('明显偏轻', 'Well below'),
        tr('偏轻', 'Below'),
        tr('略轻', 'Slightly below'),
        tr('接近基准', 'Near baseline'),
        tr('略重', 'Slightly above'),
        tr('偏重', 'Above'),
        tr('明显偏重', 'Well above'),
      ];
      return weightLabels[lv] || '';
    }
    const labels = [
      '',
      tr('明显偏少', 'Very low'),
      tr('偏少', 'Low'),
      tr('略少', 'Slightly low'),
      tr('合适', 'On target'),
      tr('略多', 'Slightly high'),
      tr('偏多', 'High'),
      tr('超标', 'Over'),
    ];
    return labels[lv] || '';
  }

  renderLegend(view) {
    const isFocus = this.metric === 'focus';
    const isWorkout = this.metric === 'workout';
    const isWeight = this.metric === 'weight';
    const legend = view.createDiv({ cls: 'mj-cal-legend' });
    legend.createSpan({
      text: isFocus ? tr('轻度', 'Light') : isWorkout ? tr('轻量', 'Light') : isWeight ? tr('偏轻', 'Lower') : tr('偏少', 'Low'),
    });
    for (const i of [1, 2, 3]) {
      const cell = legend.createDiv({ cls: `mj-heat-cell lv${i}` });
      cell.title = this.levelLabel(i);
    }
    legend.createSpan({
      cls: 'mj-legend-mid',
      text: isFocus || isWorkout ? tr('达标', 'Goal') : isWeight ? tr('基准', 'Base') : tr('合适', 'Target'),
    });
    const c4 = legend.createDiv({ cls: 'mj-heat-cell lv4' });
    c4.title = this.levelLabel(4);
    legend.createSpan({
      cls: 'mj-legend-mid',
      text: isFocus ? tr('深度', 'Deep') : isWorkout ? tr('高强度', 'High') : isWeight ? tr('偏重', 'Higher') : tr('偏多', 'High'),
    });
    for (const i of [5, 6, 7]) {
      const cell = legend.createDiv({ cls: `mj-heat-cell lv${i}` });
      cell.title = this.levelLabel(i);
    }
  }

  render(dir) {
    this._gen += 1;
    const body = this.bodyEl;
    /*
     * 先复位再量高度。
     *
     * 上一次动画被打断时（连续点「全部补剂」这类筛选胶囊非常容易发生），
     * body.style.height 会停在某个固定像素上，配合 overflow:hidden 下半截
     * 直接被裁掉 —— 高度是写死的，滚动条也不会出现，看着就是「页面滑不动」。
     * 这里无条件清掉残留的高度和裁剪状态，再用自然高度做动画起点。
     */
    body.classList.remove('is-animating');
    body.style.height = '';
    const prevH = body.offsetHeight || 0;
    const oldView = this.currentView || null;
    if (this._clearTimer) {
      clearTimeout(this._clearTimer);
      this._clearTimer = null;
    }
    if (this._safetyTimer) {
      clearTimeout(this._safetyTimer);
      this._safetyTimer = null;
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
    const isSupps = this.metric === 'supps';
    view.className = `mj-view mj-view-${isSupps ? 'supps-' + this.mode : this.mode}`;
    if (isSupps) {
      if (this.mode === 'year') this.buildSuppsYear(view);
      else if (this.mode === 'trend') this.buildSuppsTrend(view);
      else this.buildSupps(view);
    } else if (this.mode === 'month') this.buildMonth(view);
    else if (this.mode === 'year') this.buildYear(view);
    else this.buildTrend(view);

    if (!oldView || !oldView.parentNode || isSupps) {
      if (oldView && oldView.parentNode) oldView.parentNode.removeChild(oldView);
      body.style.height = '';
      body.classList.remove('is-animating');
      body.appendChild(view);
      this.currentView = view;
      return;
    }

    const slide = this.mode === 'month' && wasMonth && (dir === 1 || dir === -1);
    body.classList.add('is-animating');
    body.style.height = `${prevH}px`;
    oldView.classList.add('mj-leaving');
    view.classList.add(slide ? (dir > 0 ? 'mj-from-right' : 'mj-from-left') : 'mj-fade');
    body.appendChild(view);

    requestAnimationFrame(() => {
      view.classList.remove('mj-from-right', 'mj-from-left', 'mj-fade');
      if (slide) oldView.classList.add(dir > 0 ? 'mj-to-left' : 'mj-to-right');
      else oldView.classList.add('mj-fade-out');
      body.style.height = `${view.offsetHeight}px`;
    });

    this.currentView = view;
    this._clearTimer = setTimeout(() => {
      if (oldView && oldView.parentNode) oldView.parentNode.removeChild(oldView);
      body.style.height = '';
      body.classList.remove('is-animating');
      this._clearTimer = null;
    }, 250);

    /*
     * 兜底：无论如何 700ms 后一定把高度和裁剪状态复位。
     *
     * 主定时器在「动画还没跑完就点了下一个筛选胶囊」时会被清掉，
     * 高度就永久停在固定像素上。有这一道保险，最坏也只是中间重叠一瞬，
     * 不会出现「页面滑不动、下半截内容永远看不到」。
     */
    this._safetyTimer = setTimeout(() => {
      if (this.bodyEl && this.bodyEl.isConnected) {
        this.bodyEl.style.height = '';
        this.bodyEl.classList.remove('is-animating');
      }
      this._safetyTimer = null;
    }, 700);
  }

  updateMetricBtn() {
    if (!this.metricBtnIco) return;
    const m = (this.metrics || []).find((x) => x.k === this.metric) || this.metrics[0];
    this.metricBtnIco.empty();
    iconTo(this.metricBtnIco, m.icon);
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
      iconTo(ic, m.icon);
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
        this.cursor = this.cursor.clone().subtract(12, 'months');
        this.render(0);
      },
      this.cursor.format('YYYY'),
      () => {
        this.cursor = this.cursor.clone().add(12, 'months');
        this.render(0);
      },
      tr('上一年', 'Previous year'),
      tr('下一年', 'Next year')
    );

    if (this.mode === 'month') {
      group(
        () => {
          this.cursor = this.cursor.clone().subtract(1, 'months');
          this.render(-1);
        },
        fmtMonthName(this.cursor),
        () => {
          this.cursor = this.cursor.clone().add(1, 'months');
          this.render(1);
        },
        tr('上一月', 'Previous month'),
        tr('下一月', 'Next month')
      );
    }
  }

  buildMonth(view) {
    const ws = this.plugin.settings.weekStart === 'monday' ? 1 : 0;
    const todayStr = moment().format('YYYY-MM-DD');
    const firstOfMonth = mdate(this.cursor.format('YYYY-MM') + '-01');
    const daysInMonth = firstOfMonth.daysInMonth();
    const lead = (firstOfMonth.day() - ws + 7) % 7;

    const head = view.createDiv({ cls: 'mj-cal-dow-row' });
    for (let i = 0; i < 7; i++) head.createDiv({ cls: 'mj-cal-dow', text: wdLabel((i + ws) % 7) });

    const grid = view.createDiv({ cls: 'mj-cal-grid' });
    for (let i = 0; i < lead; i++) grid.createDiv({ cls: 'mj-cal-cell is-blank' });

    const unit = ((this.metrics || []).find((m) => m.k === this.metric) || {}).unit || '';
    for (let d = 1; d <= daysInMonth; d++) {
      const ds = `${firstOfMonth.format('YYYY-MM')}-${String(d).padStart(2, '0')}`;
      const lv = this.level(ds);
      const cell = grid.createEl('button', { cls: `mj-cal-cell lv${lv}` });
      cell.createSpan({ cls: 'mj-cal-day', text: String(d) });
      if (ds === todayStr) cell.addClass('is-today');
      if (ds > todayStr) cell.addClass('is-future');
      const mv = this.metricValue(ds);
      if (mv != null) cell.createSpan({ cls: 'mj-cal-kcal', text: String(this.fmtMetric(mv)) });
      const lvTxt = this.levelLabel(lv);
      const label = mv != null ? `${ds}  ${this.fmtMetric(mv)} ${unit}${lvTxt ? ` · ${lvTxt}` : ''}` : `${ds}  ${tr('无记录', 'no log')}`;
      cell.title = label;
      cell.setAttribute('aria-label', label);
      cell.addEventListener('click', () => this.showDay(ds, cell));
    }

    const filled = lead + daysInMonth;
    const tail = (7 - (filled % 7)) % 7;
    for (let i = 0; i < tail; i++) grid.createDiv({ cls: 'mj-cal-cell is-blank' });

    this.renderLegend(view);

    this.detailEl = view.createDiv({ cls: 'mj-cal-detail' });
    this.detailEl.createDiv({
      cls: 'mj-cal-detail-hint',
      text: tr('点选某天查看明细；再点详情框跳转至当天笔记', 'Tap a day for details; tap the details to open that note'),
    });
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

      const isFocus = this.metric === 'focus';
      const isFitness = this.metric === 'weight' || this.metric === 'workout';
      const dayPayload = isFocus || isFitness ? await readDayPayload(this.app, this.plugin, ds) : null;
      const entries = isFocus || isFitness ? [] : await this.plugin.readDayEntries(ds);
      if (gen !== this._gen || !box.parentNode) return;
      const bodyEl = this.bodyEl;
      const h0 = bodyEl.offsetHeight;
      box.empty();

      if (isFitness) {
        const st = this.plugin.settings || DEFAULT_SETTINGS;
        const unit = st.fitnessWeightUnit === 'lb' ? 'lb' : 'kg';
        const toDispW = (kg) => (unit === 'lb' ? round1(num(kg) * 2.20462) : round1(num(kg)));
        const fit = normalizeFitness(dayPayload && dayPayload.fitness);
        const fStats = calcFitnessStats(fit);

        const head = box.createDiv({ cls: 'mj-cal-detail-head' });
        head.createDiv({ cls: 'mj-cal-detail-date', text: fmtDayTitle(ds) });
        head.createDiv({
          cls: 'mj-cal-detail-sum',
          text:
            fStats.weightKg != null
              ? `${tr('体重', 'Weight')} ${toDispW(fStats.weightKg)} ${unit}`
              : fStats.totalCount > 0
                ? tr(`完成 ${fStats.totalCount} 项训练`, `${fStats.totalCount} workout(s)`)
                : tr('休息日', 'Rest day'),
        });

        const nums = box.createDiv({ cls: 'mj-cal-detail-nums' });
        const fitPair = (label, val) => {
          const el = nums.createDiv({ cls: 'mj-cal-detail-num' });
          el.createDiv({ cls: 'mj-cal-detail-val', text: val });
          el.createDiv({ cls: 'mj-cal-detail-label', text: label });
        };
        fitPair(tr('训练项数', 'Workouts'), `${fStats.totalCount}${tr(' 项', '')}`);
        fitPair(tr('力量容量', 'Volume'), `${fStats.volume} ${unit}`);
        fitPair(tr('有氧时长', 'Cardio'), `${fStats.cardioMin} ${tr('分', 'm')}`);

        if (fit.workouts.length) {
          const list = box.createDiv({ cls: 'mj-cal-detail-list' });
          for (const w of fit.workouts) {
            const row = list.createDiv({ cls: 'mj-cal-detail-row' });
            row.createSpan({ cls: 'mj-cal-detail-time', text: w.time || '--:--' });
            row.createSpan({ cls: 'mj-cal-detail-type', text: w.kind === 'cardio' ? '🏃' : '🏋️' });
            row.createSpan({ cls: 'mj-cal-detail-names', text: w.name });
            const metricTxt =
              w.kind === 'cardio'
                ? `${round(w.durationMin)}${tr('分', 'm')}${w.distanceKm > 0 ? ` · ${round1(w.distanceKm)}km` : ''}`
                : w.weight > 0
                  ? `${round1(w.weight)}${unit} × ${w.sets}×${w.reps}`
                  : `${w.sets}×${w.reps}`;
            row.createSpan({ cls: 'mj-cal-detail-cal', text: metricTxt });
          }
        } else {
          box.createDiv({ cls: 'mj-cal-detail-hint', text: tr('当天暂无运动训练记录', 'No workouts logged on this day') });
        }
      } else if (isFocus) {
        const sessions = normalizeFocus(dayPayload && dayPayload.focus).sessions.filter((x) => !x.mode || x.mode === 'work');
        const totalMin = sessions.reduce((acc, x) => acc + num(x.minutes), 0);
        const focusGoal = this.metricTarget();
        const avgMin = sessions.length ? round(totalMin / sessions.length) : 0;
        const pct = focusGoal > 0 ? round((totalMin / focusGoal) * 100) : 0;

        const head = box.createDiv({ cls: 'mj-cal-detail-head' });
        head.createDiv({ cls: 'mj-cal-detail-date', text: fmtDayTitle(ds) });
        head.createDiv({
          cls: 'mj-cal-detail-sum',
          text: `${round(totalMin)} / ${round(focusGoal)} ${tr('分钟', 'min')}`,
        });

        const nums = box.createDiv({ cls: 'mj-cal-detail-nums' });
        const fPair = (label, val) => {
          const el = nums.createDiv({ cls: 'mj-cal-detail-num' });
          el.createDiv({ cls: 'mj-cal-detail-val', text: val });
          el.createDiv({ cls: 'mj-cal-detail-label', text: label });
        };
        fPair(tr('专注次数', 'Sessions'), `${sessions.length}${tr(' 次', '')}`);
        fPair(tr('单次均长', 'Avg len'), `${avgMin} ${tr('分', 'm')}`);
        fPair(tr('目标达成', 'Goal'), `${pct}%`);

        if (sessions.length) {
          const list = box.createDiv({ cls: 'mj-cal-detail-list' });
          for (const s of sessions) {
            const row = list.createDiv({ cls: 'mj-cal-detail-row' });
            const rangeTxt = s.start && s.end ? `${s.start}-${s.end}` : s.start || '--:--';
            row.createSpan({ cls: 'mj-cal-detail-time', text: rangeTxt });
            row.createSpan({ cls: 'mj-cal-detail-type', text: '🍅' });
            row.createSpan({ cls: 'mj-cal-detail-names', text: s.label || tr('专注时段', 'Focus session') });
            row.createSpan({ cls: 'mj-cal-detail-cal', text: `${round(s.minutes)} ${tr('分', 'm')}` });
          }
        } else {
          box.createDiv({ cls: 'mj-cal-detail-hint', text: tr('当天暂无番茄钟专注记录', 'No focus sessions logged on this day') });
        }
      } else {
        const t = sumTotals(entries);
        const tg = this.plugin.settings.targets;
        const st = this.plugin.settings;

        const head = box.createDiv({ cls: 'mj-cal-detail-head' });
        head.createDiv({ cls: 'mj-cal-detail-date', text: fmtDayTitle(ds) });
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
        pair(tr('碳水', 'Carbs'), t.carbs, tg.carbs);
        pair(tr('蛋白', 'Protein'), t.protein, tg.protein);
        pair(tr('脂肪', 'Fat'), t.fat, tg.fat);

        if (entries.length) {
          const list = box.createDiv({ cls: 'mj-cal-detail-list' });
          for (const e of entries.slice().sort(byTime)) {
            const row = list.createDiv({ cls: 'mj-cal-detail-row' });
            row.createSpan({ cls: 'mj-cal-detail-time', text: e.time || '--:--' });
            row.createSpan({ cls: 'mj-cal-detail-type', text: mealLabel(e.type) });
            row.createSpan({
              cls: 'mj-cal-detail-names',
              text: (e.items || []).map((i) => i.name).filter(Boolean).join(tr('、', ', ')) || '—',
            });
            row.createSpan({ cls: 'mj-cal-detail-cal', text: energyText(e.calories, st) });
          }
        } else {
          box.createDiv({ cls: 'mj-cal-detail-hint', text: tr('当天未记录（可在面板里切到这天补记）', 'Nothing logged (switch to this day in the panel to backfill)') });
        }
      }

      const jump = box.createSpan({ cls: 'mj-cal-detail-jump' });
      jump.setAttribute('aria-label', tr('打开当天笔记', 'Open note'));
      iconTo(jump, 'corner-right-up');
      box.classList.add('is-clickable');
      box.title = tr('点击打开当天笔记', 'Open this day\u2019s note');

      const h1 = bodyEl.offsetHeight;
      bodyEl.classList.add('is-animating');
      bodyEl.style.height = `${h0}px`;
      requestAnimationFrame(() => {
        bodyEl.style.height = `${h1}px`;
      });
      setTimeout(() => {
        bodyEl.style.height = '';
        bodyEl.classList.remove('is-animating');
      }, 240);

      playDetailIn(box);
    } catch (e) {
      box.empty();
      box.createDiv({ cls: 'mj-cal-detail-hint', text: tr('读取失败：', 'Read failed: ') + errMsg(e) });
      playDetailIn(box);
    }
  }

  async openDayFile(ds) {
    if (!ds) return;
    const path = this.plugin.dayPath(ds);
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!file || !(file instanceof TFile)) {
      notify(tr('这天还没有记录文件', 'No note for this day yet'));
      return;
    }
    this.close();
    const leaf = this.app.workspace.getLeaf(false);
    if (leaf && leaf.openFile) leaf.openFile(file);
  }

  buildTrend(view) {
    const list = this.metrics || [];
    const meta = list.find((m) => m.k === this.metric) || list[0];
    const range = this.range || 30;
    const ranges = [7, 30, 90];

    const seg = view.createDiv({ cls: 'mj-seg mj-seg-range' });
    ranges.forEach((r, idx) => {
      const b = seg.createEl('button', { cls: `mj-seg-btn${range === r ? ' is-active' : ''}`, text: tr(`${r} 天`, `${r} days`) });
      b.addEventListener('click', () => {
        if (this.range === r) return;
        this.range = r;
        moveRangeThumb(idx);
        seg.findAll('.mj-seg-btn').forEach((x) => x.toggleClass('is-active', x === b));
        setTimeout(() => this.render(0), 180);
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
    if (this.metric === 'weight') {
      const latest = recorded.length ? recorded[recorded.length - 1].v : 0;
      const minW = recorded.length ? Math.min(...recorded.map((p) => p.v)) : 0;
      stat(tr('最新体重', 'Latest'), recorded.length ? this.fmtMetric(latest) : '—', recorded.length ? unitTxt : '');
      stat(tr('区间最低', 'Lowest'), recorded.length ? this.fmtMetric(minW) : '—', recorded.length ? unitTxt : '');
      stat(tr('区间最高', 'Highest'), recorded.length ? this.fmtMetric(peak) : '—', recorded.length ? unitTxt : '');
    } else {
      stat(tr('有效日均', 'Daily avg'), this.fmtMetric(avg), unitTxt);
      stat(tr('最高单日', 'Peak day'), this.fmtMetric(peak), unitTxt);
      stat(tr('记录天数', 'Days logged'), recorded.length, tr(' 天', ''));
    }

    const W = 480;
    const H = 165;
    const PADX = 14;
    const PADY = 16;
    const target = this.metricTarget();
    let minV = 0;
    let maxV = 1;
    if (this.metric === 'weight' && recorded.length) {
      const vals = recorded.map((p) => p.v);
      if (target > 0) vals.push(target);
      const lo = Math.min(...vals);
      const hi = Math.max(...vals);
      const pad = Math.max(1, (hi - lo) * 0.3);
      minV = Math.max(0, lo - pad);
      maxV = hi + pad;
    } else {
      const minRaw = recorded.length ? Math.min(...recorded.map((p) => p.v), target > 0 ? target : Infinity) : 0;
      minV = minRaw > 0 && Number.isFinite(minRaw) ? minRaw * 0.72 : 0;
      maxV = Math.max(peak, target, minV + 1, 1) * 1.06;
    }
    const spanV = Math.max(1, maxV - minV);
    const x = (i) => PADX + (i * (W - PADX * 2)) / Math.max(1, pts.length - 1);
    const y = (v) => H - PADY - (Math.max(0, v - minV) / spanV) * (H - PADY * 2);

    const topBar = view.createDiv({ cls: 'mj-trend-bar-top' });
    this.trendLabelEl = topBar.createDiv({ cls: 'mj-trend-pick', text: tr('在图表上滑动查看每日数值', 'Slide across the chart to inspect') });
    const lgd = topBar.createDiv({ cls: 'mj-trend-legend' });
    lgd.createSpan({ text: tr('— 实测', '— logged') });
    lgd.createSpan({ text: tr('--- 漏记 / 目标', '--- gap / target') });

    const chart = view.createDiv({ cls: 'mj-trend-chart' });
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('class', 'mj-trend-svg');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', meta.label);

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

    const segments = [];
    let curSeg = [];
    let lastValid = null;

    pts.forEach((p, i) => {
      if (p.has) {
        const node = { i, px: x(i), py: y(p.v) };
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
      if (segNodes.length < 2) return;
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
    });

    const cursorLine = document.createElementNS(NS, 'line');
    cursorLine.setAttribute('y1', String(PADY - 6));
    cursorLine.setAttribute('y2', String(H - PADY));
    cursorLine.setAttribute('class', 'mj-trend-cursor');
    svg.appendChild(cursorLine);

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
      const dateTxt = fmtMonthDay(p.ds);
      if (!p.has) {
        this.trendLabelEl.textContent = `${dateTxt}  ${tr('未记录', 'not logged')}`;
      } else {
        const shownVal = this.fmtMetric(p.v);
        const shownTarget = this.fmtMetric(target);
        const diff = shownVal - shownTarget;
        let diffTxt = '';
        if (shownTarget > 0) {
          if (Math.abs(diff) <= shownTarget * 0.08) diffTxt = tr(' · 达标', ' · on target');
          else if (diff > 0) diffTxt = tr(` · 超 ${diff} ${meta.unit}`, ` · +${diff} ${meta.unit}`);
          else diffTxt = tr(` · 差 ${Math.abs(diff)} ${meta.unit}`, ` · −${Math.abs(diff)} ${meta.unit}`);
        }
        this.trendLabelEl.textContent = `${dateTxt}  ${shownVal} ${meta.unit}${diffTxt}`;
      }
    };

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
    axis.createSpan({ text: fmtMonthDay(pts[0].ds) });
    axis.createSpan({ text: `${tr('目标', 'Target')} ${this.fmtMetric(target)} ${meta.unit}` });
    axis.createSpan({ text: fmtMonthDay(pts[pts.length - 1].ds) });
  }

  buildYear(view) {
    const weeks = 52;
    const unit = ((this.metrics || []).find((m) => m.k === this.metric) || {}).unit || '';
    const ws = this.plugin.settings.weekStart === 'monday' ? 1 : 0;
    const todayStr = moment().format('YYYY-MM-DD');
    const offset = ((moment().day() - ws + 7) % 7) + (weeks - 1) * 7;

    const wrap = view.createDiv({ cls: 'mj-heat' });
    const monthsRow = wrap.createDiv({ cls: 'mj-heat-months' });
    const body = wrap.createDiv({ cls: 'mj-heat-body' });
    const wd = body.createDiv({ cls: 'mj-heat-weekdays' });
    for (let i = 0; i < 7; i++) {
      wd.createDiv({ cls: 'mj-heat-wd', text: i % 2 === 1 ? wdTiny((i + ws) % 7) : '' });
    }
    const grid = body.createDiv({ cls: 'mj-heat-grid' });

    let lastMonth = -1;
    for (let w = 0; w < weeks; w++) {
      const firstDay = moment().subtract(offset - w * 7, 'days');
      const cell = monthsRow.createDiv({ cls: 'mj-heat-month' });
      if (firstDay.month() !== lastMonth) {
        cell.textContent = fmtMonthName(firstDay);
        lastMonth = firstDay.month();
      }
      const col = grid.createDiv({ cls: 'mj-heat-week' });
      for (let i = 0; i < 7; i++) {
        const d = moment().subtract(offset - (w * 7 + i), 'days');
        const ds = d.format('YYYY-MM-DD');
        const lv = this.level(ds);
        const c = col.createDiv({ cls: `mj-heat-cell lv${lv}` });
        if (ds === todayStr) c.addClass('is-today');
        if (ds > todayStr) c.addClass('is-future');
        const mv = this.metricValue(ds);
        const lvTxt = this.levelLabel(lv);
        c.title = mv != null ? `${ds}  ${this.fmtMetric(mv)} ${unit}${lvTxt ? ` · ${lvTxt}` : ''}` : `${ds}  ${tr('无记录', 'no log')}`;
      }
    }

    wrap.scrollLeft = wrap.scrollWidth;
    setTimeout(() => {
      wrap.scrollLeft = wrap.scrollWidth;
    }, 0);

    this.renderLegend(view);
  }

  renderSuppPills(view, names) {
    if (this.selectedSupp !== 'all' && names.indexOf(this.selectedSupp) < 0) {
      this.selectedSupp = 'all';
    }
    const bar = view.createDiv({ cls: 'mj-supp-filter' });
    const opts = [['all', tr('全部打卡', 'All check-ins')]].concat(names.map((n) => [n, n]));
    for (const [k, label] of opts) {
      const btn = bar.createEl('button', {
        cls: `mj-supp-pill${this.selectedSupp === k ? ' is-active' : ''}`,
        text: label,
        attr: { type: 'button' },
      });
      btn.addEventListener('click', () => {
        if (this.selectedSupp === k) return;
        this.selectedSupp = k;
        this.render(0);
      });
    }
    return this.selectedSupp === 'all' ? names : [this.selectedSupp];
  }

  buildSupps(view) {
    const allNames = this.plugin.supplementNames();
    if (!allNames.length) {
      view.createDiv({
        cls: 'mj-empty',
        text: tr('还没有配置补剂清单，请前往「设置 → 饮食设置 → 补剂清单」添加。', 'No supplements configured yet. Add them in Settings → Diet → Supplements.'),
      });
      return;
    }

    const shownNames = this.renderSuppPills(view, allNames);
    const ym = this.cursor.format('YYYY-MM');
    const firstOfMonth = mdate(`${ym}-01`);
    const daysInMonth = firstOfMonth.daysInMonth();
    const todayStr = moment().format('YYYY-MM-DD');
    const isCurrentMonth = ym === todayStr.slice(0, 7);
    const tones = ['sage', 'sky', 'rose', 'amber', 'plum'];

    const list = view.createDiv({ cls: 'mj-dotit-list' });

    shownNames.forEach((suppName) => {
      const idx = Math.max(0, allNames.indexOf(suppName));
      const tone = tones[idx % tones.length];
      const card = list.createDiv({ cls: `mj-dotit-card mj-dotit-${tone}` });

      const spine = card.createDiv({ cls: 'mj-dotit-spine' });
      spine.createSpan({ cls: 'mj-dotit-hole' });
      spine.createSpan({ cls: 'mj-dotit-hole' });

      const main = card.createDiv({ cls: 'mj-dotit-main' });
      const head = main.createDiv({ cls: 'mj-dotit-head' });
      head.createSpan({ cls: 'mj-dotit-title', text: suppName });
      const countEl = head.createSpan({ cls: 'mj-dotit-count' });

      const dotRefs = [];
      const countDays = () => {
        let total = 0;
        for (let d = 1; d <= daysInMonth; d++) {
          const ds = `${ym}-${pad2(d)}`;
          const row = this.data[ds];
          if (row && row.supps && row.supps[suppName]) total++;
        }
        return total;
      };
      const syncCount = () => {
        const c = countDays();
        const stInfo = calcHabitStreaks(this.data, [suppName], todayStr)[suppName] || { current: 0, best: 0 };
        const streakTxt = stInfo.current > 0 ? tr(` · 🔥 ${stInfo.current}天`, ` · 🔥 ${stInfo.current}d`) : '';
        countEl.textContent = tr(`✓ ${c} 天`, `✓ ${c} ${c === 1 ? 'day' : 'days'}`) + streakTxt;
        if (stInfo.best > 0) {
          countEl.title = tr(`当前连胜 ${stInfo.current} 天 · 历史最长 ${stInfo.best} 天`, `Current streak: ${stInfo.current}d · Best: ${stInfo.best}d`);
        }
      };

      const paintDot = (btn, on, isFuture) => {
        btn.toggleClass('is-on', !!on);
        btn.toggleClass('is-missed', !on && !isFuture);
        btn.textContent = isFuture ? '' : on ? '✓' : '×';
      };

      const toggleDate = async (ds, dotBtn) => {
        if (ds > todayStr) return;
        dotBtn.disabled = true;
        try {
          const onNow = await this.plugin.toggleSupp(suppName, ds);
          if (!this.data[ds]) this.data[ds] = { calories: 0, carbs: 0, protein: 0, fat: 0, water: 0, supps: {} };
          if (!this.data[ds].supps) this.data[ds].supps = {};
          this.data[ds].supps[suppName] = !!onNow;
          for (const ref of dotRefs) {
            if (ref.ds === ds) paintDot(ref.btn, !!onNow, false);
          }
          if (ds === todayStr && todayPillDot) {
            todayPillDot.toggleClass('is-on', !!onNow);
            todayPillDot.textContent = onNow ? '✓' : '×';
          }
          syncCount();
          playUiSound(onNow ? 'check' : 'uncheck');
          this.plugin.refreshDashboard();
        } catch (err) {
          notify(tr('打卡失败：', 'Check-in failed: ') + errMsg(err), 4000);
        } finally {
          dotBtn.disabled = false;
        }
      };

      const renderHalf = (startDay, endDay, numBelow) => {
        const rowEl = main.createDiv({ cls: `mj-dotit-row${numBelow ? ' is-below' : ''}` });
        for (let d = startDay; d <= endDay; d++) {
          const ds = `${ym}-${pad2(d)}`;
          const isFuture = ds > todayStr;
          const isToday = ds === todayStr;
          const isOn = !!(this.data[ds] && this.data[ds].supps && this.data[ds].supps[suppName]);

          const cell = rowEl.createDiv({ cls: `mj-dotit-cell${isToday ? ' is-today' : ''}` });
          if (!numBelow) cell.createSpan({ cls: 'mj-dotit-num', text: String(d) });

          const dotBtn = cell.createEl('button', {
            cls: `mj-dotit-dot${isToday ? ' is-today' : ''}${isFuture ? ' is-future' : ''}`,
            attr: { type: 'button', 'aria-label': `${suppName} ${ds}` },
          });
          paintDot(dotBtn, isOn, isFuture);
          dotBtn.title = isFuture
            ? ds
            : `${ds} · ${isOn ? tr('✓ 已吃（点击取消）', '✓ Taken (click to undo)') : tr('× 未吃（点击打卡）', '× Missed (click to check in)')}`;
          if (isFuture) dotBtn.disabled = true;
          else dotBtn.addEventListener('click', () => toggleDate(ds, dotBtn));
          dotRefs.push({ ds, btn: dotBtn });

          if (numBelow) cell.createSpan({ cls: 'mj-dotit-num', text: String(d) });
        }
      };

      renderHalf(1, Math.min(16, daysInMonth), false);
      if (daysInMonth > 16) renderHalf(17, daysInMonth, true);

      const foot = main.createDiv({ cls: 'mj-dotit-foot' });
      const legend = foot.createDiv({ cls: 'mj-dotit-legend' });
      const l1 = legend.createSpan({ cls: 'mj-dotit-lg-item' });
      l1.createSpan({ cls: 'mj-dotit-lg-dot is-on', text: '✓' });
      l1.createSpan({ text: tr('已吃', 'Taken') });
      const l2 = legend.createSpan({ cls: 'mj-dotit-lg-item' });
      l2.createSpan({ cls: 'mj-dotit-lg-dot', text: '×' });
      l2.createSpan({ text: tr('未吃', 'Missed') });

      let todayPillDot = null;
      if (isCurrentMonth) {
        const todayOn = !!(this.data[todayStr] && this.data[todayStr].supps && this.data[todayStr].supps[suppName]);
        const todayBtn = foot.createEl('button', { cls: 'mj-dotit-today-btn', attr: { type: 'button' } });
        todayBtn.createSpan({ text: tr('今日', 'Today') });
        todayPillDot = todayBtn.createSpan({
          cls: `mj-dotit-today-dot${todayOn ? ' is-on' : ''}`,
          text: todayOn ? '✓' : '×',
        });
        todayBtn.addEventListener('click', () => toggleDate(todayStr, todayBtn));
      }

      syncCount();
    });
  }

  buildSuppsYear(view) {
    const allNames = this.plugin.supplementNames();
    if (!allNames.length) {
      view.createDiv({
        cls: 'mj-empty',
        text: tr('还没有配置补剂清单，请前往「设置 → 饮食设置 → 补剂清单」添加。', 'No supplements configured yet.'),
      });
      return;
    }
    const shownNames = this.renderSuppPills(view, allNames);
    const year = this.cursor.year();
    const todayStr = moment().format('YYYY-MM-DD');
    const tones = ['sage', 'sky', 'rose', 'amber', 'plum'];
    const list = view.createDiv({ cls: 'mj-dotit-list' });

    shownNames.forEach((suppName) => {
      const idx = Math.max(0, allNames.indexOf(suppName));
      const card = list.createDiv({ cls: `mj-dotit-card mj-dotit-${tones[idx % tones.length]}` });
      const spine = card.createDiv({ cls: 'mj-dotit-spine' });
      spine.createSpan({ cls: 'mj-dotit-hole' });
      spine.createSpan({ cls: 'mj-dotit-hole' });

      const main = card.createDiv({ cls: 'mj-dotit-main' });
      let yearTaken = 0;
      const monthRows = [];
      for (let m = 1; m <= 12; m++) {
        const ym = `${year}-${pad2(m)}`;
        const dim = mdate(`${ym}-01`).daysInMonth();
        let taken = 0;
        let elapsed = 0;
        for (let d = 1; d <= dim; d++) {
          const ds = `${ym}-${pad2(d)}`;
          if (ds > todayStr) continue;
          elapsed++;
          const row = this.data[ds];
          if (row && row.supps && row.supps[suppName]) taken++;
        }
        yearTaken += taken;
        monthRows.push({ m, taken, elapsed, dim });
      }

      const head = main.createDiv({ cls: 'mj-dotit-head' });
      head.createSpan({ cls: 'mj-dotit-title', text: suppName });
      head.createSpan({ cls: 'mj-dotit-count', text: tr(`全年 ✓ ${yearTaken} 天`, `${yearTaken} days in ${year}`) });

      const grid = main.createDiv({ cls: 'mj-dotit-year-grid' });
      for (const mr of monthRows) {
        const cell = grid.createDiv({ cls: 'mj-dotit-ym-cell' });
        cell.createDiv({ cls: 'mj-dotit-ym-lbl', text: tr(`${mr.m}月`, MON_EN[mr.m - 1]) });
        const pct = mr.elapsed > 0 ? Math.round((mr.taken / mr.elapsed) * 100) : 0;
        const bar = cell.createDiv({ cls: 'mj-dotit-ym-bar' });
        const fill = bar.createDiv({ cls: 'mj-dotit-ym-fill' });
        fill.style.width = `${pct}%`;
        cell.createDiv({ cls: 'mj-dotit-ym-val', text: mr.elapsed > 0 ? `✓ ${mr.taken}/${mr.elapsed}` : '—' });
      }
    });
  }

  buildSuppsTrend(view) {
    const allNames = this.plugin.supplementNames();
    if (!allNames.length) {
      view.createDiv({
        cls: 'mj-empty',
        text: tr('还没有配置补剂清单，请前往「设置 → 饮食设置 → 补剂清单」添加。', 'No supplements configured yet.'),
      });
      return;
    }
    const shownNames = this.renderSuppPills(view, allNames);
    const today = moment();
    const tones = ['sage', 'sky', 'rose', 'amber', 'plum'];
    const list = view.createDiv({ cls: 'mj-dotit-list' });

    shownNames.forEach((suppName) => {
      const idx = Math.max(0, allNames.indexOf(suppName));
      const card = list.createDiv({ cls: `mj-dotit-card mj-dotit-${tones[idx % tones.length]}` });
      const spine = card.createDiv({ cls: 'mj-dotit-spine' });
      spine.createSpan({ cls: 'mj-dotit-hole' });
      spine.createSpan({ cls: 'mj-dotit-hole' });

      const main = card.createDiv({ cls: 'mj-dotit-main' });
      let taken30 = 0;
      let streak = 0;
      let streakBroken = false;
      const recent14 = [];

      for (let i = 0; i < 30; i++) {
        const ds = today.clone().subtract(i, 'days').format('YYYY-MM-DD');
        const on = !!(this.data[ds] && this.data[ds].supps && this.data[ds].supps[suppName]);
        if (on) taken30++;
        if (!streakBroken) {
          if (on) streak++;
          else if (i > 0) streakBroken = true;
        }
        if (i < 14) recent14.unshift({ ds, day: Number(ds.slice(8, 10)), on });
      }

      const pct = Math.round((taken30 / 30) * 100);
      const head = main.createDiv({ cls: 'mj-dotit-head' });
      head.createSpan({ cls: 'mj-dotit-title', text: suppName });
      head.createSpan({
        cls: 'mj-dotit-count',
        text: tr(`近 30 天 ✓ ${taken30}/30（${pct}%）· 连续 ${streak} 天`, `30d ✓ ${taken30}/30 (${pct}%) · ${streak}d streak`),
      });

      const rowEl = main.createDiv({ cls: 'mj-dotit-row mj-dotit-row-14' });
      for (const item of recent14) {
        const cell = rowEl.createDiv({ cls: 'mj-dotit-cell' });
        cell.createSpan({ cls: 'mj-dotit-num', text: String(item.day) });
        const dot = cell.createSpan({
          cls: `mj-dotit-dot${item.on ? ' is-on' : ' is-missed'}`,
          text: item.on ? '✓' : '×',
        });
        dot.title = `${item.ds} · ${item.on ? tr('✓ 已吃', '✓ Taken') : tr('× 未吃', '× Missed')}`;
      }
    });
  }

  onClose() {
    this.closeMetricMenu();
    this.contentEl.empty();
  }
}

/* ==================================================================
 * MODULE: POMODORO FOCUS（专注番茄钟独立模块）
 * 自包含状态机、桌面状态栏同步与面板卡片渲染，桌面端与 iOS BRAT 双兼容。
 * 灵感参考：PomoBar (MIT) 状态栏极简交互、Minidoro (MIT) 圆环进度视觉。
 * ================================================================== */

function formatCountdown(ms) {
  const totalSec = Math.max(0, Math.ceil(num(ms) / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${pad2(min)}:${pad2(sec)}`;
}

class PomodoroController {
  constructor(plugin) {
    this.plugin = plugin;
    this.mode = 'work'; // 'work' | 'short' | 'long'
    this.status = 'idle'; // 'idle' | 'running' | 'paused'
    this.remainingMs = this.durationFor('work');
    this.endAt = 0;
    this.startedAt = '';
    this.taskLabel = '';
    this.completedInCycle = 0;
    this._timer = null;
    this._listeners = new Set();
    this.statusBarEl = null;
  }

  isEnabled() {
    const mods = this.plugin && this.plugin.settings && this.plugin.settings.modules;
    return !mods || mods.pomodoro !== false;
  }

  durationFor(mode) {
    const s = (this.plugin && this.plugin.settings) || DEFAULT_SETTINGS;
    const min =
      mode === 'short'
        ? Math.max(1, Math.min(60, num(s.pomodoroShortMin) || 5))
        : mode === 'long'
          ? Math.max(1, Math.min(90, num(s.pomodoroLongMin) || 15))
          : Math.max(1, Math.min(180, num(s.pomodoroWorkMin) || 25));
    return min * 60 * 1000;
  }

  totalMs() {
    return this.durationFor(this.mode);
  }

  progress() {
    const total = this.totalMs();
    if (total <= 0) return 0;
    return Math.max(0, Math.min(1, 1 - this.remainingMs / total));
  }

  onChange(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  emit() {
    this.syncStatusBar();
    for (const fn of Array.from(this._listeners)) {
      try {
        fn(this);
      } catch (e) {
        /* ignore */
      }
    }
  }

  attachStatusBar(el) {
    this.statusBarEl = el;
    if (!el) return;
    el.addClass('mj-pomo-status');
    el.addEventListener('click', () => {
      if (!this.isEnabled()) return;
      if (this.status === 'running') this.pause();
      else if (this.status === 'paused') this.start();
      else this.plugin.activateView();
    });
    el.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      this.plugin.activateView();
    });
    this.syncStatusBar();
  }

  syncStatusBar() {
    const el = this.statusBarEl;
    if (!el) return;
    if (!this.isEnabled() || this.status === 'idle') {
      el.empty();
      el.removeClass('is-running', 'is-paused', 'is-visible');
      return;
    }
    const ico = this.mode === 'work' ? '🍅' : '☕';
    el.textContent = `${ico} ${formatCountdown(this.remainingMs)}`;
    el.title =
      this.status === 'running'
        ? tr('点击暂停番茄钟（右键打开面板）', 'Click to pause Pomodoro (right-click to open dashboard)')
        : tr('点击继续番茄钟（右键打开面板）', 'Click to resume Pomodoro (right-click to open dashboard)');
    el.addClass('is-visible');
    el.toggleClass('is-running', this.status === 'running');
    el.toggleClass('is-paused', this.status === 'paused');
  }

  setMode(mode) {
    if (mode !== 'work' && mode !== 'short' && mode !== 'long') return;
    this._clearTimer();
    this.mode = mode;
    this.status = 'idle';
    this.remainingMs = this.durationFor(mode);
    this.endAt = 0;
    this.startedAt = '';
    this.emit();
  }

  syncIdleDuration() {
    if (this.status === 'idle') {
      this.remainingMs = this.durationFor(this.mode);
      this.emit();
    }
  }

  start() {
    if (!this.isEnabled()) return;
    if (this.status === 'running') return;
    if (this.remainingMs <= 0) this.remainingMs = this.durationFor(this.mode);
    if (this.status === 'idle') this.startedAt = moment().format('HH:mm');
    this.status = 'running';
    this.endAt = Date.now() + this.remainingMs;
    this._clearTimer();
    this._timer = window.setInterval(() => this._tick(), 500);
    playUiSound('tick');
    this.emit();
  }

  pause() {
    if (this.status !== 'running') return;
    this.remainingMs = Math.max(0, this.endAt - Date.now());
    this._clearTimer();
    this.status = 'paused';
    this.endAt = 0;
    playUiSound('uncheck');
    this.emit();
  }

  toggle() {
    if (this.status === 'running') this.pause();
    else this.start();
  }

  reset() {
    this._clearTimer();
    this.status = 'idle';
    this.remainingMs = this.durationFor(this.mode);
    this.endAt = 0;
    this.startedAt = '';
    playUiSound('uncheck');
    this.emit();
  }

  skip() {
    this._clearTimer();
    const nextMode = this._nextMode(false);
    this.mode = nextMode;
    this.status = 'idle';
    this.remainingMs = this.durationFor(nextMode);
    this.endAt = 0;
    this.startedAt = '';
    playUiSound('tick');
    this.emit();
  }

  _nextMode(wasCompletedWork) {
    const s = (this.plugin && this.plugin.settings) || DEFAULT_SETTINGS;
    const every = Math.max(2, Math.min(8, round(num(s.pomodoroLongEvery)) || 4));
    if (this.mode === 'work') {
      if (wasCompletedWork && this.completedInCycle > 0 && this.completedInCycle % every === 0) return 'long';
      return 'short';
    }
    return 'work';
  }

  _tick() {
    if (this.status !== 'running') return;
    const left = Math.max(0, this.endAt - Date.now());
    this.remainingMs = left;
    if (left <= 0) {
      this._complete();
      return;
    }
    this.emit();
  }

  async _complete() {
    this._clearTimer();
    const finishedMode = this.mode;
    const mins = Math.max(1, Math.round(this.durationFor(finishedMode) / 60000));
    const startStr = this.startedAt || moment().subtract(mins, 'minutes').format('HH:mm');
    const endStr = moment().format('HH:mm');
    const label = String(this.taskLabel || '').trim();
    const s = (this.plugin && this.plugin.settings) || DEFAULT_SETTINGS;

    this.status = 'idle';
    this.endAt = 0;
    this.startedAt = '';

    if (finishedMode === 'work') {
      this.completedInCycle += 1;
      if (s.pomodoroSound !== false) playUiSound('bloom');
      try {
        await this.plugin.logFocusSession({
          id: `pomo_${Date.now()}`,
          start: startStr,
          end: endStr,
          minutes: mins,
          label,
          mode: 'work',
        });
      } catch (e) {
        console.error('[meal-journal] save focus session failed', e);
      }
      notify(
        label
          ? tr(`🍅 完成专注「${truncate(label, 18)}」（${mins} 分钟）`, `🍅 Focus done: "${truncate(label, 18)}" (${mins}m)`)
          : tr(`🍅 完成 1 个番茄专注（${mins} 分钟）`, `🍅 Completed 1 focus session (${mins}m)`),
        3200
      );
      const next = this._nextMode(true);
      this.mode = next;
      this.remainingMs = this.durationFor(next);
      this.emit();
      if (s.pomodoroAutoBreak) this.start();
    } else {
      if (s.pomodoroSound !== false) playUiSound('check');
      notify(tr('☕ 休息结束，准备开始下一轮专注', '☕ Break is over — ready for the next session'), 2600);
      this.mode = 'work';
      this.remainingMs = this.durationFor('work');
      this.emit();
    }
  }

  _clearTimer() {
    if (this._timer) {
      window.clearInterval(this._timer);
      this._timer = null;
    }
  }

  destroy() {
    this._clearTimer();
    this._listeners.clear();
    if (this.statusBarEl) {
      this.statusBarEl.empty();
      this.statusBarEl = null;
    }
  }
}

function renderPomodoroCard(parent, plugin, dayData, curDate) {
  const ctrl = plugin.pomodoro;
  if (!ctrl || !ctrl.isEnabled()) return null;

  const sessions = (dayData && dayData.focus && Array.isArray(dayData.focus.sessions) ? dayData.focus.sessions : []).filter(
    (x) => !x.mode || x.mode === 'work'
  );
  const totalMin = sessions.reduce((acc, x) => acc + num(x.minutes), 0);

  const card = parent.createDiv({ cls: 'mj-pomo-card' });

  // 顶栏
  const head = card.createDiv({ cls: 'mj-pomo-head' });
  const title = head.createDiv({ cls: 'mj-pomo-title' });
  const ico = title.createSpan({ cls: 'mj-pomo-ico' });
  iconTo(ico, 'clock');
  title.createSpan({ text: tr('专注番茄钟', 'Pomodoro focus') });

  const badge = head.createSpan({
    cls: `mj-pomo-badge${sessions.length ? ' has-focus' : ''}`,
    text: sessions.length ? `🍅 ${sessions.length} · ${round(totalMin)}m` : `0m`,
  });
  badge.title = tr('当日已完成的专注次数与总分钟数', 'Completed focus sessions & minutes on this day');

  // 模式胶囊条
  const modesRow = card.createDiv({ cls: 'mj-pomo-modes' });
  const modeBtns = {};
  const modeDefs = [
    ['work', tr('专注', 'Focus')],
    ['short', tr('短休', 'Short')],
    ['long', tr('长休', 'Long')],
  ];
  for (const [mKey, mLabel] of modeDefs) {
    const b = modesRow.createEl('button', {
      cls: 'mj-pomo-mode-btn',
      text: mLabel,
      attr: { type: 'button' },
    });
    b.addEventListener('click', () => {
      if (ctrl.mode === mKey && ctrl.status === 'idle') return;
      ctrl.setMode(mKey);
    });
    modeBtns[mKey] = b;
  }

  // 主体：左圆环 + 右倒计时与状态
  const main = card.createDiv({ cls: 'mj-pomo-main' });
  const ringWrap = main.createDiv({ cls: 'mj-pomo-ring-wrap' });
  const ns = 'http://www.w3.org/2000/svg';
  const r = 30;
  const c = 2 * Math.PI * r;
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 72 72');
  svg.setAttribute('class', 'mj-pomo-ring');
  const track = document.createElementNS(ns, 'circle');
  track.setAttribute('cx', '36');
  track.setAttribute('cy', '36');
  track.setAttribute('r', String(r));
  track.setAttribute('class', 'mj-pomo-track');
  svg.appendChild(track);
  const prog = document.createElementNS(ns, 'circle');
  prog.setAttribute('cx', '36');
  prog.setAttribute('cy', '36');
  prog.setAttribute('r', String(r));
  prog.setAttribute('class', 'mj-pomo-prog');
  prog.setAttribute('stroke-dasharray', `${c.toFixed(2)} ${c.toFixed(2)}`);
  prog.setAttribute('stroke-dashoffset', c.toFixed(2));
  svg.appendChild(prog);
  ringWrap.appendChild(svg);
  const ringCenter = ringWrap.createSpan({ cls: 'mj-pomo-ring-ico', text: '🍅' });

  const info = main.createDiv({ cls: 'mj-pomo-info' });
  const clockEl = info.createDiv({ cls: 'mj-pomo-clock', text: formatCountdown(ctrl.remainingMs) });
  const stateEl = info.createDiv({ cls: 'mj-pomo-state' });

  // 轻量任务输入
  const taskInput = card.createEl('input', {
    cls: 'mj-pomo-task',
    attr: {
      type: 'text',
      placeholder: tr('当前专注任务（选填，回车开始）', 'Focus task (optional, press Enter to start)'),
      maxlength: '60',
    },
  });
  taskInput.value = ctrl.taskLabel || '';
  taskInput.addEventListener('input', () => {
    ctrl.taskLabel = taskInput.value;
  });
  taskInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      ctrl.taskLabel = taskInput.value;
      if (ctrl.status !== 'running') ctrl.start();
    }
  });

  // 底部控制栏
  const ctrlRow = card.createDiv({ cls: 'mj-pomo-controls' });
  const primaryBtn = ctrlRow.createEl('button', {
    cls: 'mj-pomo-btn is-primary',
    attr: { type: 'button' },
  });
  const resetBtn = ctrlRow.createEl('button', {
    cls: 'mj-pomo-btn is-ghost',
    text: tr('重置', 'Reset'),
    attr: { type: 'button' },
  });
  const skipBtn = ctrlRow.createEl('button', {
    cls: 'mj-pomo-btn is-ghost',
    text: tr('跳过', 'Skip'),
    attr: { type: 'button' },
  });

  primaryBtn.addEventListener('click', () => ctrl.toggle());
  resetBtn.addEventListener('click', () => ctrl.reset());
  skipBtn.addEventListener('click', () => ctrl.skip());

  // 当日专注记录（最近 3 条）
  if (sessions.length) {
    const hist = card.createDiv({ cls: 'mj-pomo-hist' });
    const recent = [...sessions].reverse().slice(0, 3);
    for (const s of recent) {
      const row = hist.createDiv({ cls: 'mj-pomo-hist-row' });
      row.createSpan({ cls: 'mj-pomo-hist-time', text: s.start || '--:--' });
      row.createSpan({ cls: 'mj-pomo-hist-lbl', text: s.label || tr('专注时段', 'Focus session') });
      row.createSpan({ cls: 'mj-pomo-hist-min', text: `${round(s.minutes)}m` });
    }
    if (sessions.length > 3) {
      hist.createDiv({
        cls: 'mj-pomo-hist-more',
        text: tr(`还有 ${sessions.length - 3} 条专注记录`, `+${sessions.length - 3} more sessions`),
      });
    }
  }

  const syncUi = () => {
    if (!card.isConnected) return;
    card.toggleClass('is-running', ctrl.status === 'running');
    card.toggleClass('is-break', ctrl.mode !== 'work');
    for (const [k, btn] of Object.entries(modeBtns)) {
      btn.toggleClass('is-active', ctrl.mode === k);
    }
    clockEl.textContent = formatCountdown(ctrl.remainingMs);
    const offset = c * (1 - ctrl.progress());
    prog.setAttribute('stroke-dashoffset', offset.toFixed(2));
    ringCenter.textContent = ctrl.mode === 'work' ? '🍅' : '☕';

    if (ctrl.status === 'running') {
      stateEl.textContent = ctrl.mode === 'work' ? tr('专注进行中…', 'Focusing…') : tr('休息恢复中…', 'Taking a break…');
      primaryBtn.textContent = tr('暂停', 'Pause');
    } else if (ctrl.status === 'paused') {
      stateEl.textContent = tr('已暂停', 'Paused');
      primaryBtn.textContent = tr('继续', 'Resume');
    } else {
      stateEl.textContent =
        ctrl.mode === 'work'
          ? tr('准备就绪', 'Ready to focus')
          : ctrl.mode === 'short'
            ? tr('短休放松', 'Short break')
            : tr('长休充能', 'Long break');
      primaryBtn.textContent = ctrl.mode === 'work' ? tr('开始专注', 'Start focus') : tr('开始休息', 'Start break');
    }
    resetBtn.disabled = ctrl.status === 'idle' && ctrl.remainingMs === ctrl.totalMs();
  };

  const unsub = ctrl.onChange(syncUi);
  queueMicrotask(syncUi);
  return unsub;
}

/* ==================================================================
 * MODULE: FITNESS TRACKER（运动与健身记录独立模块）
 * 自包含力量训练（动作/负重/组次/容量）、有氧运动打卡与今日体重记录。
 * 灵感参考：obsidian-gym-tracker（零库污染）、obsidian-fitkit（低摩擦表单）。
 * ================================================================== */

const FITNESS_STRENGTH_PRESETS = [
  ['杠铃卧推', 'Bench Press'],
  ['深蹲', 'Squat'],
  ['硬拉', 'Deadlift'],
  ['引体向上', 'Pull-up'],
  ['哑铃推举', 'Shoulder Press'],
];

const FITNESS_CARDIO_PRESETS = [
  ['跑步', 'Run'],
  ['骑行', 'Cycling'],
  ['快走', 'Brisk Walk'],
  ['游泳', 'Swim'],
  ['跳绳', 'Jump Rope'],
];

function renderFitnessCard(parent, plugin, dayData, curDate) {
  const s = plugin.settings || DEFAULT_SETTINGS;
  const mods = s.modules || DEFAULT_SETTINGS.modules;
  if (mods && mods.fitness === false) return;

  const unit = s.fitnessWeightUnit === 'lb' ? 'lb' : 'kg';
  const toDispWeight = (kg) => (unit === 'lb' ? round1(num(kg) * 2.20462) : round1(num(kg)));
  const toKgWeight = (val) => (unit === 'lb' ? round1(num(val) / 2.20462) : round1(num(val)));

  const fit = normalizeFitness(dayData && dayData.fitness);
  const stats = calcFitnessStats(fit);

  const card = parent.createDiv({ cls: 'mj-fit-card' });

  // 顶栏
  const head = card.createDiv({ cls: 'mj-fit-head' });
  const title = head.createDiv({ cls: 'mj-fit-title' });
  const ico = title.createSpan({ cls: 'mj-fit-ico' });
  iconTo(ico, 'activity');
  title.createSpan({ text: tr('运动与健身', 'Fitness & workouts') });

  const badgeParts = [];
  if (stats.strengthCount > 0) badgeParts.push(`🏋️ ${stats.volume > 0 ? `${stats.volume}${unit}` : `${stats.strengthCount}${tr('项', '')}`}`);
  if (stats.cardioCount > 0) badgeParts.push(`🏃 ${stats.cardioMin}m`);
  const badge = head.createSpan({
    cls: `mj-fit-badge${stats.totalCount > 0 ? ' has-data' : ''}`,
    text: badgeParts.length ? badgeParts.join(' · ') : tr('休息日', 'Rest day'),
  });
  badge.title = tr('当日训练总量与有氧时长', 'Today\u2019s training volume & cardio minutes');

  // 今日体重轻量内联行
  const weightRow = card.createDiv({ cls: 'mj-fit-weight-row' });
  weightRow.createSpan({ cls: 'mj-fit-weight-lbl', text: tr('今日体重', 'Weight') });
  const weightWrap = weightRow.createDiv({ cls: 'mj-fit-weight-ctrl' });
  const weightInput = weightWrap.createEl('input', {
    cls: 'mj-fit-num-in mj-fit-weight-in',
    attr: {
      type: 'number',
      step: '0.1',
      min: '20',
      max: '400',
      placeholder: fit.weightKg != null ? String(toDispWeight(fit.weightKg)) : tr('选填', 'Optional'),
    },
  });
  if (fit.weightKg != null) weightInput.value = String(toDispWeight(fit.weightKg));
  weightWrap.createSpan({ cls: 'mj-fit-unit', text: unit });
  const saveWBtn = weightWrap.createEl('button', {
    cls: 'mj-fit-mini-btn',
    text: tr('保存', 'Save'),
    attr: { type: 'button' },
  });
  const submitWeight = async () => {
    const rawStr = String(weightInput.value || '').trim();
    const nextKg = rawStr === '' ? null : toKgWeight(rawStr);
    if (nextKg != null && (nextKg < 15 || nextKg > 350)) {
      notify(tr('请输入合理的体重数值', 'Enter a valid body weight'), 2200);
      return;
    }
    try {
      await plugin.setFitnessWeight(nextKg, curDate);
      playUiSound('check');
      notify(
        nextKg != null
          ? tr(`已记录体重 ${toDispWeight(nextKg)} ${unit}`, `Weight saved: ${toDispWeight(nextKg)} ${unit}`)
          : tr('已清除当日体重', 'Body weight cleared'),
        1600
      );
    } catch (err) {
      notify(tr('保存失败：', 'Save failed: ') + errMsg(err), 4000);
    }
  };
  saveWBtn.addEventListener('click', submitWeight);
  weightInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      submitWeight();
    }
  });

  // 模式切换：力量 / 有氧
  let kind = 'strength';
  const modeBar = card.createDiv({ cls: 'mj-fit-modes' });
  const btnStrength = modeBar.createEl('button', {
    cls: 'mj-fit-mode-btn is-active',
    text: tr('🏋️ 力量训练', '🏋️ Strength'),
    attr: { type: 'button' },
  });
  const btnCardio = modeBar.createEl('button', {
    cls: 'mj-fit-mode-btn',
    text: tr('🏃 有氧运动', '🏃 Cardio'),
    attr: { type: 'button' },
  });

  // 快选动作胶囊
  const presetsWrap = card.createDiv({ cls: 'mj-fit-presets' });

  // 表单区
  const form = card.createDiv({ cls: 'mj-fit-form' });
  const nameInput = form.createEl('input', {
    cls: 'mj-fit-name-in',
    attr: { type: 'text', maxlength: '40' },
  });

  const metricsRow = form.createDiv({ cls: 'mj-fit-metrics' });

  const submitBtn = form.createEl('button', {
    cls: 'mj-fit-submit',
    text: tr('+ 记录运动', '+ Log workout'),
    attr: { type: 'button' },
  });

  let wIn = null;
  let setsIn = null;
  let repsIn = null;
  let durIn = null;
  let distIn = null;

  const paintForm = () => {
    btnStrength.toggleClass('is-active', kind === 'strength');
    btnCardio.toggleClass('is-active', kind === 'cardio');
    presetsWrap.empty();
    const list = kind === 'strength' ? FITNESS_STRENGTH_PRESETS : FITNESS_CARDIO_PRESETS;
    for (const [zh, en] of list) {
      const lbl = tr(zh, en);
      const pill = presetsWrap.createEl('button', {
        cls: 'mj-fit-preset-pill',
        text: lbl,
        attr: { type: 'button' },
      });
      pill.addEventListener('click', () => {
        nameInput.value = lbl;
        playUiSound('tick');
        nameInput.focus();
      });
    }

    nameInput.placeholder =
      kind === 'strength'
        ? tr('动作名称（如：杠铃卧推）', 'Exercise (e.g. Bench Press)')
        : tr('有氧项目（如：慢跑、骑行）', 'Activity (e.g. Run, Cycling)');

    metricsRow.empty();
    if (kind === 'strength') {
      const makeField = (label, val, step) => {
        const box = metricsRow.createDiv({ cls: 'mj-fit-field' });
        box.createSpan({ cls: 'mj-fit-field-lbl', text: label });
        return box.createEl('input', {
          cls: 'mj-fit-num-in',
          attr: { type: 'number', min: '0', step: step || '1', value: String(val) },
        });
      };
      wIn = makeField(tr(`负重(${unit})`, `Wt(${unit})`), 40, '0.5');
      setsIn = makeField(tr('组数', 'Sets'), 4, '1');
      repsIn = makeField(tr('次数', 'Reps'), 10, '1');
      durIn = null;
      distIn = null;
    } else {
      const makeField = (label, val, step, placeholder) => {
        const box = metricsRow.createDiv({ cls: 'mj-fit-field' });
        box.createSpan({ cls: 'mj-fit-field-lbl', text: label });
        return box.createEl('input', {
          cls: 'mj-fit-num-in',
          attr: { type: 'number', min: '0', step: step || '1', value: val != null ? String(val) : '', placeholder: placeholder || '' },
        });
      };
      durIn = makeField(tr('时长(分)', 'Min'), 30, '1');
      distIn = makeField(tr('距离(km)', 'Dist(km)'), '', '0.1', tr('选填', 'Opt'));
      wIn = null;
      setsIn = null;
      repsIn = null;
    }
  };

  btnStrength.addEventListener('click', () => {
    if (kind === 'strength') return;
    kind = 'strength';
    paintForm();
  });
  btnCardio.addEventListener('click', () => {
    if (kind === 'cardio') return;
    kind = 'cardio';
    paintForm();
  });
  paintForm();

  const submitWorkout = async () => {
    const name = String(nameInput.value || '').trim();
    if (!name) {
      notify(tr('请先输入或选择运动项目', 'Enter or pick an exercise first'), 2000);
      nameInput.focus();
      return;
    }
    const payload = {
      id: `fit_${Date.now()}`,
      time: moment().format('HH:mm'),
      kind,
      name,
    };
    if (kind === 'strength') {
      payload.weight = Math.max(0, round1(num(wIn && wIn.value)));
      payload.sets = Math.max(1, round(num(setsIn && setsIn.value) || 1));
      payload.reps = Math.max(1, round(num(repsIn && repsIn.value) || 1));
    } else {
      payload.durationMin = Math.max(1, round(num(durIn && durIn.value) || 1));
      payload.distanceKm = Math.max(0, round1(num(distIn && distIn.value)));
    }
    submitBtn.disabled = true;
    try {
      await plugin.addFitnessWorkout(payload, curDate);
      playUiSound('bloom');
      notify(tr(`已记录「${truncate(name, 16)}」`, `Logged "${truncate(name, 16)}"`), 1800);
    } catch (err) {
      notify(tr('记录失败：', 'Log failed: ') + errMsg(err), 4000);
    } finally {
      if (submitBtn.isConnected) submitBtn.disabled = false;
    }
  };

  submitBtn.addEventListener('click', submitWorkout);
  nameInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      submitWorkout();
    }
  });

  // 当日训练明细列表
  if (fit.workouts.length) {
    const listEl = card.createDiv({ cls: 'mj-fit-list' });
    for (const w of [...fit.workouts].reverse()) {
      const row = listEl.createDiv({ cls: 'mj-fit-item' });
      row.createSpan({ cls: 'mj-fit-item-ico', text: w.kind === 'cardio' ? '🏃' : '🏋️' });
      const mid = row.createDiv({ cls: 'mj-fit-item-mid' });
      mid.createDiv({ cls: 'mj-fit-item-name', text: w.name });
      let detailTxt = '';
      if (w.kind === 'cardio') {
        const parts = [`${round(w.durationMin)}${tr('分钟', 'm')}`];
        if (w.distanceKm > 0) parts.push(`${round1(w.distanceKm)}km`);
        if (w.time) parts.unshift(w.time);
        detailTxt = parts.join(' · ');
      } else {
        const vol = round(Math.max(1, w.sets) * Math.max(1, w.reps) * w.weight);
        const parts = [];
        if (w.time) parts.push(w.time);
        parts.push(w.weight > 0 ? `${round1(w.weight)}${unit} × ${w.sets}×${w.reps}` : `${w.sets}×${w.reps}`);
        if (vol > 0) parts.push(`${tr('容量', 'Vol')} ${vol}${unit}`);
        detailTxt = parts.join(' · ');
      }
      mid.createDiv({ cls: 'mj-fit-item-sub', text: detailTxt });

      const delBtn = row.createEl('button', {
        cls: 'mj-fit-item-del',
        text: '×',
        attr: { type: 'button', 'aria-label': tr('删除此运动记录', 'Delete workout') },
      });
      delBtn.addEventListener('click', async () => {
        playUiSound('uncheck');
        try {
          await plugin.removeFitnessWorkout(w.id, curDate);
        } catch (err) {
          notify(tr('删除失败：', 'Delete failed: ') + errMsg(err), 4000);
        }
      });
    }
  }
}

/* ==================================================================
 * 侧边栏面板
 * 渲染采用「后台建好再整体替换」，避免先清空再等文件读取造成的闪烁；
 * 切换日期时内容区左右滑入，圆环从上一天的数值平滑过渡到新值。
 * ================================================================== */

class MealDashboardView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.remainMode = false;
    this.viewDate = moment().format('YYYY-MM-DD');
    this._waterStacks = {};
    this._renderGen = 0;
    this._lastRingPct = null;
  }

  getViewType() {
    return VIEW_TYPE;
  }

  getDisplayText() {
    return tr('饮食面板', 'Meal dashboard');
  }

  getIcon() {
    return 'utensils';
  }

  async onOpen() {
    this.viewDate = moment().format('YYYY-MM-DD');
    await this.render();
  }

  async onClose() {
    if (this._pomoUnsub) {
      this._pomoUnsub();
      this._pomoUnsub = null;
    }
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
    if (this._waterNum) this._waterNum.textContent = `${round(v)} / ${round(target)} ml`;
    if (this._waterUndoBtn) {
      const st = this._stackFor(this.viewDate);
      const last = st[st.length - 1];
      this._waterUndoBtn.textContent = last ? `${tr('撤回', 'Undo')} -${last}` : tr('撤回', 'Undo');
      this._waterUndoBtn.disabled = num(v) <= 0;
    }
  }

  ringPctFor(r) {
    const pct = r.target > 0 ? Math.round((r.val / r.target) * 100) : 0;
    return this.remainMode ? Math.max(0, 100 - Math.min(100, pct)) : Math.min(100, pct);
  }

  /** 原地更新四张指标卡与圆弧，不销毁 DOM、不重读磁盘、不闪烁 */
  updateStatsInPlace() {
    if (!this._statRefs || !this._statRefs.length) return;
    const cfg = this.plugin.settings;
    if (this._subLabelEl) {
      this._subLabelEl.textContent = `${this.mealCountText()} · ${this.remainMode ? tr('剩余差值', 'Remaining') : tr('已摄入', 'Consumed')}`;
    }
    this._lastRingPct = this._lastRingPct || {};

    for (const ref of this._statRefs) {
      const r = ref.def;
      const remain = Math.max(0, num(r.target) - num(r.val));
      const pct = r.target > 0 ? Math.round((r.val / r.target) * 100) : 0;
      const ringPct = this.ringPctFor(r);
      const shownVal = this.remainMode ? remain : r.val;
      const shownOut = r.energy ? energyVal(shownVal, cfg) : round(shownVal);
      const targetOut = r.energy ? energyVal(r.target, cfg) : round(r.target);
      const valOut = r.energy ? energyVal(r.val, cfg) : round(r.val);

      ref.tagEl.textContent = this.remainMode ? tr('还差', 'Left') : r.unit;
      if (ref.valEl.textContent !== String(shownOut)) {
        ref.valEl.textContent = String(shownOut);
        ref.valEl.classList.remove('mj-num-swap');
        void ref.valEl.offsetWidth;
        ref.valEl.classList.add('mj-num-swap');
      }
      ref.subEl.textContent = this.remainMode ? tr(`已吃 ${valOut}`, `Ate ${valOut}`) : `/ ${targetOut}${r.unit}`;

      if (ref.svg && ref.svg._prog) {
        const c = ref.svg._circ;
        ref.svg._prog.style.strokeDashoffset = (c * (1 - ringPct / 100)).toFixed(2);
        ref.svg._track.setAttribute('stroke-dasharray', this.remainMode ? '4 3.5' : 'none');
      }
      if (ref.pctEl) ref.pctEl.textContent = `${this.remainMode ? Math.max(0, 100 - pct) : pct}%`;
      this._lastRingPct[r.key] = ringPct;

      const valText = r.energy ? energyText(r.val, cfg) : `${round(r.val)} ${r.unit}`;
      const remainText = r.energy ? energyText(remain, cfg) : `${round(remain)} ${r.unit}`;
      ref.card.title = this.remainMode
        ? tr(`已摄入 ${valText}，点击切回`, `Consumed ${valText} — tap to switch back`)
        : tr(`还差 ${remainText}，点击看剩余`, `${remainText} left — tap to see remaining`);
    }
  }

  mealCountText() {
    const n = this._entryCount || 0;
    return tr(`${n} 餐`, `${n} ${n === 1 ? 'meal' : 'meals'}`);
  }

  switchDay(nextDs, dir) {
    if (!nextDs || nextDs === this.viewDate) return;
    this.viewDate = nextDs;
    this.render({ dir });
  }

  async render(opts) {
    const o = opts || {};
    const gen = ++this._renderGen;
    const root = this.contentEl;
    root.addClass('mj-dash');
    applyScale(root, this.plugin.settings);

    const realToday = moment().format('YYYY-MM-DD');
    if (!this.viewDate || this.viewDate > realToday) this.viewDate = realToday;
    const curDate = this.viewDate;
    const isToday = curDate === realToday;
    const cfg = this.plugin.settings;
    const tg = cfg.targets;

    // ---- 先把所有需要的文件读完，再一次性替换 DOM ----
    const dayData = await readDayPayload(this.app, this.plugin, curDate);
    const weekList = weekDays(cfg.weekStart, curDate);
    const weekData = [];
    for (const w of weekList) {
      const ents = w.date === curDate ? dayData.entries : await this.plugin.readDayEntries(w.date);
      weekData.push({ ds: w.date, dow: w.dow, cal: sumTotals(ents).calories, isCur: w.date === curDate });
    }
    if (gen !== this._renderGen) return;

    const entries = dayData.entries;
    this._entryCount = entries.length;
    const totals = sumTotals(entries);
    const firstPaint = this._lastRingPct == null;
    const prevRing = this._lastRingPct || {};

    const frame = document.createElement('div');
    frame.className = 'mj-dash-frame';

    // 1. 头部
    const head = frame.createDiv({ cls: 'mj-dash-head' });
    const titleBox = head.createDiv({ cls: 'mj-dash-title' });
    const switcher = titleBox.createDiv({ cls: 'mj-day-switcher' });

    const prevDayBtn = switcher.createEl('button', { cls: 'mj-day-arrow', text: '‹' });
    prevDayBtn.title = tr('前一天', 'Previous day');
    prevDayBtn.setAttribute('aria-label', prevDayBtn.title);
    prevDayBtn.addEventListener('click', () => {
      this.switchDay(mdate(curDate).subtract(1, 'days').format('YYYY-MM-DD'), -1);
    });

    const dayTitle = switcher.createSpan({ cls: 'mj-dash-day', text: fmtDayTitle(curDate) });

    const nextDayBtn = switcher.createEl('button', { cls: 'mj-day-arrow', text: '›' });
    nextDayBtn.title = tr('后一天', 'Next day');
    nextDayBtn.setAttribute('aria-label', nextDayBtn.title);
    nextDayBtn.disabled = isToday;
    nextDayBtn.addEventListener('click', () => {
      const next = mdate(curDate).add(1, 'days').format('YYYY-MM-DD');
      this.switchDay(next > realToday ? realToday : next, 1);
    });

    const subRow = titleBox.createDiv({ cls: 'mj-dash-sub' });
    this._subLabelEl = subRow.createSpan({
      text: `${this.mealCountText()} · ${this.remainMode ? tr('剩余差值', 'Remaining') : tr('已摄入', 'Consumed')}`,
    });
    if (!isToday) {
      const backBtn = subRow.createEl('button', { cls: 'mj-today-pill', text: tr('回今天', 'Today') });
      backBtn.addEventListener('click', () => this.switchDay(realToday, 1));
    }

    const headActions = head.createDiv({ cls: 'mj-head-actions' });
    const statBtn = headActions.createEl('button', { cls: 'mj-stat-btn' });
    statBtn.setAttribute('aria-label', tr('统计', 'Statistics'));
    statBtn.title = tr('统计', 'Statistics');
    iconTo(statBtn, 'calendar-days');
    statBtn.addEventListener('click', () => this.plugin.openCalendar());

    const addBtn = headActions.createEl('button', { cls: 'mj-add-btn' });
    addBtn.setAttribute('aria-label', isToday ? tr('记录这一餐', 'Log a meal') : tr('补记这一天', 'Backfill this day'));
    iconTo(addBtn, 'plus');
    addBtn.createSpan({ text: isToday ? tr('记一餐', 'Log meal') : tr('补记', 'Backfill') });
    addBtn.addEventListener('click', () => this.plugin.openCapture(null, curDate));

    // 下面这部分在切换日期时会滑动
    const body = frame.createDiv({ cls: 'mj-dash-body' });

    // 2. 四项指标卡片
    const stats = body.createDiv({ cls: 'mj-stats' });
    const statDefs = [
      { key: 'cal', label: tr('热量', 'Energy'), val: totals.calories, target: tg.calories, unit: energyUnit(cfg), color: 'var(--mj-good)', icon: 'flame', energy: true },
      { key: 'carb', label: tr('碳水', 'Carbs'), val: totals.carbs, target: tg.carbs, unit: 'g', color: 'var(--mj-c)', icon: 'wheat' },
      { key: 'prot', label: tr('蛋白', 'Protein'), val: totals.protein, target: tg.protein, unit: 'g', color: 'var(--mj-p)', icon: 'drumstick' },
      { key: 'fat', label: tr('脂肪', 'Fat'), val: totals.fat, target: tg.fat, unit: 'g', color: 'var(--mj-f)', icon: 'droplet' },
    ];
    this._statRefs = [];

    const flipMode = () => {
      this.remainMode = !this.remainMode;
      this.updateStatsInPlace();
    };

    for (const r of statDefs) {
      const ringPct = this.ringPctFor(r);
      const card = stats.createDiv({ cls: `mj-stat mj-stat-${r.key}` });
      card.setAttribute('role', 'button');
      card.setAttribute('tabindex', '0');

      const top = card.createDiv({ cls: 'mj-stat-top' });
      const topLeft = top.createDiv({ cls: 'mj-stat-head-left' });
      const chip = topLeft.createSpan({ cls: 'mj-stat-icon' });
      chip.style.color = r.color;
      iconTo(chip, r.icon);
      topLeft.createSpan({ cls: 'mj-stat-name', text: r.label });
      const tagEl = top.createSpan({ cls: 'mj-stat-tag' });

      const bodyEl = card.createDiv({ cls: 'mj-stat-body' });
      const figs = bodyEl.createDiv({ cls: 'mj-stat-figs' });
      const valEl = figs.createDiv({ cls: 'mj-stat-val' });
      const subEl = figs.createDiv({ cls: 'mj-stat-sub' });

      const wrap = bodyEl.createDiv({ cls: 'mj-ring-wrap mj-ring-sm' });
      const from = firstPaint ? true : prevRing[r.key] != null ? prevRing[r.key] : false;
      const svg = buildRingSvg(ringPct, r.color, null, from);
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

    // 3. 常用食物（醒目入口，不必等到吃了才能收藏）
    this.renderQuick(body, curDate);

    // 4. 进阶营养
    if (cfg.advancedNutrients) {
      const adv = body.createDiv({ cls: 'mj-adv' });
      for (const d of ADV_DEFS) {
        const cell = adv.createDiv({ cls: 'mj-adv-cell' });
        cell.createDiv({ cls: 'mj-adv-val', text: `${round(totals[d.k])}${d.unit}` });
        cell.createDiv({ cls: 'mj-adv-label', text: tr(d.zh, d.en) });
      }
    }

    // 5. 饮水与补剂
    if (cfg.trackHabits) this.renderHabit(body, dayData, curDate);

    // 5.5 专注番茄钟模块（Life Hub 独立可开关）
    if (this._pomoUnsub) {
      this._pomoUnsub();
      this._pomoUnsub = null;
    }
    if (cfg.modules && cfg.modules.pomodoro !== false) {
      this._pomoUnsub = renderPomodoroCard(body, this.plugin, dayData, curDate);
    }

    // 5.6 运动与健身模块（Life Hub 独立可开关）
    if (cfg.modules && cfg.modules.fitness !== false) {
      renderFitnessCard(body, this.plugin, dayData, curDate);
    }

    // 6. 当日餐次
    const listBox = body.createDiv({ cls: 'mj-meals' });
    if (!entries.length) {
      listBox.createDiv({
        cls: 'mj-empty',
        text: isToday
          ? tr('今天还没有记录，点右上角「记一餐」。', 'Nothing logged yet — tap "Log meal" above.')
          : tr('当天没有饮食记录，点右上角「补记」可添加。', 'Nothing logged this day — tap "Backfill" to add.'),
      });
    } else {
      for (const e of [...entries].sort(byTime)) {
        const row = listBox.createDiv({ cls: 'mj-meal-row' });

        const top = row.createDiv({ cls: 'mj-meal-top' });
        const meta = top.createDiv({ cls: 'mj-meal-meta' });
        const iconName =
          e.type === '早餐' ? 'sunrise' : e.type === '晚餐' ? 'moon' : e.type === '加餐' ? 'cookie' : 'sun';
        const mIco = meta.createSpan({ cls: 'mj-meal-ico' });
        iconTo(mIco, iconName);
        meta.createSpan({ cls: 'mj-meal-time', text: e.time || '--:--' });
        meta.createSpan({ cls: 'mj-meal-type', text: mealLabel(e.type) });

        const topRight = top.createDiv({ cls: 'mj-meal-top-right' });
        const calBox = topRight.createDiv({ cls: 'mj-meal-cal' });
        calBox.createSpan({ cls: 'mj-meal-cal-val', text: String(energyVal(e.calories, cfg)) });
        calBox.createSpan({ cls: 'mj-meal-cal-unit', text: energyUnit(cfg) });

        const editBtn = topRight.createEl('button', { cls: 'mj-meal-del mj-meal-edit' });
        iconTo(editBtn, 'pencil');
        editBtn.setAttribute('aria-label', tr('编辑这条记录', 'Edit this entry'));
        editBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          this.plugin.askEdit(curDate, e);
        });

        const delBtn = topRight.createEl('button', { cls: 'mj-meal-del' });
        iconTo(delBtn, 'trash-2');
        delBtn.setAttribute('aria-label', tr('删除这条记录', 'Delete this entry'));
        delBtn.addEventListener('click', async (ev) => {
          ev.stopPropagation();
          await this.plugin.askDelete(curDate, e);
        });

        const mid = row.createDiv({ cls: 'mj-meal-mid' });
        const names = (e.items || []).map((i) => i.name).join(tr('、', ', ')) || tr('未识别', 'Unknown');
        mid.createDiv({ cls: 'mj-meal-names', text: truncate(names, 60) });

        const macRow = mid.createDiv({ cls: 'mj-meal-macros' });
        for (const [colorVar, val] of [
          ['var(--mj-c)', e.carbs],
          ['var(--mj-p)', e.protein],
          ['var(--mj-f)', e.fat],
        ]) {
          const sp = macRow.createSpan({ cls: 'mj-meal-macro-item' });
          const dot = sp.createSpan({ cls: 'mj-macro-dot' });
          dot.style.background = colorVar;
          sp.createSpan({ text: `${round(val)}g` });
        }
      }
    }

    // 7. 当周柱状图
    const week = body.createDiv({ cls: 'mj-week' });
    const weekHead = week.createDiv({ cls: 'mj-week-head' });
    weekHead.createSpan({ cls: 'mj-week-title', text: tr('当周摄入', 'This week') });
    const weekReadout = weekHead.createSpan({ cls: 'mj-week-readout', text: `${tr('目标', 'Target')} ${energyText(tg.calories, cfg)}` });

    const stage = week.createDiv({ cls: 'mj-week-stage' });
    const maxCal = Math.max(tg.calories * 1.12, ...weekData.map((d) => d.cal), 1);
    if (tg.calories > 0) {
      const targetLine = stage.createDiv({ cls: 'mj-week-target-line' });
      const ratio = Math.min(1, tg.calories / maxCal);
      targetLine.style.bottom = `calc(18px + (100% - 18px) * ${ratio.toFixed(3)})`;
    }

    const bars = stage.createDiv({ cls: 'mj-week-bars' });
    for (const d of weekData) {
      const col = bars.createDiv({ cls: 'mj-week-col' });
      if (d.isCur) col.addClass('is-today');
      if (d.ds > realToday) col.addClass('is-future');
      const track = col.createDiv({ cls: 'mj-week-track' });
      const fill = track.createDiv({ cls: 'mj-week-fill' });
      fill.style.height = `${Math.round((d.cal / maxCal) * 100)}%`;
      if (d.cal > tg.calories * 1.08) fill.addClass('is-over');
      col.createDiv({ cls: 'mj-week-label', text: wdTiny(d.dow) });
      const summaryTxt = `${fmtMonthDay(d.ds)} · ${energyText(d.cal, cfg)}`;
      col.title = summaryTxt;
      col.addEventListener('click', () => {
        weekReadout.textContent = summaryTxt;
        if (d.ds <= realToday && d.ds !== this.viewDate) this.switchDay(d.ds, d.ds > this.viewDate ? 1 : -1);
      });
    }

    // 8. 每日 AI 总结卡片
    if (entries.length || dayData.summary) {
      const sumCard = body.createDiv({ cls: 'mj-summary-card' });
      const sumHead = sumCard.createDiv({ cls: 'mj-summary-head' });
      sumHead.createSpan({ cls: 'mj-summary-title', text: tr('✨ AI 当日饮食总结', '✨ AI Daily Summary') });
      const genBtn = sumHead.createEl('button', {
        cls: 'mj-summary-btn',
        text: dayData.summary ? tr('重新生成', 'Refresh') : tr('立即总结', 'Summarize'),
      });
      genBtn.addEventListener('click', async () => {
        genBtn.disabled = true;
        genBtn.textContent = tr('总结中…', 'Working…');
        try {
          await this.plugin.generateDaySummary(curDate, true);
        } finally {
          if (genBtn.isConnected) {
            genBtn.disabled = false;
            genBtn.textContent = tr('重新生成', 'Refresh');
          }
        }
      });
      if (dayData.summary) {
        sumCard.createDiv({ cls: 'mj-summary-body', text: dayData.summary });
      } else {
        sumCard.createDiv({
          cls: 'mj-summary-empty',
          text: cfg.dailySummaryEnabled !== false
            ? tr('每天 24:00 后自动结合你的个人档案生成总结，也可以现在手动生成。', 'Auto-summarizes after midnight based on your profile, or tap to generate now.')
            : tr('点击「立即总结」，让 AI 结合你的个人档案点评今日饮食。', 'Tap Summarize for an AI review tailored to your profile.'),
        });
      }
    }

    // ---- 整体替换（同一帧内完成，不会出现空白）----
    const oldBody = o.dir ? root.querySelector('.mj-dash-body') : null;
    const scrollTop = root.scrollTop;
    if (oldBody) oldBody.remove();
    root.empty();
    root.appendChild(frame);
    root.scrollTop = scrollTop;

    this.updateStatsInPlace();

    if (o.dir) {
      const inCls = o.dir > 0 ? 'mj-day-in-next' : 'mj-day-in-prev';
      body.classList.add(inCls);
      dayTitle.classList.add('mj-title-swap');
      if (oldBody) {
        oldBody.classList.remove('mj-day-in-next', 'mj-day-in-prev');
        oldBody.style.top = `${body.offsetTop}px`;
        oldBody.style.left = `${body.offsetLeft}px`;
        oldBody.style.width = `${body.offsetWidth}px`;
        oldBody.classList.add('mj-day-leaving', o.dir > 0 ? 'mj-day-out-next' : 'mj-day-out-prev');
        frame.appendChild(oldBody);
        setTimeout(() => {
          if (oldBody.parentNode) oldBody.parentNode.removeChild(oldBody);
        }, 300);
      }
      setTimeout(() => {
        body.classList.remove(inCls);
        dayTitle.classList.remove('mj-title-swap');
      }, 320);
    }
  }

  renderQuick(parent, curDate) {
    const s = this.plugin.settings;
    const tpls = s.templates || [];
    const card = parent.createDiv({ cls: 'mj-quick' });
    const head = card.createDiv({ cls: 'mj-quick-head' });
    const title = head.createDiv({ cls: 'mj-quick-title' });
    const ico = title.createSpan({ cls: 'mj-quick-ico' });
    iconTo(ico, 'bookmark');
    title.createSpan({ text: tr('常用食物', 'Favorites') });
    const add = head.createEl('button', { cls: 'mj-quick-add', text: tr('+ 新建', '+ New') });
    add.addEventListener('click', () => this.plugin.openTemplateEditor(null));

    if (!tpls.length) {
      card.createDiv({
        cls: 'mj-quick-empty',
        text: tr(
          '把常吃的早餐、奶昔、食堂套餐提前存好，记录时一键带入，不耗 AI 额度。',
          'Save your usual breakfast, shake or canteen set ahead of time and log it in one tap — no AI tokens.'
        ),
      });
      return;
    }
    const strip = card.createDiv({ cls: 'mj-tpl-strip' });
    for (const t of tpls) {
      renderTplPill(
        strip,
        t,
        s,
        () => this.plugin.openCapture(t.type || null, curDate, { name: t.name, items: t.items, type: t.type, source: 'template' }),
        async () => {
          try {
            await logFromTemplate(this.plugin, t, null, curDate);
          } catch (err) {
            notify(tr('写入失败：', 'Save failed: ') + errMsg(err), 4000);
          }
        }
      );
    }
  }

  renderHabit(parent, dayData, curDate) {
    const cfg = this.plugin.settings;

    // 1. 饮水模块
    const habit = parent.createDiv({ cls: 'mj-habit' });
    const hTop = habit.createDiv({ cls: 'mj-habit-top' });
    const hTitle = hTop.createDiv({ cls: 'mj-habit-title' });
    const hIco = hTitle.createSpan({ cls: 'mj-habit-ico' });
    iconTo(hIco, 'droplets');
    hTitle.createSpan({ text: tr('每日饮水', 'Daily water') });
    this._waterNum = hTop.createSpan({ cls: 'mj-habit-num', text: `${round(dayData.water)} / ${round(cfg.waterTarget)} ml` });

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
      playUiSound(isUndo ? 'uncheck' : 'check');
      this._habitChain = this._habitChain
        .then(() => this.plugin.bumpWater(ml, curDate))
        .then((v) => this.setWater(v))
        .catch((err) => notify(tr('保存失败：', 'Save failed: ') + errMsg(err), 5000));
      return this._habitChain;
    };

    for (const ml of [200, 300, 500]) {
      const b = btns.createEl('button', { cls: 'mj-habit-btn', text: `+${ml}` });
      b.addEventListener('click', () => applyWaterDelta(ml, false));
    }

    const lastAdded = stack[stack.length - 1];
    const undo = btns.createEl('button', {
      cls: 'mj-habit-btn is-ghost',
      text: lastAdded ? `${tr('撤回', 'Undo')} -${lastAdded}` : tr('撤回', 'Undo'),
    });
    undo.disabled = num(dayData.water) <= 0;
    this._waterUndoBtn = undo;
    undo.addEventListener('click', () => {
      const popAmt = stack.length ? stack.pop() : 200;
      applyWaterDelta(-popAmt, true);
    });

    // 2. 独立「每日打卡」模块（Bencho Inline Task / Check-in Card 风格，支持锻炼/习惯/补剂等任意项目）
    const card = parent.createDiv({ cls: 'mj-checkin-card' });
    const ciHead = card.createDiv({ cls: 'mj-ci-head' });
    const ciTitle = ciHead.createDiv({ cls: 'mj-ci-title' });
    const ciIco = ciTitle.createSpan({ cls: 'mj-ci-ico' });
    iconTo(ciIco, 'check-circle');
    ciTitle.createSpan({ text: tr('每日打卡', 'Daily check-ins') });
    const ciBadge = ciHead.createSpan({ cls: 'mj-ci-badge' });

    const ciList = card.createDiv({ cls: 'mj-ci-list' });
    const stateMap = Object.assign({}, dayData.supps || {});
    const streakMap = {};
    const streakEls = {};

    const paintStreakBadge = (name) => {
      const el = streakEls[name];
      if (!el || !el.isConnected) return;
      const info = streakMap[name];
      const on = !!stateMap[name];
      const prev = info ? info.prevStreak : 0;
      const cur = on ? prev + 1 : prev;
      const pending = !on && prev > 0;
      if (cur <= 0) {
        el.textContent = '';
        el.removeClass('is-visible', 'is-pending');
        return;
      }
      el.textContent = tr(`🔥 ${cur}天`, `🔥 ${cur}d`);
      el.addClass('is-visible');
      el.toggleClass('is-pending', pending);
      el.title = pending
        ? tr(`已连续 ${cur} 天，今天打卡可延续连胜`, `${cur}-day streak — check in today to keep it alive`)
        : tr(`已连续打卡 ${cur} 天`, `${cur}-day streak`);
    };

    const syncCiBadge = () => {
      const namesNow = this.plugin.supplementNames();
      const done = namesNow.filter((n) => !!stateMap[n]).length;
      ciBadge.textContent = `${done} / ${namesNow.length}`;
      ciBadge.toggleClass('is-all-done', namesNow.length > 0 && done === namesNow.length);
    };

    const renderCiRows = () => {
      ciList.empty();
      for (const k of Object.keys(streakEls)) delete streakEls[k];
      const namesNow = this.plugin.supplementNames();
      if (!namesNow.length) {
        ciList.createDiv({
          cls: 'mj-ci-empty',
          text: tr('在下方添加你想坚持的打卡项（如：锻炼、早睡、维生素D）', 'Add anything you want to track below (e.g. Workout, Early sleep, Vitamin D)'),
        });
      }
      for (const name of namesNow) {
        const on = !!stateMap[name];
        const row = ciList.createDiv({ cls: `mj-ci-item${on ? ' is-on' : ''}` });
        const toggleBtn = row.createEl('button', { cls: 'mj-ci-toggle', attr: { type: 'button' } });
        const box = toggleBtn.createSpan({ cls: 'mj-ci-box', text: on ? '✓' : '' });
        toggleBtn.createSpan({ cls: 'mj-ci-name', text: name });
        const streakEl = row.createSpan({ cls: 'mj-ci-streak' });
        streakEls[name] = streakEl;
        paintStreakBadge(name);

        toggleBtn.addEventListener('click', () => {
          this._habitChain = (this._habitChain || Promise.resolve())
            .then(() => this.plugin.toggleSupp(name, curDate))
            .then((onNow) => {
              stateMap[name] = !!onNow;
              playUiSound(onNow ? 'check' : 'uncheck');
              if (!row.isConnected) {
                this.render();
                return;
              }
              row.classList.toggle('is-on', !!onNow);
              box.textContent = onNow ? '✓' : '';
              paintStreakBadge(name);
              syncCiBadge();
            })
            .catch((err) => notify(tr('打卡失败：', 'Check-in failed: ') + errMsg(err), 5000));
        });

        const rmBtn = row.createEl('button', {
          cls: 'mj-ci-rm',
          text: '×',
          attr: { type: 'button', 'aria-label': tr('移除此打卡项', 'Remove check-in item') },
        });
        rmBtn.addEventListener('click', async (ev) => {
          ev.stopPropagation();
          playUiSound('uncheck');
          await this.plugin.removeHabitItem(name);
          renderCiRows();
          syncCiBadge();
        });
      }
      syncCiBadge();
    };

    renderCiRows();

    // 异步回溯连胜天数，不阻塞面板首帧渲染
    this.plugin
      .computeHabitStreaks(curDate)
      .then((res) => {
        if (!card.isConnected) return;
        Object.assign(streakMap, res || {});
        for (const name of Object.keys(streakEls)) paintStreakBadge(name);
      })
      .catch(() => {});

    // Bencho 风格内联快速添加行
    const addRow = card.createDiv({ cls: 'mj-ci-add' });
    addRow.createSpan({ cls: 'mj-ci-add-box', text: '+' });
    const addInput = addRow.createEl('input', {
      cls: 'mj-ci-add-input',
      attr: {
        type: 'text',
        placeholder: tr('添加打卡项（锻炼、早睡、维生素D…）', 'Add habit (Workout, Reading, Vitamin D…)'),
      },
    });
    const addBtn = addRow.createEl('button', { cls: 'mj-ci-add-btn', text: tr('添加', 'Add'), attr: { type: 'button' } });
    const submitNewHabit = async () => {
      const val = String(addInput.value || '').trim();
      if (!val) return;
      const added = await this.plugin.addHabitItem(val);
      addInput.value = '';
      if (added) {
        playUiSound('bloom');
        renderCiRows();
      }
    };
    addBtn.addEventListener('click', submitNewHabit);
    addInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        submitNewHabit();
      }
    });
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
      .setName(tr('可选模型', 'Available models'))
      .setDesc(tr(`服务商返回 ${ids.length} 个，选中即填到上面的输入框。`, `${ids.length} models returned. Picking one fills the field above.`))
      .addDropdown((dd) => {
        dd.addOption('', tr('— 选择一个 —', '— Pick one —'));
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
    const scrollTop = containerEl.scrollTop;
    containerEl.empty();
    containerEl.addClass('mj-settings');
    const s = this.plugin.settings;
    applyScale(containerEl, s);

    const SHOW_LEGACY_EXTRAS_UI = false;
    if (!this.activeTab) this.activeTab = 'ai';

    const topBar = containerEl.createDiv({ cls: 'mj-settings-top' });
    const tabsWrap = topBar.createDiv({ cls: 'mj-settings-tabs' });
    const tabDefs = [
      ['ai', tr('🤖 AI 设置', '🤖 AI')],
      ['diet', tr('🥗 饮食设置', '🥗 Diet')],
      ['modules', tr('🧩 模块', '🧩 Modules')],
      ['storage', tr('📁 结构设置', '📁 Files')],
      ['appearance', tr('🎨 外观与关于', '🎨 Display')],
    ];
    for (const [key, label] of tabDefs) {
      const tb = tabsWrap.createEl('button', {
        cls: `mj-settings-tab${this.activeTab === key ? ' is-active' : ''}`,
        text: label,
        attr: { type: 'button' },
      });
      tb.addEventListener('click', () => {
        if (this.activeTab === key) return;
        this.activeTab = key;
        this.display();
      });
    }
    const openDashBtn = topBar.createEl('button', {
      cls: 'mj-settings-dash-btn',
      text: tr('打开面板', 'Dashboard'),
      attr: { type: 'button' },
    });
    openDashBtn.addEventListener('click', () => this.plugin.activateView());

    const pane = containerEl.createDiv({ cls: 'mj-settings-pane' });

    const group = (title, desc, open, build) => {
      const head = new Setting(pane).setName(title);
      if (desc) head.setDesc(desc);
      const body = pane.createDiv({ cls: 'mj-group-body' });
      let shown = !!open;
      const btn = head.controlEl.createEl('button', { cls: 'mj-group-btn', attr: { type: 'button' } });
      const paint = () => {
        body.empty();
        body.toggleClass('is-hidden', !shown);
        if (shown) build(body);
        btn.textContent = shown ? tr('收起', 'Collapse') : tr('展开', 'Expand');
      };
      btn.addEventListener('click', () => {
        shown = !shown;
        paint();
      });
      paint();
      return body;
    };

    /* ================= Tab 1: AI 设置 ================= */
    if (this.activeTab === 'ai') {
      pane.createEl('h3', { text: tr('AI 识别连接', 'AI connection') });

      new Setting(pane)
        .setName(tr('快速预设', 'Quick preset'))
        .setDesc(tr('选中会自动填好接口地址和推荐视觉模型，仍需填入你自己的 API Key。', 'Fills in the base URL and a recommended vision model. You still need your own API key.'))
        .addDropdown((dd) => {
          dd.addOption('', tr('— 选择服务商 —', '— Choose a provider —'));
          for (const [k, v] of Object.entries(PROVIDER_PRESETS)) dd.addOption(k, tr(v.zh, v.en));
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

      new Setting(pane)
        .setName('API Key')
        .setDesc(tr('仅保存在本地仓库 data.json 中，首尾空格自动去除。', 'Stored only in this vault\u2019s data.json. Leading/trailing spaces are trimmed.'))
        .addText((t) => {
          t.setPlaceholder('sk-...')
            .setValue(s.apiKey)
            .onChange(async (v) => {
              s.apiKey = v.trim();
              await this.plugin.saveSettings();
            });
          t.inputEl.setAttribute('type', 'password');
        });

      new Setting(pane)
        .setName(tr('模型', 'Model'))
        .setDesc(tr('需支持图像输入。可点「获取模型」拉取可用列表。', 'Must accept images. Use "Fetch models" to list what is available.'))
        .addText((t) => {
          t.setPlaceholder('qwen-vl-max-latest')
            .setValue(s.model)
            .onChange(async (v) => {
              s.model = v.trim();
              await this.plugin.saveSettings();
            });
          this._modelInputEl = t.inputEl;
        })
        .addButton((btn) => {
          btn.setButtonText(tr('获取模型', 'Fetch models')).onClick(async () => {
            const statusEl = pane.querySelector('.mj-model-status');
            const say = (txt, color) => {
              if (!statusEl) return;
              statusEl.textContent = txt;
              statusEl.style.color = color || 'var(--text-muted)';
            };
            btn.setDisabled(true);
            btn.setButtonText(tr('拉取中…', 'Fetching…'));
            say(tr('正在读取模型列表…', 'Loading model list…'));
            try {
              const ids = await fetchModelList(s);
              if (!ids.length) {
                say(tr('接口返回为空，请手动填模型名', 'Empty list — type the model name manually'), 'var(--color-orange)');
              } else {
                this.plugin.modelCache = ids;
                this.renderModelPicker(this._modelPickerEl, s, true);
                say(tr(`拿到 ${ids.length} 个模型，请在下方选择`, `Got ${ids.length} models — pick one below`), 'var(--color-green)');
              }
            } catch (e) {
              say(tr('获取失败：', 'Failed: ') + errMsg(e), 'var(--color-red)');
            } finally {
              btn.setDisabled(false);
              btn.setButtonText(tr('获取模型', 'Fetch models'));
            }
          });
        });

      this._modelPickerEl = pane.createDiv({ cls: 'mj-model-picker' });
      this.renderModelPicker(this._modelPickerEl, s, false);
      pane.createEl('p', { cls: 'setting-item-description mj-model-status', text: '' });

      new Setting(pane)
        .setName(tr('测试连接', 'Test connection'))
        .setDesc(tr('发一次极小请求验证 API Key 与模型是否就绪。', 'Sends a tiny request to check the key and model.'))
        .addButton((btn) => {
          btn
            .setButtonText(tr('测试', 'Test'))
            .setCta()
            .onClick(async () => {
              const status = pane.querySelector('.mj-test-status');
              const setStatus = (txt, ok) => {
                if (!status) return;
                status.textContent = txt;
                status.style.color = ok ? 'var(--color-green)' : 'var(--color-red)';
              };
              if (!this.plugin.settings.apiKey) {
                setStatus(tr('还没填 API Key', 'No API key yet'), false);
                return;
              }
              btn.setDisabled(true);
              btn.setButtonText(tr('测试中…', 'Testing…'));
              setStatus(tr('正在请求…', 'Requesting…'), true);
              const t0 = Date.now();
              try {
                const r = await callAI(this.plugin.settings, { caption: tr('一个鸡蛋', 'one boiled egg'), mealType: '早餐' });
                const ms = Date.now() - t0;
                const names = (r.items || []).map((i) => i.name).join(', ') || '—';
                setStatus(`✓ ${ms}ms · ${names} ${energyText(r.calories, this.plugin.settings)} · C${round(r.carbs)} P${round(r.protein)} F${round(r.fat)}`, true);
              } catch (e) {
                setStatus('✗ ' + errMsg(e), false);
              } finally {
                btn.setDisabled(false);
                btn.setButtonText(tr('测试', 'Test'));
              }
            });
        });

      pane.createEl('p', { cls: 'setting-item-description mj-test-status', text: '' });

      new Setting(pane)
        .setName(tr('识别后先在餐盘预览', 'Review in plate before saving'))
        .setDesc(tr('开启后先装入弹窗餐盘供微调克数与热量；关闭则识别完直接写入。', 'Review and edit grams/energy in the plate before saving. Turn off for instant logging.'))
        .addToggle((t) =>
          t.setValue(s.previewBeforeSave !== false).onChange(async (v) => {
            s.previewBeforeSave = v;
            await this.plugin.saveSettings();
          })
        );

      /* ---- 内置免费食物信息接口 ---- */
      pane.createEl('h3', { text: tr('内置免费食物信息接口', 'Built-in free nutrition databases') });

      const freeBox = pane.createDiv({ cls: 'mj-free-db-card' });
      const f1 = freeBox.createDiv({ cls: 'mj-free-db-row' });
      f1.createSpan({ cls: 'mj-free-db-badge', text: tr('免费离线', 'Free · Offline') });
      f1.createSpan({
        cls: 'mj-free-db-text',
        text: tr(
          `内置《中国食物成分表》常见单一食材参考库（${FOOD_TABLE.length} 种），自动兜底校正 AI 偏差。`,
          `Built-in single-ingredient reference table (${FOOD_TABLE.length} foods) auto-corrects AI drift.`
        ),
      });
      const f2 = freeBox.createDiv({ cls: 'mj-free-db-row' });
      f2.createSpan({ cls: 'mj-free-db-badge is-net', text: tr('免费免 Key', 'Free · No Key') });
      f2.createSpan({
        cls: 'mj-free-db-text',
        text: tr(
          '已接入 Open Food Facts 开源条形码数据库，记餐时扫码或输条码直查包装食品真实营养表。',
          'Open Food Facts barcode API built in — scan or type barcodes for exact packaged nutrition.'
        ),
      });

      new Setting(pane)
        .setName(tr('启用内置成分表校准', 'Enable built-in food table calibration'))
        .setDesc(tr('AI 给出克数后用内置食材库复核，偏差超 25% 自动修正。', 'Cross-check single ingredients against built-in data; corrects >25% drift.'))
        .addToggle((t) =>
          t.setValue(s.useFoodTable !== false).onChange(async (v) => {
            s.useFoodTable = v;
            FOOD_TABLE_ON = v;
            await this.plugin.saveSettings();
          })
        );

      new Setting(pane)
        .setName(tr('Open Food Facts 条码查营养', 'Open Food Facts barcode lookup'))
        .setDesc(tr('无需任何 API Key，免费查询包装食品每 100g 真实热量与营养成分。', 'Free, keyless lookup for packaged food nutrition facts.'))
        .addButton((b) =>
          b.setButtonText(tr('立即体验扫码记录', 'Try barcode lookup')).onClick(() => this.plugin.openBarcodeCapture())
        );

      new Setting(pane)
        .setName(tr('个人食物字典（可选）', 'Personal food dictionary (optional)'))
        .setDesc(tr('指定一篇表格笔记路径（如 MealLog/FoodDict.md），优先命中自定义营养值。', 'Path to a Markdown table note (e.g. MealLog/FoodDict.md) with exact values.'))
        .addText((t) =>
          t
            .setPlaceholder('MealLog/FoodDict.md')
            .setValue(s.foodDictPath || '')
            .onChange(async (v) => {
              s.foodDictPath = v.trim();
              await this.plugin.saveSettings();
            })
        );

      group(
        tr('高级请求参数', 'Advanced AI parameters'),
        tr('自定义 Base URL、图片精度、JSON 模式与补充提示词。', 'Base URL, image detail, JSON mode & extra prompt.'),
        false,
        (box) => {
          new Setting(box)
            .setName(tr('接口地址', 'Base URL'))
            .setDesc(tr('OpenAI 兼容格式 Base URL。', 'OpenAI-compatible base URL.'))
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
            .setName(tr('图片精度', 'Image detail'))
            .setDesc(tr('auto 省心；low 更省额度；high 更准但消耗更多 token。', 'auto is balanced; low saves tokens; high is more detailed.'))
            .addDropdown((dd) =>
              dd
                .addOptions({ low: 'low', auto: 'auto', high: 'high' })
                .setValue(s.imageDetail || 'auto')
                .onChange(async (v) => {
                  s.imageDetail = v;
                  await this.plugin.saveSettings();
                })
            );

          new Setting(box)
            .setName(tr('JSON 模式', 'JSON mode'))
            .setDesc(tr('部分兼容接口不支持 response_format，报错可关闭。', 'Turn off if your provider rejects response_format.'))
            .addToggle((t) =>
              t.setValue(s.useJsonMode).onChange(async (v) => {
                s.useJsonMode = v;
                await this.plugin.saveSettings();
              })
            );

          new Setting(box)
            .setName(tr('追加提示词', 'Extra prompt'))
            .setDesc(tr('例如「食堂炒菜默认按中油估算」。', 'e.g. "Assume restaurant portions are large."'))
            .addTextArea((t) =>
              t
                .setPlaceholder(tr('可留空', 'Optional'))
                .setValue(s.extraPrompt)
                .onChange(async (v) => {
                  s.extraPrompt = v;
                  await this.plugin.saveSettings();
                })
            );
        }
      );
    }

    /* ================= Tab 2: 饮食设置 ================= */
    if (this.activeTab === 'diet') {
      const prof = (s.userProfile = Object.assign({}, DEFAULT_SETTINGS.userProfile, s.userProfile || {}));

      pane.createEl('h3', { text: tr('个人档案（AI 建议依据）', 'Personal profile (for AI advice)') });

      new Setting(pane)
        .setName(tr('当前目标', 'Fitness goal'))
        .setDesc(tr('用于每餐 AI 点评、每日总结以及智能推荐每日营养目标。', 'Guides meal tips, daily summaries and recommended targets.'))
        .addDropdown((dd) => {
          for (const [k, v] of Object.entries(PROFILE_GOALS)) dd.addOption(k, tr(v.zh, v.en));
          dd.setValue(prof.goal || 'maintain');
          dd.onChange(async (v) => {
            prof.goal = v;
            await this.plugin.saveSettings();
          });
        });

      const bodyRow = new Setting(pane)
        .setName(tr('身体数据', 'Body metrics'))
        .setDesc(tr('性别、身高、体重与年龄，仅保存在本地用于估算热量需求。', 'Gender, height, weight and age — stored locally only.'));
      bodyRow.settingEl.addClass('mj-setting-block');
      const bodyGrid = bodyRow.controlEl.createDiv({ cls: 'mj-profile-grid' });

      const gCell = bodyGrid.createDiv({ cls: 'mj-target-cell' });
      gCell.createSpan({ cls: 'mj-target-label', text: tr('性别', 'Gender') });
      const gSel = gCell.createEl('select', { cls: 'dropdown mj-profile-sel' });
      for (const [k, v] of Object.entries(PROFILE_GENDERS)) {
        const opt = gSel.createEl('option', { value: k, text: tr(v.zh, v.en) });
        if ((prof.gender || 'other') === k) opt.selected = true;
      }
      gSel.addEventListener('change', async () => {
        prof.gender = gSel.value;
        await this.plugin.saveSettings();
      });

      for (const [field, label, unit, min, max] of [
        ['heightCm', tr('身高', 'Height'), 'cm', 100, 230],
        ['weightKg', tr('体重', 'Weight'), 'kg', 30, 220],
        ['age', tr('年龄', 'Age'), tr('岁', 'yr'), 12, 100],
      ]) {
        const cell = bodyGrid.createDiv({ cls: 'mj-target-cell' });
        cell.createSpan({ cls: 'mj-target-label', text: label });
        const inp = cell.createEl('input', {
          cls: 'mj-target-input text-input',
          attr: { type: 'number', inputmode: 'decimal', min: String(min), max: String(max) },
        });
        inp.value = prof[field] != null ? String(prof[field]) : '';
        inp.addEventListener('change', async () => {
          const val = Number(inp.value);
          if (val > 0) prof[field] = val;
          await this.plugin.saveSettings();
        });
        cell.createSpan({ cls: 'mj-target-unit', text: unit });
      }

      new Setting(pane)
        .setName(tr('日常活动量', 'Activity level'))
        .addDropdown((dd) => {
          for (const [k, v] of Object.entries(PROFILE_ACTIVITIES)) dd.addOption(k, tr(v.zh, v.en));
          dd.setValue(prof.activity || 'light');
          dd.onChange(async (v) => {
            prof.activity = v;
            await this.plugin.saveSettings();
          });
        });

      new Setting(pane)
        .setName(tr('饮食偏好 / 忌口', 'Diet preference / notes'))
        .setDesc(tr('例如「控糖少油、乳糖不耐受、晚餐尽量少碳水」。', 'e.g. "Low sugar, lactose intolerant, lighter carbs at dinner."'))
        .addText((t) =>
          t
            .setPlaceholder(tr('可留空', 'Optional'))
            .setValue(prof.dietNote || '')
            .onChange(async (v) => {
              prof.dietNote = v.trim();
              await this.plugin.saveSettings();
            })
        );

      /* ---- 每日目标与 AI 建议 ---- */
      pane.createEl('h3', { text: tr('每日营养目标与 AI 点评', 'Daily targets & AI reviews') });

      const modeSetting = new Setting(pane)
        .setName(tr('目标设定方式', 'Target mode'))
        .setDesc(tr('可完全自定义数字，也可接收基于个人档案的科学/AI 建议值。', 'Set custom numbers or use profile-based / AI-recommended targets.'));
      modeSetting.settingEl.addClass('mj-setting-block');
      const modeBtns = modeSetting.controlEl.createDiv({ cls: 'mj-layout-btns' });
      const curMode = s.targetMode === 'ai' ? 'ai' : 'custom';
      for (const [mk, ml] of [
        ['custom', tr('手动自定义', 'Custom')],
        ['ai', tr('✨ 接收 AI / 科学建议', '✨ AI / Smart recommend')],
      ]) {
        const mb = modeBtns.createEl('button', {
          cls: `mj-layout-btn${curMode === mk ? ' is-active' : ''}`,
          text: ml,
          attr: { type: 'button' },
        });
        mb.addEventListener('click', async () => {
          s.targetMode = mk;
          if (mk === 'ai' && !s.aiTargetReason) {
            const rec = calcRecommendedTargets(prof);
            s.targets = { calories: rec.calories, carbs: rec.carbs, protein: rec.protein, fat: rec.fat };
            s.aiTargetReason = rec.reason;
          }
          await this.plugin.saveSettings();
          this.plugin.refreshAllViews();
          this.display();
        });
      }

      if (curMode === 'ai') {
        const recBar = pane.createDiv({ cls: 'mj-ai-target-box' });
        const recReason = recBar.createDiv({
          cls: 'mj-ai-target-reason',
          text: s.aiTargetReason || tr('点击右侧按钮，按个人档案一键生成推荐目标。', 'Generate targets tailored to your profile.'),
        });
        const recBtns = recBar.createDiv({ cls: 'mj-ai-target-actions' });

        const formulaBtn = recBtns.createEl('button', {
          cls: 'mj-layout-btn',
          text: tr('公式一键估算', 'Formula estimate'),
          attr: { type: 'button' },
        });
        formulaBtn.addEventListener('click', async () => {
          const rec = calcRecommendedTargets(prof);
          s.targets = { calories: rec.calories, carbs: rec.carbs, protein: rec.protein, fat: rec.fat };
          s.aiTargetReason = rec.reason;
          await this.plugin.saveSettings();
          this.plugin.refreshAllViews();
          this.display();
          notify(tr('已按个人档案更新推荐目标', 'Targets updated from your profile'));
        });

        const aiBtn = recBtns.createEl('button', {
          cls: 'mj-layout-btn is-active',
          text: tr('✨ 让 AI 精准推荐', '✨ Ask AI'),
          attr: { type: 'button' },
        });
        aiBtn.addEventListener('click', async () => {
          if (!s.apiKey || !s.model) {
            notify(tr('请先在「AI 设置」填好 API Key 与模型', 'Set API key & model in AI settings first'), 3500);
            return;
          }
          aiBtn.disabled = true;
          aiBtn.textContent = tr('计算中…', 'Thinking…');
          try {
            const rec = await suggestTargetsByAI(s);
            s.targets = { calories: rec.calories, carbs: rec.carbs, protein: rec.protein, fat: rec.fat };
            s.aiTargetReason = rec.reason;
            await this.plugin.saveSettings();
            this.plugin.refreshAllViews();
            this.display();
            notify(tr('✨ 已应用 AI 推荐每日目标', '✨ AI targets applied'));
          } catch (e) {
            recReason.textContent = tr('AI 推荐失败：', 'AI failed: ') + errMsg(e);
          } finally {
            if (aiBtn.isConnected) {
              aiBtn.disabled = false;
              aiBtn.textContent = tr('✨ 让 AI 精准推荐', '✨ Ask AI');
            }
          }
        });
      }

      const tgRow = new Setting(pane)
        .setName(tr('每日营养目标数值', 'Daily target numbers'))
        .setDesc(tr('用于面板进度环、参考虚线与月历达标分级，随时可微调。', 'Used by rings, target lines and calendar shading.'));
      tgRow.settingEl.addClass('mj-setting-block');
      const tgBox = tgRow.controlEl.createDiv({ cls: 'mj-target-row' });
      for (const [key, label, unit] of [
        ['calories', tr('热量', 'Energy'), 'kcal'],
        ['carbs', tr('碳水', 'Carbs'), 'g'],
        ['protein', tr('蛋白', 'Protein'), 'g'],
        ['fat', tr('脂肪', 'Fat'), 'g'],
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

      new Setting(pane)
        .setName(tr('每餐 AI 小建议', 'Per-meal AI advice'))
        .setDesc(tr('开启后，AI 会结合你的个人档案在每餐下方给出针对性简短建议。', 'When on, AI gives a short profile-tailored tip under each meal.'))
        .addToggle((t) =>
          t.setValue(s.mealAdvice !== false).onChange(async (v) => {
            s.mealAdvice = v;
            await this.plugin.saveSettings();
            this.plugin.refreshAllViews();
          })
        );

      new Setting(pane)
        .setName(tr('每日 24:00 自动总结当天饮食', 'Auto daily AI summary at 24:00'))
        .setDesc(tr('每天 24:00 后（或次日打开 Obsidian 时）自动结合个人档案总结昨日饮食并写入笔记。', 'Summarizes the day after midnight (or next launch) and saves it to the note.'))
        .addToggle((t) =>
          t.setValue(s.dailySummaryEnabled !== false).onChange(async (v) => {
            s.dailySummaryEnabled = v;
            await this.plugin.saveSettings();
            this.plugin.refreshDashboard();
          })
        );

      new Setting(pane)
        .setName(tr('能量单位', 'Energy unit'))
        .setDesc(tr('仅影响显示与输入，底层数据统一按 kcal 保存。', 'Display only — stored internally in kcal.'))
        .addDropdown((dd) =>
          dd
            .addOptions({ kcal: tr('kcal（千卡）', 'kcal'), kj: tr('kJ（千焦）', 'kJ') })
            .setValue(s.energyUnit === 'kj' ? 'kj' : 'kcal')
            .onChange(async (v) => {
              s.energyUnit = v;
              await this.plugin.saveSettings();
              this.plugin.refreshAllViews();
              this.display();
            })
        );

      new Setting(pane)
        .setName(tr('饮水与每日打卡', 'Water & daily check-ins'))
        .setDesc(tr('在面板启用饮水追踪和独立打卡模块（锻炼、早睡、补剂等任意习惯），并在统计中查看月度圆点贴。', 'Track daily water and any custom habits (workout, sleep, supplements) with monthly dot cards in Statistics.'))
        .addToggle((t) =>
          t.setValue(!!s.trackHabits).onChange(async (v) => {
            s.trackHabits = v;
            await this.plugin.saveSettings();
            this.plugin.refreshAllViews();
            this.display();
          })
        );

      if (s.trackHabits) {
        new Setting(pane)
          .setName(tr('每日饮水目标', 'Daily water target'))
          .setDesc(tr('单位毫升（ml）。', 'In millilitres (ml).'))
          .addText((t) =>
            t.setValue(String(s.waterTarget || 2000)).onChange(async (v) => {
              s.waterTarget = Math.max(0, Number(v) || 0);
              await this.plugin.saveSettings();
              this.plugin.refreshDashboard();
            })
          );

        new Setting(pane)
          .setName(tr('每日打卡项目', 'Daily check-in items'))
          .setDesc(tr('用逗号分隔任意想打卡的项目（也可直接在侧边栏打卡卡片底部一键添加）。', 'Comma-separated list of habits/supplements (you can also quick-add right from the dashboard).'))
          .addText((t) =>
            t
              .setValue(s.supplementList || '')
              .setPlaceholder(tr('锻炼,早睡,肌酸,鱼油,维生素D', 'Workout, Early sleep, Creatine, Fish oil, Vitamin D'))
              .onChange(async (v) => {
                s.supplementList = v;
                await this.plugin.saveSettings();
                this.plugin.refreshDashboard();
              })
          );
      }

      new Setting(pane)
        .setName(tr('进阶营养层', 'Advanced nutrients'))
        .setDesc(tr('额外追踪膳食纤维、糖、钠、饱和脂肪与反式脂肪。', 'Also track fiber, sugar, sodium, saturated and trans fat.'))
        .addToggle((t) =>
          t.setValue(!!s.advancedNutrients).onChange(async (v) => {
            s.advancedNutrients = v;
            await this.plugin.saveSettings();
            this.plugin.refreshAllViews();
          })
        );

      pane.createEl('h3', { text: tr('常用食物模板', 'Favorite foods') });

      const tpls = s.templates || [];
      new Setting(pane)
        .setName(tr('管理常用食物', 'Manage favorites'))
        .setDesc(
          tr(
            `已保存 ${tpls.length} 项。可随时提前新建，支持条码录入与 AI 估算，记录时零 Token 秒记。`,
            `${tpls.length} saved. Add meals ahead of time by hand, barcode or AI estimate — log in one tap.`
          )
        )
        .addButton((b) =>
          b
            .setButtonText(tr('+ 新建', '+ New'))
            .setCta()
            .onClick(() => this.plugin.openTemplateEditor(null, () => this.display()))
        );

      for (const t of tpls) {
        const sum = sumTotals(t.items || []);
        new Setting(pane)
          .setName(t.name)
          .setDesc(
            `${t.type ? mealLabel(t.type) + ' · ' : ''}${energyText(sum.calories, s)} · C${round(sum.carbs)} P${round(sum.protein)} F${round(sum.fat)} · ${tr(`${(t.items || []).length} 项`, `${(t.items || []).length} item(s)`)}`
          )
          .addButton((b) =>
            b.setButtonText(tr('编辑', 'Edit')).onClick(() => this.plugin.openTemplateEditor(t, () => this.display()))
          )
          .addButton((b) =>
            b.setButtonText(tr('删除', 'Delete')).onClick(async () => {
              s.templates = (s.templates || []).filter((x) => x.id !== t.id);
              await this.plugin.saveSettings();
              this.plugin.refreshDashboard();
              this.display();
            })
          );
      }
    }

    /* ================= Tab: 模块中心（Life Hub） ================= */
    if (this.activeTab === 'modules') {
      pane.createEl('h3', { text: tr('生活助手模块（Life Hub）', 'Life Hub modules') });
      pane.createEl('p', {
        cls: 'setting-item-description mj-mod-intro',
        text: tr(
          '按需开启或关闭各领域模块，关闭后立即从面板和状态栏隐藏，互不干扰。',
          'Enable only the modules you need. Disabled modules stay hidden from your dashboard and status bar.'
        ),
      });

      const mods = s.modules || (s.modules = Object.assign({}, DEFAULT_SETTINGS.modules));

      new Setting(pane)
        .setName(tr('💧 饮水与每日打卡', '💧 Water & daily check-ins'))
        .setDesc(tr('在面板显示每日饮水进度条与自由打卡清单（锻炼、早睡、补剂等）。', 'Show daily water progress and customizable habit check-ins on the dashboard.'))
        .addToggle((t) =>
          t.setValue(s.trackHabits !== false).onChange(async (v) => {
            s.trackHabits = v;
            await this.plugin.saveSettings();
            this.plugin.refreshDashboard();
          })
        );

      new Setting(pane)
        .setName(tr('🍅 专注番茄钟', '🍅 Pomodoro focus'))
        .setDesc(tr('极简圆环计时器、桌面端状态栏倒计时与当日专注时长统计（数据随当日笔记本地保存）。', 'Minimal ring timer, desktop status bar readout, and daily focus log saved locally in your day note.'))
        .addToggle((t) =>
          t.setValue(mods.pomodoro !== false).onChange(async (v) => {
            mods.pomodoro = v;
            await this.plugin.saveSettings();
            if (!v && this.plugin.pomodoro) this.plugin.pomodoro.pause();
            if (this.plugin.pomodoro) this.plugin.pomodoro.syncStatusBar();
            this.plugin.refreshDashboard();
            this.display();
          })
        );

      if (mods.pomodoro !== false) {
        const pomoBox = pane.createDiv({ cls: 'mj-mod-sub' });
        const numSetting = (name, desc, key, minVal, maxVal, fallback) => {
          new Setting(pomoBox)
            .setName(name)
            .setDesc(desc)
            .addText((t) => {
              t.inputEl.type = 'number';
              t.inputEl.min = String(minVal);
              t.inputEl.max = String(maxVal);
              t.inputEl.addClass('mj-target-input');
              t.setValue(String(num(s[key]) || fallback));
              t.onChange(async (v) => {
                const n = Math.max(minVal, Math.min(maxVal, Math.round(num(v) || fallback)));
                s[key] = n;
                await this.plugin.saveSettings();
                if (this.plugin.pomodoro) this.plugin.pomodoro.syncIdleDuration();
              });
            });
        };

        numSetting(tr('专注时长（分钟）', 'Focus duration (min)'), '', 'pomodoroWorkMin', 1, 180, 25);
        numSetting(tr('短休息时长（分钟）', 'Short break (min)'), '', 'pomodoroShortMin', 1, 60, 5);
        numSetting(tr('长休息时长（分钟）', 'Long break (min)'), '', 'pomodoroLongMin', 1, 90, 15);
        numSetting(tr('长休息间隔（轮）', 'Long break interval'), tr('每完成几轮专注后进入一次长休息。', 'Sessions before a long break.'), 'pomodoroLongEvery', 2, 8, 4);
        numSetting(tr('每日专注目标（分钟）', 'Daily focus goal (min)'), tr('用于统计日历的热力图色阶与趋势目标参考线。', 'Used for heatmap shading and trend target line in Statistics.'), 'pomodoroDailyTargetMin', 10, 720, 120);

        new Setting(pomoBox)
          .setName(tr('专注结束自动开始休息', 'Auto-start break'))
          .setDesc(tr('完成一轮专注后自动启动休息倒计时。', 'Automatically start break timer after a focus session completes.'))
          .addToggle((t) =>
            t.setValue(!!s.pomodoroAutoBreak).onChange(async (v) => {
              s.pomodoroAutoBreak = v;
              await this.plugin.saveSettings();
            })
          );

        new Setting(pomoBox)
          .setName(tr('计时完成提示音', 'Completion chime'))
          .setDesc(tr('使用内置轻量 Web Audio 提示音（受「外观 → 交互音效」总开关控制）。', 'Play a subtle Web Audio chime on completion.'))
          .addToggle((t) =>
            t.setValue(s.pomodoroSound !== false).onChange(async (v) => {
              s.pomodoroSound = v;
              await this.plugin.saveSettings();
            })
          );
      }

      new Setting(pane)
        .setName(tr('🏋️ 运动与健身记录', '🏋️ Fitness & workouts'))
        .setDesc(tr('记录力量训练（动作/负重/组次/自动算容量）、有氧运动时长与每日体重（本地随当日笔记保存）。', 'Log strength sets/volume, cardio duration, and daily body weight locally in your day note.'))
        .addToggle((t) =>
          t.setValue(mods.fitness !== false).onChange(async (v) => {
            mods.fitness = v;
            await this.plugin.saveSettings();
            this.plugin.refreshDashboard();
            this.display();
          })
        );

      if (mods.fitness !== false) {
        const fitBox = pane.createDiv({ cls: 'mj-mod-sub' });
        new Setting(fitBox)
          .setName(tr('重量单位', 'Weight unit'))
          .setDesc(tr('用于体重与力量训练负重显示。', 'Unit for body weight and lifting loads.'))
          .addDropdown((dd) => {
            dd.addOption('kg', 'kg');
            dd.addOption('lb', 'lb');
            dd.setValue(s.fitnessWeightUnit === 'lb' ? 'lb' : 'kg');
            dd.onChange(async (v) => {
              s.fitnessWeightUnit = v === 'lb' ? 'lb' : 'kg';
              await this.plugin.saveSettings();
              this.plugin.refreshDashboard();
            });
          });

        new Setting(fitBox)
          .setName(tr('每周训练目标（天）', 'Weekly workout goal (days)'))
          .addText((t) => {
            t.inputEl.type = 'number';
            t.inputEl.min = '1';
            t.inputEl.max = '7';
            t.inputEl.addClass('mj-target-input');
            t.setValue(String(num(s.fitnessWeeklyGoalDays) || 4));
            t.onChange(async (v) => {
              s.fitnessWeeklyGoalDays = Math.max(1, Math.min(7, Math.round(num(v) || 4)));
              await this.plugin.saveSettings();
            });
          });
      }

      const soon = pane.createDiv({ cls: 'mj-mod-soon' });
      soon.createDiv({ cls: 'mj-mod-soon-title', text: tr('规划中的模块', 'Planned modules') });
      soon.createDiv({
        cls: 'mj-mod-soon-item',
        text: tr('💬 本地 Agent / QQ 桥接 — 可配置 Webhook / WebSocket 客户端与快捷收发面板', '💬 Local Agent / QQ bridge — configurable Webhook / WebSocket client UI'),
      });
    }

    /* ================= Tab 3: 结构设置 ================= */
    if (this.activeTab === 'storage') {
      pane.createEl('h3', { text: tr('目录结构与存储', 'Folder structure & storage') });

      const curLayout = detectFolderLayout(s.fileTemplate);
      const curRoot = templateRoot(s.fileTemplate) || 'MealLog';
      const sampleToday = applyTemplate(s.fileTemplate || NEW_TEMPLATE, moment());

      const layoutSetting = new Setting(pane).setName(tr('笔记目录格式', 'Folder layout'));
      layoutSetting.descEl.createDiv({
        text: tr(
          '随时点击切换目录层级，已有饮食笔记将实时无损迁移并自动清理空目录（双链自动更新）。',
          'Switch folder structure anytime — existing meal logs move automatically and empty folders are cleaned up.'
        ),
      });
      layoutSetting.descEl.createDiv({
        cls: 'mj-layout-preview',
        text: `${tr('当前路径：', 'Current: ')}${sampleToday}`,
      });
      layoutSetting.settingEl.addClass('mj-setting-block');
      const layoutBtns = layoutSetting.controlEl.createDiv({ cls: 'mj-layout-btns' });

      const layouts = [
        ['ymd', tr('按年 / 月', 'Year / Month')],
        ['yd', tr('按年', 'Year')],
        ['flat', tr('全部平铺', 'Flat')],
        ['custom', tr('自定义', 'Custom')],
      ];
      for (const [key, label] of layouts) {
        const btn = layoutBtns.createEl('button', {
          cls: `mj-layout-btn${curLayout === key || (key === 'custom' && this._showCustomTpl) ? ' is-active' : ''}`,
          text: label,
          attr: { type: 'button' },
        });
        btn.addEventListener('click', async () => {
          if (key === 'custom') {
            this._showCustomTpl = true;
            this.display();
            return;
          }
          this._showCustomTpl = false;
          const nextTpl = buildFolderTemplate(curRoot, key);
          if (nextTpl === String(s.fileTemplate || '').trim()) {
            this.display();
            return;
          }
          await this.plugin.promptSwitchFolderTemplate(nextTpl);
          this.display();
        });
      }

      if (curLayout === 'custom' || this._showCustomTpl) {
        let draftTpl = s.fileTemplate || NEW_TEMPLATE;
        new Setting(pane)
          .setName(tr('自定义路径模板', 'Custom path template'))
          .setDesc(tr('支持 {{date:YYYY}}、{{date:MM}}、{{date:YYYY-MM-DD}}。改完点右侧按钮实时迁移。', 'Supports {{date:YYYY}}, {{date:MM}}, {{date:YYYY-MM-DD}}. Click Apply to migrate existing files.'))
          .addText((t) =>
            t
              .setPlaceholder(NEW_TEMPLATE)
              .setValue(draftTpl)
              .onChange((v) => {
                draftTpl = v.trim();
              })
          )
          .addButton((b) =>
            b
              .setButtonText(tr('应用并迁移', 'Apply & move'))
              .setCta()
              .onClick(async () => {
                const clean = draftTpl || NEW_TEMPLATE;
                await this.plugin.promptSwitchFolderTemplate(clean);
                this.display();
              })
          );
      }

      new Setting(pane)
        .setName(tr('文件列表最新在前', 'Newest first in file explorer'))
        .setDesc(tr('把文件列表排序设为「创建时间（新→旧）」，今天排在文件夹第一位。', 'Sorts the vault file explorer by created time (new → old) so today stays on top.'))
        .addButton((b) => b.setButtonText(tr('应用', 'Apply')).onClick(() => this.plugin.setExplorerNewestFirst(true)));

      new Setting(pane)
        .setName(tr('保存餐食照片', 'Save meal photos'))
        .setDesc(tr('把压缩后的照片存进仓库，在笔记卡片中自动拼成手账网格。', 'Keep compressed photos in the vault for the card photo grid.'))
        .addToggle((t) =>
          t.setValue(!!s.saveImages).onChange(async (v) => {
            s.saveImages = v;
            await this.plugin.saveSettings();
            this.display();
          })
        );

      if (s.saveImages) {
        new Setting(pane)
          .setName(tr('图片存放位置', 'Photo location'))
          .setDesc(tr('默认跟随 Obsidian 的「附件默认位置」。', 'Follows Obsidian\u2019s attachment folder by default.'))
          .addDropdown((dd) =>
            dd
              .addOptions({ attachment: tr('跟随附件设置', 'Attachment setting'), custom: tr('指定文件夹', 'Custom folder') })
              .setValue(s.imageMode || 'attachment')
              .onChange(async (v) => {
                s.imageMode = v;
                await this.plugin.saveSettings();
                this.display();
              })
          );

        if ((s.imageMode || 'attachment') === 'custom') {
          new Setting(pane)
            .setName(tr('图片文件夹', 'Photo folder'))
            .setDesc(tr('不存在会自动创建。', 'Created if missing.'))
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

      group(
        tr('存储与索引高级选项', 'Advanced storage & indexing'),
        tr('根目录名称、月索引 00-Index.md、frontmatter 属性与一周起始日。', 'Root folder, monthly 00-Index.md, frontmatter properties & week start.'),
        false,
        (box) => {
          let rootDraft = curRoot;
          new Setting(box)
            .setName(tr('根目录名称', 'Root folder'))
            .setDesc(tr('所有饮食记录所在的顶层文件夹（默认 MealLog）。', 'Top-level folder for meal logs (default: MealLog).'))
            .addText((t) =>
              t
                .setPlaceholder('MealLog')
                .setValue(rootDraft)
                .onChange((v) => {
                  rootDraft = v.trim().replace(/^\/+|\/+$/g, '');
                })
            )
            .addButton((b) =>
              b.setButtonText(tr('应用并迁移', 'Apply & move')).onClick(async () => {
                const nextRoot = rootDraft || 'MealLog';
                const nextTpl =
                  curLayout === 'custom'
                    ? String(s.fileTemplate || NEW_TEMPLATE).replace(new RegExp('^' + curRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/'), `${nextRoot}/`)
                    : buildFolderTemplate(nextRoot, curLayout);
                await this.plugin.promptSwitchFolderTemplate(nextTpl);
                this.display();
              })
            );

          new Setting(box)
            .setName(tr('月索引笔记（00-Index.md）', 'Monthly index note (00-Index.md)'))
            .setDesc(tr('在每个文件夹内维护按日期倒序的 00-Index.md，今天置顶。', 'Maintains a newest-first 00-Index.md inside each folder with today on top.'))
            .addToggle((t) =>
              t.setValue(s.monthIndex !== false).onChange(async (v) => {
                s.monthIndex = v;
                await this.plugin.saveSettings();
                if (v) await updateMonthIndex(this.app, s, moment().format('YYYY-MM-DD'));
              })
            );

          new Setting(box)
            .setName(tr('写入笔记属性（Frontmatter）', 'Write note properties'))
            .setDesc(tr('把每日汇总写进 frontmatter，供 Dataview 查询。', 'Write daily totals to frontmatter for Dataview.'))
            .addToggle((t) =>
              t.setValue(!!s.writeFrontmatter).onChange(async (v) => {
                s.writeFrontmatter = v;
                await this.plugin.saveSettings();
              })
            );

          new Setting(box)
            .setName(tr('一周从哪天开始', 'Week starts on'))
            .setDesc(tr('影响柱状图与月历排布。', 'Affects weekly bars and the calendar.'))
            .addDropdown((dd) =>
              dd
                .addOptions({ sunday: tr('周日', 'Sunday'), monday: tr('周一', 'Monday') })
                .setValue(s.weekStart || 'sunday')
                .onChange(async (v) => {
                  s.weekStart = v;
                  await this.plugin.saveSettings();
                  this.plugin.refreshDashboard();
                })
            );
        }
      );
    }

    /* ================= Tab 4: 外观与关于 ================= */
    if (this.activeTab === 'appearance') {
      pane.createEl('h3', { text: tr('界面与外观', 'Appearance') });

      new Setting(pane)
        .setName(tr('界面语言', 'Language'))
        .setDesc(tr('切换插件界面语言；命令面板名称在重启 Obsidian 后更新。', 'Plugin UI language. Command names update after restart.'))
        .addDropdown((dd) =>
          dd
            .addOptions({ auto: tr('跟随 Obsidian', 'Follow Obsidian'), zh: '简体中文', en: 'English' })
            .setValue(s.language || 'auto')
            .onChange(async (v) => {
              s.language = v;
              setLang(v);
              await this.plugin.saveSettings();
              this.plugin.refreshAllViews();
              this.display();
            })
        );

      new Setting(pane)
        .setName(tr('配色风格', 'Color style'))
        .setDesc(tr('「温润手账」采用暖纸层次与低饱和食材色系；「跟随主题」沿用当前主题色。', '"Warm journal" uses soft paper tones; "Follow theme" uses Obsidian\u2019s accent.'))
        .addDropdown((dd) =>
          dd
            .addOptions({ botanical: tr('温润自然手账（默认）', 'Warm journal (default)'), obsidian: tr('跟随 Obsidian 主题色', 'Follow Obsidian theme') })
            .setValue(s.styleTheme === 'obsidian' ? 'obsidian' : 'botanical')
            .onChange(async (v) => {
              s.styleTheme = v;
              await this.plugin.saveSettings();
              applyScale(containerEl, s);
              this.plugin.refreshAllViews();
            })
        );

      new Setting(pane)
        .setName(tr('图标风格', 'Icon style'))
        .setDesc(tr('早餐/午餐/晚餐/加餐、碳水/蛋白/脂肪与饮水等图标的呈现风格。', 'Style for meal type, macro and water icons.'))
        .addDropdown((dd) =>
          dd
            .addOptions({ emoji: tr('Emoji 表情（默认）', 'Emoji (default)'), line: tr('极简线条图标', 'Minimal line icons') })
            .setValue(s.iconStyle === 'line' ? 'line' : 'emoji')
            .onChange(async (v) => {
              s.iconStyle = v;
              ICON_STYLE = v;
              await this.plugin.saveSettings();
              this.plugin.refreshAllViews();
            })
        );

      new Setting(pane)
        .setName(tr('微交互触感音效', 'Subtle UI sound effects'))
        .setDesc(tr('勾选打卡、记录餐食或点击快捷份量时播放轻柔触感微音效（Web Audio 合成，无需联网）。', 'Plays gentle synthesized tactile clicks on check-ins, quick taps and meal saves.'))
        .addToggle((t) =>
          t.setValue(s.soundEffects !== false).onChange(async (v) => {
            s.soundEffects = v;
            SOUND_ON = v;
            await this.plugin.saveSettings();
            if (v) playUiSound('check');
          })
        );

      new Setting(pane)
        .setName(tr('界面字号', 'UI scale'))
        .setDesc(tr('等比调节面板、卡片与弹窗中的文字和圆环比例。', 'Scales typography and rings across dashboard, cards and modals.'))
        .addDropdown((dd) =>
          dd
            .addOptions({ '0.9': tr('紧凑', 'Compact'), '1': tr('标准', 'Default'), '1.15': tr('偏大', 'Large'), '1.3': tr('特大', 'Extra large') })
            .setValue(String(s.fontScale === 1.12 ? 1.15 : s.fontScale === 1.25 ? 1.3 : s.fontScale || 1))
            .onChange(async (v) => {
              s.fontScale = Number(v) || 1;
              await this.plugin.saveSettings();
              applyScale(containerEl, s);
              this.plugin.refreshAllViews();
            })
        );

      group(
        tr('卡片显示细节', 'Card display options'),
        tr('控制进度百分比、AI 点评与备注的显隐。', 'Toggle percentages, AI tips and notes on cards.'),
        false,
        (box) => {
          for (const [key, name, desc] of [
            ['showPercent', tr('显示进度百分比', 'Show percentages'), tr('面板四项指标环中央的百分比数字。', 'Percent labels inside dashboard rings.')],
            ['showTips', tr('显示 AI 建议', 'Show AI tips'), tr('笔记卡片底部的饮食点评便签条。', 'Short AI comment under each meal card.')],
            ['showCaptions', tr('显示备注', 'Show notes'), tr('笔记卡片底部的斜体补充说明。', 'Your own note under each meal card.')],
          ]) {
            new Setting(box)
              .setName(name)
              .setDesc(desc)
              .addToggle((t) =>
                t.setValue(s[key] !== false).onChange(async (v) => {
                  s[key] = v;
                  await this.plugin.saveSettings();
                  this.plugin.refreshAllViews();
                })
              );
          }
        }
      );

      if (SHOW_LEGACY_EXTRAS_UI) {
        group(tr('微信 / QQ 云端收件箱（可选）', 'Cloud relay inbox (optional)'), s.relayUrl ? tr('已配置。', 'Configured.') : tr('不用保持收起即可。', 'Leave collapsed if unused.'), !!s.relayUrl, (box) => {
          new Setting(box)
            .setName(tr('中转地址', 'Relay URL'))
            .setDesc(tr('自建 relay 服务地址。', 'Your self-hosted relay URL.'))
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
            .setName(tr('令牌', 'Token'))
            .setDesc(tr('relay 访问令牌。', 'Relay access token.'))
            .addText((t) => {
              t.setValue(s.relayToken || '').onChange(async (v) => {
                s.relayToken = v.trim();
                await this.plugin.saveSettings();
              });
              t.inputEl.setAttribute('type', 'password');
            });

          new Setting(box)
            .setName(tr('轮询间隔', 'Poll interval'))
            .setDesc(tr('每隔多少分钟自动拉取一次。', 'Minutes between pulls.'))
            .addText((t) =>
              t.setValue(String(s.pollMinutes || 5)).onChange(async (v) => {
                s.pollMinutes = Math.max(1, Number(v) || 5);
                await this.plugin.saveSettings();
                this.plugin.setupPolling();
              })
            );
        });

        const proRow = new Setting(pane)
          .setName(tr('Meal Journal Pro（规划中）', 'Meal Journal Pro (planned)'))
          .setDesc(
            tr(
              '免配置 Key 的官方识别通道、国内连锁品牌精准营养库、官方微信同步等云端服务。本地功能永久免费。',
              'Hosted recognition without your own key, curated brand nutrition DB and official chat-app sync. Local features stay free forever.'
            )
          )
          .addButton((b) => b.setButtonText(isProEnabled() ? tr('已启用', 'Active') : tr('敬请期待', 'Coming soon')).setDisabled(true));
        proRow.settingEl.addClass('mj-pro-row');
      }

      pane.createEl('h3', { text: tr('关于', 'About') });
      const curVer = (this.plugin.manifest && this.plugin.manifest.version) || '';
      new Setting(pane)
        .setName(tr('版本', 'Version'))
        .setDesc(`Meal Journal v${curVer}`)
        .addButton((btn) => {
          btn.setButtonText(tr('检查更新', 'Check for updates')).onClick(async () => {
            const hint = pane.querySelector('.mj-update-status');
            const say = (txt, color) => {
              if (!hint) return;
              hint.textContent = txt;
              hint.style.color = color || 'var(--text-muted)';
            };
            btn.setDisabled(true);
            say(tr('正在查询 GitHub…', 'Checking GitHub…'));
            try {
              const res = await requestUrl({
                url: 'https://api.github.com/repos/rshift123/obsidian_plugin_meal_journal/releases/latest',
                headers: { Accept: 'application/vnd.github+json' },
              });
              const latest = String((res.json && res.json.tag_name) || '');
              if (!latest) throw new Error('no tag');
              if (compareVersion(latest, curVer) > 0) {
                say(tr(`发现新版本 ${latest}（当前 ${curVer}）。可前往「设置 → 第三方插件」检查更新。`, `New version ${latest} (you have ${curVer}). Update from Settings → Community plugins.`), 'var(--color-orange)');
              } else {
                say(tr(`已是最新（${curVer}）`, `Up to date (${curVer})`), 'var(--color-green)');
              }
            } catch (e) {
              say(tr('查询失败：', 'Check failed: ') + errMsg(e), 'var(--color-red)');
            } finally {
              btn.setDisabled(false);
            }
          });
        });

      pane.createEl('p', { cls: 'setting-item-description mj-update-status', text: '' });
    }

    containerEl.scrollTop = scrollTop;
  }
}

/* ==================================================================
 * 插件主体
 * ================================================================== */

class MealJournalPlugin extends Plugin {
  async onload() {
    await this.loadSettings();
    setLang(this.settings.language);
    this.modelCache = [];
    this.pomodoro = new PomodoroController(this);

    this.registerView(VIEW_TYPE, (leaf) => new MealDashboardView(leaf, this));

    this.registerObsidianProtocolHandler('meal-journal', (params) => {
      const action = (params && params.action) || '';
      if (action === 'capture') this.openCapture();
      else if (action === 'barcode') this.openBarcodeCapture();
      else if (action === 'pomodoro') {
        this.activateView();
        if (this.pomodoro && this.pomodoro.isEnabled()) this.pomodoro.toggle();
      } else if (action === 'fitness') {
        this.activateView();
      } else this.activateView();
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

    const ribbonEl = this.addRibbonIcon('utensils', tr('记一餐', 'Log a meal'), () => this.openCapture());
    ensureIcon(ribbonEl, 'utensils');
    const dashEl = this.addRibbonIcon('layout-dashboard', tr('饮食面板', 'Meal dashboard'), () => this.activateView());
    ensureIcon(dashEl, 'layout-dashboard');

    this.addCommand({ id: 'capture', name: tr('记一餐（拍照/选图/常用）', 'Log a meal (photo / favorites)'), callback: () => this.openCapture() });
    this.addCommand({ id: 'capture-breakfast', name: tr('记早餐', 'Log breakfast'), callback: () => this.openCapture('早餐') });
    this.addCommand({ id: 'capture-lunch', name: tr('记午餐', 'Log lunch'), callback: () => this.openCapture('午餐') });
    this.addCommand({ id: 'capture-dinner', name: tr('记晚餐', 'Log dinner'), callback: () => this.openCapture('晚餐') });
    this.addCommand({ id: 'scan-barcode', name: tr('扫商品条码记录', 'Log by barcode'), callback: () => this.openBarcodeCapture() });
    this.addCommand({ id: 'new-favorite', name: tr('新建常用食物', 'New favorite food'), callback: () => this.openTemplateEditor(null) });
    this.addCommand({ id: 'dashboard', name: tr('打开饮食面板', 'Open meal dashboard'), callback: () => this.activateView() });
    this.addCommand({ id: 'calendar', name: tr('打开统计日历', 'Open statistics'), callback: () => this.openCalendar() });
    this.addCommand({ id: 'organize-files', name: tr('按年/月整理饮食记录', 'Organize logs by year/month'), callback: () => this.organizeFiles(true) });
    this.addCommand({
      id: 'rebuild-notes',
      name: tr('重建全部笔记卡片（升级旧格式）', 'Rebuild all note cards (upgrade old format)'),
      callback: () => this.rebuildAllNotes(),
    });
    this.addCommand({
      id: 'undo-last',
      name: tr('删除今日最后一餐', 'Delete today\u2019s last meal'),
      callback: async () => {
        const today = moment().format('YYYY-MM-DD');
        const entries = await this.readDayEntries(today);
        if (!entries.length) {
          notify(tr('今天还没有记录', 'Nothing logged today'));
          return;
        }
        const last = [...entries].sort(byTime).pop();
        await this.askDelete(today, last);
      },
    });
    this.addCommand({ id: 'pull-inbox', name: tr('从云端收件箱拉取', 'Pull cloud inbox'), callback: () => this.pullInbox(true) });
    this.addCommand({
      id: 'pomodoro-toggle',
      name: tr('开始 / 暂停专注番茄钟', 'Start / pause Pomodoro timer'),
      callback: () => {
        if (!this.pomodoro || !this.pomodoro.isEnabled()) {
          notify(tr('请先在「设置 → 🧩 模块」中开启专注番茄钟', 'Enable Pomodoro focus in Settings → Modules first'), 3000);
          return;
        }
        this.pomodoro.toggle();
      },
    });
    this.addCommand({
      id: 'log-workout',
      name: tr('记录运动与健身', 'Log workout & fitness'),
      callback: () => {
        if (this.settings.modules && this.settings.modules.fitness === false) {
          notify(tr('请先在「设置 → 🧩 模块」中开启运动与健身模块', 'Enable Fitness & workouts in Settings → Modules first'), 3000);
          return;
        }
        this.activateView();
      },
    });

    if (typeof this.addStatusBarItem === 'function') {
      try {
        const sb = this.addStatusBarItem();
        this.pomodoro.attachStatusBar(sb);
      } catch (e) {
        /* mobile or unsupported environment */
      }
    }

    this.addSettingTab(new MealJournalSettingTab(this.app, this));

    this.app.workspace.onLayoutReady(async () => {
      this.setupPolling();
      this.setupMidnightSummary();
      if (this.settings.relayUrl) this.pullInbox(false);

      const hasLeaf = this.app.workspace.getLeavesOfType(VIEW_TYPE).length > 0;
      const firstRun = !this.settings.panelOpenedOnce;
      const needRestore = !this.settings.panelRestored;
      if (!hasLeaf && (firstRun || needRestore)) {
        try {
          await this.activateView();
        } catch (e) {
          console.error('[meal-journal] open dashboard failed', e);
        }
      }
      if (firstRun || needRestore) {
        this.settings.panelOpenedOnce = true;
        this.settings.panelRestored = true;
        await this.saveSettings();
      }

      // 老用户：路径还是旧的扁平结构，征求一次是否按年/月整理
      if (!this.settings.layoutPrompted && String(this.settings.fileTemplate || '').trim() === LEGACY_TEMPLATE) {
        const hasOld = this.app.vault
          .getMarkdownFiles()
          .some((f) => f.path.indexOf('MealLog/') === 0 && f.path.split('/').length === 2 && /^\d{4}-\d{2}-\d{2}$/.test(f.basename));
        if (hasOld) {
          new FolderMigrationModal(this.app, this).open();
        } else {
          this.settings.fileTemplate = NEW_TEMPLATE;
          this.settings.layoutPrompted = true;
          await this.saveSettings();
        }
      }
    });
  }

  onunload() {
    if (this.pollTimer) window.clearInterval(this.pollTimer);
    if (this.summaryTimer) window.clearInterval(this.summaryTimer);
    if (this.pomodoro) this.pomodoro.destroy();
  }

  setupMidnightSummary() {
    if (this.summaryTimer) window.clearInterval(this.summaryTimer);
    setTimeout(() => this.checkMidnightSummary(), 3500);
    this.summaryTimer = window.setInterval(() => this.checkMidnightSummary(), 60 * 1000);
  }

  async checkMidnightSummary() {
    if (this.settings.dailySummaryEnabled === false) return;
    if (!this.settings.apiKey || !this.settings.model) return;
    const yesterday = moment().subtract(1, 'days').format('YYYY-MM-DD');
    if (this._summaryCheckedDate === yesterday || this._summaryRunning) return;
    this._summaryCheckedDate = yesterday;
    try {
      const day = await readDayPayload(this.app, this, yesterday);
      if (!day.entries.length || String(day.summary || '').trim()) return;
      await this.generateDaySummary(yesterday, false);
    } catch (e) {
      console.error('[meal-journal] midnight summary check failed', e);
    }
  }

  async generateDaySummary(dateStr, interactive) {
    if (this._summaryRunning) return '';
    if (!this.settings.apiKey || !this.settings.model) {
      if (interactive) notify(tr('请先在设置 → AI 与校准中填写 API Key 和模型', 'Set your API key and model in Settings first'), 4000);
      return '';
    }
    this._summaryRunning = true;
    try {
      const day = await readDayPayload(this.app, this, dateStr);
      if (!day.entries.length) {
        if (interactive) notify(tr('这天还没有饮食记录', 'No meals logged on this day'));
        return '';
      }
      const summary = await generateDailySummaryText(this.settings, dateStr, day);
      if (!summary) return '';
      day.summary = summary;
      day.summaryAt = moment().toISOString();
      await writeDay(this.app, this.settings, dateStr, day);
      this.refreshDashboard();
      if (interactive) notify(tr('✨ 已生成当日 AI 饮食总结', '✨ Daily AI summary saved'), 2600);
      return summary;
    } catch (e) {
      if (interactive) notify(tr('生成总结失败：', 'Summary failed: ') + errMsg(e), 4500);
      return '';
    } finally {
      this._summaryRunning = false;
    }
  }

  async loadSettings() {
    const raw = await this.loadData();
    this.settings = Object.assign({}, DEFAULT_SETTINGS, raw || {});
    // 已有用户（data.json 里没有 language）保持中文，不因 Obsidian 是英文界面突然变语言
    if (raw && !raw.language) this.settings.language = 'zh';
    // 已有用户没存过路径模板时，沿用旧的扁平路径，由迁移弹窗征求意见
    if (raw && !raw.fileTemplate) this.settings.fileTemplate = LEGACY_TEMPLATE;
    this.settings.targets = Object.assign({}, DEFAULT_SETTINGS.targets, this.settings.targets || {});
    this.settings.userProfile = Object.assign({}, DEFAULT_SETTINGS.userProfile, this.settings.userProfile || {});
    this.settings.modules = Object.assign({}, DEFAULT_SETTINGS.modules, this.settings.modules || {});
    this.settings.seenIds = Array.isArray(this.settings.seenIds) ? this.settings.seenIds : [];
    this.settings.templates = Array.isArray(this.settings.templates) ? this.settings.templates : [];
    if (!this.settings.barcodeCache || typeof this.settings.barcodeCache !== 'object') this.settings.barcodeCache = {};
    FOOD_TABLE_ON = this.settings.useFoodTable !== false;
    ICON_STYLE = this.settings.iconStyle || 'emoji';
    SOUND_ON = this.settings.soundEffects !== false;
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  dayPath(dateStr) {
    const tpl = String(this.settings.fileTemplate || '').trim() || DEFAULT_SETTINGS.fileTemplate;
    return normalizePath(applyTemplate(tpl, mdate(dateStr)));
  }

  async readDayEntries(dateStr) {
    const path = this.dayPath(dateStr);
    const f = this.app.vault.getAbstractFileByPath(path);
    if (!f || !(f instanceof TFile)) return [];
    try {
      const content = await this.app.vault.cachedRead(f);
      return parseEntries(content);
    } catch (e) {
      return [];
    }
  }

  /** 插件管理目录下所有按日期命名的笔记（递归，兼容年/月子文件夹） */
  managedDayFiles() {
    const root = templateRoot(this.settings.fileTemplate);
    let files = [];
    try {
      files = this.app.vault.getMarkdownFiles();
    } catch (e) {
      return [];
    }
    return files.filter((f) => {
      if (root && f.path.indexOf(root + '/') !== 0) return false;
      return /(\d{4}-\d{2}-\d{2})/.test(f.basename);
    });
  }

  /** 自动提取近 14 天高频常吃组合，作为免配置的快捷候选 */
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
    const map = {};
    for (const f of this.managedDayFiles()) {
      let date = (f.basename.match(/(\d{4}-\d{2}-\d{2})/) || [])[1] || '';
      const cache = this.app.metadataCache.getFileCache(f);
      const fm = (cache && cache.frontmatter) || {};
      let row = null;
      try {
        const body = await this.app.vault.cachedRead(f);
        const fence = body.match(/```meal-log\s*\r?\n([\s\S]*?)\r?\n```/);
        if (fence) {
          const obj = JSON.parse(fence[1]) || {};
          if (obj.date && /^\d{4}-\d{2}-\d{2}$/.test(obj.date)) date = obj.date;
          const t = sumTotals(Array.isArray(obj.entries) ? obj.entries : []);
          const fInfo = sumFocusMinutes(obj.focus);
          const fitInfo = calcFitnessStats(obj.fitness);
          row = Object.assign({}, t, {
            water: num(obj.water),
            supps: obj.supps && typeof obj.supps === 'object' ? obj.supps : {},
            focus: fInfo.minutes,
            focusCount: fInfo.count,
            weight: fitInfo.weightKg,
            workout: fitInfo.totalCount,
            workoutVolume: fitInfo.volume,
            cardioMin: fitInfo.cardioMin,
          });
        }
      } catch (e) {
        row = null;
      }
      if (!row && fm.calories != null) {
        row = { calories: num(fm.calories), carbs: num(fm.carbs_g), protein: num(fm.protein_g), fat: num(fm.fat_g), water: 0 };
        for (const k of ADV_KEYS) row[k] = 0;
      }
      if (row && date) map[date] = row;
    }
    return map;
  }

  async openCalendar() {
    const data = await this.collectDailyTotals();
    new CalendarModal(this.app, this, data).open();
  }

  async rebuildAllNotes() {
    let done = 0;
    let failed = 0;
    for (const f of this.managedDayFiles()) {
      try {
        const content = await this.app.vault.read(f);
        const entries = parseEntries(content);
        if (!entries.length) continue;
        const m = f.basename.match(/(\d{4}-\d{2}-\d{2})/);
        const dateStr = m ? m[1] : (entries[0] && entries[0].date) || '';
        if (!dateStr) continue;

        const totals = sumTotals(entries);
        const prev = await readDayPayload(this.app, this, dateStr);
        const rebuiltBlock = {
          v: 2,
          date: dateStr,
          targets: this.settings.targets,
          entries,
          water: prev.water,
          caffeine: prev.caffeine,
          supps: prev.supps,
          summary: prev.summary,
          summaryAt: prev.summaryAt,
        };
        if (prev.focus && Array.isArray(prev.focus.sessions) && prev.focus.sessions.length) {
          rebuiltBlock.focus = prev.focus;
        }
        if (hasFitnessData(prev.fitness)) {
          rebuiltBlock.fitness = normalizeFitness(prev.fitness);
        }
        let next = setNoteBlock(content, rebuiltBlock);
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
        console.error('[meal-journal] rebuild failed', f.path, e);
      }
    }
    notify(tr(`已重建 ${done} 篇${failed ? `，${failed} 篇失败` : ''}`, `Rebuilt ${done} note(s)${failed ? `, ${failed} failed` : ''}`), 4000);
  }

  /**
   * 弹窗确认后实时切换目录格式，并双向迁移所有已有饮食笔记 + 清理空子目录。
   * 支持在「按年/月 ↔ 按年 ↔ 平铺 ↔ 自定义」之间随时来回无损切换。
   */
  async promptSwitchFolderTemplate(nextTpl) {
    const cleanTpl = String(nextTpl || '').trim() || NEW_TEMPLATE;
    const oldTpl = String(this.settings.fileTemplate || '').trim() || NEW_TEMPLATE;
    const files = this.managedDayFiles();
    const pending = [];

    for (const f of files) {
      const m = f.basename.match(/^(\d{4}-\d{2}-\d{2})$/);
      if (!m) continue;
      const target = normalizePath(applyTemplate(cleanTpl, mdate(m[1])));
      if (target !== f.path) pending.push({ file: f, dateStr: m[1], target });
    }

    if (!pending.length) {
      this.settings.fileTemplate = cleanTpl;
      this.settings.layoutPrompted = true;
      await this.saveSettings();
      notify(tr('已切换目录格式', 'Folder layout updated'));
      return { moved: 0, skipped: 0 };
    }

    const sampleBefore = normalizePath(applyTemplate(oldTpl, moment()));
    const sampleAfter = normalizePath(applyTemplate(cleanTpl, moment()));
    const ok = await new ConfirmModal(
      this.app,
      {
        title: tr('切换目录格式并实时迁移？', 'Switch layout & move files?'),
        body: tr(
          `示例：${sampleBefore}\n　→　${sampleAfter}\n\n将实时移动 ${pending.length} 篇饮食笔记（双链自动更新，空子文件夹自动清理）。`,
          `Example:\n${sampleBefore}\n→ ${sampleAfter}\n\n${pending.length} meal log(s) will be moved now (links update automatically, empty subfolders are cleaned up).`
        ),
        cta: tr('立即切换并迁移', 'Switch & move'),
        safe: true,
      },
      this
    ).openAndWait();
    if (!ok) return { moved: 0, skipped: 0 };

    return this.applyFolderTemplate(cleanTpl, true);
  }

  async applyFolderTemplate(nextTpl, showNotice) {
    const oldRoot = templateRoot(this.settings.fileTemplate);
    const cleanTpl = String(nextTpl || '').trim() || NEW_TEMPLATE;
    const files = this.managedDayFiles();

    this.settings.fileTemplate = cleanTpl;
    this.settings.layoutPrompted = true;
    await this.saveSettings();

    const oldFolders = new Set();
    const movedDates = [];
    let moved = 0;
    let skipped = 0;

    for (const f of files) {
      const m = f.basename.match(/^(\d{4}-\d{2}-\d{2})$/);
      if (!m) continue;
      const target = this.dayPath(m[1]);
      if (target === f.path) continue;
      try {
        const body = await this.app.vault.cachedRead(f);
        if (!/```meal-log|%%\s*mj-data|MJ:MANAGED/.test(body)) continue;
        if (this.app.vault.getAbstractFileByPath(target)) {
          skipped++;
          continue;
        }
        const prevDir = f.parent ? f.parent.path : '';
        if (prevDir) oldFolders.add(prevDir);
        await ensureFolder(this.app, target.split('/').slice(0, -1).join('/'));
        await this.app.fileManager.renameFile(f, target);
        movedDates.push(m[1]);
        moved++;
      } catch (e) {
        skipped++;
        console.error('[meal-journal] move failed', f.path, e);
      }
    }

    // 清理旧目录里失去日记文件的 00-Index.md，并删除变空的子文件夹（绝不删根目录或非空目录）
    const sortedDirs = Array.from(oldFolders).sort((a, b) => b.split('/').length - a.split('/').length);
    for (const dir of sortedDirs) {
      if (!dir || dir === oldRoot) continue;
      try {
        const idxFile = this.app.vault.getAbstractFileByPath(normalizePath(`${dir}/00-Index.md`));
        const stillHasLogs = this.app.vault
          .getMarkdownFiles()
          .some((x) => x.parent && x.parent.path === dir && /^\d{4}-\d{2}-\d{2}$/.test(x.basename));
        if (idxFile && idxFile instanceof TFile && !stillHasLogs) {
          await this.app.vault.delete(idxFile);
        }
        // 逐级向上清理空子目录，直到 oldRoot 停住
        let cur = dir;
        while (cur && cur !== oldRoot && (!oldRoot || cur.indexOf(oldRoot + '/') === 0)) {
          const folderObj = this.app.vault.getAbstractFileByPath(cur);
          if (folderObj && Array.isArray(folderObj.children) && folderObj.children.length === 0) {
            await this.app.vault.delete(folderObj);
            cur = cur.split('/').slice(0, -1).join('/');
          } else {
            break;
          }
        }
      } catch (e) {
        /* ignore */
      }
    }

    // 在新目录刷新索引（按涉及到的新目录去重）
    if (this.settings.monthIndex !== false && movedDates.length) {
      const seenFolders = new Set();
      for (const ds of movedDates) {
        const folder = this.dayPath(ds).split('/').slice(0, -1).join('/');
        if (seenFolders.has(folder)) continue;
        seenFolders.add(folder);
        await updateMonthIndex(this.app, this.settings, ds);
      }
    }

    if (showNotice) {
      notify(
        tr(
          `目录格式已更新：移动 ${moved} 篇记录${skipped ? `，跳过 ${skipped} 篇` : ''}`,
          `Folder layout updated: moved ${moved} log(s)${skipped ? `, skipped ${skipped}` : ''}`
        ),
        3500
      );
    }
    this.refreshDashboard();
    return { moved, skipped };
  }

  /** 兼容旧命令与迁移弹窗：一键整理为按年/月目录 */
  async organizeFiles(showNotice) {
    const root = templateRoot(this.settings.fileTemplate) || 'MealLog';
    return this.applyFolderTemplate(buildFolderTemplate(root, 'ymd'), showNotice);
  }

  /** 文件列表按创建时间倒序（新→旧）。这是 Obsidian 文件列表自身的设置，作用于整个库 */
  setExplorerNewestFirst(showNotice) {
    let ok = false;
    try {
      const leaf = this.app.workspace.getLeavesOfType('file-explorer')[0];
      const view = leaf && leaf.view;
      if (view && typeof view.setSortOrder === 'function') {
        view.setSortOrder('byCreatedTime');
        ok = true;
      }
    } catch (e) {
      ok = false;
    }
    if (showNotice) {
      notify(
        ok
          ? tr('文件列表已改为「创建时间（新→旧）」', 'File explorer now sorts by created time (new → old)')
          : tr('没能自动修改，请在文件列表顶部的排序按钮里选「创建时间（从新到旧）」', 'Could not change it automatically — use the sort button at the top of the file explorer and pick "Created time (new to old)"'),
        4000
      );
    }
    return ok;
  }

  async deleteEntry(dateStr, id) {
    const day = await readDayPayload(this.app, this, dateStr);
    const before = day.entries.length;
    day.entries = day.entries.filter((e) => e.id !== id);
    if (day.entries.length === before) {
      notify(tr('这条记录已不在笔记里，已刷新面板', 'That entry is no longer in the note — refreshed'), 2600);
      this.refreshDashboard();
      return false;
    }
    await writeDay(this.app, this.settings, dateStr, day);
    notify(tr('已删除这条记录', 'Entry deleted'));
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
      .split(/[,，、]+/)
      .map((x) => x.trim())
      .filter(Boolean);
  }

  async addHabitItem(name) {
    const clean = String(name || '').replace(/[,，、]/g, ' ').trim();
    if (!clean) return false;
    const cur = this.supplementNames();
    if (cur.indexOf(clean) >= 0) return false;
    cur.push(clean);
    this.settings.supplementList = cur.join(',');
    await this.saveSettings();
    return true;
  }

  async removeHabitItem(name) {
    const cur = this.supplementNames().filter((x) => x !== name);
    this.settings.supplementList = cur.join(',');
    await this.saveSettings();
  }

  openTemplateEditor(tpl, onSaved) {
    new TemplateEditorModal(this.app, this, tpl, onSaved).open();
  }

  /** 从某一餐存为常用：打开编辑器预填，确认名称与单品后再保存 */
  saveTemplateFromEntry(entry) {
    const names = (entry.items || []).map((i) => i.name).filter(Boolean);
    const synced = syncItemsWithTotals(entry.items || [], entry);
    const items = synced.length
      ? synced
      : [{ name: names[0] || mealLabel(entry.type) || tr('食物', 'Food'), portion: '', calories: entry.calories, carbs: entry.carbs, protein: entry.protein, fat: entry.fat }];
    this.openTemplateEditor({ name: truncate(names.slice(0, 2).join('+'), 24), type: entry.type || '', items: items.map(cleanItem) });
  }

  askEdit(dateStr, entry) {
    new EditEntryModal(this.app, this, dateStr, entry).open();
  }

  async askDelete(dateStr, entry) {
    const names = (entry.items || []).map((i) => i.name).filter(Boolean).join(tr('、', ', '));
    const head = `${entry.time || ''} ${mealLabel(entry.type)}`.trim();
    const ok = await new ConfirmModal(
      this.app,
      {
        title: tr('删除这条记录？', 'Delete this entry?'),
        body: `${head} · ${energyText(entry.calories, this.settings)}\n${names || tr('（未识别食物）', '(unknown food)')}`,
        cta: tr('删除', 'Delete'),
      },
      this
    ).openAndWait();
    if (!ok) return;
    await this.deleteEntry(dateStr, entry.id);
  }

  openCapture(presetType, dateStr, preload) {
    new CaptureModal(this.app, this, presetType, dateStr, preload).open();
  }

  openBarcodeCapture() {
    new BarcodeModal(this.app, this, (items, prod) => {
      this.openCapture(null, null, { name: prod ? prod.name : tr('条码商品', 'Barcode item'), items, source: 'barcode' });
    }).open();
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
      notify(tr('无法打开面板，请先打开一个笔记', 'Could not open the dashboard — open a note first'));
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

  /** 外观 / 单位 / 语言改动后，同步刷新面板和已打开笔记里的卡片 */
  refreshAllViews() {
    this.refreshDashboard();
    try {
      document.querySelectorAll('.mj-note').forEach((el) => applyScale(el, this.settings));
      this.app.workspace.iterateAllLeaves((leaf) => {
        const v = leaf.view;
        if (v && v.previewMode && typeof v.previewMode.rerender === 'function') {
          try {
            v.previewMode.rerender(true);
          } catch (e) {
            /* ignore */
          }
        }
      });
    } catch (e) {
      /* ignore */
    }
  }

  async logFocusSession(session, dateStr) {
    const ds = dateStr || moment().format('YYYY-MM-DD');
    const day = await readDayPayload(this.app, this, ds);
    const focus = normalizeFocus(day.focus);
    focus.sessions.push({
      id: String((session && session.id) || `pomo_${Date.now()}`),
      start: String((session && session.start) || ''),
      end: String((session && session.end) || moment().format('HH:mm')),
      minutes: Math.max(1, round(num(session && session.minutes) || 25)),
      label: String((session && session.label) || '').slice(0, 60),
      mode: (session && session.mode) || 'work',
    });
    day.focus = focus;
    await writeDay(this.app, this.settings, ds, day);
    this.refreshDashboard();
    return focus;
  }

  async addFitnessWorkout(workout, dateStr) {
    const ds = dateStr || moment().format('YYYY-MM-DD');
    const day = await readDayPayload(this.app, this, ds);
    const fit = normalizeFitness(day.fitness);
    fit.workouts.push({
      id: String((workout && workout.id) || `fit_${Date.now()}`),
      time: String((workout && workout.time) || moment().format('HH:mm')),
      kind: workout && workout.kind === 'cardio' ? 'cardio' : 'strength',
      name: String((workout && workout.name) || '').trim().slice(0, 40),
      sets: Math.max(0, round(num(workout && workout.sets))),
      reps: Math.max(0, round(num(workout && workout.reps))),
      weight: Math.max(0, round1(num(workout && workout.weight))),
      durationMin: Math.max(0, round(num(workout && workout.durationMin))),
      distanceKm: Math.max(0, round1(num(workout && workout.distanceKm))),
      calories: Math.max(0, round(num(workout && workout.calories))),
    });
    day.fitness = fit;
    await writeDay(this.app, this.settings, ds, day);
    this.refreshDashboard();
    return fit;
  }

  async removeFitnessWorkout(workoutId, dateStr) {
    const ds = dateStr || moment().format('YYYY-MM-DD');
    const day = await readDayPayload(this.app, this, ds);
    const fit = normalizeFitness(day.fitness);
    fit.workouts = fit.workouts.filter((w) => w.id !== workoutId);
    day.fitness = fit;
    await writeDay(this.app, this.settings, ds, day);
    this.refreshDashboard();
    return fit;
  }

  async setFitnessWeight(weightKg, dateStr) {
    const ds = dateStr || moment().format('YYYY-MM-DD');
    const day = await readDayPayload(this.app, this, ds);
    const fit = normalizeFitness(day.fitness);
    fit.weightKg = weightKg != null && num(weightKg) > 0 ? round1(num(weightKg)) : null;
    day.fitness = fit;
    await writeDay(this.app, this.settings, ds, day);
    this.refreshDashboard();
    return fit;
  }

  /** 轻量回溯近 90 天打卡状态，计算每条习惯的当前连胜天数 */
  async computeHabitStreaks(refDateStr) {
    const names = this.supplementNames();
    if (!names.length) return {};
    const ref = refDateStr || moment().format('YYYY-MM-DD');
    const dayMap = {};
    for (let i = 0; i <= 90; i++) {
      const ds = mdate(ref).subtract(i, 'days').format('YYYY-MM-DD');
      const p = this.dayPath(ds);
      const f = this.app.vault.getAbstractFileByPath(p);
      if (!f || !(f instanceof TFile)) continue;
      try {
        const body = await this.app.vault.cachedRead(f);
        const fence = body.match(/```meal-log\s*\r?\n([\s\S]*?)\r?\n```/);
        if (fence) {
          const obj = JSON.parse(fence[1]) || {};
          if (obj.supps && typeof obj.supps === 'object') {
            dayMap[ds] = { supps: obj.supps };
          }
        }
      } catch (e) {
        /* ignore */
      }
    }
    return calcHabitStreaks(dayMap, names, ref);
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
      if (manual) notify(tr('还没设置中转服务地址', 'No relay URL configured'));
      return;
    }
    if (this.pulling) return;
    this.pulling = true;
    const progress = manual ? notify(tr('正在拉取…', 'Pulling…'), 0) : null;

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
          const rawImgs = Array.isArray(it.images) && it.images.length ? it.images : it.imageDataUrl ? [it.imageDataUrl] : [];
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
          console.error('[meal-journal] inbox item failed', it.id, e);
          if (manual) notify(tr('一条处理失败：', 'One item failed: ') + errMsg(e), 6000);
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
        if (written) parts.push(tr(`已写入 ${written} 条`, `${written} saved`));
        if (skipped) parts.push(tr(`跳过 ${skipped} 条`, `${skipped} skipped`) + (lastSkip ? ` (${lastSkip})` : ''));
        notify(parts.join(tr('，', ', ')), skipped ? 3000 : 2000);
        if (written) this.refreshDashboard();
      } else if (manual) {
        notify(tr('收件箱是空的', 'Inbox is empty'));
      }
    } catch (e) {
      if (manual) notify(tr('拉取失败：', 'Pull failed: ') + errMsg(e), 6000);
    } finally {
      if (progress) progress.hide();
      this.pulling = false;
    }
  }
}

module.exports = MealJournalPlugin;
