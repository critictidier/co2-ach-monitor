# CO2 ACH Monitor WebSocket API v0.3.0

Use `await hass.callWS(request)`. Home Assistant supplies the numeric message ID and unwraps the result. The JSON examples show the request fields and complete result shapes. Each array can contain multiple items. All commands accept an optional `entry_id` string, defaulting to the first loaded building the user can read. Pass it explicitly for subsequent calls. Only configured sources can be queried.

## Frontend

- Sidebar path `/co2-ach-monitor`, custom element `co2-ach-panel`, module `/co2_ach_monitor_static/co2-ach-panel.js`.
- Lovelace type `custom:co2-ach-card`, custom element `co2-ach-card`, extra module `/co2_ach_monitor_static/co2-ach-card.js`.
- Home Assistant registers both modules with `?v=<manifest version>` appended to each URL. Use `get_config` on load.

## get_config

```json
{"type":"co2_ach_monitor/get_config"}
```

```json
{
  "entry_id":"example",
  "entries":[{"entry_id":"example","name":"House"}],
  "name":"House",
  "building_volume_m3":null,
  "room_volume_total_m3":50,
  "effective_volume_m3":50,
  "partial_coverage_warning":false,
  "baseline_ppm":420,
  "outdoor_co2_mode":"fallback",
  "outdoor_co2_entity":null,
  "daily_co2_liters":1000,
  "daily_co2_low_liters":700,
  "daily_co2_high_liters":1300,
  "ppm_uncertainty":100,
  "averaging_days":7,
  "wind_speed_entity":null,
  "indoor_temp_entity":null,
  "outdoor_temp_entity":null,
  "design_delta_t_k":23,
  "min_duration_hours":2,
  "min_drop_ppm":120,
  "min_r2":0.9,
  "rooms":[{
    "id":"room1","name":"Living room","co2_entity":"sensor.living_room_co2",
    "volume_m3":50,"color":"#4269D0","occupancy_entity":null,"window_entity":null
  }],
  "activities":["Away","Sleeping","Sitting","Office tasks","Light activity","Moderate activity","Play","Standing tasks","Cooking","Cleaning","Exercise"],
  "occupants":[{"gender":"average","age":30}],
  "schedule":[{"start":"00:00","person_activities":["Sitting"]}],
  "interpolate_age":false,
  "can_save":true
}
```

Optional entity IDs are strings or null. Room IDs are opaque persistent strings. Here `baseline_ppm` is the configured fallback, initially 420 ppm. `outdoor_co2_mode` identifies the configured source, even when a particular interval uses the fallback.

| `outdoor_co2_mode` | `outdoor_co2_entity` | Behaviour |
| --- | --- | --- |
| `"fallback"` | null | Default. Always use the fixed value locally. |
| `"sensor"` | Local sensor ID | Read Recorder history. The outdoor sensor must be distinct from every room CO₂ sensor. |
| `"open_meteo"` | null | Opt in to hourly Copernicus CAMS estimates from [Open-Meteo Air Quality](https://open-meteo.com/en/docs/air-quality-api). |

Existing entries without a saved mode use `"sensor"` if an outdoor entity is set and `"fallback"` otherwise. Only `"open_meteo"` makes external requests. It sends the Home Assistant latitude and longitude rounded to two decimal places and the requested UTC dates. It queries at most the previous 90 days through today and caches results in memory for one hour. WebSocket requests cannot select a different source or location.

Both `get_config` and `get_series` return these four fields at the top level. All four also appear on building and room analysis sensors.

| Field | Meaning |
| --- | --- |
| `building_volume_m3` | Optional whole-home air volume, including unmonitored spaces. Null when unset. If supplied it must be at least the sum of the monitored volumes. |
| `room_volume_total_m3` | Sum of the rooms’ `volume_m3` values. Divide each room volume by this sum for its CO₂ weight. |
| `effective_volume_m3` | `building_volume_m3 ?? room_volume_total_m3`. Use for Average ACH, its bounds and ventilation heat loss. |
| `partial_coverage_warning` | True only with one room below 50 m³ and no explicit building volume. Prompt the user to check whether this room represents the whole home. |

New configurations offer a sample schedule with four `average` profiles aged 38, 38, 4 and 0. The example above shows a shorter saved schedule. Only administrators receive the saved occupant details and can save changes. Other readers receive the sample and `can_save:false`. Saved `male` and `female` profiles keep their original rates.

## get_series

```json
{"type":"co2_ach_monitor/get_series","entry_id":"example","start_iso":"2026-01-01T00:00:00Z","end_iso":"2026-01-08T00:00:00Z"}
```

Both time fields are optional. End defaults to now and start defaults to `averaging_days` before end. Supply ISO 8601 timestamps with offsets. Pass `"force_refresh": true` (default `false`) to bypass the coordinator's in-memory cache and re-read Recorder/Open-Meteo data. All series are chronological arrays of `[unixMilliseconds, number | null]` pairs. A null sample breaks the line until a numeric sample resumes. Missing series are empty. Unavailable numeric results are null. Wind is in m/s and temperatures are in °C.

```json
{
  "entry_id":"example","start_iso":"2026-01-01T00:00:00+00:00","end_iso":"2026-01-08T00:00:00+00:00",
  "outdoor_co2_mode":"fallback","baseline_ppm":420,"baseline_source":"fallback",
  "outdoor_coverage_pct":null,"indoor_floor_ppm":null,"baseline_offset_warning":false,
  "building_volume_m3":null,"room_volume_total_m3":50,"effective_volume_m3":50,
  "partial_coverage_warning":false,"total_volume_m3":50,
  "rooms":[{
    "id":"room1","name":"Living room","color":"#4269D0","volume_m3":50,
    "co2":[[1767225600000,890],[1767254400000,440]],
    "mean_co2_ppm":810,"decay_ach":0.395,"windows":[]
  }],
  "weighted_co2":[[1767225600000,890],[1767254400000,440]],
  "outdoor_co2":[],"wind_speed":[],"indoor_temp":[],"outdoor_temp":[],
  "decay_ach":0.395,
  "windows":[{
    "start_ms":1767225600000,"end_ms":1767254400000,"duration_hours":8,
    "start_ppm":890,"end_ppm":440,"drop_ppm":450,
    "ach":0.395,"fitted_baseline_ppm":420,"r_squared":0.99,"avg_wind_speed":null
  }],
  "average":{
    "weighted_mean_co2_ppm":810,"total_volume_m3":50,"outdoor_co2_ppm":420,
    "ach":2.137,"production_ach_low":1.496,"production_ach_high":2.778,
    "sensor_ach_low":1.701,"sensor_ach_high":2.874,"ach_low":1.19,"ach_high":3.736
  },
  "heat_loss":{"ach":2.137,"w_per_k":35.9,"delta_t_k":23,"watts":825.7,"design_delta_t_k":23,"design_watts":825.7}
}
```

Arrays above are abbreviated and numbers rounded for illustration. Room and building windows use the same schema. Building decay uses the room-volume-weighted trace. Each decay ACH is the median of accepted windows or null. Automatic detection requires clear occupancy and opening sensors throughout a window when configured.

`weighted_co2` and `average.weighted_mean_co2_ppm` use the room weights described above. A room without any coverage leaves the building average undefined. The existing `total_volume_m3` and `average.total_volume_m3` both equal `effective_volume_m3`. Average bounds include production alone, sensor uncertainty alone, and both (`ach_low`, `ach_high`). The upper bound is null if the excess can reach zero.

Heat loss in watts is `0.336 × ACH × effective_volume_m3 × ΔT`. It uses Average ACH with building decay as fallback. Measured mean indoor minus outdoor temperature takes priority over the design difference.

### Outdoor readings and comparisons

`baseline_ppm` in this response is the value used for the requested interval. It matches `average.outdoor_co2_ppm`. The building Average ACH sensor also exposes this value, `outdoor_co2_mode` and the following diagnostics for its configured averaging period.

- `outdoor_coverage_pct` is the percentage of the full interval covered by valid outdoor readings, from 0 to 100. It is null in fixed mode and zero when a selected sensor or model has no usable data, including on request failure.
- `baseline_source` is `"outdoor_sensor"` or `"open_meteo"` when that source covers at least 25% of the interval. Otherwise it is `"fallback"` and the value comes from `get_config.baseline_ppm`.
- `indoor_floor_ppm` is the linearly interpolated 5th percentile of numeric `weighted_co2` samples, or null with fewer than 10 readings. Each reading counts once.
- `baseline_offset_warning` is true only when a sensor or model mean exceeds a known indoor floor by more than 15 ppm. This is a diagnostic. It does not change the baseline or the calculated ACH.

`outdoor_co2` contains the selected sensor or model series in ppm, even when coverage is low. It is empty in fixed mode or without readings. Means weight each recorded state by the time until its next change or the interval end. Explicit outages end coverage. Hourly statistics extend older Recorder history. Each model reading covers only its UTC hour. A partial first hour starts at the selection boundary, and a missing hour breaks the series.

Only `"open_meteo"` creates `sensor.<building>_outdoor_co2` (unique ID `<entry_id>_outdoor_co2`). It reports the most recent model reading at or before now, in ppm, or unknown if none exists. Its attributes are `source: "open_meteo"`, `model: "Copernicus CAMS via Open-Meteo"` and `attribution: "Air quality data by Open-Meteo.com (Copernicus CAMS)"`. Switching to either local mode removes this entity. Credit **Air quality data by Open-Meteo.com (Copernicus CAMS)** when displaying model readings.

For daily and wind comparisons, use an independent baseline for **each** day or calm or windy spell. Pass an optional `subperiods` array in `get_series`, for example `[{"start_ms":1767225600000,"end_ms":1767312000000}]`. Supply up to 400 positive-duration windows inside the request, with integer Unix milliseconds and local calendar boundaries converted to instants. Only requests including `subperiods` receive `subperiod_baselines`, in the same order. Each item contains `start_ms`, `end_ms`, `baseline_ppm`, `baseline_source` and `outdoor_coverage_pct`. The 25% rule applies independently within each window.

For spells chosen after loading the series, the panel can also use `timeMean(data.outdoor_co2, start, end)` directly. Use its `mean` when `covered >= (end - start) / 4`, otherwise use the configured fallback. The full-period mean can differ from both values.

## fit_decay

```json
{"type":"co2_ach_monitor/fit_decay","entry_id":"example","room_id":"room1","start_iso":"2026-01-01T00:00:00Z","end_iso":"2026-01-01T08:00:00Z","baseline_ppm":420,"refine":false}
```

Both times are required. Omit `room_id` or use `"building"` for the weighted series. Omit `baseline_ppm` to apply the 25% coverage rule to the selection itself. Refinement defaults to false. The manual fit ignores automatic window filters. With two points the baseline stays fixed. With three or more points, the default uses log-linear regression on positive excess CO₂. Refinement minimizes squared ppm residuals over all points with a baseline between 350 ppm and one ppm below the lowest reading. The residual sign is measured minus fitted. An explicit outage within the selection rejects the fit.

```json
{
  "ach":0.3946250526437642,"fitted_baseline_ppm":420,"fitted_start_ppm":890,
  "r_squared":1,"sse":0,"sst":101250,"diff_sum":0,
  "fitted_curve":[[1767225600000,890],[1767254400000,440]],
  "avg_wind_speed":null
}
```

## calculate_schedule

```json
{
  "type":"co2_ach_monitor/calculate_schedule","entry_id":"example",
  "occupants":[{"gender":"male","age":30}],
  "schedule":[{"start":"00:00","person_activities":["Sitting"]}],
  "interpolate_age":false,"save":false
}
```

```json
{
  "intervals":[{"start":"00:00","end":"24:00","duration_hours":24,"liters_per_hour":17.82,"liters":427.68}],
  "daily_co2_liters":427.68,"saved":false
}
```

Both arrays are required and nonempty. Give each person a nonnegative numeric `age`. The optional `gender` accepts `"average"`, `"male"`, `"female"` or `"unspecified"`. Clients can send `profile` as an alias. If both are supplied, `gender` wins. A missing profile or `"unspecified"` becomes `"average"`. Saved and returned occupants use `{age, gender}`. The average is the arithmetic midpoint of the male and female rates at every age band and MET level in Persily and de Jonge Table 4.

Provide one activity from `get_config` per person in order. Start at 00:00 and use strictly increasing HH:MM times through 23:59. The last row ends at midnight. Both booleans default to false. The [reference calculator](https://github.com/openenergymonitor/tools/blob/main/www/tools/co2_sim/calculate_co2_rate.js) interpolates MET within age bands. Set `interpolate_age` to also interpolate between adjacent age rows. Age 80 and above uses the last row. The [reference schedule](https://github.com/openenergymonitor/tools/blob/main/www/tools/co2_sim/co2_sim.js) with the original profiles (male 38, female 38, female 4, male 0) yields 1057.329 L/day or 1093.713 with age interpolation. With the four new average profiles it yields 1060.119 L/day or 1096.7325 with interpolation.

Saving persists the normalized occupants, schedule, interpolation choice and unrounded total (100–5000 L/day), then refreshes the building. A preview can return totals outside this range. **Only when `saved:true`**, the response also contains integer `daily_co2_low_liters` and `daily_co2_high_liters`. The example above with `save:true` and default bounds would return 299 and 556. Update all three production values in the panel after a save.

Saving a schedule or changing the daily production number preserves each bound’s ratio to the previous total. If the old total was nonpositive or outside the old bounds, the ratios default to 0.7 and 1.3. The new bounds are rounded to whole L/day, limited to 0–5000, and always bracket the unrounded total.

Errors reject the promise with Home Assistant's `code` and `message`. Handle `not_found`, `unauthorized`, `invalid_format`, `invalid_input` (including insufficient decay data), and `unknown_error` for unexpected backend failures.


## Home Assistant actions

The admin actions accept the same optional `entry_id`. The action `co2_ach_monitor.refresh_analysis` refreshes the configured period and can return `{"entry_id":"example","success":true}`. The action `co2_ach_monitor.analyze_decay` accepts the `fit_decay` fields except `type` and can return the same result. Both allow calls without a response.
