# Meal Journal

Log meals from photos. An AI model estimates calories, carbs, protein and fat, then writes the result into that day's note as a rendered card — no separate app, no spreadsheet, everything stays in your vault.

[English](README.md) | [中文](README.zh-CN.md)

<p align="center">
  <img src="assets/note.png" width="330" alt="A meal log note with cards">
</p>

## Installation

**From the community directory** (recommended):

1. Settings → Community plugins → turn off Restricted mode
2. Browse → search for **Meal Journal**
3. Install, then enable

Updates arrive together with your other community plugins.

**Manually**: download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/rshift123/obsidian_plugin_meal_journal/releases) and put them in `<vault>/.obsidian/plugins/meal-journal/`, then enable the plugin.

<details>
<summary>Reaching the .obsidian folder on each platform</summary>

- **Windows** — Explorer hides dot-folders by default; enable View → Hidden items
- **macOS** — press `Cmd + Shift + .` in Finder
- **iOS** — use the Files app, or [Working Copy](https://workingcopy.app/)
- **Android** — the vault is usually under `Documents/Obsidian/`; any file manager works

</details>

**With BRAT** (if you want commits before they reach the directory): install BRAT, then add `rshift123/obsidian_plugin_meal_journal`. BRAT and the community directory install the same plugin ID — don't run both.

### One step after installing

Open Settings → Meal Journal → **AI recognition**:

1. Pick a provider from **Quick preset** — Zhipu GLM is free right now (`glm-4v-flash` costs nothing for input and output)
2. Paste an **API key**
3. Hit **Test connection**

Any OpenAI-compatible endpoint works; the image must go to a vision-capable model.

## Screenshots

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

## Features

### Logging a meal

- Click the Meal Journal icon in the left sidebar, or run the capture command from the command palette
- Up to **4 photos per meal** — the prompt tells the model they are the same meal, so duplicates get merged
- **Text-only entries work too**: "100 g mantou", "two eggs and a glass of milk"
- **Nutrition labels are recognized**: if you photograph the back of a package, it reads the numbers off the label instead of guessing portion sizes
- Say "this is for two people" and it divides by servings before recording

On iOS you can skip the sidebar entirely: the `obsidian://meal-journal?action=capture` URI opens the capture dialog, so a Shortcut can live on your lock screen or in Control Center.

### The note

Each meal becomes a card: time, calories, photo thumbnails, per-item macro pills, an AI tip (💡), and your own note in grey italics. **Thumbnails open full screen** — tap anywhere or press Esc to close.

Above the cards sits a dashboard: a large ring for today's calorie share, three bars for carbs, protein and fat. The ring animates from zero when the note opens.

### Sidebar dashboard

- Four metric cards — icon, value, progress ring
- **Tap a card** to switch between consumed and remaining, handy when you're filling the last gaps at night
- Today's meals, each row with edit and delete
- This week's calorie bars, today highlighted

### Water and supplements

An extra card tracks water (`+200 / +300 / +500` buttons) and whatever supplements you list in settings — creatine, fish oil, vitamin D by default. Both are stored in the day's note and shown on the note card.

### Statistics

- **Month view** — one month per screen, large cells. Shade reflects how far you are from the target; over-target days are deep purple. Tap a day to expand its full breakdown, tap again to jump to that note
- **Year view** — a 52-week heatmap in the spirit of GitHub's contribution graph
- **Trend** — 7 / 30 / 90 day line chart with a dashed target line; tap a point to read that day's value
- Switchable between **calories, carbs, protein, fat and water** from the top-right menu

### Editing and deleting

Every meal row ends with two buttons:

- **Pencil** — edit the meal
  - Change the **meal type** (breakfast / lunch / dinner / snack)
  - Override calories, carbs, protein or fat by hand
  - Add or remove photos, edit the note
  - **Re-run recognition** uses the current photos and text; the result lands in the number fields first, so you can review before saving
  - Save the meal as a template
- **Trash** — delete it; the day's totals recalculate

### Templates

Save a meal you eat often, then write it in one tap — **no model call, no tokens**.

- Save: edit a meal → *Save as template*
- Use: open capture → *Templates* → pick one
- Remove: Settings → templates list

### Advanced nutrients

Turn this on to also estimate **fiber, sugar, sodium, saturated fat and trans fat**. They cost a bit more output tokens; leave it off if you don't need them.

### Personal food dictionary

Point the plugin at a note (e.g. `MealLog/FoodDict.md`) and its content is appended to the prompt before every recognition. A plain table is easier to maintain than a long prompt in a settings textarea:

```markdown
| Food | Serving | kcal | Carbs | Protein | Fat |
| --- | --- | --- | --- | --- | --- |
| Brand whey protein | 30 g | 120 | 3 | 24 | 2 |
| Canteen tomato beef | 1 portion | 420 | 18 | 26 | 26 |
```

## Configuration

Four groups, with the low-frequency options folded away.

| Group | What's inside |
| --- | --- |
| AI recognition | Provider preset, API key, model, food dictionary (+ Base URL / image detail / JSON mode / extra prompt) |
| Daily targets | Four targets, advanced nutrients, water and supplements, templates |
| Storage and appearance | File path, save photos, UI scale, **energy unit (kcal/kJ)**, display toggles (+ frontmatter, week start) |
| Cloud inbox | WeChat / QQ relay, collapsed by default and safe to ignore |

### Cost

One meal is roughly 1500–2500 input tokens (1280 px image plus prompt) and 200–300 output tokens.

| Model | Rough price | Three meals a day |
| --- | --- | --- |
| `glm-4v-flash` | free | 0 |
| `deepseek-flash` | $0.15 / M input (off-peak) | a few cents a month |
| `qwen-vl-plus` | ¥0.0015 / 1K tokens | ~¥0.5 a month |
| `qwen-vl-max` | ¥0.003 / 1K tokens | ~¥1 a month |

## Note format

One file per day. The body holds a single `meal-log` code block; the card is drawn by the plugin at render time:

````markdown
# 2026-12-03

```meal-log
{"v":2,"date":"2026-12-03","targets":{...},"entries":[...],
 "water":1250,"caffeine":0,"supps":{}}
```
````

- **To change a number, edit the JSON** — the card is derived from it
- Frontmatter is not written by default, so notes stay clean. Enable *Write note properties* if you want Dataview to see the totals
- Layout changes apply to **every past note** automatically, no migration needed

With *Write note properties* on:

```dataview
TABLE calories AS "kcal", protein_g AS "Protein", carbs_g AS "Carbs", fat_g AS "Fat"
FROM "MealLog"
WHERE date
SORT date DESC
LIMIT 30
```

## Limitations

1. **Estimates are estimates.** The model knows what the dish is, but portion size is where it drifts. The prompt forces it to break items down into unit weights, count them, and scale from per-100 g values — that curbs inflation but can't remove it. For more accuracy: include a reference object in the photo, state exact grams in the note, use the food dictionary, or just fix the numbers afterwards with the pencil button.
2. **Multiple photos are for one meal**, up to four.
3. **HEIC**: iPhone shoots HEIC by default and the WebView can't always decode it. If you see "image decode failed", switch the camera format to *Most Compatible*.
4. **The API key lives in the vault's `data.json`.** If you sync that vault, the key goes with it — use a dedicated key with a spending limit.
5. **Notes from older versions** used Markdown tables and don't convert automatically. Run *Rebuild all note cards* from the command palette (back up first).

## FAQ

| Symptom | Cause |
| --- | --- |
| `401` / `invalid api key` | Wrong key, or a trailing space |
| `model not found` | Model name doesn't match the provider — use *Fetch models* and pick one |
| "Nothing written: AI decided this isn't a meal" | No food recognized. Reshoot, or describe what you ate |
| "Image decode failed" | HEIC, see limitation 3 |
| Dashboard numbers don't move | The note was edited by hand. Only the `meal-log` JSON is read |
| No sidebar icon on mobile | It's in the left drawer — open the menu in the top-left |
| Settings controls misaligned | Some themes restyle `.setting-item`. Try the default theme, or tell me which theme you use |

## Privacy

The plugin talks only to the model endpoint you configure. No telemetry, no analytics, no third-party servers.

## License

MIT
