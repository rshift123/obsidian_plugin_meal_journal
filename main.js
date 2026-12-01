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
} = require('obsidian');

const VIEW_TYPE = 'meal-journal-dashboard';
const MJ_START = '<!-- MJ:MANAGED:START -->';
const MJ_END = '<!-- MJ:MANAGED:END -->';

const MEAL_TYPES = ['早餐', '午餐', '晚餐', '加餐'];

const PROVIDER_PRESETS = {
  openai: { label: 'OpenAI', base: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  dashscope: { label: '阿里通义千问 VL', base: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-vl-max-latest' },
  moonshot: { label: '月之暗面 Kimi', base: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k-vision-preview' },
  zhipu: { label: '智谱 GLM-4V', base: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4v-flash' },
  siliconflow: { label: '硅基流动', base: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-VL-72B-Instruct' },
};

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
  attachmentsFolder: 'MealLog/_images',
  saveImages: true,

  // ---- 目标值 ----
  targets: { calories: 2000, carbs: 250, protein: 120, fat: 70 },

  // ---- 云端收件箱（微信/QQ 中转）----
  relayUrl: '',
  relayToken: '',
  pollMinutes: 5,
  filterMode: 'strict',
  seenIds: [],
};

const SYSTEM_PROMPT = `你是一位严谨的营养师，负责评估一餐的食物与营养。
输入可能是一张照片，也可能只有一段文字（例如「馒头100g」「中午吃了碗牛肉面」）。

只输出 JSON，不要任何解释性文字、不要 Markdown 代码块。

JSON 结构：
{
  "is_meal": true,
  "meal_type": "早餐|午餐|晚餐|加餐",
  "items": [
    {"name": "食物名", "portion": "份量描述", "calories": 0, "protein_g": 0, "carbs_g": 0, "fat_g": 0}
  ],
  "note": "一句话点评，20 字以内"
}

要求：
- calories 单位 kcal，三大营养素单位克，全部取整数。
- 份量按图中可见的餐具/手掌比例估计，例如「一碗约 250g」。
- 逐一列出能辨认的食物，包括饮料、酱料、水果、零食。
- 看不清或不确定时，给出最接近的估计，并在 note 里说明「估算」。
- 中式菜品按常见做法估算（注意烹调油）。

判断是否值得记录（is_meal）：
- 用户明确在说吃了什么、喝了什么 → true。
- 只有文字时，按文字里的食物和份量估算营养；份量没写就按常见一份估。
- 内容与吃无关（闲聊、提问、链接、表情、指令）→ is_meal 设为 false，
  items 为空数组，各数值给 0，note 写一句为什么不算一餐。
`;

/* ==================================================================
 * 小工具
 * ================================================================== */

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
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
function classifyMessage(caption, hasImage, mode) {
  const t = String(caption || '').trim();
  const m = mode || 'strict';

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
  // 4) 全部记录模式
  if (m === 'all') return { log: true, reason: '全部记录模式', forced: false };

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

  // 7) 宽松模式：拿不准也交给 AI
  if (m === 'loose') return { log: true, reason: '宽松模式，交给 AI 判断', forced: false };

  return { log: false, reason: '看不出是一餐（可在设置里放宽过滤）', forced: false };
}

function barLine(label, val, target, unit) {
  const p = target > 0 ? Math.round((val / target) * 100) : 0;
  const filled = Math.max(0, Math.min(10, Math.round(p / 10)));
  const bar = '▰'.repeat(filled) + '▱'.repeat(10 - filled);
  return `**${label}** ${round(val)} / ${round(target)} ${unit}\u3000${bar} ${p}%`;
}

/**
 * 环形进度：SVG 描边比 conic-gradient 多一个圆线头（stroke-linecap），
 * 着色走 CSS 变量，跟随主题。pct 超过 100 时按 100 画，但文字仍显示真实值。
 */
function buildRingSvg(pct, colorVar) {
  const NS = 'http://www.w3.org/2000/svg';
  const r = 42;
  const c = 2 * Math.PI * r;
  const p = Math.max(0, Math.min(100, pct || 0));

  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('mj-ring');

  const track = document.createElementNS(NS, 'circle');
  track.setAttribute('cx', '50');
  track.setAttribute('cy', '50');
  track.setAttribute('r', String(r));
  track.classList.add('mj-ring-track');

  const prog = document.createElementNS(NS, 'circle');
  prog.setAttribute('cx', '50');
  prog.setAttribute('cy', '50');
  prog.setAttribute('r', String(r));
  prog.classList.add('mj-ring-prog');
  prog.style.stroke = colorVar;
  prog.style.strokeDasharray = `${(c * p) / 100} ${c}`;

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

function parseEntries(content) {
  const m = String(content).match(/%%\s*mj-data\s*\r?\n([\s\S]*?)\r?\n%%/);
  if (!m) return [];
  try {
    const arr = JSON.parse(m[1]);
    return Array.isArray(arr) ? arr : [];
  } catch (e) {
    return [];
  }
}

function setDataBlock(content, entries) {
  const block = `%% mj-data\n${JSON.stringify(entries, null, 0)}\n%%`;
  const re = /%%\s*mj-data\s*\r?\n[\s\S]*?\r?\n%%/;
  if (re.test(content)) return content.replace(re, block);
  return content.replace(/\s*$/, '') + '\n\n' + block + '\n';
}

function setManagedRegion(content, inner) {
  const wrapped = `${MJ_START}\n${inner}\n${MJ_END}`;
  const re = new RegExp(
    MJ_START.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[\\s\\S]*?' + MJ_END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  );
  if (re.test(content)) return content.replace(re, wrapped);
  return content.replace(/\s*$/, '') + '\n\n' + wrapped + '\n';
}

function setScalar(fmText, key, value) {
  const re = new RegExp('^' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*:.*$', 'm');
  if (re.test(fmText)) return fmText.replace(re, `${key}: ${value}`);
  return fmText.replace(/\s*$/, '') + `\n${key}: ${value}`;
}

function setFrontmatter(content, kv) {
  const m = String(content).match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return content;
  let fm = m[1];
  for (const [k, v] of Object.entries(kv)) fm = setScalar(fm, k, v);
  return content.replace(m[0], `---\n${fm}\n---`);
}

function skeleton(dateStr) {
  return `---
date: ${dateStr}
calories: 0
carbs_g: 0
protein_g: 0
fat_g: 0
meal_count: 0
tags: [meal-log]
---

# ${dateStr} 饮食记录

`;
}

/* ==================================================================
 * 渲染 Markdown
 * ================================================================== */

function sumTotals(entries) {
  const t = { calories: 0, carbs: 0, protein: 0, fat: 0 };
  for (const e of entries) {
    t.calories += num(e.calories);
    t.carbs += num(e.carbs);
    t.protein += num(e.protein);
    t.fat += num(e.fat);
  }
  return t;
}

const byTime = (a, b) => String(a.time || '').localeCompare(String(b.time || ''));

function renderManaged(entries, targets) {
  const t = sumTotals(entries);
  const tg = targets || DEFAULT_SETTINGS.targets;
  const sorted = [...entries].sort(byTime);
  const L = [];

  L.push(`> [!abstract] 今日汇总 · ${entries.length} 餐`);
  L.push(`> ${barLine('热量', t.calories, tg.calories, 'kcal')}`);
  L.push('> ');
  L.push(
    `> **碳水** ${round(t.carbs)} / ${round(tg.carbs)} g\u3000**蛋白** ${round(t.protein)} / ${round(tg.protein)} g\u3000**脂肪** ${round(t.fat)} / ${round(tg.fat)} g`
  );
  L.push('');
  L.push('## 记录');
  L.push('');
  L.push('| 时间 | 餐次 | 内容 | 热量 | 碳水 | 蛋白 | 脂肪 |');
  L.push('| --- | --- | --- | --- | --- | --- | --- |');
  if (!sorted.length) {
    L.push('| — | — | 还没有记录 | — | — | — | — |');
  } else {
    for (const e of sorted) {
      const names = (e.items || []).map((i) => i.name).filter(Boolean).join('、');
      L.push(
        `| ${e.time || '--:--'} | ${mdCell(e.type || '加餐')} | ${mdCell(truncate(names || '未识别', 26))} | ${round(
          e.calories
        )} | ${round(e.carbs)} | ${round(e.protein)} | ${round(e.fat)} |`
      );
    }
  }

  if (sorted.length) {
    L.push('');
    L.push('## 明细');
    for (const e of sorted) {
      L.push('');
      L.push(`### ${e.time || '--:--'} ${e.type || ''} · ${round(e.calories)} kcal`);
      if (e.image) {
        L.push('');
        L.push(`![[${e.image}]]`);
      }
      const items = e.items || [];
      if (items.length) {
        L.push('');
        for (const it of items) {
          const portion = it.portion ? `（${oneLine(it.portion)}）` : '';
          L.push(
            `- **${oneLine(it.name) || '食物'}**${portion}\u3000${round(it.calories)} kcal\u3000C${round(
              it.carbs
            )} P${round(it.protein)} F${round(it.fat)}`
          );
        }
      }
      if (e.note) {
        L.push('');
        L.push(`> ${oneLine(e.note)}`);
      }
      if (e.caption) {
        L.push('');
        L.push(`> 备注：${oneLine(e.caption)}`);
      }
    }
  }

  return L.join('\n');
}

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
  const items = (Array.isArray(j.items) ? j.items : []).map((it) => ({
    name: oneLine(it.name || it.food || '食物'),
    portion: it.portion ? oneLine(it.portion) : '',
    calories: num(it.calories != null ? it.calories : it.kcal),
    carbs: num(it.carbs_g != null ? it.carbs_g : it.carbs),
    protein: num(it.protein_g != null ? it.protein_g : it.protein),
    fat: num(it.fat_g != null ? it.fat_g : it.fat),
  }));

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

  let type = String(j.meal_type || '').trim();
  if (!MEAL_TYPES.includes(type)) type = fallbackType || guessMealType(type) || '加餐';

  const isMeal = !(j.is_meal === false || j.is_meal === 'false' || j.is_meal === 0 || j.is_meal === '0');

  return { isMeal, type, items, calories, carbs, protein, fat, note: oneLine(j.note || '') };
}

async function callAI(settings, { base64, mime, caption, mealType }) {
  const base = String(settings.apiBase || '').replace(/\/+$/, '');
  if (!base) throw new Error('未配置 API 地址');
  if (!settings.apiKey) throw new Error('未配置 API Key');
  if (!settings.model) throw new Error('未指定模型');
  const url = base + '/chat/completions';

  const textParts = [];
  if (mealType) textParts.push(`餐次：${mealType}`);
  if (caption) textParts.push(`补充说明：${caption}`);
  textParts.push(base64 ? '请分析这张餐食照片，估算营养。' : '请根据上面的描述估算营养。');

  const userContent = [{ type: 'text', text: textParts.join('\n') }];
  if (base64) {
    const imageUrl = { url: `data:${mime || 'image/jpeg'};base64,${base64}` };
    if (settings.imageDetail && settings.imageDetail !== 'auto') imageUrl.detail = settings.imageDetail;
    userContent.push({ type: 'image_url', image_url: imageUrl });
  }

  const buildBody = (withJsonMode) => {
    const body = {
      model: settings.model,
      temperature: 0.2,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT + (settings.extraPrompt ? `\n\n补充要求：\n${settings.extraPrompt}` : '') },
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
    throw new Error(truncate(String(msg), 200));
  }

  const data = res.json || {};
  const content =
    data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (!content) throw new Error('AI 未返回内容');
  return normalizeResult(extractJson(typeof content === 'string' ? content : JSON.stringify(content)), mealType);
}

/* ==================================================================
 * 记录一餐（核心写入流程）
 * ================================================================== */

async function logMeal(plugin, payload) {
  const settings = plugin.settings;
  const app = plugin.app;

  // ---- 第一道关：本地规则 ----
  const cl = classifyMessage(payload.caption, !!payload.base64, settings.filterMode);
  if (!cl.log) {
    return { skipped: true, reason: cl.reason };
  }

  if (!settings.apiKey) {
    new Notice('请先在「设置 → 餐食日记」中填写 API Key');
    throw new Error('missing api key');
  }

  const ts = payload.ts ? moment(payload.ts) : moment();
  const dateStr = ts.format('YYYY-MM-DD');
  const timeStr = ts.format('HH:mm');
  const type = payload.type || guessMealType(payload.caption) || guessMealTypeByHour(ts.hour() + ts.minute() / 60);

  const result = await callAI(settings, {
    base64: payload.base64,
    mime: payload.mime,
    caption: payload.caption,
    mealType: type,
  });

  // ---- 第二道关：AI 复核 ----
  // 用户明确说"记录"时以用户为准，其余情况尊重 AI 的判断
  if (!result.isMeal && !cl.forced) {
    return { skipped: true, reason: 'AI 判断这不是一餐' + (result.note ? `：${result.note}` : '') };
  }

  // 存图
  let imagePath = null;
  if (settings.saveImages && payload.dataUrl) {
    try {
      const folder = normalizePath(settings.attachmentsFolder || 'MealLog/_images');
      await ensureFolder(app, folder);
      const stamp = `${dateStr}-${timeStr.replace(':', '')}-${Math.random().toString(36).slice(2, 6)}`;
      imagePath = normalizePath(`${folder}/${stamp}.jpg`);
      await app.vault.createBinary(imagePath, dataUrlToArrayBuffer(payload.dataUrl));
    } catch (e) {
      console.error('[meal-journal] 保存图片失败', e);
      imagePath = null;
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
    note: result.note,
    caption: oneLine(payload.caption || ''),
    image: imagePath,
    source: payload.source || 'local',
  };

  const path = plugin.dayPath(dateStr);
  const folder = path.split('/').slice(0, -1).join('/');
  await ensureFolder(app, folder);

  let file = app.vault.getAbstractFileByPath(path);
  let content = '';

  if (file && file instanceof TFile) {
    content = await app.vault.read(file);
  } else {
    content = skeleton(dateStr);
  }

  const entries = parseEntries(content);
  entries.push(entry);
  const totals = sumTotals(entries);

  // 注意：如果用户把 fileTemplate 指到了自己的日记文件，绝不能覆盖原有内容，
  // 这里只在文件为空时铺骨架，其余情况一律"追加受管区块"。
  let next = content;
  if (!next.trim()) next = skeleton(dateStr);
  next = setDataBlock(next, entries);
  next = setManagedRegion(next, renderManaged(entries, settings.targets));
  next = setFrontmatter(next, {
    date: dateStr,
    calories: round(totals.calories),
    carbs_g: round(totals.carbs),
    protein_g: round(totals.protein),
    fat_g: round(totals.fat),
    meal_count: entries.length,
  });

  if (file && file instanceof TFile) {
    await app.vault.modify(file, next);
  } else {
    await app.vault.create(path, next);
  }

  return { entry, path, totals, entries };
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
    this.pendingFile = null;
  }

  onOpen() {
    const { contentEl, modalEl } = this;
    modalEl.addClass('mj-modal-shell');
    contentEl.empty();
    contentEl.addClass('mj-modal');

    contentEl.createEl('h2', { text: '记录这一餐' });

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

    // 选图区
    const drop = contentEl.createDiv({ cls: 'mj-drop' });
    drop.setAttribute('role', 'button');
    drop.setAttribute('tabindex', '0');
    drop.setAttribute('aria-label', '选择餐食照片');
    const dropIcon = drop.createDiv({ cls: 'mj-drop-icon' });
    setIcon(dropIcon, 'camera');
    drop.createDiv({ cls: 'mj-drop-text', text: '拍照，或从相册选' });
    drop.createDiv({ cls: 'mj-drop-hint', text: '也可以只写文字，比如「馒头 100g」' });

    const picker = drop.createEl('input', { attr: { type: 'file', accept: 'image/*' } });
    picker.addClass('mj-hidden-input');
    const cam = drop.createEl('input', {
      attr: { type: 'file', accept: 'image/*', capture: 'environment' },
    });
    cam.addClass('mj-hidden-input');

    const preview = contentEl.createDiv({ cls: 'mj-preview' });

    const choose = (capture) => (capture ? cam : picker).click();
    drop.addEventListener('click', (ev) => {
      if (ev.target === picker || ev.target === cam) return;
      // iOS 上给一个二选一：长按直接调用相机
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

    const setFile = async (file) => {
      if (!file) return;
      this.pendingFile = file;
      preview.empty();
      const img = preview.createEl('img');
      img.src = URL.createObjectURL(file);
      preview.addClass('is-ready');
      drop.addClass('is-picked');
      const t = drop.querySelector('.mj-drop-text');
      if (t) t.textContent = '✓ 已选择 · 点击换一张';
    };

    picker.addEventListener('change', () => {
      setFile(picker.files && picker.files[0]);
      picker.value = ''; // 允许重复选同一张
    });
    cam.addEventListener('change', () => {
      setFile(cam.files && cam.files[0]);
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
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f && f.type.startsWith('image/')) setFile(f);
    });
    this.pasteHandler = (e) => {
      const items = (e.clipboardData && e.clipboardData.items) || [];
      for (const it of items) {
        if (it.type.startsWith('image/')) {
          const f = it.getAsFile();
          if (f) {
            setFile(f);
            e.preventDefault();
          }
          break;
        }
      }
    };
    document.addEventListener('paste', this.pasteHandler);

    // 备注
    const cap = contentEl.createEl('textarea', { cls: 'mj-caption' });
    cap.placeholder = '补充说明（可选）';
    cap.rows = 3;
    this.captionEl = cap;

    // 操作
    const actions = contentEl.createDiv({ cls: 'mj-actions' });
    const cancel = actions.createEl('button', { text: '取消', cls: 'mj-btn' });
    cancel.addEventListener('click', () => this.close());
    const ok = actions.createEl('button', { text: '保存并识别', cls: 'mj-btn mj-btn-primary' });
    this.okBtn = ok;

    ok.addEventListener('click', async () => {
      const text = cap.value.trim();
      if (!this.pendingFile && !text) {
        new Notice('拍张照，或者写一句吃了什么（如：馒头 100g）');
        return;
      }
      ok.disabled = true;
      cancel.disabled = true;
      ok.setText('识别中…');
      const notice = new Notice(this.pendingFile ? '正在压缩图片…' : 'AI 正在估算…', 0);
      try {
        let base64 = '';
        let dataUrl = '';
        let mime = '';
        if (this.pendingFile) {
          const c = await compressImage(this.pendingFile);
          base64 = c.base64;
          dataUrl = c.dataUrl;
          mime = c.mime;
          notice.setMessage('AI 正在看这餐…');
        }
        const r = await logMeal(this.plugin, {
          base64,
          dataUrl,
          mime,
          caption: text,
          type: this.type,
        });
        notice.hide();
        if (r && r.skipped) {
          new Notice('没有写入：' + r.reason, 6000);
          ok.disabled = false;
          cancel.disabled = false;
          ok.setText('保存并识别');
          return;
        }
        new Notice(
          `已记录 ${r.entry.type}：${round(r.entry.calories)} kcal（今日 ${round(r.totals.calories)} kcal）`,
          5000
        );
        this.plugin.refreshDashboard();
        this.close();
      } catch (e) {
        notice.hide();
        console.error(e);
        new Notice('失败：' + (e && e.message ? e.message : e), 8000);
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

  async render() {
    const root = this.contentEl;
    root.empty();
    root.addClass('mj-dash');

    const today = moment().format('YYYY-MM-DD');
    const entries = await this.plugin.readDayEntries(today);
    const totals = sumTotals(entries);
    const tg = this.plugin.settings.targets;

    // 头部
    const head = root.createDiv({ cls: 'mj-dash-head' });
    const titleBox = head.createDiv({ cls: 'mj-dash-title' });
    titleBox.createDiv({ cls: 'mj-dash-day', text: moment().format('M月D日 dddd') });
    titleBox.createDiv({ cls: 'mj-dash-sub', text: `${entries.length} 餐 · 今日进度` });
    const addBtn = head.createEl('button', { cls: 'mj-add-btn' });
    addBtn.setAttribute('aria-label', '记录这一餐');
    setIcon(addBtn, 'plus');
    addBtn.createSpan({ text: '记一餐' });
    addBtn.addEventListener('click', () => this.plugin.openCapture());

    // 环形指标
    const rings = root.createDiv({ cls: 'mj-rings' });
    const ringDefs = [
      { label: '热量', val: totals.calories, target: tg.calories, unit: 'kcal', color: 'var(--color-red)' },
      { label: '碳水', val: totals.carbs, target: tg.carbs, unit: 'g', color: 'var(--color-orange)' },
      { label: '蛋白', val: totals.protein, target: tg.protein, unit: 'g', color: 'var(--color-blue)' },
      { label: '脂肪', val: totals.fat, target: tg.fat, unit: 'g', color: 'var(--color-purple)' },
    ];
    for (const r of ringDefs) {
      const pct = r.target > 0 ? Math.round((r.val / r.target) * 100) : 0;
      const cell = rings.createDiv({ cls: 'mj-ring-cell' });
      cell.setAttribute('aria-label', `${r.label}：${round(r.val)} / ${round(r.target)} ${r.unit}，${pct}%`);
      const wrap = cell.createDiv({ cls: 'mj-ring-wrap' });
      wrap.appendChild(buildRingSvg(pct, r.color));
      const inner = wrap.createDiv({ cls: 'mj-ring-inner' });
      inner.createDiv({ cls: 'mj-ring-val', text: String(round(r.val)) });
      inner.createDiv({ cls: 'mj-ring-unit', text: r.unit });
      cell.createDiv({ cls: 'mj-ring-label', text: `${r.label} ${pct}%` });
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
        right.createDiv({ cls: 'mj-meal-cal-val', text: String(round(e.calories)) });
        right.createDiv({ cls: 'mj-meal-cal-unit', text: 'kcal' });
      }
    }

    // 近 7 天
    const week = root.createDiv({ cls: 'mj-week' });
    week.createDiv({ cls: 'mj-week-title', text: '近 7 天热量' });
    const bars = week.createDiv({ cls: 'mj-week-bars' });
    const days = [];
    for (let i = 6; i >= 0; i--) {
      const d = moment().subtract(i, 'days');
      const ds = d.format('YYYY-MM-DD');
      const ents = i === 0 ? entries : await this.plugin.readDayEntries(ds);
      days.push({ ds, label: d.format('dd'), cal: sumTotals(ents).calories });
    }
    const maxCal = Math.max(tg.calories, ...days.map((d) => d.cal)) || 1;
    for (const d of days) {
      const col = bars.createDiv({ cls: 'mj-week-col' });
      const track = col.createDiv({ cls: 'mj-week-track' });
      const fill = track.createDiv({ cls: 'mj-week-fill' });
      fill.style.height = `${Math.round((d.cal / maxCal) * 100)}%`;
      if (d.cal > tg.calories) fill.addClass('is-over');
      col.createDiv({ cls: 'mj-week-label', text: d.label });
      col.title = `${d.ds}　${round(d.cal)} kcal`;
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

  display() {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass('mj-settings');
    const s = this.plugin.settings;

    containerEl.createEl('h2', { text: '餐食日记' });

    /* ---------------- AI ---------------- */
    containerEl.createEl('h3', { text: 'AI 视觉识别' });
    containerEl.createEl('p', {
      cls: 'setting-item-description',
      text: '想零成本试水：选「智谱 GLM-4V」→ 它的 glm-4v-flash 目前输入输出都免费，注册就能拿 Key。',
    });

    new Setting(containerEl)
      .setName('快速预设')
      .setDesc('选一个会自动填好接口地址和模型，仍需自己填 Key。')
      .addDropdown((dd) => {
        dd.addOption('', '— 选择服务商 —');
        for (const [k, v] of Object.entries(PROVIDER_PRESETS)) dd.addOption(k, v.label);
        dd.onChange(async (v) => {
          if (!v) return;
          const p = PROVIDER_PRESETS[v];
          s.apiBase = p.base;
          s.model = p.model;
          await this.plugin.saveSettings();
          this.display();
        });
      });

    new Setting(containerEl)
      .setName('接口地址')
      .setDesc('OpenAI 兼容格式，以 /v1 结尾的 base URL。')
      .addText((t) =>
        t
          .setPlaceholder('https://dashscope.aliyuncs.com/compatible-mode/v1')
          .setValue(s.apiBase)
          .onChange(async (v) => {
            s.apiBase = v.trim();
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName('API Key')
      .setDesc('只保存在本机 data.json，不会外传。')
      .addText((t) => {
        t.inputEl.type = 'password';
        t.setPlaceholder('sk-...')
          .setValue(s.apiKey)
          .onChange(async (v) => {
            s.apiKey = v.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName('模型')
      .setDesc('必须支持图像输入（vision）。')
      .addText((t) =>
        t
          .setPlaceholder('qwen-vl-max-latest')
          .setValue(s.model)
          .onChange(async (v) => {
            s.model = v.trim();
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName('测试连接')
      .setDesc('用当前配置发一次极小的请求（纯文字，不花钱），确认 Key 和模型能用。')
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
            const n = new Notice('正在测试 AI 连接…', 0);
            const t0 = Date.now();
            try {
              const r = await callAI(this.plugin.settings, { caption: '一个鸡蛋', mealType: '早餐' });
              const ms = Date.now() - t0;
              const names = (r.items || []).map((i) => i.name).join('、') || '（未列出食物）';
              const summary = `${names} ${round(r.calories)} kcal · C${round(r.carbs)} P${round(r.protein)} F${round(r.fat)}`;
              n.hide();
              new Notice(`连接正常（${ms}ms）\n${summary}`, 8000);
              setStatus(`✓ 正常 · ${ms}ms · ${summary}`, true);
            } catch (e) {
              n.hide();
              setStatus('✗ ' + (e && e.message ? e.message : e), false);
              new Notice('测试失败：' + (e && e.message ? e.message : e), 10000);
            } finally {
              btn.setDisabled(false);
              btn.setButtonText('测试');
            }
          });
      });

    containerEl.createEl('p', { cls: 'setting-item-description mj-test-status', text: '' });

    new Setting(containerEl)
      .setName('图片精度')
      .setDesc('auto 最省事；low 更省钱但小字看不清；high 更准但更贵。')
      .addDropdown((dd) =>
        dd
          .addOptions({ auto: 'auto（不指定）', low: 'low', high: 'high' })
          .setValue(s.imageDetail)
          .onChange(async (v) => {
            s.imageDetail = v;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName('JSON 模式')
      .setDesc('部分第三方兼容接口不支持 response_format，报错就关掉。')
      .addToggle((t) =>
        t.setValue(s.useJsonMode).onChange(async (v) => {
          s.useJsonMode = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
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

    /* ---------------- 文件 ---------------- */
    containerEl.createEl('h3', { text: '记录文件' });

    new Setting(containerEl)
      .setName('文件路径模板')
      .setDesc('支持 {{date:格式}} 与 {{time}}。例：MealLog/{{date:YYYY-MM-DD}}.md')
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
      .setName('保存照片')
      .setDesc('把压缩后的照片存进 vault，便于回看。')
      .addToggle((t) =>
        t.setValue(s.saveImages).onChange(async (v) => {
          s.saveImages = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName('图片文件夹')
      .setDesc('仅在开启保存照片时生效。')
      .addText((t) =>
        t
          .setPlaceholder('MealLog/_images')
          .setValue(s.attachmentsFolder)
          .onChange(async (v) => {
            s.attachmentsFolder = v.trim() || DEFAULT_SETTINGS.attachmentsFolder;
            await this.plugin.saveSettings();
          })
      );

    /* ---------------- 目标 ---------------- */
    containerEl.createEl('h3', { text: '每日目标' });
    const tgDefs = [
      ['calories', '热量 (kcal)', '2000'],
      ['carbs', '碳水 (g)', '250'],
      ['protein', '蛋白 (g)', '120'],
      ['fat', '脂肪 (g)', '70'],
    ];
    for (const [key, label, ph] of tgDefs) {
      new Setting(containerEl).setName(label).addText((t) => {
        t.inputEl.type = 'number';
        t.setPlaceholder(ph)
          .setValue(String(s.targets[key]))
          .onChange(async (v) => {
            s.targets[key] = num(v);
            await this.plugin.saveSettings();
          });
      });
    }

    /* ---------------- 云端收件箱 ---------------- */
    containerEl.createEl('h3', { text: '云端收件箱（微信 / QQ / 快捷指令）' });
    containerEl.createEl('p', {
      cls: 'setting-item-description',
      text:
        '插件没法直接收微信消息。做法是：消息 → 你的中转服务（relay）→ 插件定时来取。' +
        '不填就只用插件内拍照记录，完全不影响其它功能。',
    });

    new Setting(containerEl)
      .setName('中转服务地址')
      .setDesc('例：https://your-host/mj 。留空则关闭拉取。')
      .addText((t) =>
        t
          .setPlaceholder('https://...')
          .setValue(s.relayUrl)
          .onChange(async (v) => {
            s.relayUrl = v.trim();
            await this.plugin.saveSettings();
            this.plugin.setupPolling();
          })
      );

    new Setting(containerEl)
      .setName('中转服务令牌')
      .setDesc('和 relay 的 MJ_TOKEN 保持一致。')
      .addText((t) => {
        t.inputEl.type = 'password';
        t.setPlaceholder('token')
          .setValue(s.relayToken)
          .onChange(async (v) => {
            s.relayToken = v.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName('轮询间隔（分钟）')
      .setDesc('Obsidian 在前台时才会拉取。')
      .addText((t) => {
        t.inputEl.type = 'number';
        t.setPlaceholder('5')
          .setValue(String(s.pollMinutes))
          .onChange(async (v) => {
            s.pollMinutes = Math.max(1, num(v) || 5);
            await this.plugin.saveSettings();
            this.plugin.setupPolling();
          });
      });

    containerEl.createEl('h3', { text: '消息判定' });
    containerEl.createEl('p', {
      cls: 'setting-item-description',
      text:
        '决定哪些消息值得写成一条记录。先过本地规则（不要钱、毫秒级），边缘情况再问 AI。' +
        '明确说「别记」的永远跳过，明确说「记录」的永远写入。',
    });

    new Setting(containerEl)
      .setName('过滤强度')
      .setDesc('严格：要有图 / 餐次词 / 食物+份量才记；宽松：拿不准也交给 AI 判断；全部：来一条记一条。')
      .addDropdown((dd) =>
        dd
          .addOptions({
            strict: '严格（推荐）',
            loose: '宽松（多问 AI 一次）',
            all: '全部记录',
          })
          .setValue(s.filterMode || 'strict')
          .onChange(async (v) => {
            s.filterMode = v;
            await this.plugin.saveSettings();
          })
      );

    containerEl.createEl('h3', { text: '关于' });
    containerEl.createEl('p', {
      cls: 'setting-item-description',
      text: '餐食日记 v0.1.0 · 数据全部留在你自己的 vault 里。',
    });
  }
}

/* ==================================================================
 * 插件主体
 * ================================================================== */

class MealJournalPlugin extends Plugin {
  async onload() {
    await this.loadSettings();

    this.registerView(VIEW_TYPE, (leaf) => new MealDashboardView(leaf, this));

    this.addRibbonIcon('utensils', '记一餐', () => this.openCapture());

    this.addCommand({ id: 'mj-capture', name: '记一餐（拍照/选图）', callback: () => this.openCapture() });
    this.addCommand({
      id: 'mj-capture-breakfast',
      name: '记早餐',
      callback: () => this.openCapture('早餐'),
    });
    this.addCommand({ id: 'mj-capture-lunch', name: '记午餐', callback: () => this.openCapture('午餐') });
    this.addCommand({ id: 'mj-capture-dinner', name: '记晚餐', callback: () => this.openCapture('晚餐') });
    this.addCommand({ id: 'mj-dashboard', name: '打开饮食面板', callback: () => this.activateView() });
    this.addCommand({ id: 'mj-pull', name: '从云端收件箱拉取', callback: () => this.pullInbox(true) });

    this.addSettingTab(new MealJournalSettingTab(this.app, this));

    this.app.workspace.onLayoutReady(() => {
      this.setupPolling();
      if (this.settings.relayUrl) this.pullInbox(false);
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
    return normalizePath(applyTemplate(this.settings.fileTemplate, moment(dateStr, 'YYYY-MM-DD')));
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

  openCapture(presetType) {
    new CaptureModal(this.app, this, presetType).open();
  }

  async activateView() {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = workspace.getRightLeaf(false) || workspace.getLeaf(true);
      if (leaf) await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    if (!leaf) {
      new Notice('无法打开面板，请先打开一个笔记');
      return;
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
      if (manual) new Notice('还没设置中转服务地址');
      return;
    }
    if (this.pulling) return;
    this.pulling = true;
    const progress = manual ? new Notice('正在拉取…', 0) : null;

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
          const dataUrl = it.imageDataUrl || '';
          const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
          const mime = (dataUrl.match(/^data:([^;]+)/) || [, 'image/jpeg'])[1];
          const mealType = it.mealType || guessMealType(it.caption) || null;
          const r = await logMeal(this, {
            base64,
            dataUrl: dataUrl.startsWith('data:') ? dataUrl : '',
            mime,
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
          if (manual) new Notice(`一条处理失败：${e.message || e}`, 6000);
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
        new Notice(parts.join('，'), skipped ? 7000 : 4000);
        if (written) this.refreshDashboard();
      } else if (manual) {
        new Notice('收件箱是空的', 3000);
      }
    } catch (e) {
      if (manual) new Notice('拉取失败：' + (e.message || e), 6000);
    } finally {
      if (progress) progress.hide();
      this.pulling = false;
    }
  }
}

module.exports = MealJournalPlugin;
