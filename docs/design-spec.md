# CO2 ACH Monitor: design spec

Status: implemented in `custom_components/co2_ach_monitor/frontend/`. The [user guide](user-guide.md) describes the result for users.

## 1. Reference

The HTML mockups in section 2 are the original design reference. The shipped interface has since moved on: v0.2.0 and v0.4.0 changes are listed in section 8, and `docs/screenshots/` shows the current screens. If they disagree, the shipped interface wins.

## 2. Mockups

Open `docs/mockups/index.html` in a browser; no server is needed. It switches screen, width and theme.

| Path | Content |
|---|---|
| `mockups/panel.html?mode=decay\|average\|occupants&theme=light\|dark` | Sidebar panel, screens 1 to 3 |
| `mockups/card.html?theme=light\|dark` | Dashboard card, screen 4 |
| `mockups/assets/tokens.css` | Theme values. Only its last block ships with the integration |
| `mockups/assets/components.css` | Layout and component styles |
| `mockups/assets/chart.js` | Chart drawing, hover and drag selection |
| `mockups/assets/persily.js` | Activity MET values and CO₂ rates, as used by OpenEnergyMonitor |
| `mockups/assets/data.js` | Simulated sample data |
| `mockups/screenshots/` | 16 PNGs: 4 screens, 2 widths, 2 themes |

All sample data is simulated and shaped to match the public OpenEnergyMonitor examples. It contains no real home data.

## 3. Tokens

Use Home Assistant's properties and never hardcode a colour. Custom themes then work without extra code.

| Property | Light | Dark | Used for |
|---|---|---|---|
| `--primary-background-color` | `#fafafa` | `#111111` | Canvas |
| `--ha-card-background`, fallback `--card-background-color` | `#ffffff` | `#1c1c1c` | Cards, sidebar, header |
| `--primary-text-color` | `#212121` | `#e1e1e1` | Text, fit curve |
| `--secondary-text-color` | `#727272` | `#9b9b9b` | Labels, axis text, wind line |
| `--primary-color` | `#03a9f4` | `#03a9f4` | Selection, bars, main button |
| `--divider-color` | `#e0e0e0` | `rgba(225,225,225,.12)` | Borders, grid lines |
| `--state-icon-color` | `#44739e` | `#44739e` | Tile icons |
| `--success-color`, `--warning-color`, `--error-color` | `#43a047`, `#ffa600`, `#db4437` | same | Fit quality icon |
| `--ha-card-border-radius` | `12px` | `12px` | Cards |

Local tokens, all derived from the ones above:

| Property | Definition | Used for |
|---|---|---|
| `--co2-primary-ink` | Light: `color-mix(in srgb, var(--primary-color) 62%, black)`. Dark: `var(--primary-color)` | Blue text and outlined buttons |
| `--co2-primary-tint` | 14% primary | Selected row, chip, segment, decay window |
| `--co2-primary-line` | 50% primary | Outline of selected controls |
| `--co2-control-fill` | 6% primary text | Segment track, bar track, period bands |
| `--co2-warn-ink` | Light: `color-mix(in srgb, var(--warning-color) 50%, black)`. Dark: `var(--warning-color)` | Amber text: decay age, advice icons |
| `--co2-mark` | 80% `--secondary-text-color` | Outline of hollow marks and skipped falls |
| `--co2-series-1` to `-6` | `--color-1`, `--color-41`, `--color-42`, `--color-5`, `--color-11`, `--color-36` | Room lines, in this fixed order |

Pick the dark `--co2-primary-ink` from `hass.themes.darkMode`, not from the OS setting.

Type is `--ha-font-family-body` (Roboto): page title and card titles 20/28, tile value 28/36 (24/32 on mobile), body 14/20, labels and axes 12/16. Weights are 400 and 500 only. Use tabular figures in tables, not in tile values. Spacing is 16 between cards (12 on mobile), 24 page margin (12 on mobile).

## 4. Layout

- Header (56px): title, `Refresh`, `Settings`. Settings opens the integration's options flow.
- Toolbar: mode control on the left, date range on the right. Screen 3 has no date range.
- Content is at most 1240px wide.
- Use the panel's `narrow` property for the mobile layout. The mockups switch at 720px.

On mobile, tables become two-line rows, tiles go two per row, the 30-day bars become a calendar with six columns, and `Refine` becomes an icon button with an `aria-label`.

## 5. Screens

### Screen 1: Decay

1. Tiles: median ACH, median fitted baseline, median R², heat loss in W/K with W at the design ΔT. Medians cover visible rooms with a valid fit.
2. Chart: up to 6 rooms. Wind speed has its own lane under the CO₂ plot, with its axis on the right and a switch to hide it.
3. Drag on the chart to select a window, or drag either handle. The two time fields do the same for keyboard users. Minimum window is 25 minutes; 3 to 8 hours works best.
4. The dashed curve is the fit for the selected room, with its equation below the chart. Clicking a table row changes the room. Other lines fade to 55%.
5. Day marks replace the window chips of earlier versions: filled for a decay, hollow for none, a dash without readings. They use the primary colour, never green, because a missing decay is not a fault.
   - **24h** always shows the real last 24 hours and never jumps to an older decay by itself. Up to three skipped falls get a dashed outline, and a notice states the reason with `Inspect` and `Show last decay`. A strip of 7 days sits below.
   - **7d** puts one cell under each local day of the plot. All decays are shaded and the selected one is brighter.
   - **30d** uses one bar per day from 720px and a calendar below that. Custom periods over 45 days always use the calendar. A tally counts the reasons.
   - One detail row under the strip serves every form, so nothing depends on hovering.
6. A new drag runs a quick fit. `Refine` runs the full fit for that room.
7. Colour swatches and legend entries both show or hide a room, and hiding a room removes it from the medians.

Rooms without a usable decay stay in the table with a reason and a disabled `Refine`: `Rising, room occupied`, `Drop under 120 ppm`, `Window too short`, `No clean decay`. A fit with `baseline_unstable` gets a visible notice, not a tooltip.

Fit quality labels are a design proposal, not from OpenEnergyMonitor: good at R² 0.98 and above, fair from 0.90 (the backend's default `min_r2`), poor below. The drop limit comes from `min_drop_ppm`.

### Screen 2: Average

1. Tiles: total volume, volume-weighted mean CO₂, average ACH with sensitivity bars, and an editable daily production.
2. Sensitivity has two bars on one shared scale: production ±30% (0.40 to 0.75) and CO₂ ±100 ppm (0.46 to 0.78). They stay separate because combining both extremes gives 0.32 to 1.01, which overstates the likely error.
3. From 14 days up, the chart plots daily means (recorder statistics, period `day`). Hourly lines for six rooms are unreadable at that range.
4. A grey lane shows readings per day as Complete (75% or more), Partial or None (under 1%). It has no decay marks, because this method does not need decays.
5. Effect of wind compares the calmest and windiest periods and plots daily ACH against wind speed. Hide the card when no wind sensor is configured.

`ACH = (L/day ÷ 24) ÷ (V × 1000 × 10⁻⁶ × (C − C₀))`, with C₀ = 420 ppm.

### Screen 3: Occupants & Heat Loss

1. Low, Central and High are starting schedules as well as a comparison. Choosing one loads it. The fourth tile shows the value the integration uses now.
2. The schedule has one row per start time and one column per person (age, plus an optional CO₂ rate profile). Each row shows its live L/h. The first row is fixed at 00:00. Up to 6 people; the table scrolls sideways when it runs out of room.
3. Activities: Away, Sleeping, Sitting, Office tasks, Play, Standing tasks, Cooking, Cleaning, Exercise, Light activity, Moderate activity.
4. `Apply to integration` saves the total and is disabled when nothing has changed. Nothing is saved before that.
5. The heat loss table compares decay, average and storm rates at the current ΔT and the design ΔT. `W = 0.336 × ACH × V × ΔT`.

### Screen 4: `co2-ach-card`

```yaml
type: custom:co2-ach-card
layout: compact      # compact | expanded
mode: decay          # expanded only: decay | average
design_delta_t: 23   # optional, defaults to the building's setting
title: Ventilation   # optional
entry_id: abc123     # optional, defaults to the first building
```

- Compact: age of the last decay, R² badge, decay ACH, average ACH, ventilation heat loss, decay sparkline with its baseline, up to 7 day marks, `Open full analysis`.
- The age is neutral up to 2 days, amber from 3 days, and from 7 days the card also gives the latest reason. The day marks link to `/co2-ach-monitor?range=7d`.
- Expanded: adds the Decay/Average switch and a 200px chart. The chart has hover but no drag selection; that belongs in the panel.
- Works from 360 to 480px wide. Every key can also be set in the visual editor, `co2-ach-card-editor`.

## 6. States to build

| State | Behaviour |
|---|---|
| Loading | Keep the layout, show a spinner in the chart area |
| Refreshing | Spin the refresh icon, keep old values visible |
| No decay in the last 24 hours | Tiles show `–` and the first one gives the last known rate. The notice states the reason |
| No decay on a selected day | The detail row states the reason, with `Inspect` if there was a fall |
| Skipped fall under inspection | First tile and notice say `Skipped fall, not counted`. The day keeps its mark |
| No sensors configured | One card with a button to the options flow |
| Sensor unavailable | Leave a gap in the line; do not interpolate |
| No wind sensor | Hide the switch, wind lane, wind column and wind card |
| No temperature sensors | Show W/K and design ΔT only |
| Not an administrator (`can_save: false`) | Schedule stays usable as a preview; replace `Apply to integration` with `Only administrators can apply this` |

The mockups show normal data, the per-room no-fit reasons, the refresh spinner and `No decay in this window`. The other states are specified here but not drawn.

## 7. Mapping to the API contract

Checked against `docs/api-contract.md`.

| UI element | Source |
|---|---|
| Rooms, volumes, line colours | `get_config.rooms[]`. A room's own `color` wins; `--co2-series-n` is the default for new rooms |
| Chart lines, wind lane | `get_series.rooms[].co2`, `get_series.wind_speed` |
| Day marks, reasons, readings lane | `get_series.daily_status[]`, requested with one `days` entry per local day |
| Shaded and selected decays | `get_series.windows[]` |
| Skipped falls | `get_series.rejected_candidates[]` |
| Decay table rows and fit curve | `windows[].room_fits` and `rooms[].windows[]` for detected windows. `fit_decay` only for dragged or typed windows, `Refine` and `Inspect` |
| Average tile and sensitivity bars | `average.ach`, `production_ach_low/high`, `sensor_ach_low/high` |
| Schedule L/h and total | `calculate_schedule`; `Apply` sends `save: true` |

Settled for the implementation:

1. **Card name.** The element is `co2-ach-card`, served from `/co2_ach_monitor_static/0.4.0/co2-ach-card.js` and registered as `co2-ach-card` in `window.customCards`.
2. **Decay tiles.** ACH, fitted baseline and R² are medians of the room fits over visible rooms with a valid fit in the selected window. A fit is valid from R² 0.80, or from `min_r2` if that is lower.
3. **Decay heat loss.** `0.336 × decay ACH × total_volume_m3` in W/K, computed in the frontend. The tile shows W at the measured mean ΔT when both temperature sensors have readings, and always at the design ΔT.
4. **Day values.** Cells show `room_median_ach`, the same number as the first tile, and not the whole-building `ach`. Hiding a room changes the tile but not the cells, so the strip then says `all rooms`. Dragging and typing use `refine: false`. `Inspect` uses `refine: true` on the exact endpoints and shows any decaying fit.
5. **No-fit reasons.** Derived in this order from the room's series and the configured limits: `Window too short` (`min_duration_hours`), `Sensor unavailable`, `Rising, room occupied`, `Drop under <N> ppm` (`min_drop_ppm`), then `No clean decay`. A quick fit that fails is retried once with a free baseline before `No clean decay` is shown.
6. **Production field.** Editing L/day on screen 2 is a local preview. Only `Apply to integration` on screen 3 saves.
7. **Scenario presets.** Low, Central and High apply their daily pattern to the people in the table, so they stay comparable for any household.

## 8. Where this differs from the brief

| Brief | Design | Reason |
|---|---|---|
| 501 W at 23 K | 500 W | 0.336 × 0.35 × 185 × 23 = 500.4. 501 comes from rounding W/K first |
| `Jan 14 · 0.36 ACH` chip | `0.35 ACH` | The chip must match the median tile for the same window |
| Mode control below the chart | In the toolbar | It also changes the tiles above the chart |
| Wind overlaid on the CO₂ plot | Separate lane, same time axis, right-hand axis | Overlaid scales create crossings that mean nothing |
| L/day and ±100 ppm in one range | Two bars | The 0.40 to 0.75 range comes from L/day alone |
| Schedule total of 1000 L/day | 1057 L/day, with 1000 currently applied | 1057 is what OpenEnergyMonitor's default family produces |

**Changes in v0.2.0**

| Area | Design |
|---|---|
| People | `Person N` and age only. `Adjust CO₂ rate profile (match OpenEnergyMonitor)` reveals Average, Lower and Higher, stored as `average`, `female` and `male`. It opens by itself when a saved schedule uses Lower or Higher |
| Air volume | Average and Heat Loss use `effective_volume_m3` and show `240 m³ building · 185 m³ monitored` when a whole-home volume is set |
| Partial coverage | An information notice in every view while `partial_coverage_warning` is true. It cannot be dismissed, because entering a whole-home volume clears it |
| Outdoor level | The baseline and mean CO₂ tiles name the source and coverage |
| Comparisons | Each day and each calm or windy spell uses its own outdoor baseline |
| After Apply | The low and high limits from the save response update the Average bars at once |

**Changes in v0.4.0**

| Area | Design |
|---|---|
| Days | Marks for decay, no decay and no readings replace the window chips |
| 24h view | Stays on the last 24 hours and explains skipped falls |
| Periods | 7d and 30d run from local midnight to midnight. Requests end now, and day lengths follow clock changes |
| Daily means | A day needs half of its full length to be drawn and 75% to be compared, so an unfinished day does not count early |
| Loading | Detected windows need no further requests. Cards and the panel share reads for 15 seconds, and **Refresh** bypasses them |
| Drawing | Charts take their width from a `ResizeObserver`, reuse unchanged paths and measure the page only for a pointer |

## 9. Accessibility and theme notes

- Series colours are Home Assistant's own graph tokens. Its first six (`--color-1` to `-6`) failed the palette check on lightness and saturation, and the yellow has only 1.7:1 contrast on white. The chosen set passes for colour-blind separation in both themes. `--color-11` is slightly under 3:1 on white, so the legend and table must stay.
- `#03a9f4` on white is about 2.6:1, too low for text. Blue text therefore uses `--co2-primary-ink`.
- The solid `Apply to integration` button keeps Home Assistant's white on primary, which has the same low contrast.
- Current Home Assistant frontend source sets the default `--primary-color` to `#009ac7`. The mockups use `#03a9f4` as briefed, and the test page and screenshots use `#009ac7`. The integration inherits whichever is active.
- Fit quality always pairs its colour with an icon and a number.
- Honour `prefers-reduced-motion` for the refresh spinner.

## 10. Sources

- [Measuring air change rate with CO₂](https://docs.openenergymonitor.org/heatpumps/measuring_ach_with_co2.html), OpenEnergyMonitor
- [CO₂ simulation tool](https://openenergymonitor.org/tools/co2_sim.html) and the Emoncms CO2 Monitor app source
- Persily A, de Jonge L (2017), Indoor Air 27:868–879
- [Home Assistant frontend theme source](https://github.com/home-assistant/frontend/tree/dev/src/resources/theme)
- Icons: Material Design Icons, Apache 2.0
