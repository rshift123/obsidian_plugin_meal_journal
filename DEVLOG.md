# Development Log (DEVLOG)

按日期记录每日自主进化与维护的改动、灵感来源、验证与发版状态。

---

## 2027-01-02 — v0.18.2：习惯连续打卡天数（Streak）轻量展示

- **迭代主题**：为「每日打卡」侧边栏卡片与统计日历「打卡（Dot-it）」卡片新增连续打卡天数（Streak）轻量徽章，增强正向激励反馈。
- **GitHub 灵感来源**：
  - [zoreet/habit-tracker (Habit Tracker 21)](https://github.com/zoreet/habit-tracker)（MIT）：借鉴其极简克制、完全继承主题变量的习惯展示方式与连胜追踪思路。
  - Streakwise（Obsidian 社区插件）：借鉴其将当前连胜与历史最长连胜结合展示的清晰反馈设计。
- **核心改动**：
  - `main.js`：
    - 新增纯函数 `calcHabitStreaks(dayMap, names, refDateStr)`，同时计算每条习惯的当前连胜（`current`）、历史最长连胜（`best`）与昨日待续标记（`pendingToday`：今日尚未打卡时温和保留截至昨天的连胜提示，打卡后即时 +1）。
    - 新增 `MealJournalPlugin.computeHabitStreaks()`，使用 `cachedRead` 异步回溯近 90 天打卡记录，不阻塞面板首屏渲染。
    - 增强 `renderHabit()`：每条习惯行右侧新增轻量连胜徽章，点击勾选/取消时原地即时刷新连胜数字。
    - 增强 `CalendarModal.buildSupps()`：Dot-it 卡片头部同步展示 `🔥 X天` 当前连胜，并在悬浮提示中展示历史最长连胜；点击补卡或取消时实时重算。
  - `styles.css`：新增 `.mj-ci-streak` / `.is-pending` 胶囊样式，适配深浅色主题与移动端窄屏。
  - `manifest.json`、`versions.json`、`ROADMAP.md`、`DEVLOG.md`：递增版本至 `0.18.2` 并更新演进台账。
- **已知限制**：
  - 侧边栏连胜回溯上限为近 90 天以兼顾移动端性能；统计日历基于全量历史数据计算。
- **发版状态**：发布 `0.18.2`（推送 tag `0.18.2` 触发 `.github/workflows/release.yml` 自动发版）。

---

## 2027-01-01 — v0.18.1：统计日历接入「体重趋势」与「运动训练」指标维度

- **迭代主题**：打通运动与健身模块的长期数据复盘闭环，在统计日历（月历 / 年度热力图 / 趋势折线图 / 单日详情）中新增「体重」与「运动」两个统计维度。
- **GitHub 灵感来源**：
  - [pyrochlore/obsidian-tracker](https://github.com/pyrochlore/obsidian-tracker)（MIT）：借鉴其体重趋势折线的紧凑自适应纵轴区间与最新/最低/最高摘要指标设计，让细微体重变化一目了然。
  - Weight BMI Tracker（Obsidian 社区插件）：借鉴其支持 `kg` / `lb` 单位自动换算与按基准体重展示变化区间的交互思路。
- **核心改动**：
  - `main.js`：
    - 扩展 `collectDailyTotals()` 同步提取 `weight`、`workout`、`workoutVolume`、`cardioMin`。
    - 在 `buildMetrics()` 中按 `modules.fitness` 开关动态追加「体重（kg/lb）」与「运动（项）」指标。
    - 增强 `CalendarModal`：`fmtMetric` 支持体重 1 位小数与 `kg`/`lb` 换算；`buildTrend` 为体重维度定制紧凑纵轴缩放与「最新 / 区间最低 / 区间最高」顶栏摘要；`level`/`levelLabel`/`renderLegend` 分别为体重与运动提供专属语义图例；点选单日详情区展示当日体重、训练项数、力量容量、有氧时长与逐条训练明细，并支持点击跳转当天笔记。
  - `manifest.json`、`versions.json`、`ROADMAP.md`、`DEVLOG.md`：递增版本至 `0.18.1` 并更新演进台账。
- **已知限制**：
  - 体重基准参考线取自「个人档案 → 体重」，若未填写个人档案体重则仅展示实测曲线。
- **发版状态**：发布 `0.18.1`（推送 tag `0.18.1` 触发 `.github/workflows/release.yml` 自动发版）。

---

## 2026-12-31 — v0.18.0：运动与健身记录独立模块（Fitness Tracker）

- **迭代主题**：上线「运动与健身（Fitness）」独立可开关模块，支持力量训练（动作/负重/组次/自动算容量）、有氧运动打卡与今日体重记录，所有数据本地随当日 `meal-log` 笔记保存。
- **GitHub 灵感来源**：
  - [Piero24/obsidian-gym-tracker](https://github.com/Piero24/obsidian-gym-tracker)（开源社区插件）：借鉴其零 Vault 文件污染的轻量存储思路与常用动作快选录入交互。
  - [paulchiu/obsidian-fitkit](https://github.com/paulchiu/obsidian-fitkit)（开源社区插件）：借鉴其面向移动端健身房场景的低摩擦结构化表单（力量组次重量 + 有氧时长 + 体重）。
- **核心改动**：
  - `main.js`：
    - 在 `DEFAULT_SETTINGS` 新增 `modules.fitness: true`、`fitnessWeightUnit: 'kg'`、`fitnessWeeklyGoalDays: 4`。
    - 新增纯函数 `normalizeFitness()`、`calcFitnessStats()`、`hasFitnessData()`，扩展 `readDayPayload` / `writeDay` / `rebuildAllNotes` 保留可选的 `fitness` 字段（无健身与体重记录时不写入冗余键，100% 向后兼容旧饮食笔记）。
    - 新增独立模块 `renderFitnessCard()`：包含顶栏容量/有氧摘要徽章、今日体重内联保存行、力量/有氧胶囊切换、常用动作快选标签、紧凑输入表单与当日训练明细列表（支持一键删除）。
    - 设置页「🧩 模块」Tab 新增「🏋️ 运动与健身记录」开关与单位/周目标配置；新增 `log-workout` 命令与 `obsidian://meal-journal?action=fitness` URI 协议入口。
  - `styles.css`：新增 `.mj-fit-*` 样式，遵循全套 `--mj-*` 主题变量、深浅色适配与移动端触控规范。
  - `manifest.json`、`versions.json`、`ROADMAP.md`、`DEVLOG.md`：递增版本号至 `0.18.0` 并更新演进台账。
- **已知限制**：
  - 体重趋势折线图与运动热力图暂未接入统计日历（计划作为下一步小切片打通）。
- **发版状态**：发布 `0.18.0`（推送 tag `0.18.0` 触发 `.github/workflows/release.yml` 自动发版）。

---

## 2026-12-30（第 2 次迭代）— 统计日历新增「专注时长」指标维度

- **迭代主题**：打通专注番茄钟的数据复盘闭环，在统计日历（月历 / 年度热力图 / 趋势折线图）中新增「专注时长」维度与每日专注明细视图。
- **GitHub 灵感来源**：
  - [mProjectsCode/obsidian-heatmap-tracker-plugin (Heatmap Tracker)](https://github.com/mProjectsCode/obsidian-heatmap-tracker-plugin)（MIT）：借鉴其将每日专注/活动数据直接映射为年度热力图并支持点击单日查看与跳转笔记的流畅复盘体验。
- **核心改动**：
  - `main.js`：
    - 新增纯函数 `sumFocusMinutes()` 汇总每日 `work` 专注分钟数与次数，并在 `collectDailyTotals()` 中同步采集 `focus` 与 `focusCount`。
    - 在 `buildMetrics()` 中按 `modules.pomodoro` 开关动态追加「专注（分钟）」统计指标。
    - 在 `DEFAULT_SETTINGS` 与设置页「🧩 模块 → 专注番茄钟」新增 `pomodoroDailyTargetMin`（每日专注目标分钟，默认 120 分钟），驱动热力图色阶与趋势参考线。
    - 增强 `CalendarModal`：为 `focus` 指标提供正向激励图例与悬浮文案（轻度 / 达标 / 深度 / 高能心流），无专注日不显示 `0` 以保持月历与趋势日均干净；点选单日详情区改为展示当日专注总时长、专注次数、单次均长、目标达成率与逐条专注时段明细，仍支持点击跳转当天笔记。
  - `ROADMAP.md` & `DEVLOG.md`：勾选番茄钟统计闭环进度并记录本次改动。
- **已知限制**：
  - 专注统计依赖 `meal-log` 代码块中的 `focus` 字段，仅在当日产生过专注记录时才会点亮日历格子。
- **发版状态**：已聚合发布 `0.17.0`（通过推送 git tag `0.17.0` 触发 `.github/workflows/release.yml` 自动上传 `main.js` / `manifest.json` / `styles.css` 并生成 Release）。

---

## 2026-12-30 — 模块中心（Life Hub）与专注番茄钟独立模块

- **迭代主题**：新增设置页「🧩 模块」管理中心，并落地第一个非饮食独立领域模块「专注番茄钟（Pomodoro Focus）」。
- **GitHub 灵感来源**：
  - [kzhovn/statusbar-pomo-obsidian (PomoBar)](https://github.com/kzhovn/statusbar-pomo-obsidian)（MIT）：借鉴其桌面端状态栏极简倒计时与点击快速启停交互，空闲时不占空间。
  - [shaktisampadswain/minidoro](https://github.com/shaktisampadswain/minidoro)（MIT）：借鉴其克制的圆环进度指示，避免界面文字堆砌。
- **核心改动**：
  - `main.js`：
    - 在 `DEFAULT_SETTINGS` 中新增 `modules: { pomodoro: true }` 及番茄钟时长/间隔/自动休息/提示音配置，`loadSettings()` 自动向后兼容合并。
    - 扩展 `readDayPayload` / `writeDay` / `rebuildAllNotes` 支持可选的 `focus.sessions` 字段（无专注记录时不写入冗余键，100% 兼容已有饮食笔记）。
    - 新增独立模块 `PomodoroController`（基于绝对时间戳 `endAt` 计算剩余时间，防止移动端切后台/锁屏倒计时漂移）与 `renderPomodoroCard` 卡片渲染、桌面端状态栏安全挂载、命令面板入口 `pomodoro-toggle` 及 URI 协议 `obsidian://meal-journal?action=pomodoro`。
    - 设置页新增「🧩 模块」Tab，集中管理「饮水与每日打卡」与「专注番茄钟」开关，并预告后续运动健身与 Agent 桥接模块。
  - `styles.css`：新增 `.mj-pomo-*` 卡片/圆环/模式胶囊/状态栏及 `.mj-mod-*` 设置页模块样式，遵循全套 `--mj-*` 主题变量与移动端触控规范。
  - `ROADMAP.md` & `DEVLOG.md`：初始化长期路线图与跨天开发日志。
- **已知限制**：
  - 统计日历暂未加入专注时长热力图维度（计划在后续小步迭代中补充）。
  - 移动端 Obsidian 不提供底部状态栏，番茄钟通过侧边栏面板完整操作。
- **发版状态**：已聚合发布 `0.17.0`（通过推送 git tag `0.17.0` 触发 `.github/workflows/release.yml` 自动上传 `main.js` / `manifest.json` / `styles.css` 并生成 Release）。
