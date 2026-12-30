<img src="https://github.com/critictidier/co2-ach-monitor/blob/main/assets/icon.svg?raw=true&v=0.4.0" width="64" height="64" alt="CO2 ACH Monitor icon">

# CO2 ACH Monitor for Home Assistant

[![HACS Default](https://img.shields.io/badge/HACS-Default-41BDF5.svg)](https://github.com/hacs/default) [![GitHub Release](https://img.shields.io/github/v/release/critictidier/co2-ach-monitor)](https://github.com/critictidier/co2-ach-monitor/releases) [![License: GPL-3.0](https://img.shields.io/badge/License-GPL--3.0-blue.svg)](LICENSE)

Find out how fast air leaks through your home, and what heating that incoming air costs, using the CO₂ sensors you already have.

The integration reads your sensor history, measures **air changes per hour (ACH)** and converts them to **ventilation heat loss in watts**. It is based on the [OpenEnergyMonitor CO₂ air-change-rate methodology](https://docs.openenergymonitor.org/heatpumps/measuring_ach_with_co2.html). Runs locally by default in Home Assistant (with optional opt-in [Open-Meteo outdoor CO₂](docs/setup.md#open-meteo-air-quality)).

<picture><source media="(prefers-color-scheme: dark)" srcset="https://github.com/critictidier/co2-ach-monitor/blob/main/docs/screenshots/panel-decay-desktop-dark.png?raw=true"><img alt="CO2 ACH Monitor showing a week of CO₂ readings in six rooms, a mark for each day with or without a decay, an air change rate of 0.48 ACH and ventilation heat loss of 29.6 W/K" src="https://github.com/critictidier/co2-ach-monitor/blob/main/docs/screenshots/panel-decay-desktop-light.png?raw=true"></picture>

*Screenshots show the shipped interface with simulated readings.*

**New in v0.4.0:** every day shows whether a clean decay was found, and if not, [why](docs/user-guide.md#days-without-a-decay). The dashboard card shows how old the latest decay is.

## Why measure ACH and ventilation heat loss?

One air change per hour means that a volume of outdoor air equal to your home's volume enters every hour and has to be heated. Most heat-loss calculations assume this number. You can measure it.

```text
Ventilation heat loss (W) = 0.336 × ACH × volume (m³) × temperature difference (K)
```

**Total house heat loss = Fabric heat loss (walls, roof, windows, floor) + Ventilation heat loss (measured here).**

The watts shown cover **air changes only**, typically around 15–35% of the total. Add them to the fabric loss at the same temperature difference in your heat-loss survey or calculator (Heatpunk, HeatLoss.js or MCS / EN 12831).

### Size a heat pump with a measured number

For a 185 m³ house at a 23 K temperature difference:

| Air change rate | Ventilation heat loss |
| --- | --- |
| 1.7 ACH, from pre-2000 rule-of-thumb room rates | about 2.4 kW |
| 0.6 ACH, measured | about 0.86 kW |

That gap of about 1.6 kW is worth raising in your heat-loss survey, because an oversized heat pump costs more and can run less efficiently. Treat the measurement as evidence for your designer, not as a replacement for the survey. Newer methods already assume less: the MCS calculator moved to the EN 12831 ventilation method in December 2024, and the [2026 CIBSE Domestic Heating Design Guide](https://www.cibse.org/policy-advocacy/news/cibse-launches-new-domestic-heating-design-guide/) updates the older guidance.

### Check that draught-proofing worked

Going from 0.8 to 0.6 ACH in a 200 m³ home saves about 13 W/K, or roughly 310 W on a day with a 23 K difference. Compare nights with similar wind before and after the work. Otherwise the weather can hide or exaggerate the change.

### See what wind costs

A mild storm can cost as much ventilation heat as a hard frost. In [OpenEnergyMonitor's 185 m³ example](https://docs.openenergymonitor.org/heatpumps/measuring_ach_with_co2.html):

| Weather | Air change rate | Ventilation heat loss |
| --- | --- | --- |
| Storm at 9 °C outdoors, 11 K difference | 1.24 ACH | about 848 W |
| Calm frost at −1 °C outdoors, 23 K difference | 0.6 ACH | about 858 W |

Add a wind sensor and the monitor compares your own calm and windy days.

### Balance fresh air and heat

Lower is not always better. For two adults sleeping in a closed 30 m³ bedroom, after eight hours:

| Air change rate | CO₂ by morning |
| --- | --- |
| 0.7 ACH | about 1,500 ppm |
| 0.2 ACH | more than 3,000 ppm |

Researchers at the [Technical University of Denmark (DTU)](https://www.dtu.dk/english/NewsArchive/2023/05/Ventilate-your-bedroom-at-night-You-perform-better-the-next-day) describe under 750 ppm as adequate for sleep, 750 to 1,150 ppm as possibly insufficient, and above 1,150 ppm as insufficient. Above 2,600 ppm, next-day performance suffers too. Raising this bedroom from 0.3 to 0.7 ACH costs only about 60 W at a 15 K difference.

## Installation

You need Home Assistant 2025.12 or newer and at least one indoor CO₂ sensor that reports in ppm.

### Home Assistant Marketplace / HACS

**CO2 ACH Monitor** is listed in the default catalog (Home Assistant Marketplace and HACS):

[![Open your Home Assistant instance and open a repository inside the Home Assistant Community Store.](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=critictidier&repository=co2-ach-monitor&category=integration)

1. Open **Settings → Marketplace** (or **HACS → Integrations** on older Home Assistant versions).
2. Search for **CO2 ACH Monitor**.
3. Click **Download**, then restart Home Assistant.

New releases appear automatically under **Settings → System → Updates**.

<details>
<summary>Manual installation</summary>

Copy `custom_components/co2_ach_monitor` into the `custom_components` folder of your Home Assistant configuration, then restart Home Assistant. Repeat this for each new version.

</details>

## 5-minute quick start

1. Go to **Settings → Devices & services → Add integration** and search for **CO2 ACH Monitor**.
2. On the **Building** form, enter your **Whole-home air volume**: total floor area × ceiling height. For example, 100 m² × 2.4 m = 240 m³. Keep the other defaults for now.
3. On the **Room** form, choose a CO₂ sensor and enter that room's volume. Select **Add another room** if you have more sensors.
4. Open **CO2 ACH Monitor** in the sidebar. Existing history is analysed straight away.
5. Open **Occupants & Heat Loss**, enter who lives in the home and choose **Apply to integration**. This replaces the default 1000 L/day of exhaled CO₂.

The first decay result needs a period when CO₂ falls for at least two hours, such as after everyone leaves. See the [setup guide](docs/setup.md) for every field and for ready-made recipes.

## Screenshots

<details>
<summary>More screenshots (Average & Wind, Occupants & Heat Loss, Dashboard Cards)</summary>

**Average & Wind:** long-term rate with its uncertainty, and calm days against windy days.

<picture><source media="(prefers-color-scheme: dark)" srcset="https://github.com/critictidier/co2-ach-monitor/blob/main/docs/screenshots/panel-average-desktop-dark.png?raw=true"><img alt="Average view with volume, mean CO₂, sensitivity ranges, readings per day and the calm and windy comparison" src="https://github.com/critictidier/co2-ach-monitor/blob/main/docs/screenshots/panel-average-desktop-light.png?raw=true"></picture>

**Occupants & Heat Loss:** estimate exhaled CO₂ from a daily schedule and compare ventilation heat loss across scenarios.

<picture><source media="(prefers-color-scheme: dark)" srcset="https://github.com/critictidier/co2-ach-monitor/blob/main/docs/screenshots/panel-occupants-desktop-dark.png?raw=true"><img alt="Occupant schedule for two people and the ventilation heat loss table" src="https://github.com/critictidier/co2-ach-monitor/blob/main/docs/screenshots/panel-occupants-desktop-light.png?raw=true"></picture>

**Dashboard Cards:** compact, expanded decay and expanded average layouts, with the last 7 days at a glance.

<picture><source media="(prefers-color-scheme: dark)" srcset="https://github.com/critictidier/co2-ach-monitor/blob/main/docs/screenshots/cards-desktop-dark.png?raw=true"><img alt="Three dashboard card layouts side by side" src="https://github.com/critictidier/co2-ach-monitor/blob/main/docs/screenshots/cards-desktop-light.png?raw=true"></picture>

</details>

<details>
<summary>Setup & Configuration flow screenshots</summary>

**Building**

<img alt="Building form with Outdoor CO₂ open, showing the source and 420 ppm fallback" src="https://github.com/critictidier/co2-ach-monitor/blob/main/docs/screenshots/setup-building.png?raw=true" width="420">

Only **Home Assistant CO₂ sensor (local)** adds the [Outdoor CO₂ sensor step](docs/setup.md#choose-the-outdoor-sensor) before the first room.

**Room**

<img alt="Room form with a name, indoor CO₂ sensor, 45 m³ volume and optional decay exclusion sensors collapsed" src="https://github.com/critictidier/co2-ach-monitor/blob/main/docs/screenshots/setup-room.png?raw=true" width="420">

**Building and rooms**

<img alt="Building and rooms menu with a live summary and Save changes reminder above the options" src="https://github.com/critictidier/co2-ach-monitor/blob/main/docs/screenshots/setup-options-menu.png?raw=true" width="420">

The [setup guide](docs/setup.md) also shows the Weather and Advanced sections.

</details>

<details>
<summary>Mobile layout previews</summary>

| Decay | Average | Occupants | Dashboard cards |
| :---: | :---: | :---: | :---: |
| <picture><source media="(prefers-color-scheme: dark)" srcset="https://github.com/critictidier/co2-ach-monitor/blob/main/docs/screenshots/panel-decay-mobile-dark.png?raw=true"><img alt="Decay on a phone" src="https://github.com/critictidier/co2-ach-monitor/blob/main/docs/screenshots/panel-decay-mobile-light.png?raw=true" width="200"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="https://github.com/critictidier/co2-ach-monitor/blob/main/docs/screenshots/panel-average-mobile-dark.png?raw=true"><img alt="Average on a phone" src="https://github.com/critictidier/co2-ach-monitor/blob/main/docs/screenshots/panel-average-mobile-light.png?raw=true" width="200"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="https://github.com/critictidier/co2-ach-monitor/blob/main/docs/screenshots/panel-occupants-mobile-dark.png?raw=true"><img alt="Occupants on a phone" src="https://github.com/critictidier/co2-ach-monitor/blob/main/docs/screenshots/panel-occupants-mobile-light.png?raw=true" width="200"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="https://github.com/critictidier/co2-ach-monitor/blob/main/docs/screenshots/cards-mobile-dark.png?raw=true"><img alt="Dashboard cards on a phone" src="https://github.com/critictidier/co2-ach-monitor/blob/main/docs/screenshots/cards-mobile-light.png?raw=true" width="200"></picture> |

</details>

## Important limits and safety notes

> [!WARNING]
> **Never block permanent vents, air bricks or flues that serve a boiler, fire or stove.** They supply combustion air and remove fumes. Blocking them can cause fatal carbon monoxide poisoning. Ask a qualified engineer before draught-proofing a home with combustion appliances, and fit a carbon monoxide alarm.

- **Ventilation heat loss is only part of total house heat loss.** It excludes heat conducted through walls, roof, windows and floor.
- **Heat-recovery ventilation (MVHR):** ACH counts all fresh air, including air that passed through the heat exchanger. The displayed ventilation heat loss ignores recovered heat, so it is too high for these homes.
- **One sensor is one location:** a single reading rarely represents a whole house. Open doors, closed bedrooms and sensor position all change the result.
- **The Average method is an estimate:** it depends on how much CO₂ you say people exhale. Check its ranges, not only the central number.
- **CO₂ is a guide to fresh air only.** It does not detect carbon monoxide, damp, radon or other pollutants.

## Documentation

- [Understanding your results](docs/understanding-results.md): what each number means and when to trust it
- [Setup guide](docs/setup.md): every field, recipes and troubleshooting
- [User guide](docs/user-guide.md): every screen, the dashboard card, entities and actions
- [WebSocket API contract](docs/api-contract.md): for developers

## Credits and license

The method comes from [OpenEnergyMonitor](https://docs.openenergymonitor.org/heatpumps/measuring_ach_with_co2.html) and [Michael de Podesta's averaging approach](https://protonsforbreakfast.wordpress.com/2021/06/06/estimating-rates-of-air-change-in-homes). CO₂ generation rates come from [Persily and de Jonge, 2017](https://doi.org/10.1111/ina.12383). This is an independent project.

Licensed under the [GNU General Public License v3.0](LICENSE). To run the checks, use `pytest` and `ruff check .`. The browser tests need Node 22 or newer and Chrome.
