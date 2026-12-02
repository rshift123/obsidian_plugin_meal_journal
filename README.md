# Meal Journal

Obsidian 插件。拍一张照片（或打一句字），AI 估算热量与碳水 / 蛋白 / 脂肪，自动写进当天的 Markdown 笔记。

- 手机、平板、桌面通用，iOS / Android / Windows / macOS 都能装
- 数据全部留在自己的 vault 里，不上传任何服务器（除了调用你自己配置的 AI 接口）
- 一天一个文件，带 frontmatter，可直接用 Dataview 做统计

---

## 它怎么工作

```
拍照 / 输入文字  →  AI 视觉模型  →  写入当天笔记
                        ↑
              你配置的 API（DeepSeek / 智谱 / 通义 / OpenAI …）
```

插件本身不含模型，需要你自己填一个 API Key。除了「识别」那一步，其余全在本地完成。

---

## 安装

### 通过 BRAT（推荐，能一键更新）

1. 装社区插件 **BRAT**
2. BRAT → `Add Beta plugin` → 填 `rshift123/obsidian_plugin_meal_journal`
3. 设置 → 第三方插件 → 启用 **Meal Journal**

### 手动安装

把这三个文件放进 `<你的库>/.obsidian/plugins/meal-journal/`：

```
manifest.json
main.js
styles.css
```

然后重启 Obsidian，在「第三方插件」里启用。

- **桌面**：Windows 资源管理器默认隐藏 `.obsidian`，需在「查看」里勾上显示隐藏项目
- **iOS**：库放在 iCloud Drive 时，可从 Mac 的 Finder 直接拷进去；否则用 Working Copy 之类的文件管理器
- **Android**：库通常在 `Documents/Obsidian/` 或 `Android/data/md.obsidian/` 下，用任意文件管理器即可

> 用社区插件本身不需要付费，Obsidian 免费版就能装。

---

## 配置

设置 → Meal Journal。

### AI 服务

| 项 | 说明 |
| --- | --- |
| 快速预设 | 选中服务商会自动填好接口地址和模型 |
| 接口地址 | OpenAI 兼容格式的 base URL（`/chat/completions` 之前那段） |
| API Key | 只存在本机 `data.json` |
| 模型 | 必须支持图像输入；可点「获取模型」从服务商拉取真实可用列表 |
| 图片精度 | `auto` 最省事；`low` 省钱；`high` 更准更贵 |
| JSON 模式 | 少数兼容接口不支持 `response_format`，报错就关掉 |

内置预设：

| 服务商 | Base URL | 备注 |
| --- | --- | --- |
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-flash`，原生支持图片，便宜 |
| 智谱 GLM | `https://open.bigmodel.cn/api/paas/v4` | `glm-4v-flash` 免费 |
| 阿里通义千问 VL | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-vl-max-latest` |
| 硅基流动 | `https://api.siliconflow.cn/v1` | 多种开源 VL 模型 |
| 火山方舟（豆包） | `https://ark.cn-beijing.volces.com/api/v3` | 模型填推理接入点 ID |
| 月之暗面 Kimi | `https://api.moonshot.cn/v1` | |
| 腾讯混元 | `https://api.hunyuan.cloud.tencent.com/v1` | |
| 百度千帆 | `https://qianfan.baidubce.com/v2` | |
| MiniMax | `https://api.minimax.chat/v1` | |
| 阶跃星辰 | `https://api.stepfun.com/v1` | |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` |
| AiMixHub | `https://aihubmix.com/v1` | 聚合平台，模型 ID 以平台文档为准 |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta/openai/` | |
| OpenRouter | `https://openrouter.ai/api/v1` | 聚合，型号最全 |

配完点一下 **测试连接**，它会发一句「一个鸡蛋」的纯文字请求，几秒内返回结果就说明通。这一步几乎不产生费用。

### 费用大概多少

一顿约 1500–2500 输入 tokens（1280px 图 + 提示词）+ 200–300 输出 tokens。

| 模型 | 大致单价 | 一天三餐 |
| --- | --- | --- |
| `glm-4v-flash` | 免费 | 0 |
| `deepseek-flash` | $0.15 / 百万 输入（闲时） | 几毛钱一个月 |
| `qwen-vl-plus` | 0.0015 元 / 千 tokens | 约 0.5 元/月 |
| `qwen-vl-max` | 0.003 元 / 千 tokens | 约 1 元/月 |

### 笔记与图片

- **文件路径模板**：默认 `MealLog/{{date:YYYY-MM-DD}}.md`，一天一个文件。支持 `{{date:格式}}` 和 `{{time}}`
- **图片存放位置**：
  - *跟随 Obsidian 附件设置*（默认）—— 读你在「文件与链接 → 附件默认位置」里的配置，不另建文件夹
  - *指定文件夹* —— 插件自己指定一个目录
- **保存照片**：关掉就只写文字数据

> 建议先在 Obsidian 设置里把「附件默认位置」设成统一目录（比如 `attachments`），这样所有插件的图片都归在一处。

### 面板

- **界面字号**：小 / 标准 / 大 / 特大。文字、图标、圆环、日历格子会等比放大
- **一周从哪天开始**：只影响柱状图与月历的排布，不影响记录
- **每日目标**：热量 / 碳水 / 蛋白 / 脂肪，进度环和进度条都跟着变

---

## 使用

### 记一餐

侧边栏 🍴 图标，或命令面板搜「记一餐」。

1. 选餐次（自动按当前时间猜）
2. 拍照 / 从相册选，最多 4 张
3. 写一句备注（可选）
4. 点保存并识别

**可以只写字不拍照**，比如「馒头 100g」「两个鸡蛋一杯牛奶」。

**一餐可以拍多张**：全景、特写、饮料单拍各一张，插件会告诉模型「这是同一餐，合并去重」。别把早餐和午餐一起传。

### 营养成分表

拍到包装上的营养成分表时，插件会认出来，直接读表里的数字（通常按每 100g），笔记里标「· 标签数据」，而不是把它当菜去猜份量。如果同时说明了「吃了半袋」，会按实际量换算。

### 删除记录

右侧「饮食面板」里每行末尾有个删除图标，点一下确认即可。当天所有数字会自动回算。

也可以命令面板搜「删除今日最后一餐」——记错了想重来最快的方式。

### 饮食面板

命令面板 →「打开饮食面板」，出现在右侧边栏：

- 四项指标卡片（2×2）：图标 + 单位 + 今日数值 + 进度环，进面板时环会从 0 快速长到当前值
- 当天每餐列表，每行可直接删除
- 本周热量柱状图，今天高亮、其余压淡

### 统计

面板右上角有个日历按钮（或命令面板搜「打开统计日历」）：

**月视图**（默认）
- 一个月一屏，格子够大，固定 6 行高度，切换月份不会跳动
- 每格显示日期和当天热量，底色深浅按占目标的比例分级，超标是深紫
- 点任意一天，下方出现那天的完整统计；再点一下这块详情，直接跳到那天的笔记
- 顶部 `‹ 2026 ›` 切年、`‹ 12月 ›` 切月，月份之间是左右平移的切换动画

**年视图**
- 过去 52 周的热力图，样式参考 GitHub 贡献图
- 今天有描边，未来日期是淡的，手机端左右滑

---

## 写出来的笔记

.md 里的内容非常短，正文只有一个 `meal-log` 代码块，卡片是插件在渲染时画出来的：

````markdown
# 2026-12-02 饮食记录

```meal-log
{"v":1,"date":"2026-12-02","targets":{...},"entries":[...]}
```
````

**默认不写 frontmatter**，所以笔记顶部不会出现那排「笔记属性」，看着清爽。代价是 Dataview 没法按属性查询——需要的话在设置里打开 **「写入笔记属性」**，会补回这几个键：

```yaml
date: 2026-12-02
calories: 459
carbs_g: 47
protein_g: 24
fat_g: 19
meal_count: 2
tags: [meal-log]
```

关掉这个开关不会删掉你笔记里**自己的**属性，只摘除上面这几个键；剩下为空才整块移除。

渲染出来是：顶部一张营养仪表盘（大圆环 + 三条营养素进度条），下面是每餐一张卡片（时间、热量、食物缩略图、逐项营养胶囊、AI 建议、备注）。

**为什么用代码块而不是直接写 Markdown 表格**

- 手机窄屏下 5 列表格会被挤成换行（「猕猴/桃」），而且和明细内容重复
- 代码块在实时预览和阅读模式下都会渲染成卡片，源码里只是一行 JSON，不脏
- 以后改版式，历史笔记会自动换新（重新打开就生效），不用批量迁移脚本

几点要记住：

- **改数字改 `meal-log` 块里的 JSON**；开了属性的话 frontmatter 是派生值，下次写入会覆盖
- 卡片样式在插件的 `styles.css` 里，类名都是 `mj-note-*`
- 如果从旧版本升级，历史笔记还是老的表格样式。命令面板搜 **「重建全部笔记卡片」** 跑一次就全转成新格式（会逐个改写文件，建议先备份）

打开「写入笔记属性」后可以直接用 Dataview：

```dataview
TABLE calories AS "热量", protein_g AS "蛋白", carbs_g AS "碳水", fat_g AS "脂肪"
FROM "MealLog"
WHERE date
SORT date DESC
LIMIT 30
```

---

## 已知限制

1. **估算是估算。** 模型认得出这是什么菜，但份量容易凭感觉给总数。插件在提示词里强制它「先拆单件重量 → 数数量 → 按每 100g 折算」，并给了坚果、饺子、烤串这类小件食物的锚点，能压住虚高但压不到零。
   想更准：拍照带参照物（筷子、手掌、易拉罐）、备注里写死克数、换更强的模型、相信 `confidence` 标注。
2. **多图是给「同一餐」用的**，最多 4 张。
3. **iOS 后台不轮询**，微信中转那条路径的取件发生在打开 Obsidian 之后。
4. **HEIC**：iPhone 默认拍 HEIC，WebView 不一定能解码。报「图片解码失败」时把相机格式改成「兼容性最佳」。
5. **API Key 存在 vault 的 `data.json` 里**。如果用 iCloud / Obsidian Sync 同步这个库，Key 也会跟着上云。建议单独申请一个 Key 并设额度上限。

---

## 常见问题

| 现象 | 原因 |
| --- | --- |
| `401` / `invalid api key` | Key 填错或多了空格 |
| `model not found` | 模型名与服务商不匹配，点「获取模型」重选 |
| 提示「没有写入：看不出是一餐」 | 消息判定拦下了，把过滤强度改成「宽松」 |
| 「图片解码失败」 | HEIC 格式，见上面第 4 条 |
| 面板数字不动 | 手动改过表格，改 `mj-data` 才会重算 |
| 侧边栏没有图标 | 手机端的图标在左侧抽屉里（左上角菜单展开） |

---

## 许可

MIT
