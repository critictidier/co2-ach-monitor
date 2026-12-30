# Understanding your results

[README](../README.md) · [Setup guide](setup.md) · [User guide](user-guide.md)

People breathe out CO₂. Outdoor air dilutes it. The speed of that dilution tells you how much outdoor air enters your home, and therefore how much heat ventilation takes.

## The numbers

| Term | Meaning |
| --- | --- |
| **ACH** | Air changes per hour. At 0.5 ACH, outdoor air equal to half the home's volume enters every hour. Home Assistant shows the unit as `1/h`. |
| **C_base** (fitted baseline) | The CO₂ level that a falling curve approaches, in ppm. It is usually close to the outdoor level. A clearly higher value suggests that CO₂ was still entering the room. |
| **R²** | How closely the readings follow an ideal decay curve. 1 is a perfect match. The panel shows **Good fit** from 0.98, **Fair fit** from 0.90 and **Poor fit** below that. |
| **W/K** | Ventilation (air-change) heat loss for each degree between indoors and outdoors (excludes fabric heat loss through walls, roof, windows and floor). |
| **W at ΔT** | Ventilation heat loss at a given temperature difference. ΔT is indoor minus outdoor temperature in kelvin, and 1 K is the same size as 1 °C. |

R² describes the shape of the curve, not the accuracy of the sensor or whether a door was open. A result with a good R² can still describe the wrong space.

## A worked example

Take a 185 m³ house with an outdoor level of 420 ppm.

### 1. Decay

Everyone leaves. CO₂ falls from 890 to 440 ppm over 8 hours.

```text
ACH = −ln((end − base) ÷ (start − base)) ÷ hours
    = −ln((440 − 420) ÷ (890 − 420)) ÷ 8
    = 0.39 ACH
```

The integration fits a curve through every reading in the window, not only the first and last:

```text
CO₂(t) = base + (start − base) × exp(−ACH × t)
```

### 2. Average

The people in the house exhale about 1000 litres of CO₂ a day and the average level is 810 ppm.

```text
ACH = (litres per day ÷ 24) ÷ (volume × (average − outdoor) ÷ 1000)
    = (1000 ÷ 24) ÷ (185 × (810 − 420) ÷ 1000)
    = 0.58 ACH
```

If production was really 700 to 1300 L/day, the answer lies between 0.40 and 0.75 ACH. If the sensors read 100 ppm too low or too high, it lies between 0.46 and 0.78 ACH.

### 3. Ventilation heat loss

**Total house heat loss = Fabric heat loss + Ventilation heat loss**

Heat-loss surveys often assume an air change rate. The monitor uses CO₂ dilution to estimate that rate (ACH) and calculate **only the heat needed to warm incoming air**. CO₂ readings cannot tell you how much heat passes through walls, roof, windows or floor. Calculate that fabric loss separately using each surface's U-value, area and temperature difference.

```text
W/K = 0.336 × ACH × volume
W   = W/K × ΔT
```

| Rate | W/K | W at 23 K |
| --- | --- | --- |
| Decay, 0.39 ACH | 24.2 | about 560 W |
| Average, 0.58 ACH | 36.1 | about 830 W |

The factor 0.336 is the heat needed to warm one cubic metre of air by 1 K, in watt-hours.

Suppose the survey gives **3,000 W of fabric loss** at 23 K. Using the Average row, the whole house loses about **3,000 W + 830 W = 3,830 W** at 23 K. If the survey total already includes ventilation, compare its allowance with the 830 W before making any adjustment. Adding 830 W to that total would count ventilation twice.

## How often to expect a decay

Not every day has a usable decay, and it does not need to. A decay needs the home to be empty, closed and well above the outdoor level for at least two hours. A family that is out on weekdays may see four or five a week. Someone who works from home may see one or none.

A few good decays in similar weather tell you more than many poor ones. The [marks in the Decay view](user-guide.md#what-the-marks-mean) keep three cases apart:

- **Decay:** a fall passed every limit and counts towards `Decay ACH`.
- **No decay:** there were readings, but no fall met the limits. [The reason](user-guide.md#days-without-a-decay) tells you which one was missed.
- **No readings** means the building has readings for less than half the day and no detected decay. Check the sensors and Recorder history.

A skipped fall is not a rate of zero. It means that this fall cannot support a reliable number. **Inspect** shows what the curve would have been, but the result stays out of every sensor.

Average ACH is different. It uses every hour with readings, so days without a decay count as well.

### Uncertain baseline

The fitted curve has two unknowns: the rate and the level it approaches. When CO₂ falls only part of the way, or starts close to the outdoor level, different pairs match the readings almost equally well. The panel flags a fit when any of these is true:

- The baseline stopped at the limit of the values it may take.
- The baseline is more than 80 ppm away from the outdoor level.
- Holding the baseline at the outdoor level changes the rate by more than 40% and R² hardly changes.

The [notice](user-guide.md#uncertain-baseline) gives both rates when both are available. Treat them as a rough range, and prefer decays without the notice.

## Decay or average?

| | Decay | Average |
| --- | --- | --- |
| **Question** | How fast does air change during this quiet period? | How much air change does the home have overall? |
| **Needs** | A clear fall in CO₂, ideally over 3 to 8 hours with nobody present | Days or weeks of readings, the air volume and an estimate of exhaled CO₂ |
| **Good for** | Comparing nights, rooms, and before with after | Ventilation heat loss during normal use, including opening doors and windows |
| **Main weakness** | Describes one period, usually with windows closed | Depends directly on estimated production and volume |

**They normally differ.** The Average rate includes opened windows, extractor fans and people walking in and out. Decay often captures an empty house with everything shut. A higher Average is therefore expected.

If Average is several times higher than Decay, check your inputs first. See [Average ACH is unexpectedly high](setup.md#average-ach-is-unexpectedly-high).

**For a heat-loss survey,** bring both numbers and the Average range. Use several weeks from the heating season that include windy days.

**To compare before and after,** use decay windows with similar wind speeds and the same doors open or closed.

## Where the outdoor level comes from

The tiles state the source:

- **Outdoor sensor (98% coverage):** your sensor covered at least 25% of the period, so its mean is used.
- **Open-Meteo model (100% coverage):** you selected Open-Meteo, and its hourly estimates covered at least 25% of the period.
- **Fallback 420 ppm:** you use the fixed value, or the selected source covered less than 25%. The tile gives the reason.

The rule applies separately to each day and to each calm or windy spell. One period can use the sensor or model while another uses the fallback.

An error in the outdoor level matters most when indoor CO₂ is low. At an average of 520 ppm, a 20 ppm error changes the Average rate by about 20%. At 1000 ppm it changes it by about 3%.

### The Open-Meteo model

Open-Meteo supplies estimates from the Copernicus Atmosphere Monitoring Service (CAMS), a computer model of the atmosphere. One grid cell is about 11 km wide. The model follows regional and seasonal changes, but not the traffic, trees or chimneys around your home.

It also knows nothing about your sensors. Average ACH depends on the **difference** between indoor and outdoor CO₂. If your indoor sensor reads 25 ppm low, a correct outdoor value still gives a difference that is 25 ppm too small, and an ACH that is too high. An outdoor sensor calibrated side by side with your indoor sensors avoids this, because shared errors cancel out.

### When the outdoor level reads higher than indoors

An empty, well-aired home settles close to the outdoor level but does not stay below it. The integration therefore compares two numbers:

- `baseline_ppm`: the mean from your outdoor sensor or the model.
- `indoor_floor_ppm`: your lowest indoor readings. It is the level that 5% of the weighted indoor readings fall below, so a single bad reading does not count.

A baseline more than 15 ppm above the floor triggers a notice. The margin allows for normal changes in outdoor CO₂ during the day. For example, an outdoor level of 450 ppm with an indoor floor of 425 ppm is 25 ppm apart, so the notice appears. The usual cause is an indoor sensor that has drifted low, or an outdoor source that reads high for your location.

The notice does not change any result. The opposite case is normal: in an occupied home the floor often stays well above the outdoor level. So no notice does not prove that your sensors are accurate.

**Refine** in the Decay view fits its own baseline, so a constant offset hardly affects it. See [what to do about the notice](setup.md#the-panel-says-the-outdoor-level-reads-higher-than-indoors).

## Physical limits

### Heat-recovery ventilation (MVHR)

ACH counts every cubic metre of fresh air. An MVHR unit warms incoming air with outgoing air, so much less heat is lost than the panel shows. The integration does not subtract recovered heat.

Estimate it by treating the two air flows separately:

```text
Effective ACH = leakage ACH + MVHR ACH × (1 − heat-recovery efficiency)
```

Suppose a 240 m³ home measures 0.50 ACH in total and its MVHR unit supplies 84 m³/h. That is 84 ÷ 240 = 0.35 ACH, which leaves 0.15 ACH of leakage. With 85% recovery, the effective rate is 0.15 + 0.35 × 0.15 = 0.20 ACH. The ventilation loss after heat recovery is about 16 W/K, not the 40 W/K shown.

### Open doors and air moving between rooms

A sensor cannot tell outdoor air from air that arrives from the hallway. A bedroom that opens onto an empty landing can show a fast decay with very little outdoor air entering. The reverse also happens: CO₂ from an occupied room can slow the decay next door.

- For one room, close its door and treat the result as air exchange with everything outside that room.
- For the whole home, leave internal doors open and use several sensors.

### Other sources of CO₂

Gas hobs, unflued heaters and pets also release CO₂. If you leave them out of the production estimate, the Average rate reads too low. Exclude cooking periods when you select a decay window.

### Sensors

- Use sensors that measure CO₂ directly, normally described as **NDIR** or photoacoustic. Sensors that report **eCO₂** estimate it from other gases and are not suitable.
- Place indoor sensors at breathing height, away from windows, vents, radiators and people's faces.
- Many sensors use **automatic baseline calibration (ABC)**. They assume that the lowest reading over several days is fresh outdoor air. In a home that never reaches the outdoor level, they slowly drift low, and the Average ACH then reads too high. Air the room well now and then, or follow the manufacturer's manual calibration steps.
- To compare sensors, put them side by side for a day. A constant difference matters more for Average than for a refined Decay fit, because the fitted baseline absorbs most of it.

### Outdoor sensors

Outdoor readings help only if the sensor is trustworthy. Choose one rated for your temperatures and humidity. Mount it in the shade, sheltered from rain and at least a few metres from flues, extractor outlets, opened windows, parked cars and people. If it regularly reads far from 420 to 450 ppm, compare or recalibrate it, or remove it and use the fallback.

### Combustion safety

> [!WARNING]
> Never seal or cover a permanent vent, air brick or flue that serves a boiler, fire or stove, whatever ACH you measure. These appliances need air to burn safely. Making a home more airtight, or adding a strong extractor fan, can also pull fumes back indoors. Ask a qualified engineer first and fit a carbon monoxide alarm. **This integration does not detect carbon monoxide.**

## How much ventilation is enough?

There is no single correct ACH, because the need depends on people, not volume. Researchers at the [Technical University of Denmark](https://www.dtu.dk/english/NewsArchive/2023/05/Ventilate-your-bedroom-at-night-You-perform-better-the-next-day) give these bands for bedrooms:

| CO₂ while sleeping | DTU description |
| --- | --- |
| Below 750 ppm | Adequate, with no negative effect on sleep |
| 750 to 1,150 ppm | Possibly insufficient, and sleep is sometimes affected |
| Above 1,150 ppm | Insufficient, and sleep is affected |
| Above 2,600 ppm | Insufficient, with sleep and next-day performance both affected |

These are comfort and sleep guidelines, not medical limits. Also watch for condensation and mould, which CO₂ readings do not show.

## Sources

- [Measuring air change rate with CO₂](https://docs.openenergymonitor.org/heatpumps/measuring_ach_with_co2.html), OpenEnergyMonitor
- [Air change rate calculation methods](https://docs.openenergymonitor.org/heatpumps/air_change_rate_calculations.html), OpenEnergyMonitor
- [Estimating rates of air change in homes](https://protonsforbreakfast.wordpress.com/2021/06/06/estimating-rates-of-air-change-in-homes), Michael de Podesta
- [Carbon dioxide generation rates for building occupants](https://doi.org/10.1111/ina.12383), Persily and de Jonge, 2017
- [Approved Document J: combustion appliances and fuel storage](https://assets.publishing.service.gov.uk/media/6336e58be90e0772dc9651a2/ADJ_2022.pdf), guidance for England
