# Setup guide

[README](../README.md) · [Understanding your results](understanding-results.md) · [User guide](user-guide.md)

- [Before you start](#before-you-start)
- [Building form](#building-form)
- [Outdoor CO₂ sensor](#choose-the-outdoor-sensor) (local sensor only)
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

Go to **Settings → Devices & services → Add integration** and choose **CO2 ACH Monitor**. Set up the building first, then add at least one room.

<img src="screenshots/setup-building.png" width="460" alt="Building form for a 185 m³ home with Outdoor CO₂ open, showing Fixed fallback (local only) and 420 ppm">

### Main settings

| Field | Default | What to enter |
| --- | --- | --- |
| **Building name** | Home | A name to identify this building in Home Assistant and the monitor. |
| **Daily CO₂ production (L/day)** | 1000 | How much CO₂ everyone exhales at home in a day, from 100 to 5000. Keep 1000 for now and calculate it later in **Occupants & Heat Loss**. As a rough guide for a family, use 700 if everyone is out all day and 1300 if everyone stays home. |
| **Whole-home air volume (m³)** | Blank | The full heated volume, including rooms without a sensor. Leave it blank only if your rooms together make up the whole home. It cannot be less than the sum of the room volumes. |

Whole-home air volume is used for Average ACH and ventilation heat loss. Each room's volume sets its sensor's weight in the mean CO₂.

### Outdoor CO₂

This section opens automatically. Choose a source and keep a fallback value for gaps in the data. If you choose a local sensor, Home Assistant asks for the sensor on the next screen.

| Field | Default | What to enter |
| --- | --- | --- |
| **Outdoor CO₂ source** | Fixed fallback (local only) | Where the outdoor level comes from. See the options below. |
| **Fallback outdoor CO₂ (ppm)** | 420 | Enter 1 to 5000 ppm. This value is used in fixed mode or when the selected source covers less than 25% of a period. Keep 420 unless you have a reliable local value. |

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
- **Offline** — If a request fails, the integration can reuse matching hours fetched in the last 24 hours. It uses the fallback if those hours cover less than 25% of the period.
- **Extra entity:** `sensor.<building>_outdoor_co2` shows the latest modelled value. It exists only while this option is selected.

If the form asks for a location, set it under **Settings → System → General**.

Air quality data by [Open-Meteo.com](https://open-meteo.com/en/docs/air-quality-api) (Copernicus CAMS). See [what the model can and cannot tell you](understanding-results.md#the-open-meteo-model).

### Weather and temperature

This section is closed at first. Select its heading to open it. The three sensors are optional.

<img src="screenshots/setup-weather.png" width="460" alt="Weather and temperature section with wind, indoor and outdoor sensors and the design temperature difference">

| Field | Default | What to enter |
| --- | --- | --- |
| **Wind speed sensor** | None | A local wind sensor. It adds the wind lane, calm and windy comparison and wind speed for each decay. Any Home Assistant speed unit works. |
| **Indoor temperature sensor** | None | A sensor typical of the heated space. |
| **Outdoor temperature sensor** | None | A shaded outdoor sensor. The measured temperature difference is used only when both temperature sensors have readings. |
| **Design temperature difference (K)** | 23 | Indoor minus outdoor temperature on the coldest day you plan for, from 0 to 100 K. For example, 20 °C indoors and −3 °C outdoors give 23 K. Used for design ventilation heat loss and as a fallback when either temperature is missing. This covers air changes only and excludes fabric heat loss. |

### Advanced

This section is closed at first. The defaults suit most homes.

<img src="screenshots/setup-advanced.png" width="460" alt="Advanced section with averaging, uncertainty and decay detection settings">

| Field | Default | What it does |
| --- | --- | --- |
| **Averaging period (days)** | 7 | How much history the sensors and dashboard card use, from 1 to 365 days. The panel has its own date range. |
| **Low production estimate (L/day)** | 700 | The lowest plausible daily production, from 0 to 5000. It sets the lower end of the Average range. |
| **High production estimate (L/day)** | 1300 | The highest plausible daily production, from the low estimate to 5000. |
| **CO₂ sensor uncertainty (±ppm)** | 100 | The possible error of your indoor sensors, from 0 to 5000 ppm. Check the sensor's data sheet. |
| **Minimum decay duration (hours)** | 2 | Ignore shorter falls in CO₂. Enter 0.1 to 168 hours. |
| **Minimum CO₂ drop (ppm)** | 120 | Ignore smaller falls that sensor noise could explain. Enter 1 to 10,000 ppm. |
| **Minimum fit quality (R²)** | 0.90 | Enter 0 to 1 in steps of 0.01. Higher values require a closer fit to an exponential curve. |

**Apply to integration** and the **Daily CO₂ production** number both rescale the low and high estimates in proportion. If 700, 1000 and 1300 is saved as a new total of 500, the limits become 350 and 650.

Choose **Submit**. With **Fixed fallback (local only)** or **Open-Meteo Air Quality**, go straight to the [Room form](#room-form).

## Choose the outdoor sensor

The **Outdoor CO₂ sensor** step appears only after you submit the building with **Home Assistant CO₂ sensor (local)** selected.

<img src="screenshots/setup-outdoor-sensor.png" width="460" alt="Outdoor CO₂ sensor step with the Outdoor CO₂ entity selected">

Choose a sensor that measures outdoor air in ppm. This field is required. Each room needs a separate indoor sensor. Choose **Submit** to add your first room, or to return to **Building and rooms** if you are editing settings.

## Room form

<img src="screenshots/setup-room.png" width="460" alt="Room form for a 45 m³ living room with its indoor CO₂ sensor, the exclusion sensors collapsed and Add another room selected">

| Field | Required | What to enter |
| --- | --- | --- |
| **Room name** | Yes | A unique name. Capitalisation alone does not distinguish two rooms. |
| **Indoor CO₂ sensor** | Yes | A sensor reporting CO₂ in ppm. Each room needs its own sensor, separate from the outdoor sensor. |
| **Room air volume (m³)** | Yes | New rooms start at **30 m³**. Replace this suggestion with the [measured volume](#measure-air-volume) the sensor represents, such as 45 m³. The minimum for a new room is 0.1 m³. |

### Decay exclusion sensors (optional)

Expand this section to exclude periods from automatic decay detection. It starts closed for new rooms and opens automatically when you edit a room that already has either sensor.

| Field | When to exclude a period |
| --- | --- |
| **Occupancy sensor** | The binary sensor is on because someone is present. |
| **Window or door sensor** | The binary sensor is on because a window or door is open. |

Use an occupancy sensor that detects people who sit still or sleep. A motion sensor that turns off after a few minutes marks an occupied bedroom as empty.

With several rooms, a whole-building decay counts only while **every** configured occupancy and window sensor is clear.

### Finish setup

During initial setup, select **Add another room** before choosing **Submit** to repeat the Room form. Leave it unchecked for the last room. If Home Assistant shows **Name and assign**, choose an area or select **Skip and finish**. Open **CO2 ACH Monitor** in the sidebar.

## Changing settings later

Go to **Settings → Devices & services → CO2 ACH Monitor**, or use the cogwheel in the panel's top bar. On the integration page, select the cogwheel next to your building to open **Building and rooms**.

<img src="screenshots/setup-options-menu.png" width="460" alt="Building and rooms menu showing Home, 185 m³, sensor.outdoor_co2, two rooms and a Save changes reminder above the menu items">

The summary updates as you edit. It shows the building name, air volume, outdoor CO₂ source and room count. If you left the whole-home volume blank, the sum is labelled **(room total)**. The source shows the fallback in ppm, the sensor entity ID or **Open-Meteo Air Quality**. With one or two rooms, the summary also lists their names.

| Menu item | What it does |
| --- | --- |
| **Edit building settings** | Clear an optional field to stop using it. If you select or keep the local CO₂ source, confirm the [outdoor sensor](#choose-the-outdoor-sensor) on the next screen. Switching to another source clears the sensor selection. |
| **Add a room** | Opens the Room form with 30 m³ suggested. To add several rooms, return to this menu for each one. |
| **Edit a room** | Select **Room**, then **Submit** to edit its name, volume or sensors. The list shows each name and volume, such as **Living room (45 m³)**. |
| **Remove a room** | Select **Room to remove** by name and volume, then **Submit**. This option appears only when at least two rooms remain. |
| **Save changes** | Stores all edits and reloads the integration. |

> [!IMPORTANT]
> After an edit, the reminder above the menu changes to “You have unsaved changes — choose Save changes to apply them.” **Choose Save changes** when you are done. Closing the window discards pending edits.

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

Under **Outdoor CO₂**, choose **Home Assistant CO₂ sensor (local)** and keep a sensible fallback for outages. Choose **Submit**, then [select your outdoor sensor](#choose-the-outdoor-sensor). Read the [placement and calibration advice](understanding-results.md#outdoor-sensors) first. A badly placed or drifting sensor gives worse results than the fallback.

### Homes with MVHR

1. Set up the home normally. ACH then shows all fresh air, both mechanical and leakage.
2. The displayed ventilation heat loss ignores recovered heat. Apply the [MVHR calculation](understanding-results.md#heat-recovery-ventilation-mvhr).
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

1. **Read the reason.** Choose **30d** in the Decay view. The summary counts the reasons, and selecting a day shows its details:

   | Reason | What to try |
   | --- | --- |
   | **Small drop** | Normal for an airy home or a quiet day. See step 5. |
   | **Too short** | Wait for a longer absence, or lower **Minimum decay duration** slightly. |
   | **Poor fit** | People or doors changed the curve. Choose a calmer period and check that the sensor updates often. |
   | **Rate out of range** | Check the sensor. A jump in its readings can look like a very fast fall. |
   | **Occupied** | Check that the occupancy sensor turns off when the home is empty. |
   | **Window open** | Close the window, or check that its sensor reports closed. |
   | **Sensor missing** | An occupancy, window or door sensor is unavailable, new or excluded from Recorder. |
   | **Sensor gap**, **No readings** | Check the CO₂ sensor's power and connection. |

2. **Inspect the fall.** In the 24h view, choose **Inspect** to see its curve. You can also drag across any fall on the chart. The room table then says what is wrong, such as `Drop under 120 ppm` or `Rising, room occupied`.
3. **Check occupancy and window sensors.** A sensor that is always on, unavailable or excluded from Recorder blocks detection. These sensors also have no history beyond Recorder's retention, which is 10 days by default.
4. **Check for different patterns.** With several rooms, the building trace may stay flat while people move from one room to another. A single room can still be fitted by hand.
5. **Relax the limits last.** Lower **Minimum CO₂ drop** to about 80 ppm for a well-ventilated home. Results from small drops are less certain.

`Decay ACH` shows **Unknown** until its averaging period contains at least one detected window. Its `last_decay_end` and `last_skip_reason` attributes show when the latest decay ended and why the latest UTC day has none. The panel groups days in your selected time zone.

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

They use different periods. Entities and the dashboard card use the **Averaging period**, 7 days by default, counted back from now. The Average view opens at 30 days, and its 7d and 30d ranges start at midnight. Entities update every 15 minutes, or when you run `co2_ach_monitor.refresh_analysis`.

### Home Assistant shows a repair

Look under **Settings → System → Repairs**. The integration reports two problems there:

| Repair | What to do |
| --- | --- |
| **A configured source is missing** | The entity was renamed or removed. Restore it, or choose another one under **Configure**. A missing occupancy or window sensor stops decay detection. |
| **A configured source uses an unsupported unit** | Correct the unit of the entity, or choose another one. CO₂ must be in ppm. |

The repair disappears once the source works again. A sensor that is only offline for a while does not cause one.

### Report a problem

On the integration page, open the ⋮ menu next to your building and choose **Download diagnostics**. The file contains your settings, the health of each source, the number of detected and skipped days, and the time and result of the latest decay. Entity IDs, names, people, schedules, your location and sensor history are left out. Check the file before you share it.

### The panel looks old after an update

Restart Home Assistant, then reload the browser page. In the companion app, close and reopen it.
