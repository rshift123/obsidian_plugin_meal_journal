# Meal Journal 餐食日记

拍一张照片，AI 估算热量与碳水 / 蛋白 / 脂肪，自动写进当天的 Obsidian 笔记。手机和电脑都能用。

## 安装（BRAT）

1. 在 Obsidian 里安装 **BRAT**（社区插件）
2. BRAT → `Add Beta plugin` → 填 `rshift123/obsidian_plugin_meal_journal`
3. 设置 → 第三方插件 → 启用 **Meal Journal 餐食日记**

## 配置

设置 → 餐食日记 → 快速预设选「智谱 GLM-4V」（`glm-4v-flash` 免费）→ 填 API Key → 点「测试连接」。

## 用法

- 侧边栏 🍴 或命令面板「记一餐」→ 选餐次 → 拍照/相册 → 保存并识别
- 只写文字也行：`馒头 100g`
- 侧边栏面板可看今日四个指标环 + 近 7 天趋势
- 记录写入 `MealLog/YYYY-MM-DD.md`，frontmatter 带 `calories` / `carbs_g` / `protein_g` / `fat_g`，可直接用 Dataview 统计

## 说明

- 纯 JS，无需构建；`isDesktopOnly: false`
- 网络请求走 `requestUrl`，iOS 可用
- 数据全部留在自己的 vault 里，API Key 存在本机 `data.json`
- 支持微信 / QQ 中转（relay）作为可选输入路径，本仓库不含该服务
