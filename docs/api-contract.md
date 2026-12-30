# CO2 ACH Monitor WebSocket API v0.4.0

Use `await hass.callWS(request)`. Home Assistant supplies the numeric message ID and unwraps the result. The JSON examples show the request fields and complete result shapes. Each array can contain multiple items. All commands accept an optional `entry_id` string, defaulting to the first loaded building the user can read. Pass it explicitly for subsequent calls. Only configured sources can be queried.

## Frontend

- Sidebar path `/co2-ach-monitor`, custom element `co2-ach-panel`, module `/co2_ach_monitor_static/0.4.0/co2-ach-panel.js`.
- Lovelace type `custom:co2-ach-card`, custom element `co2-ach-card`, extra module `/co2_ach_monitor_static/0.4.0/co2-ach-card.js`.
- Home Assistant serves both modules and their relative imports with caching enabled under `/co2_ach_monitor_static/<manifest version>/`. Use `get_config` on load.
- The card links to `/co2-ach-monitor?range=7d` for the week. When several buildings are available, both card links include `entry_id` to keep the same building selected.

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

Existing entries without a saved mode use `"sensor"` if an outdoor entity is set and `"fallback"` otherwise. Only `"open_meteo"` makes external requests. It sends the Home Assistant latitude and longitude rounded to two decimal places and the requested UTC dates. It queries at most the previous 90 days through today and caches results in memory for one hour. A larger cached range can serve a shorter selection at the same location. On a transient failure, overlapping data fetched within 24 hours remains eligible for the usual 25% coverage check. If insufficient, the configured fallback applies. WebSocket requests cannot select a different source or location.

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
{"type":"co2_ach_monitor/get_series","entry_id":"example","start_iso":"2026-01-01T00:00:00Z","end_iso":"2026-01-08T00:00:00Z","include_decay":true,"days":[{"start_ms":1767225600000,"end_ms":1767312000000}]}
```

Both time fields are optional. End defaults to now and start defaults to `averaging_days` before end. Supply ISO 8601 timestamps with offsets. Pass `"force_refresh": true` (default `false`) to bypass the analysis cache and read Recorder again. Open-Meteo retains its own cache. The scheduled analysis can serve requests whose two edges are within 15 minutes of its bounds. Other recent results allow one minute of movement. Use the returned ISO bounds for the actual loaded interval. Changing only `days` or `subperiods` reuses the underlying analysis. All series are chronological arrays of `[unixMilliseconds, number | null]` pairs. A null sample breaks the line until a numeric sample resumes. Missing series are empty. Unavailable numeric results are null. Wind is in m/s and temperatures are in °C.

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
    "mean_co2_ppm":810,"decay_ach":0.395,"last_skip_reason":"small_drop","windows":[]
  }],
  "weighted_co2":[[1767225600000,890],[1767254400000,440]],
  "outdoor_co2":[],"wind_speed":[],"indoor_temp":[],"outdoor_temp":[],
  "decay_ach":0.395,"last_skip_reason":"small_drop",
  "daily_status":[{
    "start_ms":1767225600000,"end_ms":1767312000000,
    "status":"no_decay","ach":null,"room_median_ach":null,"window":null,
    "reason":"too_short","coverage_pct":100,
    "candidate":{"start_ms":1767225600000,"end_ms":1767231000000,"duration_hours":1.5,
      "drop_ppm":240,"reason":"too_short","ended_by":"rise","r_squared":null,"ach":null}
  }],
  "rejected_candidates":[{
    "start_ms":1767225600000,"end_ms":1767231000000,"duration_hours":1.5,
    "drop_ppm":240,"reason":"too_short","ended_by":"rise","r_squared":null,"ach":null
  }],
  "windows":[{
    "start_ms":1767312000000,"end_ms":1767340800000,"duration_hours":8,
    "start_ppm":890,"end_ppm":440,"drop_ppm":450,
    "ach":0.395,"fitted_baseline_ppm":420,"fitted_start_ppm":890,
    "fixed_outdoor_ach":0.395,"baseline_drift_ppm":0,"baseline_hit_bound":false,
    "baseline_unstable":false,"r_squared":0.99,"avg_wind_speed":null,
    "room_median_ach":0.395,"room_fits":{"room1":{
      "ach":0.395,"r_squared":0.99,"fitted_start_ppm":890,"fitted_baseline_ppm":420,
      "fixed_outdoor_ach":0.395,"baseline_drift_ppm":0,
      "baseline_hit_bound":false,"baseline_unstable":false
    }}
  }],
  "average":{
    "weighted_mean_co2_ppm":810,"total_volume_m3":50,"outdoor_co2_ppm":420,
    "ach":2.137,"production_ach_low":1.496,"production_ach_high":2.778,
    "sensor_ach_low":1.701,"sensor_ach_high":2.874,"ach_low":1.19,"ach_high":3.736
  },
  "heat_loss":{"ach":2.137,"w_per_k":35.9,"delta_t_k":23,"watts":825.7,"design_delta_t_k":23,"design_watts":825.7}
}
```

Arrays are abbreviated and numbers rounded. All examples use simulated data. The building trace weights each room by monitored volume. Building and room `decay_ach` each report the median of that trace's accepted window rates, or null. A building window must pass the gates in **every** configured room. A room's own `windows` only check that room's gates.

### Calendar and selection

Pass `days` as an ordered array of up to 400 objects with integer `start_ms` and `end_ms` and positive duration. Convert successive local midnights to Unix milliseconds independently, including 23- and 25-hour days. Omit `days` for UTC calendar days clipped at the requested edges. An empty array gives zero rows. Explicit day bounds are echoed exactly, even if a day extends beyond the data range. Only time inside the loaded range contributes to coverage. Clip today's right edge to now if coverage should describe elapsed time only. Use `subperiods` separately for outdoor baselines.

`daily_status` contains one building row per day, in request order. A fall belongs to the day on which it **ends**, with `day.start_ms < fall.end_ms <= day.end_ms`. The arrays `windows` and `rejected_candidates` are chronological. The objects in `window` and `candidate` are embedded directly. Use their time bounds to match array items.

| Field | Meaning |
| --- | --- |
| `start_ms`, `end_ms` | Day boundaries in Unix milliseconds. |
| `coverage_pct` | Percentage of the day with a valid, volume-weighted indoor reading. Explicit outages reduce coverage. Occupancy and opening sensors do not affect it. |
| `status` | `detected` if at least one window ends that day, even below 50% coverage. Otherwise `no_readings` below 50% and `no_decay` from 50% upwards. |
| `window` | Latest accepted building window ending that day, otherwise null. Use the full `windows` array to show additional detections. |
| `ach` | Primary window's whole-building ACH, otherwise null. |
| `room_median_ach` | Primary window's median across usable room fits, otherwise null. **Use this value for the day cell and Decay KPI.** A detected building window can have zero usable rooms. |
| `candidate` | Largest rejected drop on a `no_decay` day, otherwise null. A day without a falling run can still have a reason. |
| `reason` | Null on detection, `no_data` below the coverage threshold, otherwise the applicable code below. |

For Average view, send `include_decay: false` (default true). It skips gate queries and automatic detection. Building and room `windows` are empty, the top-level `rejected_candidates` is empty, `decay_ach` and `last_skip_reason` are null, and heat loss uses only Average ACH. The calendar still reports coverage. Its `no_decay` rows have null reasons and indicate coverage only. Draw a readings lane using `coverage_pct` and reserve detection marks for Decay view.

### Rejected falls

Each rejected candidate contains exactly `start_ms`, `end_ms`, `duration_hours`, `drop_ppm`, `reason`, `ended_by`, `r_squared` and `ach`. The last two are null when no fit ran or the fit failed. Each day retains its largest rejected drop plus up to two others reaching at least half of `min_drop_ppm`. A detected day can also contain rejected falls. The best candidate's reason takes priority for drops reaching 30 ppm or the configured minimum, whichever is smaller. For smaller changes the day reason depends on whether there was a sufficiently long clear period.

| Reason | Interpretation |
| --- | --- |
| `small_drop` | CO₂ fell less than `min_drop_ppm`, or no meaningful fall occurred during clear periods. |
| `too_short` | The fall reached the drop threshold but lasted less than `min_duration_hours`. |
| `poor_fit` | The fit failed or R² was below `min_r2`. |
| `rate_out_of_range` | The fitted rate was outside 0.05–10 ACH. |
| `occupied`, `window_open` | A gate cut the fall short, suppressed a significant fall, or left no sufficiently long clear period. Check occupancy before checking openings. |
| `sensor_missing` | A configured gate lacked usable history. An unknown gate cannot establish that the building was clear. |
| `gap` | A measurement gap interrupted a short run. |
| `no_data` | Day-level indoor coverage below 50% without a detection. |

`ended_by` records the terminating event, one of `rise`, `occupied`, `window_open`, `sensor_missing`, `gap` or `end`. A long shallow decline followed by occupancy has `reason: "small_drop"` and `ended_by: "occupied"`. Display the reason with limits from `get_config`. To inspect a skipped fall, pass its exact endpoints to `fit_decay`. Inspection never counts as a detection.

The detector uses a five-minute trailing mean to recognize a reversal, then trims samples after the raw minimum. It fits the unaveraged input samples before chart thinning. The automatic gap limit is the greater of 90 minutes and three median sample intervals. A single unavailable CO₂ marker can be ignored only if recovery takes at most 15 seconds, the two surrounding valid readings differ by at most 5 ppm and they are at most three minutes apart. Even a brief gate transition between readings breaks the run.

### Window fits and confidence

All accepted windows carry measured `start_ppm`, `end_ppm`, `drop_ppm`, time bounds, `duration_hours`, `avg_wind_speed` and the fit fields below. Building windows also supply `room_fits`, keyed by configured room ID. Values are null for unusable rooms or objects containing the eight fit fields. The panel can use these for the initial selection without calling `fit_decay` for every room. The single-room case reuses its accepted fit. Multi-room fits use the same building interval for every room, with a carried starting state, no unresolved outages, a head-to-tail mean drop of at least `min_drop_ppm` over the smaller of 20 minutes and one eighth of the interval, a positive rate and R² of at least `min(0.8, min_r2)`. A room's independently detected window has `room_median_ach` equal to its own rate.

| Fit field | Meaning |
| --- | --- |
| `ach`, `r_squared` | Exponential decay rate in inverse hours and goodness of fit on the ppm scale. |
| `fitted_start_ppm`, `fitted_baseline_ppm` | For elapsed hours `t`, draw `base + (start - base) * exp(-ach * t)` using these fitted values. |
| `fixed_outdoor_ach` | Log-linear rate with the outdoor baseline held fixed, or null if invalid. |
| `baseline_drift_ppm` | Fitted minus outdoor baseline, rounded to one decimal. |
| `baseline_hit_bound` | A refined baseline reached its floor or ceiling. |
| `baseline_unstable` | True on a bound, absolute drift above 80 ppm, or a fixed rate differing by more than 40% of the fitted rate while R² changes by at most 0.01. This flag is advisory. |

Building and room summaries include `last_skip_reason` for the latest UTC calendar slice of the analysis. The corresponding decay sensors expose that code and the last accepted window's `last_decay_end` as a UTC ISO timestamp or null. Compute any age label on the client.

### Averages and charts

`weighted_co2` and `average.weighted_mean_co2_ppm` use the room weights described above. A room without any coverage leaves the building average undefined. The existing `total_volume_m3` and `average.total_volume_m3` both equal `effective_volume_m3`. Average bounds include production alone, sensor uncertainty alone, and both (`ach_low`, `ach_high`). The upper bound is null if the excess can reach zero.

Heat loss in watts is `0.336 × ACH × effective_volume_m3 × ΔT`. It uses Average ACH with building decay as fallback. Measured mean indoor minus outdoor temperature takes priority over the design difference. Temperature charts require both means. Recorder five-minute means cover complete interior intervals with raw events at partial edges and a raw fallback if statistics are missing. Long chart ranges of 14 days or more can use hourly statistics. Chart arrays may be thinned using time-weighted buckets. Use returned summaries for exact results.

### Outdoor readings and comparisons

`baseline_ppm` in this response is the value used for the requested interval. It matches `average.outdoor_co2_ppm`. The building Average ACH sensor also exposes this value, `outdoor_co2_mode` and the following diagnostics for its configured averaging period.

- `outdoor_coverage_pct` is the percentage of the full interval covered by valid outdoor readings, from 0 to 100. It is null in fixed mode and zero when a selected sensor or model has no usable data, including a request failure with no usable cached readings.
- `baseline_source` is `"outdoor_sensor"` or `"open_meteo"` when that source covers at least 25% of the interval. Otherwise it is `"fallback"` and the value comes from `get_config.baseline_ppm`.
- `indoor_floor_ppm` is the linearly interpolated 5th percentile of numeric `weighted_co2` samples, or null with fewer than 10 readings. Each reading counts once.
- `baseline_offset_warning` is true only when a sensor or model mean exceeds a known indoor floor by more than 15 ppm. This is a diagnostic. It does not change the baseline or the calculated ACH.

`outdoor_co2` contains the selected sensor or model series in ppm, even when coverage is low. It is empty in fixed mode or without readings. Means weight each recorded state by the time until its next change or the interval end. Explicit outages end coverage. Hourly statistics extend older Recorder history. An hourly mean starting at the selection end is excluded, while a raw sample exactly at that instant remains available to a fit. Each model reading covers only its UTC hour. A partial first hour starts at the selection boundary, and a missing hour breaks the series.

Only `"open_meteo"` creates `sensor.<building>_outdoor_co2` (unique ID `<entry_id>_outdoor_co2`). It reports the most recent model reading at or before now, in ppm, or unknown if none exists. Its attributes are `source: "open_meteo"`, `model: "Copernicus CAMS via Open-Meteo"` and `attribution: "Air quality data by Open-Meteo.com (Copernicus CAMS)"`. Switching to either local mode removes this entity. Credit **Air quality data by Open-Meteo.com (Copernicus CAMS)** when displaying model readings.

For daily and wind comparisons, use an independent baseline for **each** day or calm or windy spell. Pass an optional `subperiods` array in `get_series`, for example `[{"start_ms":1767225600000,"end_ms":1767312000000}]`. Supply up to 400 positive-duration windows inside the request, with integer Unix milliseconds and local calendar boundaries converted to instants. Only requests including `subperiods` receive `subperiod_baselines`, in the same order. Each item contains `start_ms`, `end_ms`, `baseline_ppm`, `baseline_source` and `outdoor_coverage_pct`. The 25% rule applies independently within each window.

For spells chosen after loading the series, the panel can also use `timeMean(data.outdoor_co2, start, end)` directly. Use its `mean` when `covered >= (end - start) / 4`, otherwise use the configured fallback. The full-period mean can differ from both values.

## fit_decay

```json
{"type":"co2_ach_monitor/fit_decay","entry_id":"example","room_id":"room1","start_iso":"2026-01-01T00:00:00Z","end_iso":"2026-01-01T08:00:00Z","baseline_ppm":420,"refine":false}
```

Both times are required. Omit `room_id` or use `"building"` for the weighted series. Omit `baseline_ppm` to apply the 25% coverage rule to the selection itself. Refinement defaults to false. The manual fit ignores automatic window filters. With two points the baseline stays fixed. With three or more points, the default uses log-linear regression on positive excess CO₂. Refinement minimizes squared ppm residuals over all points with a baseline between 350 ppm and one ppm below the lowest reading. If a reading falls below 351 ppm, the floor is lowered to the ceiling, with a minimum of zero. The residual sign is measured minus fitted. An outage that fails the brief-dropout checks above rejects the fit. The same confidence fields appear on fixed and refined results.

```json
{
  "ach":0.3946250526437642,"fitted_baseline_ppm":420,"fitted_start_ppm":890,
  "fixed_outdoor_ach":0.3946250526437642,"baseline_drift_ppm":0,
  "baseline_hit_bound":false,"baseline_unstable":false,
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
