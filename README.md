# Meal Journal

A lightweight, local-first AI meal tracking plugin for **Obsidian** (Desktop & Mobile). Snap a meal photo, scan a barcode, or tap a favorite — AI breaks down dishes, estimates calories & macros, and renders warm editorial meal cards right inside your daily Markdown note.

[English](README.md) | [中文](README.zh-CN.md)

<p align="center">
  <img src="assets/showcase-dashboard-en.png" width="320" alt="Mobile Dashboard in iPhone frame">
  &nbsp;&nbsp;
  <img src="assets/showcase-snap-en.png" width="320" alt="AI Photo Recognition & Favorites">
</p>

<p align="center">
  <img src="assets/showcase-note-en.png" width="320" alt="Auto-generated Daily Markdown Note">
  &nbsp;&nbsp;
  <img src="assets/showcase-stats-en.png" width="320" alt="Calendar Heatmap, Trends & Supplement Check-in">
</p>

---

## Installation

**From the Obsidian Community Directory** (recommended):

1. **Settings → Community plugins** → turn off Restricted mode
2. Click **Browse** → search for **Meal Journal**
3. Click **Install**, then **Enable**

**Manual installation**: download `main.js`, `manifest.json`, and `styles.css` from the [latest release](https://github.com/rshift123/obsidian_plugin_meal_journal/releases) into `<vault>/.obsidian/plugins/meal-journal/`, then enable the plugin.

<details>
<summary>Reaching the .obsidian folder on each platform</summary>

- **Windows** — Explorer → View → enable *Hidden items*
- **macOS** — press `Cmd + Shift + .` in Finder
- **iOS** — use the Files app or [Working Copy](https://workingcopy.app/)
- **Android** — open `Documents/Obsidian/` with any file manager

</details>

**With BRAT**: add `rshift123/obsidian_plugin_meal_journal` in BRAT (avoid running BRAT and the community directory version simultaneously).

---

## Quick Setup (3 Minutes)

Open **Settings → Meal Journal → 🤖 AI**:

1. Pick a provider from **Quick preset** (14 built-in providers including OpenAI, Google Gemini, OpenRouter, Alibaba Qwen VL, SiliconFlow, DeepSeek, and free Zhipu `glm-4v-flash`)
2. Paste your **API key** (BYOK — stored locally in your vault, direct to provider)
3. Click **Fetch models** (if needed) and **Test** to verify

> **Recommended Vault Setting (Attachment Folder):**
> To keep meal photos tidy instead of cluttering your vault root, open Obsidian **Settings → Files and links → Default location for new attachments** and choose *In the folder specified below* (e.g. `Attachments/Meals`) or *In subfolder under current folder*.

---

## Key Features

### 1. Snap, Type, or Scan Barcodes (Built-in Free Nutrition Databases)

- **Multi-photo AI recognition** — snap or pick up to **4 photos per meal** (main dish + drink + nutrition label), automatically deduplicated as one meal.
- **Built-in free nutrition databases (No extra API key needed)**:
  - **Built-in single-ingredient reference table (Offline, Free)** — 59 staple ingredients cross-check AI estimates and auto-correct >25% drift.
  - **Open Food Facts barcode lookup (Online, Free & Keyless)** — scan or enter packaged food barcodes for exact per-100g nutrition facts.
  - **Personal Food Dictionary** — point to a Markdown table note (e.g. `MealLog/FoodDict.md`) for your exact favorite brands & canteen meals.
- **Editable Plate preview** — review and directly edit item grams or calories before saving, or turn off preview for instant logging.
- **iOS Shortcuts URI** — trigger `obsidian://meal-journal?action=capture` or `obsidian://meal-journal?action=barcode` straight from Control Center or Lock Screen.

### 2. Personal Profile, AI-Recommended Targets & Automatic 24:00 Daily Summary

- **Structured personal profile** — select your goal (Fat loss / Muscle gain / Maintain / Healthy eating), gender, height, weight, age, activity level, and diet preferences/restrictions.
- **Custom vs. AI / Formula targets** — enter targets manually, calculate scientifically from your profile, or click **✨ Ask AI** for tailored daily calorie & macro goals.
- **Per-meal AI advice toggle** — optionally receive short, profile-aware tips under each meal.
- **Automatic 24:00 daily AI summary** — automatically reviews your full day of eating after midnight (or on next launch) and saves a concise summary card into that day's note; also triggerable manually anytime.

### 3. Favorite Food Templates (Zero Tokens, 1-Tap Logging)

- Save recurring breakfasts, coffees, or protein shakes ahead of time via **+ New**, barcode scan, AI estimate, or clicking `☆` on any meal card.
- Tap `⚡` to log `1x` instantly with **zero API calls**, or tap the template name to adjust **`0.5x / 1x / 1.5x / 2x` multipliers** in the Plate.

### 4. Editorial Markdown Notes & Live Folder Layout Switcher

- **Warm Botanical cards + Emoji icons** — crisp calorie ring, macro bars, Bento photo grids with 1-tap full-screen lightbox, and Emoji (or minimal line) icons across light & dark themes.
- **Live bidirectional folder switcher** — switch freely between **`Year / Month`** (`MealLog/2026/12/2026-12-06.md`), **`Year`**, **`Flat`**, or **`Custom`** anytime; existing notes move automatically with links updated and empty folders cleaned up.
- **Newest-first `00-Index.md`** — automatically maintains a reverse-chronological index inside each folder with today pinned at the top.

### 5. Statistics: Calendar, Heatmap, Trend Scrubber & Dot-It Supplement Tracker

- **Month calendar & 52-week heatmap** — highlights the 80%–108% target zone in calm sage green; tap any day to inspect or jump to its note.
- **Interactive Trend scrubber** — 7 / 30 / 90 day curves with dashed gap bridging across unlogged days.
- **Dot-It `✓ / ×` Supplement Check-in Cards** — pick **💊 Supps** from the top-right metric menu to filter by supplement (`All | Creatine | Fish oil | Vitamin D...`) and view or toggle monthly `✓ / ×` dot-sticker cards, yearly progress, and 30-day streaks.

### 6. Clean 4-Tab Settings & Full Bilingual UI

- Organized into four focused tabs: **🤖 AI**, **🥗 Diet**, **📁 Files**, and **🎨 Display**.
- Full **English / 简体中文** interface switching, adjustable UI scale (`0.9x` – `1.3x`), and **Warm Botanical** or **Follow Obsidian Theme** styling.

---

## Note Format & Dataview

One file per day containing a clean `meal-log` JSON code block rendered dynamically by the plugin:

````markdown
# 2026-12-06

```meal-log
{"v":2,"date":"2026-12-06","targets":{...},"entries":[...],
 "water":1500,"caffeine":0,"supps":{"Vitamin D":true},"summary":"..."}
```
````

Enable **Write note properties** under **Files → Advanced storage & indexing** if you query logs with Dataview:

```dataview
TABLE calories AS "kcal", protein_g AS "Protein", carbs_g AS "Carbs", fat_g AS "Fat"
FROM "MealLog"
WHERE date
SORT date DESC
LIMIT 30
```

---

## Privacy & License

The plugin communicates solely with the AI endpoint you configure (plus optional free Open Food Facts lookups when you use barcode scanning). No telemetry, no analytics, no third-party tracking.

Released under the [MIT License](LICENSE).
