<img src="assets/icon.svg" width="64" height="64" alt="CO2 ACH Monitor icon">

# CO2 ACH Monitor for Home Assistant

A native Home Assistant custom integration that measures **Air Changes per Hour (ACH)** and **ventilation heat loss** from your existing CO₂ sensors — implementing 100% of the [OpenEnergyMonitor CO₂ air-change-rate methodology](https://docs.openenergymonitor.org/heatpumps/measuring_ach_with_co2.html) directly on top of Home Assistant Recorder with no external services required.

## Screenshots

All views adapt automatically to Home Assistant's default light and dark themes (and custom HA themes via standard CSS custom properties).

### Decay Analysis (Sidebar Panel)
Interactive multi-sensor CO₂ decay chart with drag-selectable windows, detected decay chips, wind speed lane, and one-click joint `(ACH, C_base)` curve refinement:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/mockups/screenshots/1-decay-desktop-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/mockups/screenshots/1-decay-desktop-light.png">
  <img alt="CO2 ACH Monitor — Decay Analysis sidebar panel" src="docs/mockups/screenshots/1-decay-desktop-light.png">
</picture>

### Average Method & Wind Correlation (Michael de Podesta)
Volume-weighted building CO₂ average with daily-production and sensor-offset sensitivity bars, plus calm-vs-windy ACH correlation:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/mockups/screenshots/2-average-desktop-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/mockups/screenshots/2-average-desktop-light.png">
  <img alt="CO2 ACH Monitor — Average Mode and Wind Correlation" src="docs/mockups/screenshots/2-average-desktop-light.png">
</picture>

### Occupants Schedule & Ventilation Heat Loss
Built-in Persily & de Jonge (2017) occupant activity schedule calculator with live `L/day` profile and ventilation heat-loss comparison (`0.336 × ACH × V × ΔT`):

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/mockups/screenshots/3-occupants-desktop-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/mockups/screenshots/3-occupants-desktop-light.png">
  <img alt="CO2 ACH Monitor — Occupant Schedule and Ventilation Heat Loss" src="docs/mockups/screenshots/3-occupants-desktop-light.png">
</picture>

### Lovelace Dashboard Cards (`custom:co2-ach-card`)
Compact and expanded dashboard cards sitting natively alongside standard Home Assistant tile cards:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/mockups/screenshots/4-card-desktop-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/mockups/screenshots/4-card-desktop-light.png">
  <img alt="CO2 ACH Monitor — Compact and Expanded Lovelace Dashboard Cards" src="docs/mockups/screenshots/4-card-desktop-light.png">
</picture>

<details>
<summary>Mobile layout previews</summary>

| Decay | Average | Occupants & Heat Loss | Dashboard Card |
| :---: | :---: | :---: | :---: |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/mockups/screenshots/1-decay-mobile-dark.png"><img alt="Decay mobile view" src="docs/mockups/screenshots/1-decay-mobile-light.png" width="220"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/mockups/screenshots/2-average-mobile-dark.png"><img alt="Average mobile view" src="docs/mockups/screenshots/2-average-mobile-light.png" width="220"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/mockups/screenshots/3-occupants-mobile-dark.png"><img alt="Occupants mobile view" src="docs/mockups/screenshots/3-occupants-mobile-light.png" width="220"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/mockups/screenshots/4-card-mobile-dark.png"><img alt="Card mobile view" src="docs/mockups/screenshots/4-card-mobile-light.png" width="220"></picture> |

</details>

## Features

- **Exponential CO₂ Decay Method (Automatic + Interactive):**
  - Automatically scans Home Assistant Recorder history/statistics for clean unoccupied CO₂ decay windows (respecting optional occupancy and window/door sensors).
  - Supports **joint iterative curve refinement** of both `ACH` and the true outdoor/equilibrium baseline `C_base` ($C(t) = (C_{\text{start}} - C_{\text{base}}) \cdot e^{-\text{ACH} \cdot t} + C_{\text{base}}$), just like the Emoncms CO₂ Monitor app's **Refine** workflow.
  - Interactive chart drag-selection with live `R²` quality indicator and fitted curve overlay.
- **Michael de Podesta Averaging Method:**
  - Volume-weighted mean CO₂ across multiple room sensors over a configurable rolling window (24h, 7d, 30d, or custom).
  - Built-in **sensitivity range** for daily CO₂ production uncertainty (e.g. Low / Central / High `L/day`) and sensor offset uncertainty (`±ppm`).
- **Persily & de Jonge (2017) Occupant CO₂ Schedule Calculator:**
  - Built-in activity schedule builder (sex, age, hourly activities) matching OpenEnergyMonitor's CO₂ simulator to estimate household `L/day` production and apply it directly to the integration.
- **Wind Speed & Ventilation Heat Loss Analysis:**
  - Optional wind speed lane and calm-vs-windy ACH correlation.
  - Ventilation heat loss coefficient (`0.336 × ACH × V`, `W/K`) and live / design-ΔT ventilation heat loss (`W`).
- **Native Home Assistant UI (Default Theme):**
  - Auto-registered **CO2 ACH Monitor** sidebar panel (Light & Dark mode via native HA CSS custom properties, responsive desktop & mobile layouts).
  - Auto-registered **`custom:co2-ach-card`** Lovelace dashboard card (compact & expanded layouts) with a visual card editor.

## Installation

### HACS (Custom Repository)

1. Open **HACS** in Home Assistant.
2. Open the overflow menu (⋮) → **Custom repositories**.
3. Add `https://github.com/critictidier/co2-ach-monitor` with category **Integration**.
4. Install **CO2 ACH Monitor** and restart Home Assistant.
5. Go to **Settings → Devices & services → Add integration** and search for **CO2 ACH Monitor**.

### Manual

Copy `custom_components/co2_ach_monitor` into your Home Assistant `config/custom_components/` directory and restart Home Assistant.

## Configuration

The UI config flow guides you through:

1. **Building settings:** name, outdoor CO₂ sensor (or default baseline in `ppm`, default `420`), daily CO₂ production (`L/day`) plus Low/High sensitivity bounds, averaging window (`days`), and optional wind speed, indoor temperature, outdoor temperature, and design `ΔT` (`K`).
2. **Rooms / Zones:** add one or more CO₂ sensors (`device_class: carbon_dioxide`), each with its room volume (`m³`) and optional occupancy and window/door binary sensors to filter out occupied or open-window periods.

All building settings and rooms can be edited at any time via **Configure** (Options Flow).

## Entities & Services

### Building entities
- `sensor.<building>_decay_ach` (`1/h`) — median clean decay ACH across qualifying windows
- `sensor.<building>_average_ach` (`1/h`) — Michael de Podesta volume-weighted average ACH (with sensitivity bounds in attributes)
- `sensor.<building>_weighted_mean_co2` (`ppm`) — volume-weighted building mean CO₂
- `sensor.<building>_ventilation_heat_loss_coefficient` (`W/K`) — `0.336 × ACH × V`
- `sensor.<building>_ventilation_heat_loss` (`W`) — ventilation heat loss at measured or design `ΔT`
- `number.<building>_daily_co2_production` (`L/day`) — adjustable household CO₂ generation rate

### Per-room entities
- `sensor.<room>_decay_ach` (`1/h`) — room decay ACH with fitted baseline, `R²`, and window details
- `sensor.<room>_mean_co2` (`ppm`) — room mean CO₂ over the averaging window

### Services
- `co2_ach_monitor.refresh_analysis` — trigger an immediate Recorder refresh
- `co2_ach_monitor.analyze_decay` — run an on-demand exponential decay fit (optionally with `refine: true`) over a specified time range and return structured results

## Dashboard Card

Add via the visual card picker (**CO2 ACH Monitor**) or YAML:

```yaml
type: custom:co2-ach-card
layout: compact # compact | expanded
mode: decay     # decay | average (expanded layout)
design_delta_t: 23
```

## Documentation

- [Design specification](docs/design-spec.md) (with interactive HTML mockups under `docs/mockups/`)
- [WebSocket API contract](docs/api-contract.md)

## Development

```bash
pytest
ruff check .
```

## References

- [OpenEnergyMonitor — Measuring air change rates with CO₂ sensors](https://docs.openenergymonitor.org/heatpumps/measuring_ach_with_co2.html)
- Michael de Podesta — *Estimating rates of air change in homes*
- Persily A., de Jonge L. (2017), *Carbon dioxide generation rates for building occupants*, Indoor Air 27:868–879
