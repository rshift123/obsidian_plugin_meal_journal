# Meal Journal

Log meals from photos: an AI model estimates calories, carbs, protein and fat, and writes them into that day's Markdown note.

在 Obsidian 里拍照记一餐，AI 估算热量和营养素，写进当天的笔记。手机和电脑都能用。

<p align="center">
  <img src="assets/note.png" width="330" alt="Render of a meal log note">
</p>

## Installation

**From the community directory** (after it is published): Settings → Community plugins → Browse → search for "Meal Journal".

**With BRAT** (available now):

1. Install and enable [BRAT](https://github.com/TfTHacker/obsidian42-brat) from Community plugins.
2. In the BRAT settings choose **Add Beta plugin** and enter `rshift123/obsidian_plugin_meal_journal`.
3. Enable **Meal Journal** in Settings → Community plugins.

**Manual install**: copy `main.js`, `manifest.json` and `styles.css` into `<vault>/.obsidian/plugins/meal-journal/`, then enable the plugin.

After installing, open the plugin settings and paste an API key for a vision-capable model. Presets are provided for several OpenAI-compatible providers.

## Usage

- **Log a meal** — click the Meal Journal icon in the left sidebar, or run the capture command from the command palette. Take up to 4 photos, add an optional note, then confirm.
- **Dashboard** — the right sidebar panel shows four macro rings, today's meals, weekly bars, and water / supplement check-ins.
- **Statistics** — open the calendar to see a month heatmap, a 52-week view, and a 7/30/90-day trend chart.
- **Edit or delete** — every meal row has a pencil and a trash button.
- **Templates** — save a frequent meal from the edit dialog, then reuse it in one tap without calling the model.
- **Notes** — each day is one note holding a single `meal-log` code block; the card above it is rendered by the plugin.

The plugin only sends data to the model endpoint you configure. No telemetry.

---

## 中文文档


## 目录

- [下载安装](#下载安装)
- [它长什么样](#它长什么样)
- [功能](#功能)
- [配置](#配置)
- [笔记长什么样](#笔记长什么样)
- [已知限制](#已知限制)
- [常见问题](#常见问题)

---

## 下载安装

### 方式一：BRAT（推荐，能一键更新）

[BRAT](https://github.com/TfTHacker/obsidian42-brat) 是 Obsidian 的社区插件测试器，装它之后可以用仓库地址安装未上架的插件。

1. 设置 → 第三方插件 → 关闭「安全模式」
2. 浏览 → 搜索 **BRAT** → 安装并启用
3. 命令面板（`Ctrl/Cmd + P`）→ 输入 **BRAT: Add a beta plugin for testing**
4. 粘贴仓库地址：

   ```
   rshift123/obsidian_plugin_meal_journal
   ```

5. 点 **Add Plugin** → BRAT 会自动下载并启用
6. 以后更新：命令面板 → **BRAT: Check for updates to all beta plugins**

> 手机端同样适用（Obsidian 的社区插件在 iOS / Android 都能用，不需要付费）。
> 如果提示「GitHub API rate limit exceeded」，是 GitHub 对未登录请求的限流（60 次/小时），等一会儿或给 BRAT 配一个 GitHub token 即可。

### 方式二：手动安装

从 [Releases](https://github.com/rshift123/obsidian_plugin_meal_journal/releases) 下载最新版本的三个文件：

```
main.js
manifest.json
styles.css
```

放进你的库：

```
<你的库>/.obsidian/plugins/meal-journal/
```

然后重启 Obsidian，在「第三方插件」里启用 **Meal Journal**。

<details>
<summary>各平台怎么进到 .obsidian 目录</summary>

- **Windows**：资源管理器默认隐藏以点开头的文件夹，需在「查看」里勾选「隐藏的项目」
- **macOS**：Finder 里按 `Cmd + Shift + .` 显示隐藏文件
- **iOS**：库放在「我的 iPhone / iCloud Drive」时，用「文件」App 可以进入；推荐用 [Working Copy](https://workingcopy.app/) 或直接在 Mac 上操作
- **Android**：库通常在 `Documents/Obsidian/` 下，用任意文件管理器即可

</details>

### 装完先做这一步

设置 → Meal Journal → **AI 识别**：

1. 「快速预设」选一个服务商（想免费就选**智谱 GLM**，它的 `glm-4v-flash` 目前输入输出都免费）
2. 填 **API Key**
3. 点「测试连接」，几秒内返回就说明通了

---

## 它长什么样

<p align="center">
  <img src="assets/note.png" width="300" alt="笔记卡片">
  &nbsp;&nbsp;
  <img src="assets/panel.png" width="300" alt="侧边栏面板">
</p>

<p align="center">
  <img src="assets/calendar.png" width="300" alt="统计月历">
  &nbsp;&nbsp;
  <img src="assets/trend.png" width="300" alt="趋势折线">
</p>

---

## 功能

### 拍照记一餐

- 侧边栏 🍴 图标，或命令面板搜「记一餐」
- 一次最多 4 张照片（全景 + 特写 + 饮料单拍），会告诉模型「这是同一餐，合并去重」
- **也可以只打字**：「馒头 100g」「两个鸡蛋一杯牛奶」
- 拍到**包装上的营养成分表**时会自动识别，直接读表里的数字，而不是当菜去猜

**iOS 快捷指令直达**：用 `obsidian://meal-journal?action=capture` 可以直接拉起拍照弹窗，适合放到控制中心或锁屏。

### 记完的笔记

每餐一张卡片：时间、热量、食物缩略图、逐项营养胶囊、AI 建议（💡），你写的备注是灰斜体。**缩略图可以点开看大图**，点空白处或按 Esc 关闭。

顶部一张仪表盘：大圆环是今日热量占比，右边三条是碳水 / 蛋白 / 脂肪的进度条。打开笔记时环会从 0 长出来。

### 侧边栏面板

- **四项指标卡片**：图标 + 数值 + 进度环，滑到面板时环会扫一遍
- **点一下卡片**可以在「已摄入 / 剩余」之间切换——晚上凑宏量时看还差多少
- 今日餐次列表，每行带编辑和删除
- 本周热量柱状图，今天高亮

### 补剂与水分

面板上另有一张卡：饮水进度条 + `+200 / +300 / +500`，补剂按你设置的清单生成打卡胶囊（默认「肌酸,鱼油,维生素D」）。

数据存在当天笔记里，笔记卡片上也会显示。

### 统计

- **月视图**：一个月一屏，格子够大。颜色按占目标的比例分级，超标是深紫。点某一天，下方展开那天的完整统计；再点一下，跳到那天的笔记
- **年视图**：过去 52 周的热力图，样式参考 GitHub 贡献图
- **趋势**：近 7 / 30 / 90 天的折线，虚线是目标，点圆点看当天的具体数值
- 右上角可以切换统计的是**热量 / 碳水 / 蛋白 / 脂肪 / 饮水**

### 编辑与删除

面板里每行末尾有两个按钮：

- **铅笔**：编辑这一餐
  - **餐次可改**：早餐 / 午餐 / 晚餐 / 加餐，点一下切换
  - 四个数字框直接改热量 / 碳水 / 蛋白 / 脂肪
  - 增删照片、改文字说明
  - 「重新识别」会按当前图片和文字重算，**结果先填进数字框**，看一眼再保存
  - 「存为常用模板」
- **垃圾桶**：删除，当天所有数字自动回算

### 常用模板

常吃的固定搭配存成模板，下次**一键写入，不调用模型、零 token**。

- 存：编辑某一餐 → 底部「存为常用模板」
- 用：打开「记一餐」→ 顶部「常用模板」→ 选一个，立刻写入并关闭
- 删：设置页「常用模板」里每项右侧有删除

### 进阶营养层

设置里打开后，额外估算**膳食纤维、糖、钠、饱和脂肪、反式脂肪**，面板多一行汇总。会多花一点输出 token，不用可以关掉。

### 个人食物字典

设置里指定一篇笔记的路径（如 `MealLog/FoodDict.md`），插件每次识别前自动读取并拼进提示词。

用普通表格记常吃品牌的精确营养值，比在设置里写长段提示更好维护：

```markdown
| 食物 | 份量 | 热量 | 碳水 | 蛋白 | 脂肪 |
| --- | --- | --- | --- | --- | --- |
| 某牌乳清蛋白 | 30g | 120 | 3 | 24 | 2 |
| 食堂番茄牛腩 | 1份 | 420 | 18 | 26 | 26 |
```

---

## 配置

设置 → Meal Journal，分四组，低频项收在折叠里。

| 组 | 关键项 |
| --- | --- |
| AI 识别 | 快速预设、API Key、模型、个人食物字典（+ 折叠：接口地址 / 图片精度 / JSON 模式 / 追加提示词） |
| 每日目标与追踪 | 四项目标、进阶营养、补剂与水分、常用模板 |
| 存储与外观 | 文件路径、保存照片、界面字号（+ 折叠：写入笔记属性 / 一周起始日） |
| 云端收件箱 | 微信 / QQ 中转，整体默认收起，不用可以完全忽略 |

### 费用大概多少

一顿约 1500–2500 输入 tokens（1280px 图 + 提示词）+ 200–300 输出 tokens。

| 模型 | 大致单价 | 一天三餐 |
| --- | --- | --- |
| `glm-4v-flash` | 免费 | 0 |
| `deepseek-flash` | $0.15 / 百万 输入（闲时） | 几毛钱一个月 |
| `qwen-vl-plus` | 0.0015 元 / 千 tokens | 约 0.5 元/月 |
| `qwen-vl-max` | 0.003 元 / 千 tokens | 约 1 元/月 |

---

## 笔记长什么样

一天一个文件，正文只有一个 `meal-log` 代码块，卡片是插件在渲染时画出来的：

````markdown
# 2026-12-03 饮食记录

```meal-log
{"v":2,"date":"2026-12-03","targets":{...},"entries":[...],
 "water":1250,"caffeine":0,"supps":{"肌酸":true}}
```
````

- **改数字改块里的 JSON**，卡片样式在插件的 `styles.css` 里
- 默认不写 frontmatter，所以笔记顶部不会有那排「笔记属性」。需要 Dataview 就在设置里打开「写入笔记属性」
- 改版式对**所有历史笔记**自动生效，不用批量迁移

用 Dataview 汇总（需打开「写入笔记属性」）：

```dataview
TABLE calories AS "热量", protein_g AS "蛋白", carbs_g AS "碳水", fat_g AS "脂肪"
FROM "MealLog"
WHERE date
SORT date DESC
LIMIT 30
```

---

## 已知限制

1. **估算是估算。** 模型认得出这是什么菜，但份量容易凭感觉给总数。插件会强制它「先拆单件重量 → 数数量 → 按每 100g 折算」，能压住虚高但压不到零。想更准：拍照带参照物、备注里写死克数、用「个人食物字典」、或者干脆记完点铅笔改数字
2. **多图是给「同一餐」用的**，最多 4 张
3. **HEIC**：iPhone 默认拍 HEIC，WebView 不一定能解码。报「图片解码失败」时把相机格式改成「兼容性最佳」
4. **API Key 存在 vault 的 `data.json` 里**。如果同步这个库，Key 也会跟着上云，建议单独申请一个并设额度上限
5. **旧版笔记**是 Markdown 表格格式，升级后不会自动变。命令面板搜「重建全部笔记卡片」可以批量升级（跑之前建议先备份）

---

## 常见问题

| 现象 | 原因 |
| --- | --- |
| `401` / `invalid api key` | Key 填错或多了空格 |
| `model not found` | 模型名与服务商不匹配，点「获取模型」重选 |
| 提示「没有写入：AI 判断这不是一餐」 | AI 认为照片或文字里没有食物。换个角度重拍，或在说明里写清吃了什么 |
| 「图片解码失败」 | HEIC 格式，见限制第 3 条 |
| 面板数字不动 | 手动改过表格。改 `meal-log` 块里的 JSON 才会重算 |
| 侧边栏没有图标 | 手机端的图标在左侧抽屉里（左上角菜单展开） |
| 设置页控件错位 | 某些主题会重写 `.setting-item`，换成默认主题试试，或告诉我主题名 |

---

## 许可

MIT
