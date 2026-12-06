# Meal Journal

Log meals from photos inside Obsidian. An AI vision model breaks down dishes, estimates calories and macros, and renders warm editorial meal cards right inside that day's Markdown note — no external subscriptions, no cloud lock-in, everything stays in your vault.

[English](README.md) | [中文](README.zh-CN.md)

<p align="center">
  <img src="assets/note.png" width="330" alt="A meal log note with cards">
</p>

## Installation

**From the Obsidian Community Directory** (recommended):

1. Settings → Community plugins → turn off Restricted mode
2. Browse → search for **Meal Journal**
3. Install, then enable

**Manual installation**: download `main.js`, `manifest.json`, and `styles.css` from the [latest release](https://github.com/rshift123/obsidian_plugin_meal_journal/releases) into `<vault>/.obsidian/plugins/meal-journal/`, then enable the plugin.

<details>
<summary>Reaching the .obsidian folder on each platform</summary>

- **Windows** — Explorer → View → enable *Hidden items*
- **macOS** — press `Cmd + Shift + .` in Finder
- **iOS** — use the Files app or [Working Copy](https://workingcopy.app/)
- **Android** — open `Documents/Obsidian/` with any file manager

</details>

**With BRAT**: add `rshift123/obsidian_plugin_meal_journal` in BRAT (avoid running BRAT and the community directory version simultaneously).

### Quick setup

Open **Settings → Meal Journal → AI recognition**:

1. Pick a provider from **Quick preset** (e.g. OpenAI, Gemini, OpenRouter, Qwen VL, DeepSeek, or free Zhipu `glm-4v-flash`)
2. Paste your **API key**
3. Click **Test** to verify

Any OpenAI-compatible vision endpoint works.

---

## Screenshots

Designed with a **Warm Botanical** editorial palette by default (soft paper surfaces, hairline borders, sage green & toasted wheat tones across both light and dark modes), with an option in Settings to follow your active Obsidian theme accent instead.

<p align="center">
  <img src="assets/note.png" width="300" alt="Note card">
  &nbsp;&nbsp;
  <img src="assets/panel.png" width="300" alt="Sidebar dashboard">
</p>

<p align="center">
  <img src="assets/calendar.png" width="300" alt="Calendar statistics">
  &nbsp;&nbsp;
  <img src="assets/trend.png" width="300" alt="Trend chart">
</p>

---

## Features

### 1. Photo capture, label reading & Plate preview

- **Dedicated Camera & Gallery actions** — up to **4 photos per meal** (main dish + drink + nutrition facts label), automatically deduplicated as a single meal.
- **Nutrition label OCR** — photographing a package's nutrition table reads exact per-serving/per-100g values rather than guessing.
- **Text-only & shared portions** — type `"150g cooked rice and 2 eggs"` or mention `"shared between 2 people"` for automatic per-person scaling.
- **Interactive Plate preview** — before writing to your note, AI results land in an inline **Plate staging area** where you can nudge individual item grams (`− / +`) with automatic proportional macro recalculation (can be toggled off in Settings for instant silent logging).
- **iOS Shortcuts URI** — trigger `obsidian://meal-journal?action=capture` straight from Control Center or your Lock Screen.

### 2. Smart Templates & Recent Frequent Meals

Log recurring breakfasts, shakes, or meal-prep combos in **zero tokens and zero model calls**:

- **Save anywhere** — click `☆` right on any rendered note card, or click *Save as template* while editing a meal.
- **Auto-surfaced frequent meals & Copy Yesterday** — automatically surfaces recurring meals from your last 14 days alongside a one-tap **↺ Same as yesterday** button.
- **Instant log vs. Multiplier staging** — tap `⚡` on a template chip to log `1x` immediately, or tap its name to load it into the Plate with **`0.5x / 1x / 1.5x / 2x` portion multipliers** — and even combine a template with newly snapped photos.

### 3. Editorial note cards

- **Adaptive Bento photo grid** — 1 to 4 photos automatically arrange into wide 16:10 frames, split pairs, or magazine Bento grids. Clicking any photo opens a **multi-image lightbox** with `‹ / ›` keyboard/button navigation and dish captions.
- **Direct card actions** — edit any meal (`✎`) or save it as a template (`☆`) directly from the rendered note card, including historical notes.

### 4. Sidebar dashboard & historical backfill

- **Flicker-free Consumed / Remaining toggle** — tap any of the 4 macro cards to smoothly transition rings in-place between consumed totals and remaining targets.
- **Date switcher (`‹ / ›`)** — flip back to previous days right inside the sidebar to review or backfill missed meals.
- **Water & supplement tracker** — `+200 / +300 / +500 ml` quick buttons with an **exact undo stack**, plus customizable supplement check-off pills.
- **Weekly intake bars** — includes a horizontal dashed daily target line and tap-to-inspect daily totals.

### 5. Statistics (Calendar, 52-Week Heatmap & Interactive Trend Scrubber)

- **Month calendar** — highlights the 80%–108% golden target zone in calm sage green and marks over-target days with subtle amber borders rather than alarming red blocks. Tap a day to inspect, tap the summary box to open that day's note.
- **Year view** — 52-week GitHub-style consistency heatmap.
- **Interactive Trend scrubber** — 7 / 30 / 90 day curves where **unlogged days bridge cleanly with dashed lines** instead of dropping to zero. Drag or hover across the chart to scrub daily values and target deltas across `kcal / kJ`, macros, fiber, sodium, or water.

### 6. Advanced nutrients & Personal Food Dictionary

- **Advanced nutrients** — optionally track **fiber, sugar, sodium, saturated fat, and trans fat**.
- **Personal food dictionary** — point the plugin at a Markdown table note (e.g. `MealLog/FoodDict.md`) to ground AI estimates with exact numbers for your favorite brands and canteen dishes:

```markdown
| Food | Serving | kcal | Carbs | Protein | Fat |
| --- | --- | --- | --- | --- | --- |
| Whey isolate | 30 g | 116 | 1 | 26 | 1 |
| Canteen tomato beef | 1 portion | 420 | 18 | 26 | 26 |
```

---

## Note Format & Dataview

One file per day containing a clean `meal-log` JSON code block rendered dynamically by the plugin:

````markdown
# 2026-12-03

```meal-log
{"v":2,"date":"2026-12-03","targets":{...},"entries":[...],
 "water":1250,"caffeine":0,"supps":{"Creatine":true}}
```
````

Enable **Write note properties** under Storage advanced settings if you query logs with Dataview:

```dataview
TABLE calories AS "kcal", protein_g AS "Protein", carbs_g AS "Carbs", fat_g AS "Fat"
FROM "MealLog"
WHERE date
SORT date DESC
LIMIT 30
```

---

## Privacy & License

The plugin communicates solely with the model endpoint you configure (and optional self-hosted inbox relay if enabled). No telemetry, no analytics, no third-party servers.

Released under the [MIT License](LICENSE).
