# Setup guide

[README](../README.md) · [Understanding your results](understanding-results.md) · [User guide](user-guide.md)

- [Before you start](#before-you-start)
- [Building form](#building-form)
- [Room form](#room-form)
- [Changing settings later](#changing-settings-later)
- [Recipes](#recipes)
- [Troubleshooting](#troubleshooting)

## Before you start

| You need | Details |
| --- | --- |
| Home Assistant 2025.12 or newer | Installation steps are in the [README](../README.md). |
| One or more indoor CO₂ sensors | They must report in **ppm**. A sensor in each main living space and bedroom works best. |
| Recorder history | Recorder is on by default. Do not exclude the sensors you select here. |
| Air volumes | Measured as described below. |

**Optional but useful:** an outdoor CO₂ sensor, a wind speed sensor, indoor and outdoor temperature sensors, and occupancy and window sensors.

**History.** Recorder keeps detailed readings for 10 days by default. For older periods the integration uses Home Assistant's hourly long-term statistics, which exist only for sensors with a `state_class`. Occupancy and window sensors have no long-term statistics.

### Measure air volume

```text
Volume (m³) = floor area (m²) × ceiling height (m)
```

- **Room:** 15 m² × 2.4 m = 36 m³.
- **Whole home:** 100 m² × 2.4 m = 240 m³. Add up all heated floors, including halls and rooms without a sensor.
- **Sloped ceiling:** use the average height.
- **Units:** 1 m² is 10.76 ft², and 1 m³ is 35.3 ft³.

Do not subtract furniture. An error of a few percent is small next to the other uncertainties.

## Building form

Go to **Settings → Devices & services → Add integration** and choose **CO2 ACH Monitor**.

<img src="screenshots/setup-building.png" width="460" alt="Building form with name, daily CO₂ production, whole-home air volume and the Outdoor CO₂ source list showing its three options">

### Main settings

| Field | Default | What to enter |
| --- | --- | --- |
| **Building name** | Home | A name for this building. It becomes the device name and the start of each entity ID. |
| **Daily CO₂ production (L/day)** | 1000 | How much CO₂ everyone exhales at home in a day, from 100 to 5000. Keep 1000 for now and calculate it later in **Occupants & Heat Loss**. As a rough guide for a family, use 700 if everyone is out all day and 1300 if everyone stays home. |
| **Whole-home air volume (m³)** | Blank | The full heated volume, including rooms without a sensor. Leave it blank only if your rooms together make up the whole home. It cannot be less than the sum of the room volumes. |

Whole-home air volume is used for Average ACH and all building heat-loss figures. Room volumes only decide how much weight each sensor has in the mean CO₂.

### Outdoor CO₂

| Field | Default | What to enter |
| --- | --- | --- |
| **Outdoor CO₂ source** | Fixed fallback (local only) | Where the outdoor level comes from. See the options below. |
| **Outdoor CO₂ sensor** | None | Needed only for the sensor option. Select a sensor that measures outdoor air in ppm. It cannot also be used for a room. |
| **Fallback outdoor CO₂ (ppm)** | 420 | Used by the fixed option, and whenever the selected source covers less than 25% of a period. Keep 420 unless you have a reliable local value. |

| Outdoor CO₂ source | Choose it when |
| --- | --- |
| **Fixed fallback (local only)** | You have no trusted outdoor sensor. This suits most homes. |
| **Home Assistant CO₂ sensor (local)** | You have a well-placed, calibrated outdoor sensor. |
| **Open-Meteo Air Quality (cloud model, uses HA location)** | You want the outdoor level to follow regional changes and accept an online service. |

#### Open-Meteo Air Quality

This option is off unless you select it. It is the only one that sends data outside Home Assistant.

- **What is sent:** your Home Assistant latitude and longitude, rounded to 2 decimal places (about 1.1 km), and the dates needed. No sensor readings are sent. As with any web request, the service also sees your IP address.
- **Account:** none, and no API key. The free service is for [non-commercial use](https://open-meteo.com/en/terms), which includes home automation at home.
- **Refresh:** results are kept in memory for 1 hour.
- **History:** the last 90 days are available straight away. Earlier dates use the fallback.
- **Offline:** the integration uses your fallback value and tries again later. The panel then shows `Open-Meteo unavailable`.
- **Extra entity:** `sensor.<building>_outdoor_co2` shows the latest modelled value. It exists only while this option is selected.

If the form asks for a location, set it under **Settings → System → General**.

Air quality data by [Open-Meteo.com](https://open-meteo.com/en/docs/air-quality-api) (Copernicus CAMS). See [what the model can and cannot tell you](understanding-results.md#the-open-meteo-model).

### Weather and temperature

This section is closed at first. Select its heading to open it.

<img src="screenshots/setup-weather.png" width="460" alt="Weather and temperature section with wind, indoor and outdoor sensors and the design temperature difference">

| Field | Default | What to enter |
| --- | --- | --- |
| **Wind speed sensor** | None | A local wind sensor. It adds the wind lane, calm and windy comparison and wind speed for each decay. Any Home Assistant speed unit works. |
| **Indoor temperature sensor** | None | A sensor typical of the heated space. |
| **Outdoor temperature sensor** | None | A shaded outdoor sensor. The measured temperature difference is used only when both temperature sensors have readings. |
| **Design temperature difference (K)** | 23 | Indoor minus outdoor temperature on the coldest day you plan for. 20 °C indoors and −3 °C outdoors give 23 K. Your heat-loss survey states the outdoor design temperature for your area. |

### Advanced

The defaults suit most homes.

<img src="screenshots/setup-advanced.png" width="460" alt="Advanced section with averaging, uncertainty and decay detection settings">

| Field | Default | What it does |
| --- | --- | --- |
| **Averaging period (days)** | 7 | How much history the sensors and dashboard card use, from 1 to 365 days. The panel has its own date range. |
| **Low production estimate (L/day)** | 700 | The lowest plausible daily production. It sets the lower end of the Average range. |
| **High production estimate (L/day)** | 1300 | The highest plausible daily production. It must be at least as large as the low estimate. |
| **CO₂ sensor uncertainty (±ppm)** | 100 | The possible error of your indoor sensors. Check the sensor's data sheet. |
| **Minimum decay duration (hours)** | 2 | Shorter falls in CO₂ are ignored. |
| **Minimum CO₂ drop (ppm)** | 120 | Smaller falls are ignored, because sensor noise could explain them. |
| **Minimum fit quality (R²)** | 0.90 | Automatically detected falls must match an ideal curve at least this well. |

**Apply to integration** and the **Daily CO₂ production** number both rescale the low and high estimates in proportion. If 700, 1000 and 1300 is saved as a new total of 500, the limits become 350 and 650.

Choose **Submit** to continue to the first room.

## Room form

<img src="screenshots/setup-room.png" width="460" alt="Room form for a 45 m³ living room with Add another room selected">

| Field | Required | What to enter |
| --- | --- | --- |
| **Room name** | Yes | A different name for each room. |
| **Indoor CO₂ sensor** | Yes | The sensor in this room. Each sensor can be used once. |
| **Room air volume (m³)** | Yes | The volume that this sensor represents. Home Assistant may show 0.01 at first. Replace it. |
| **Occupancy sensor** | No | A binary sensor that is on when someone is present. Those periods are left out of automatic decay detection. |
| **Window or door sensor** | No | A binary sensor that is on when a window or door is open. Those periods are left out too. |
| **Add another room** | No | Select it to open a new Room form after you submit. |

Use an occupancy sensor that detects people who sit still or sleep. A motion sensor that turns off after a few minutes marks an occupied bedroom as empty.

With several rooms, a whole-building decay counts only while **every** configured occupancy and window sensor is clear.

Choose **Submit** without **Add another room** to finish. The sidebar entry appears immediately.

## Changing settings later

Go to **Settings → Devices & services → CO2 ACH Monitor** and select the cogwheel next to your building. The cogwheel in the panel's top bar opens the same page.

<img src="screenshots/setup-options-menu.png" width="460" alt="Building and rooms menu with Edit building settings, Add a room, Edit a room, Remove a room and Save changes">

| Menu item | What it does |
| --- | --- |
| **Edit building settings** | Opens the Building form. Clear an optional field to stop using it. |
| **Add a room** | Opens an empty Room form. |
| **Edit a room** | Asks for a room, then opens its form. |
| **Remove a room** | Asks for a room and removes it. It appears only when you have at least two rooms. |
| **Save changes** | Stores all edits and reloads the integration. |

> [!IMPORTANT]
> After you submit a form you return to this menu. **Your edits are not stored until you choose Save changes.** Closing the window discards them.

To monitor a second building, add the integration again.

## Recipes

### One CO₂ sensor for the whole home

1. Enter the full **Whole-home air volume**, for example 240 m³.
2. Add one room with the sensor and that room's own volume, for example 45 m³.
3. Place the sensor in a central, regularly used space and keep internal doors open when possible.

Without step 1, the integration assumes that everybody's CO₂ stays in 45 m³. With 1000 L/day and a mean of 800 ppm, Average ACH would read 2.4 instead of 0.46. The panel warns you when there is one room under 50 m³ and no whole-home volume.

If your home really is one small space, enter its volume in both fields. The notice then disappears.

### Several rooms

1. Add each room with its own volume.
2. Enter the **Whole-home air volume** if halls, bathrooms or other rooms have no sensor.
3. Include bedrooms. CO₂ is highest there at night, and leaving them out lowers the mean and raises Average ACH.

Two sensors in one open-plan space can share it. Give each one half of the volume.

### Without an outdoor CO₂ sensor

Keep **Fixed fallback (local only)** and 420 ppm. This is fine for most homes. [Open-Meteo Air Quality](#open-meteo-air-quality) is an optional alternative. To check the value, place an indoor sensor outdoors in a sheltered spot for an hour, if its specifications allow that.

### With an outdoor CO₂ sensor

Under **Outdoor CO₂**, set the source to **Home Assistant CO₂ sensor (local)**, select your sensor and keep a sensible fallback for outages. Read the [placement and calibration advice](understanding-results.md#outdoor-sensors) first. A badly placed or drifting sensor gives worse results than the fallback.

### Homes with MVHR

1. Set up the home normally. ACH then shows all fresh air, both mechanical and leakage.
2. Do not use the displayed watts as your heat loss. Apply the [MVHR calculation](understanding-results.md#heat-recovery-ventilation-mvhr).
3. Use the commissioned air flow from your installer's report, and compare periods with the same fan speed.

### Wind speed from a weather integration

The wind field accepts sensors, not weather entities. Create a template sensor in `configuration.yaml`, adjusting the entity ID and the unit to match your weather entity:

```yaml
template:
  - sensor:
      - name: Wind speed
        unique_id: local_wind_speed
        device_class: wind_speed
        state_class: measurement
        unit_of_measurement: km/h
        state: "{{ state_attr('weather.home', 'wind_speed') }}"
        availability: "{{ state_attr('weather.home', 'wind_speed') is not none }}"
```

Restart Home Assistant, or reload template entities, before you select it.

## Troubleshooting

### My sensor is missing from the list

- **CO₂:** the list shows sensors with the device class `carbon_dioxide` or the unit `ppm`. Check both under **Developer tools → States**. An unavailable sensor may have lost its unit, so bring it back online and reopen the form.
- **Wind and temperature:** these need the device class `wind_speed` or `temperature`.
- **Occupancy and windows:** only `binary_sensor` entities are listed.

A template sensor with the correct unit and device class solves most cases.

### No decay windows found

Detection needs CO₂ to fall by at least 120 ppm over at least 2 hours, on a smooth curve, with every configured occupancy and window sensor clear.

1. **Try a longer range.** Choose **30d** in the Decay view.
2. **Look at the chart.** If CO₂ falls but nothing is detected, drag across the fall. The room table then states the reason, such as `Drop under 120 ppm` or `Rising, room occupied`.
3. **Check occupancy and window sensors.** A sensor that is always on, unavailable or excluded from Recorder blocks detection. These sensors also have no history beyond Recorder's retention, which is 10 days by default.
4. **Check for different patterns.** With several rooms, the building trace may stay flat while people move from one room to another. A single room can still be fitted by hand.
5. **Relax the limits last.** Lower **Minimum CO₂ drop** to about 80 ppm for a well-ventilated home. Results from small drops are less certain.

`Decay ACH` shows **Unknown** until its averaging period contains at least one detected window.

### Average ACH is unexpectedly high

Check these in order:

1. **Air volume.** This is the most common cause. Enter the whole-home volume if you have only one or two sensors.
2. **Daily CO₂ production.** 1000 L/day suits a family of four. Two adults who go out to work exhale roughly 500 L/day at home. Enter your own schedule and choose **Apply to integration**.
3. **Outdoor level.** An outdoor sensor or model that reads too high makes the rate too high. Compare it with the 420 ppm fallback, and see [the outdoor level notice](#the-panel-says-the-outdoor-level-reads-higher-than-indoors) below.
4. **Indoor sensors.** A sensor that has drifted low has the same effect. See [Sensors](understanding-results.md#sensors).
5. **Missing bedrooms.** Without them, the mean misses the highest CO₂ of the day.
6. **It may be right.** Open windows, extractor fans and windy weather all count.

### The panel says the outdoor level reads higher than indoors

The notice appears when your outdoor sensor or the Open-Meteo model reads more than 15 ppm above your lowest indoor readings. Indoor air should not stay below outdoor air, so one of the two is probably off. Average ACH may then be too high.

1. **Check your indoor sensors.** Place them outdoors in a sheltered spot for an hour, if their specifications allow that. They should read about 420 to 450 ppm. Recalibrate any that read low.
2. **Check your outdoor sensor,** if you use one. See [Outdoor sensors](understanding-results.md#outdoor-sensors).
3. **Otherwise, use the fixed value.** Set **Outdoor CO₂ source** to **Fixed fallback (local only)**, then choose **Save changes**.

A refined Decay fit finds its own baseline, so it is much less affected. [Why this happens](understanding-results.md#when-the-outdoor-level-reads-higher-than-indoors).

### Average ACH shows no value

Mean CO₂ must be above the outdoor level, and every room needs at least some readings in the period. A room whose sensor is dead or newly added leaves the whole average empty. A sensitivity bar that ends in **no limit** means that the sensor uncertainty could cancel the whole difference between indoors and outdoors.

### The panel and the entities show different numbers

They use different periods. Entities use the **Averaging period**, 7 days by default. The Average view opens at 30 days. Entities update every 15 minutes, or when you run `co2_ach_monitor.refresh_analysis`.

### The panel looks old after an update

Restart Home Assistant, then reload the browser page. In the companion app, close and reopen it.
