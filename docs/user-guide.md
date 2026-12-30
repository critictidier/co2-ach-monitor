# User guide

[README](../README.md) · [Understanding your results](understanding-results.md) · [Setup guide](setup.md)

- [What is saved and what is only a preview](#what-is-saved-and-what-is-only-a-preview)
- [Panel basics](#panel-basics)
- [Decay](#decay)
- [Average](#average)
- [Occupants & Heat Loss](#occupants--heat-loss)
- [Dashboard card](#dashboard-card)
- [Entities](#entities)
- [Actions](#actions)

## What is saved and what is only a preview

You can experiment freely in the panel. **`Refine`, edits to L/day in the Average view and edits in the Ventilation heat loss table never change your Home Assistant sensors.**

| Action | Result |
| --- | --- |
| Drag a window, type times or choose a detected window | Preview only |
| **Refine** a room | Preview only |
| Hide a room, change the date range or switch off the wind lane | Preview only |
| Edit **Daily CO₂ production** in the Average view | Preview only |
| Choose Low, Central or High, or edit people and activities | Preview only until you apply it |
| **Apply to integration** | **Saved.** Stores the schedule and daily total, rescales the low and high estimates and updates the sensors |
| Edit volume, temperatures or storm rate in the Ventilation heat loss table | Preview only |
| Change `number.<building>_daily_co2_production` | **Saved.** Also rescales the low and high estimates |
| Edit settings under **Configure** | **Saved** after you choose **Save changes** |
| Edit a dashboard card | **Saved** in that dashboard only. It never affects sensors |
| Run `co2_ach_monitor.analyze_decay` | Returns a result and saves nothing |

Previews disappear when you reload the page. Only administrators can apply a schedule or change settings. Other users can try out schedules, but they see a sample household instead of your saved one.

## Panel basics

Open **CO2 ACH Monitor** in the sidebar.

| Control | What it does |
| --- | --- |
| **Decay**, **Average**, **Occupants & Heat Loss** | Switch between the three views. |
| ‹ and › | Move to the earlier or later period. |
| **24h** | The last 24 hours up to now. |
| **7d**, **30d** | Whole days from midnight, including today so far. |
| **Custom** | Two date fields for any period. |
| Refresh | Loads the latest readings into the panel. |
| Cogwheel | Opens the integration page, where you select **Configure**. Administrators only. |
| Building list | Appears when you have more than one building. |

Colours, dark mode, number format, time format and time zone follow your Home Assistant profile.

**A blue notice about coverage** appears when the building has one room under 50 m³ and no whole-home volume. Average ACH and ventilation heat loss then describe that room only. If the sensor stands for the whole home, enter **Whole-home air volume** in Settings.

**An amber notice about the outdoor level** appears in Decay and Average when your outdoor sensor or the Open-Meteo model reads more than 15 ppm above your lowest indoor readings. This can make Average ACH too high. Check your indoor sensors outdoors, or switch to the fixed fallback. See [what to do](setup.md#the-panel-says-the-outdoor-level-reads-higher-than-indoors).

## Decay

Use this view to measure how fast CO₂ falls after people leave.

<picture><source media="(prefers-color-scheme: dark)" srcset="screenshots/panel-decay-desktop-dark.png"><img alt="Decay view over seven days, with a cell for each day under the chart: three days with a decay, three without and one without readings" src="screenshots/panel-decay-desktop-light.png"></picture>

The panel opens on the last 24 hours. If they contain a decay, it is already selected and fitted. If not, the panel [tells you why](#days-without-a-decay) and stays where it is.

### What the marks mean

| Mark | Meaning |
| --- | --- |
| ● Filled, in your theme's main colour | **Decay.** A clean decay was found that day. |
| ○ Hollow | **No decay.** There were readings, but no fall met the limits. The reason is shown. |
| – Dash | **No readings.** Readings cover less than half of the day. |

A decay counts on the day it **ends**. A fall ending exactly at midnight counts towards the day that just finished. The day shows the median ACH across all rooms with usable fits. Hiding rooms changes the tile only. If a day has several decays, the mark shows the latest and buttons let you choose another.

| Range | What you see |
| --- | --- |
| **24h** | The chart, and a strip with the last 7 days below it. Select a day to go there. |
| **7d** | A cell under each day of the chart. Every decay is shaded and the selected one is brighter. |
| **30d** | One bar per day under the chart, or a calendar on a phone. A summary counts the days with a decay and the reasons for the others. |
| **Custom** | The same as 7d or 30d. Periods over 45 days use the calendar. |

In 7d, 30d and Custom, select a day to read its times, or the reason it has no decay. **Open in 24h** shows that day up close.

<picture><source media="(prefers-color-scheme: dark)" srcset="screenshots/panel-month-desktop-dark.png"><img alt="Decay view over 30 days, with one bar per day and a summary: 18 of 30 days had a clean decay" src="screenshots/panel-month-desktop-light.png"></picture>

On a phone the same month is a calendar:

<picture><source media="(prefers-color-scheme: dark)" srcset="screenshots/panel-month-mobile-dark.png"><img alt="Decay view over 30 days on a phone, with a calendar of day cells" src="screenshots/panel-month-mobile-light.png" width="260"></picture>

### Tiles

| Tile | Shows |
| --- | --- |
| **Decay air change rate** | The median ACH of all visible rooms with a usable fit. |
| **Fitted baseline** | The median level that the curves approach. The line below shows the [outdoor level and its source](#outdoor-level-labels). |
| **Fit quality** | The median R² with a Good, Fair or Poor label. |
| **Ventilation heat loss** | Air changes only, excluding fabric heat loss. The tile shows W/K and watts at the design ΔT, plus watts at the measured mean ΔT when both temperatures are available. It uses the whole-home volume if you set one. |

### Outdoor level labels

The **Fitted baseline** tile and the **Mean CO₂** tile in the Average view use the same labels:

| Label | Meaning |
| --- | --- |
| `436 ppm · Outdoor sensor (98% coverage)` | The mean of your outdoor sensor. |
| `448 ppm · Open-Meteo model (100% coverage)` | The mean of the modelled hourly values. |
| `Fallback 420 ppm · No outdoor sensor` | You use the fixed value. |
| `Fallback 420 ppm · Outdoor sensor too sparse (10% coverage)` | Your sensor covered less than 25% of the period. |
| `Fallback 420 ppm · Open-Meteo coverage too low (12%)` | The model covered less than 25% of the period, for example because most of it is more than 90 days ago. |
| `Fallback 420 ppm · Open-Meteo unavailable` | No model values: the service could not be reached, or the whole period is more than 90 days ago. |

When model values are used, the data credit appears at the bottom of the view.

### Chart

- **Hover or tap** to read every room at one moment.
- **Drag across the chart** to select a window. **Drag a handle** to move one end.
- **Type exact times** in the two **Window** fields. A window must be at least 25 minutes long, and 3 to 8 hours works best.
- **Select a room name** above the chart to hide or show it. Hidden rooms are left out of the medians.
- **Wind speed** switches the lane below the chart on or off.
- **The dashed line** is the fitted curve for the highlighted room. Its equation appears under the chart, with `t` in hours.

A gap in a line means that readings are missing. Gaps are never filled in.

### Days without a decay

A missing decay is normal. People stay at home, windows are open, or the wind is too gentle. Nothing is wrong with your sensors.

<picture><source media="(prefers-color-scheme: dark)" srcset="screenshots/panel-skipped-desktop-dark.png"><img alt="The last 24 hours without a decay: a dashed outline marks the skipped fall, and a notice gives the reason with Inspect and Show last decay buttons" src="screenshots/panel-skipped-desktop-light.png"></picture>

In the 24h view, dashed outlines mark up to three falls that were skipped. The notice below the chart says why the largest one did not count, next to the limit from your [Advanced settings](setup.md#advanced).

- **Inspect** fits a curve to that fall anyway. You can also select its outline. The result is labelled **Skipped fall, not counted** and never changes your sensors or the day's mark.
- **Show last decay** goes to the most recent decay before this period. It appears when there is one in the loaded history, which is 7 to 30 days depending on your **Averaging period**.

| Reason | What happened |
| --- | --- |
| **Small drop** | CO₂ fell less than **Minimum CO₂ drop**, or hardly fell at all. |
| **Too short** | The fall was large enough but ended before **Minimum decay duration**. |
| **Poor fit** | The fall did not follow a decay curve closely enough for **Minimum fit quality**. |
| **Rate out of range** | The curve gave an implausible rate, below 0.05 or above 10 ACH. |
| **Occupied** | An occupancy sensor was on during the fall, or never off for long enough. |
| **Window open** | A window or door sensor was on during the fall, or never off for long enough. |
| **Sensor missing** | An occupancy, window or door sensor had no usable history. |
| **Sensor gap** | CO₂ readings stopped during the fall. |
| **No readings** | CO₂ readings cover less than half of the day. |

**Ended later** means that a fall began on this day and counts on the day it ended. See [No decay windows found](setup.md#no-decay-windows-found) for what to change.

### Uncertain baseline

**Uncertain baseline** appears when the curve could reasonably level off somewhere else, which would change the rate. The notice compares the shown rate with the rate for a baseline held at the outdoor level, such as `0.28 instead of 0.75 ACH`. If the two are far apart, trust that decay less. This often happens when CO₂ starts low or the fall is short. It is advice only and does not change the result.

### Decay by room and Refine

Select a row to show its curve on the chart.

When you drag or type a window, the panel runs a quick fit that keeps the baseline at the outdoor level. If that does not work, it tries a free baseline once. **Refine** always searches for the baseline that matches the readings best. Use it when the curve levels off above the outdoor level or R² is low. Detected windows are already refined, so opening one is immediate.

Check the fitted baseline after refining. If it is far above the outdoor level, CO₂ was probably still entering the room, and the rate is less reliable.

A room without a usable fit shows the reason:

| Message | Meaning |
| --- | --- |
| `Window too short` | Shorter than **Minimum decay duration**. |
| `Drop under 120 ppm` | The fall is smaller than **Minimum CO₂ drop**. |
| `Rising, room occupied` | CO₂ increased during the window. |
| `Sensor unavailable` | Readings are missing. |
| `No clean decay` | The fall does not follow a decay curve. |

## Average

Use this view for the typical rate over days or weeks.

<picture><source media="(prefers-color-scheme: dark)" srcset="screenshots/panel-average-desktop-dark.png"><img alt="Average view with sensitivity ranges, daily CO₂ chart, room weights and the effect of wind" src="screenshots/panel-average-desktop-light.png"></picture>

### Tiles

| Tile | Shows |
| --- | --- |
| **Total volume** | The air volume used for the calculation. With a whole-home volume, the line below shows both figures, such as `240 m³ building · 185 m³ monitored`. |
| **Mean CO₂** | The mean of all rooms, weighted by room volume, with the outdoor level and its source. |
| **Average air change rate** | The central ACH and two ranges. |
| **Daily CO₂ production** | The L/day used here. |

### The two sensitivity bars

- **Top bar:** the rate if production was at your low or high estimate.
- **Bottom bar:** the rate if the CO₂ readings were off by your sensor uncertainty.

The black mark is the central rate. Each bar changes one input on its own. If both are wrong at the same time, the true rate can lie outside either bar.

### Try a different daily production

Edit **L/day** to see the effect on ACH, both bars and the wind comparison. **This is a preview only.** To save a value, choose **Work it out from occupants**, enter your schedule and apply it.

### Average by room

**Weight** is each room's share of the monitored volume. A 45 m³ living room counts for more than a 20 m³ office. Hiding a room here changes the chart only, not the mean.

### Effect of wind

This card needs a wind sensor. It compares the calmest and windiest groups of consecutive days. The groups are four days long when about three weeks of complete data are available, and shorter otherwise. Each day and group uses its own outdoor level.

The scatter chart shows one dot per day. A clear upward slope means that wind drives much of your air leakage. Mean CO₂ also depends on who was at home, so a holiday can look like a windy day.

From 14 days upward, the main chart shows daily means.

### Readings per day

The grey bars under the chart show how complete each day is: **Complete** (75% or more), **Partial** or **None**. Average ACH needs readings, not decays, so this view has no decay marks. Missing days are left out of the mean and never filled in.

## Occupants & Heat Loss

<picture><source media="(prefers-color-scheme: dark)" srcset="screenshots/panel-occupants-desktop-dark.png"><img alt="Schedule for two people with their ages and activities, and three ventilation heat loss scenarios" src="screenshots/panel-occupants-desktop-light.png"></picture>

### Enter your household

1. Choose the closest starting point: **Low** (everyone out all day), **Central** (out for the morning) or **High** (everyone home all day). This replaces the times and activities below and keeps your people.
2. Set the **age** of each person. Use **Add person** for up to six people and × to remove one.
3. Adjust the **start times** and **activities**. Each row lasts until the next one. The first row always starts at midnight. Choose **Away** when someone is out.
4. Check the total at the bottom. It also shows the ACH this would give at your current mean CO₂.
5. Choose **Apply to integration**.

Describe a typical day averaged over the week. If weekends differ, use a total between the two.

Applying the schedule updates the daily total, both production limits and all sensors. If the button is disabled, look for repeated start times or a total outside 100 to 5000 L/day. **Applied** means that nothing has changed since the last save.

### Adjust the CO₂ rate profile (optional)

People are described by age only, and everyone uses the **Average** profile. This is accurate enough for almost all homes.

To reproduce a result from the OpenEnergyMonitor calculator exactly, open **Adjust CO₂ rate profile (match OpenEnergyMonitor)**. On a phone the button reads **Adjust CO₂ rates**. Each person then has a second list:

| Profile | Uses |
| --- | --- |
| **Average** | The midpoint of the two published rates. This is the default. |
| **Lower** | The published female rate, which is the lower of the two. |
| **Higher** | The published male rate, which is the higher of the two. |

The lists open automatically if your saved schedule already uses Lower or Higher. Closing them does not reset anyone. The button then shows how many people are adjusted.

### Ventilation heat loss

The table compares **air-change heat loss only** across three scenarios. The W/K values and watts at the current or design ΔT exclude fabric heat loss.

| Scenario | Air change rate |
| --- | --- |
| **Decay** | The rate from the Decay view. |
| **Average** | The rate from the Average view. |
| **Windy storm** | The rate from your windiest days, or twice the average without wind data. |

Edit **Volume**, **Indoor**, **Outdoor**, **Design ΔT** or **Storm rate** to test other conditions. The indoor and outdoor fields appear only when both temperature sensors have readings.

**These edits never change your settings or sensors.** They last until you reload the page.

If you have MVHR, the watts shown are too high. See [Heat-recovery ventilation](understanding-results.md#heat-recovery-ventilation-mvhr).

## Dashboard card

<picture><source media="(prefers-color-scheme: dark)" srcset="screenshots/cards-desktop-dark.png"><img alt="Compact card, expanded card in Decay mode and expanded card in Average mode" src="screenshots/cards-desktop-light.png"></picture>

Edit a dashboard, choose **Add card** and search for **CO2 ACH Monitor**. The card is registered automatically, so you do not need to add a resource.

| Layout | Shows |
| --- | --- |
| **Compact** | Decay and Average ACH, ventilation heat loss, fit quality, a small decay curve with its baseline, and the last 7 days. |
| **Expanded, with chart** | The same figures with a larger chart and a switch between Decay and Average. |

**The line under the title** says how old the latest decay is:

| Age | Appearance |
| --- | --- |
| Up to 2 days | Normal text |
| 3 to 6 days | Amber text |
| 7 days or more, or none | Amber text, with the reason for the latest day without one |

**The row of marks** shows the last 7 days with the [same marks as the panel](#what-the-marks-mean), or fewer days if your **Averaging period** is shorter. Select it to open the 7d view. **Baseline … uncertain** means that at least half of the rooms have an [uncertain baseline](#uncertain-baseline).

**Vent. heat loss** shows ventilation heat loss in W/K and watts at the design ΔT. In the [worked example](understanding-results.md#a-worked-example), **830 W at 23 K** covers only the heat needed to warm incoming air. It excludes fabric heat loss.

The card uses the ACH from the selected mode. If there is no decay window, it uses the Average rate and says **from average**. The card covers your **Averaging period** and reloads every 15 minutes. **Open full analysis** opens the panel.

### Card options

The visual editor covers every option. The YAML form is:

```yaml
type: custom:co2-ach-card
layout: expanded
mode: average
title: Ventilation
design_delta_t: 20
```

| Editor field | YAML key | Values |
| --- | --- | --- |
| **Layout** | `layout` | `compact` (default) or `expanded` |
| **Mode shown first** | `mode` | `decay` (default) or `average`. Expanded layout only |
| **Building** | `entry_id` | The first available building by default. The editor fills in the ID for you |
| **Title** | `title` | Any text. The default is `CO2 ACH Monitor`, or the building name if you have several |
| **Design ΔT (K)** | `design_delta_t` | A positive number. The default is the building's own setting |

## Entities

The names below assume a building called **Home** and a room called **Living room**. Entities update every 15 minutes and cover the **Averaging period**.

| Entity | Unit | Meaning |
| --- | --- | --- |
| `sensor.home_decay_ach` | 1/h | Median of all detected whole-building decay windows |
| `sensor.home_average_ach` | 1/h | Average ACH, with its ranges as attributes |
| `sensor.home_weighted_mean_co2` | ppm | Mean CO₂ weighted by room volume |
| `sensor.home_ventilation_heat_loss_coefficient` | W/K | Ventilation (air-change) heat loss per degree: 0.336 × ACH × volume (excludes fabric loss) |
| `sensor.home_ventilation_heat_loss` | W | Ventilation heat loss at the measured mean ΔT, or at the design ΔT if either temperature is missing |
| `number.home_daily_co2_production` | L/day | Editable daily production, from 100 to 5000 |
| `sensor.home_living_room_decay_ach` | 1/h | Median of the detected decay windows in this room |
| `sensor.home_living_room_mean_co2` | ppm | Mean CO₂ in this room |
| `sensor.home_outdoor_co2` | ppm | The latest modelled outdoor CO₂, not an average. Created only while **Outdoor CO₂ source** is Open-Meteo Air Quality, and removed when you switch away |

Air quality data by [Open-Meteo.com](https://open-meteo.com/en/docs/air-quality-api) (Copernicus CAMS).

Both ventilation heat loss sensors (W/K and W) cover **air changes only**. They exclude fabric heat loss and use Average ACH unless only Decay ACH is available.

Useful attributes. Analysis sensors are all sensors above except `sensor.home_outdoor_co2`:

| Attribute | Found on | Meaning |
| --- | --- | --- |
| `baseline_ppm`, `baseline_source`, `outdoor_coverage_pct` | All analysis sensors | The outdoor level, whether it came from `outdoor_sensor`, `open_meteo` or `fallback`, and the source's coverage |
| `outdoor_co2_mode` | Building Average ACH | The selected source: `fallback`, `sensor` or `open_meteo` |
| `indoor_floor_ppm`, `baseline_offset_warning` | Building Average ACH | Your lowest indoor readings, and `true` when the outdoor level is more than 15 ppm above them |
| `effective_volume_m3`, `building_volume_m3`, `room_volume_total_m3` | All analysis sensors | The volume used, your whole-home setting and the sum of the rooms |
| `partial_coverage_warning` | All analysis sensors | `true` when one small room may be standing in for a whole home |
| `window_count`, `latest_window` | Decay sensors | The number of detected windows and details of the latest one |
| `last_decay_end` | Decay sensors | When the latest decay ended, as a UTC time |
| `last_skip_reason` | Decay sensors | Why the latest UTC day has no decay, or empty if it has one. Possible codes are `small_drop`, `too_short`, `poor_fit`, `rate_out_of_range`, `occupied`, `window_open`, `sensor_missing`, `gap` or `no_data` |
| `production_ach_low`, `production_ach_high` | Average sensors | The range from your production estimates |
| `sensor_ach_low`, `sensor_ach_high` | Average sensors | The range from sensor uncertainty |
| `ach_low`, `ach_high` | Average sensors | Both uncertainties combined |
| `design_watts` | Ventilation heat loss sensors | Ventilation heat loss at the design ΔT |

The numbers average several days, so they change slowly. Use them for trends and seasonal comparisons. To switch a fan on, use the live reading from your CO₂ sensor instead.

## Actions

Run these from **Developer tools → Actions**, or in scripts and automations. They require administrator access. `entry_id` is optional and defaults to the first building.

### `co2_ach_monitor.refresh_analysis`

Recalculates all sensors now instead of waiting up to 15 minutes.

```yaml
action: co2_ach_monitor.refresh_analysis
```

### `co2_ach_monitor.analyze_decay`

Fits a decay curve to a period you choose and returns the result. It saves nothing.

```yaml
action: co2_ach_monitor.analyze_decay
data:
  start_iso: "2026-01-31T08:00:00+00:00"
  end_iso: "2026-01-31T16:00:00+00:00"
  refine: true
response_variable: decay
```

| Field | Required | Meaning |
| --- | --- | --- |
| `start_iso`, `end_iso` | Yes | Date and time with a UTC offset |
| `room_id` | No | A room's ID, found in the `room_id` attribute of its sensors. The whole building is used by default |
| `baseline_ppm` | No | An outdoor level for this fit only |
| `refine` | No | Also fit the baseline. The default is `false` |

The response includes `ach`, `fitted_baseline_ppm`, `r_squared` and the fitted curve. All fields are described in the [API contract](api-contract.md).
