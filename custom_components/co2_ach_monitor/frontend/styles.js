/* Every colour resolves to a Home Assistant theme property, so custom themes work unchanged. */

const base = `
:host {
  --co2-card: var(--ha-card-background, var(--card-background-color));
  --co2-border: var(--ha-card-border-color, var(--divider-color));
  --co2-series-1: var(--color-1);
  --co2-series-2: var(--color-41);
  --co2-series-3: var(--color-42);
  --co2-series-4: var(--color-5);
  --co2-series-5: var(--color-11);
  --co2-series-6: var(--color-36);
  --co2-wind: var(--secondary-text-color);
  --co2-fit: var(--primary-text-color);
  --co2-primary-ink: color-mix(in srgb, var(--primary-color) 62%, black);
  --co2-primary-tint: color-mix(in srgb, var(--primary-color) 14%, transparent);
  --co2-primary-line: color-mix(in srgb, var(--primary-color) 50%, transparent);
  --co2-warn-ink: color-mix(in srgb, var(--warning-color) 50%, black);
  --co2-mark: color-mix(in srgb, var(--secondary-text-color) 80%, transparent);
  --co2-control-fill: color-mix(in srgb, var(--primary-text-color) 6%, transparent);
  display: block;
  color: var(--primary-text-color);
  font-family: var(--ha-font-family-body, Roboto, Noto, sans-serif);
  font-size: 14px;
  line-height: 20px;
  -webkit-font-smoothing: antialiased;
}
:host([data-dark]) { --co2-primary-ink: var(--primary-color); --co2-warn-ink: var(--warning-color); color-scheme: dark; }
:host(:not([data-dark])) { color-scheme: light; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
button, input, select { font: inherit; color: inherit; }
button { cursor: pointer; background: none; border: 0; padding: 0; }
button:disabled { cursor: default; }
h1, h2, h3, p { margin: 0; font-weight: 400; }
b, strong { font-weight: 500; }
:focus-visible { outline: 2px solid var(--primary-color); outline-offset: 2px; }
.ic { width: 24px; height: 24px; flex: none; fill: currentColor; display: block; }
.ic.s { width: 18px; height: 18px; }
.sec { color: var(--secondary-text-color); }
.num { font-variant-numeric: tabular-nums; }
.seg { display: flex; background: var(--co2-control-fill); border-radius: 12px; padding: 4px; gap: 4px; }
.seg button { height: 32px; padding: 0 16px; border-radius: 8px; font-weight: 500; white-space: nowrap; color: var(--secondary-text-color); display: flex; align-items: center; justify-content: center; }
.seg button[aria-pressed=true] { background: var(--co2-primary-tint); color: var(--co2-primary-ink); }
.btn { height: 40px; padding: 0 20px; border-radius: var(--ha-border-radius-pill, 9999px); font-weight: 500; display: inline-flex; align-items: center; justify-content: center; gap: 8px; white-space: nowrap; text-decoration: none; }
.btn.solid { background: var(--primary-color); color: var(--text-primary-color); }
.btn.solid:disabled { background: var(--co2-control-fill); color: var(--secondary-text-color); }
.btn.line { border: 1px solid var(--co2-primary-line); color: var(--co2-primary-ink); }
.btn.line:disabled { border-color: var(--divider-color); color: var(--disabled-text-color); }
.btn.text { color: var(--co2-primary-ink); padding: 0 12px; }
.btn.text:disabled { color: var(--disabled-text-color); }
.btn.sm { height: 32px; padding: 0 14px; }
.btn.line:not(:disabled):hover, .btn.text:not(:disabled):hover { background: var(--co2-control-fill); }
.q { display: inline-flex; align-items: center; gap: 4px; vertical-align: middle; }
.q .ic { width: 16px; height: 16px; }
.q.good .ic { color: var(--success-color); }
.q.fair .ic { color: var(--warning-color); }
.q.poor .ic { color: var(--error-color); }

.alert { display: flex; align-items: center; gap: 12px; padding: 8px 16px; min-height: 48px; border-radius: 8px; background: color-mix(in srgb, var(--error-color) 12%, var(--co2-card)); }
.alert > .ic { color: var(--error-color); }
.alert.info { background: var(--co2-primary-tint); }
.alert.info > .ic { color: var(--primary-color); }
.alert.warn { background: color-mix(in srgb, var(--warning-color) 14%, var(--co2-card)); }
.alert.warn > .ic { color: var(--warning-color); }
.alert > span { flex: 1; min-width: 0; overflow-wrap: anywhere; }

.chart { position: relative; margin: 0 8px; user-select: none; -webkit-user-select: none; }
.chart svg { display: block; }
.grid { stroke: var(--divider-color); stroke-width: 1; }
.axis { stroke: var(--disabled-text-color); stroke-width: 1; }
.tick, .unit, .band-label, .empty { font-size: 12px; fill: var(--secondary-text-color); font-family: inherit; font-variant-numeric: tabular-nums; }
.band-label { fill: var(--primary-text-color); font-weight: 500; }
.empty { font-size: 14px; }
.line { fill: none; stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
.wind { fill: none; stroke: var(--co2-wind); stroke-width: 1.5; stroke-linejoin: round; }
.wind-area, .band { fill: var(--co2-control-fill); }
.band.found { fill: color-mix(in srgb, var(--primary-color) 10%, transparent); }
.win { fill: color-mix(in srgb, var(--primary-color) 20%, transparent); }
.skipped { fill: none; stroke: var(--secondary-text-color); stroke-dasharray: 4 4; }
.skipped-label { font-size: 12px; font-weight: 500; font-family: inherit; fill: var(--primary-text-color); paint-order: stroke; stroke: var(--co2-card); stroke-width: 5px; stroke-linejoin: round; }
.win-edge { stroke: var(--primary-color); stroke-width: 1; }
.win-grip { fill: var(--primary-color); cursor: ew-resize; }
.fit { fill: none; stroke: var(--co2-fit); stroke-width: 2; stroke-dasharray: 6 5; }
.cross { stroke: var(--secondary-text-color); stroke-width: 1; pointer-events: none; }
.tip { position: absolute; pointer-events: none; background: var(--card-background-color); border: 1px solid var(--divider-color); border-radius: 8px; padding: 8px 12px; font-size: 12px; min-width: 176px; box-shadow: 0 2px 8px rgba(0, 0, 0, .16); z-index: 2; }
.tip b { display: block; margin-bottom: 4px; }
.tip span { display: flex; align-items: center; gap: 8px; }
.tip i { width: 12px; height: 3px; border-radius: 2px; flex: none; }
.tip i.w { background: var(--co2-wind); }
.tip em { font-style: normal; margin-left: auto; padding-left: 8px; font-variant-numeric: tabular-nums; }
.g { width: 10px; height: 10px; border-radius: 50%; flex: none; display: inline-block; }
.g.detected { background: var(--primary-color); }
.g.no_decay { border: 1.5px solid var(--co2-mark); }
.g.no_readings { height: 2px; border-radius: 1px; background: var(--co2-mark); }
.legend { display: flex; flex-wrap: wrap; gap: 4px 20px; padding: 0 16px 8px; }
.lg { display: inline-flex; align-items: center; gap: 8px; min-height: 24px; text-align: left; }
.lg i { width: 14px; height: 3px; border-radius: 2px; flex: none; }
.lg[aria-pressed=false] { color: var(--disabled-text-color); text-decoration: line-through; }
.wait { display: grid; place-items: center; }
.spinner { width: 40px; height: 40px; border-radius: 50%; border: 4px solid var(--co2-control-fill); border-top-color: var(--primary-color); }
@keyframes co2-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: no-preference) {
  .spin .ic, .spinner { animation: co2-spin 1s linear infinite; }
}
`;

export const panelStyles = `${base}
:host { min-height: 100vh; background: var(--primary-background-color); }
.top { position: sticky; top: 0; z-index: 4; height: calc(56px + var(--safe-area-inset-top, 0px)); padding: var(--safe-area-inset-top, 0px) 12px 0 24px; display: flex; align-items: center; gap: 4px; background: var(--co2-card); border-bottom: 1px solid var(--divider-color); }
.top h1 { font-size: 20px; line-height: 28px; flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.top .pick { width: 200px; margin-right: 8px; }
.ib { width: 40px; height: 40px; border-radius: 50%; display: grid; place-items: center; color: var(--primary-text-color); flex: none; }
.ib:not(:disabled):hover { background: var(--co2-control-fill); }
.ib:disabled { color: var(--disabled-text-color); }
.page { padding: 16px 24px 32px; max-width: 1288px; margin: 0 auto; display: flex; flex-direction: column; gap: 16px; }

.bar { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.bar .push { margin-left: auto; }
.pills { display: flex; gap: 8px; }
.chip { min-height: 32px; padding: 0 12px; border-radius: 8px; border: 1px solid var(--divider-color); display: inline-flex; align-items: center; gap: 8px; white-space: nowrap; font-weight: 500; background: var(--card-background-color); }
.chip:hover { background: var(--co2-control-fill); }
.chip[aria-pressed=true] { background: var(--co2-primary-tint); border-color: var(--co2-primary-line); color: var(--co2-primary-ink); }
.datenav { display: flex; align-items: center; font-weight: 500; white-space: nowrap; }
.datenav.custom { gap: 8px; }
.sw { display: inline-flex; align-items: center; gap: 10px; white-space: nowrap; min-height: 32px; }
.sw i { width: 36px; height: 20px; border-radius: 10px; background: var(--disabled-text-color); position: relative; flex: none; }
.sw i b { position: absolute; width: 14px; height: 14px; border-radius: 50%; background: var(--text-primary-color); top: 3px; left: 3px; }
.sw[aria-checked=true] i { background: var(--primary-color); }
.sw[aria-checked=true] i b { left: 19px; }
.field { height: 40px; border: 1px solid var(--divider-color); border-radius: 8px; background: var(--card-background-color); padding: 0 10px; display: flex; align-items: center; gap: 6px; }
.field input { border: 0; background: none; outline: 0; width: 100%; min-width: 0; padding: 0; font-variant-numeric: tabular-nums; }
.field:focus-within { border-color: var(--primary-color); box-shadow: inset 0 0 0 1px var(--primary-color); }
.field > span { color: var(--secondary-text-color); white-space: nowrap; }
.pick { position: relative; display: block; height: 36px; border: 1px solid var(--divider-color); border-radius: 8px; }
.pick select { appearance: none; -webkit-appearance: none; border: 0; background: none; width: 100%; height: 34px; padding: 0 26px 0 10px; border-radius: 8px; text-overflow: ellipsis; cursor: pointer; }
.pick select option { background: var(--card-background-color); color: var(--primary-text-color); }
.pick .ic { position: absolute; right: 4px; top: 8px; color: var(--secondary-text-color); pointer-events: none; }
.pick.off select { color: var(--secondary-text-color); }

.card { background: var(--co2-card); border: var(--ha-card-border-width, 1px) solid var(--co2-border); border-radius: var(--ha-card-border-radius, 12px); box-shadow: var(--ha-card-box-shadow, none); min-width: 0; }
.card-h { display: flex; align-items: center; gap: 12px; padding: 16px 16px 12px; }
.card-h h2 { font-size: 20px; line-height: 28px; flex: 1; }
.card-h .grow { flex: 1; min-width: 0; }
.setup { padding: 48px 24px; display: grid; justify-items: center; gap: 12px; text-align: center; }
.setup > .ic { width: 48px; height: 48px; color: var(--state-icon-color); }
.setup h2 { font-size: 20px; line-height: 28px; }
.setup p { max-width: 52ch; }
.kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 16px; }
.kpis.avg { grid-template-columns: 1fr 1fr 2fr 1.35fr; }
.kpi { padding: 14px 16px 16px; display: flex; flex-direction: column; text-align: left; }
.kpi-h { display: flex; justify-content: space-between; align-items: center; color: var(--secondary-text-color); font-weight: 500; min-height: 24px; gap: 8px; }
.kpi-h .ic { color: var(--state-icon-color); }
.v { font-size: 28px; line-height: 36px; margin-top: 6px; white-space: nowrap; }
.v small { font-size: 16px; color: var(--secondary-text-color); margin-left: 4px; }
.v small.pre { margin: 0 6px 0 0; }
.kpi-s { font-size: 12px; line-height: 16px; color: var(--secondary-text-color); margin-top: 2px; }
.kpi .field { margin-top: 8px; }
.kpi .btn { align-self: flex-start; margin: 6px 0 -6px -12px; }
.stale { opacity: .55; }
.foot { border-top: 1px solid var(--divider-color); margin-top: 8px; padding: 12px 16px; display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.foot + .foot { margin-top: 0; }
.foot .field { height: 32px; min-width: 92px; }
.foot .err { color: var(--error-color); }
.txt { flex: 1 1 260px; min-width: 0; }
.txt b, .txt span { display: block; overflow-wrap: anywhere; }
.acts { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; margin-left: auto; }
.detail > .ic { color: var(--state-icon-color); }
.doubt > .ic { color: var(--co2-warn-ink); }
.more-windows { display: flex; flex-wrap: wrap; gap: 8px; }

.strip { display: block; padding: 12px 16px; }
.lane-h { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 2px 16px; margin-bottom: 8px; font-size: 12px; line-height: 16px; }
.key { display: inline-flex; flex-wrap: wrap; gap: 2px 14px; font-size: 12px; line-height: 16px; color: var(--secondary-text-color); }
.key > span { display: inline-flex; align-items: center; gap: 6px; }
.week { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 4px; }
.day { min-width: 0; min-height: 56px; border-radius: 8px; padding: 5px 2px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; text-align: center; box-shadow: inset 0 0 0 1px transparent; }
.day small { font-size: 12px; line-height: 16px; color: var(--secondary-text-color); white-space: nowrap; }
.day .val { display: flex; align-items: center; gap: 6px; font-size: 16px; line-height: 20px; font-weight: 500; color: var(--co2-primary-ink); font-variant-numeric: tabular-nums; }
.day .why { display: flex; align-items: center; justify-content: center; gap: 5px; min-height: 20px; font-size: 12px; line-height: 14px; color: var(--secondary-text-color); }
.day.detected { background: var(--co2-primary-tint); }
.day.no_decay { background: var(--co2-control-fill); }
.day.no_readings { outline: 1px dashed var(--divider-color); outline-offset: -1px; }
.day:hover { box-shadow: inset 0 0 0 1px var(--co2-primary-line); }
.day[aria-pressed=true] { box-shadow: inset 0 0 0 2px var(--primary-color); }
.day.no_decay[aria-pressed=true], .day.no_readings[aria-pressed=true] { box-shadow: inset 0 0 0 2px var(--secondary-text-color); }
.day:focus-visible, .cell:focus-visible { outline: 2px solid var(--primary-color); outline-offset: 2px; }
.aligned { padding: 2px 0 12px; }
.week.aligned { gap: 0; }
.week.aligned .day { margin: 0 2px; }
.bars, .dates, .cov { display: grid; }
.cell { height: 36px; min-width: 0; padding: 4px 1.5px; display: flex; align-items: center; border-radius: 6px; }
.cell i { display: block; width: 100%; height: 100%; border-radius: 4px; }
.cell.detected i { background: var(--primary-color); }
.cell.no_decay i { border: 1.5px solid var(--co2-mark); }
.cell.no_readings i { height: 2px; border-radius: 1px; background: var(--co2-mark); }
.cell:hover { background: var(--co2-control-fill); }
.cell[aria-pressed=true] { box-shadow: 0 0 0 2px var(--primary-text-color); }
.dates { font-size: 12px; line-height: 16px; margin: 2px 0 8px; color: var(--secondary-text-color); font-variant-numeric: tabular-nums; }
.dates span { width: 0; justify-self: center; display: flex; justify-content: center; white-space: nowrap; }
.cal { display: grid; grid-template-columns: repeat(auto-fill, minmax(56px, 1fr)); gap: 4px; }
.cal.long { max-height: 320px; overflow-y: auto; padding: 2px; }
.cal .day { min-height: 48px; gap: 0; }
.cal .val { font-size: 14px; }
.lane { padding: 0 0 12px; }
.lane .lane-h { margin: 0 16px 4px; }
.lane p { margin: 8px 16px 0; font-size: 12px; line-height: 16px; }
.cov span { padding: 0 1.5px; min-width: 0; height: 12px; display: flex; align-items: center; }
.cov i { display: block; width: 100%; height: 100%; border-radius: 3px; overflow: hidden; }
.cov u { display: block; height: 100%; background: var(--secondary-text-color); }
.cov .full i { background: var(--secondary-text-color); }
.cov .part i { border: 1px solid var(--co2-mark); }
.cov .gone i { height: 2px; background: var(--co2-mark); }
.cov-key i { width: 14px; height: 10px; border-radius: 2px; }
.cov-key .full { background: var(--secondary-text-color); }
.cov-key .part { border: 1px solid var(--co2-mark); background: linear-gradient(90deg, var(--secondary-text-color) 40%, transparent 40%); }
.cov-key .gone { height: 2px; background: var(--co2-mark); }
.formula { margin-left: auto; font-variant-numeric: tabular-nums; }
.dash { display: inline-block; width: 22px; border-top: 2px dashed var(--co2-fit); vertical-align: 4px; margin-right: 8px; }

table { width: 100%; border-collapse: collapse; }
th { text-align: left; font-weight: 500; font-size: 12px; color: var(--secondary-text-color); height: 40px; padding: 0 12px; border-bottom: 1px solid var(--divider-color); white-space: nowrap; }
td { height: 52px; padding: 0 12px; border-bottom: 1px solid var(--divider-color); font-variant-numeric: tabular-nums; }
tr:last-child td { border-bottom: 0; }
th:first-child, td:first-child { padding-left: 16px; }
th:last-child, td:last-child { padding-right: 16px; }
.r { text-align: right; }
.c-sw { width: 48px; }
.c-act { width: 124px; }
tr.pickable { cursor: pointer; }
tr.pickable:hover { background: var(--co2-control-fill); }
tr.on { background: var(--co2-primary-tint); }
tr.off td { color: var(--disabled-text-color); }
.name { font-weight: 500; text-align: left; }
.swatch { width: 40px; height: 40px; margin: 0 -10px; display: grid; place-items: center; border-radius: 50%; }
.swatch i { width: 16px; height: 16px; border-radius: 4px; border: 2px solid; }
.bar-t { display: block; height: 8px; border-radius: 4px; background: var(--co2-control-fill); }
.bar-t i { display: block; height: 8px; border-radius: 4px; background: var(--primary-color); }

.rng { display: grid; grid-template-columns: auto 1fr auto; gap: 4px 10px; align-items: center; font-size: 12px; line-height: 16px; margin-top: 4px; color: var(--secondary-text-color); }
.rng .t { position: relative; height: 8px; border-radius: 4px; background: var(--co2-control-fill); }
.rng .t i { position: absolute; top: 0; height: 8px; border-radius: 4px; background: var(--co2-primary-line); }
.rng .t.a i { background: var(--primary-color); }
.rng .t b { position: absolute; top: -2px; width: 3px; height: 12px; border-radius: 2px; background: var(--primary-text-color); margin-left: -1px; }
.rng strong { color: var(--primary-text-color); font-variant-numeric: tabular-nums; }
.two { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; align-items: stretch; }
.two.single { grid-template-columns: minmax(0, 1fr); }

.windy { display: flex; flex-direction: column; }
.cmp { display: grid; grid-template-columns: 1fr 1fr; gap: 0 24px; padding: 0 16px 12px; }
.cmp h3 { font-size: 14px; font-weight: 500; display: flex; align-items: center; gap: 8px; margin-bottom: 4px; }
.cmp h3 .ic { color: var(--state-icon-color); }
.cmp dl { margin: 0; display: grid; grid-template-columns: 1fr auto; font-variant-numeric: tabular-nums; }
.cmp dt { color: var(--secondary-text-color); padding: 5px 0; }
.cmp dd { margin: 0; text-align: right; padding: 5px 0; }
.scatter { padding: 0; margin: 0 16px; flex: 1; }
.scatter svg { display: block; }
.dot { fill: var(--disabled-text-color); stroke: var(--co2-card); stroke-width: 2; }
.dot.on { fill: var(--primary-color); }
.hit { fill: transparent; }
.note { display: flex; gap: 10px; padding: 12px 16px; border-top: 1px solid var(--divider-color); }
.note .ic { color: var(--state-icon-color); }
.note p { max-width: 90ch; }

.scn[aria-pressed=true] { border-color: var(--primary-color); box-shadow: inset 0 0 0 1px var(--primary-color); }
.hscroll { overflow-x: auto; }
.sched td, .sched th { padding: 0 6px; }
.sched td:first-child, .sched th:first-child { padding-left: 16px; }
.sched td:last-child { padding-right: 10px; }
.sched td { height: 48px; }
.sched th { vertical-align: middle; height: 108px; }
.sched .person { min-width: 184px; }
.sched td b { white-space: nowrap; }
.who { display: grid; grid-template-columns: 1fr 28px; gap: 6px 4px; padding: 10px 0; font-size: 14px; color: var(--primary-text-color); }
.who > span { line-height: 28px; }
.who .two2 { grid-column: 1 / -1; display: grid; gap: 6px; }
.profiles .two2 { grid-template-columns: 1fr 78px; }
.more[aria-expanded=true] .ic { transform: rotate(180deg); }
.help { padding: 0 16px 12px; font-size: 12px; line-height: 16px; max-width: 100ch; }
.who .field { height: 36px; font-weight: 400; }
.mini { width: 28px; height: 28px; border-radius: 50%; display: grid; place-items: center; color: var(--secondary-text-color); }
.mini:hover { background: var(--co2-control-fill); }
.time { height: 36px; width: 96px; justify-content: center; }
.time input { text-align: center; }
.time input::-webkit-calendar-picker-indicator { display: none; }
.time.bad { border-color: var(--error-color); }
.adds { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; padding: 4px 8px 8px; }
.adds .err { color: var(--error-color); padding: 0 8px; }
.total { border-top: 1px solid var(--divider-color); padding: 12px 16px; display: flex; align-items: center; gap: 12px 28px; flex-wrap: wrap; }
.total div { font-size: 12px; line-height: 16px; color: var(--secondary-text-color); }
.total div b { display: block; font-size: 20px; line-height: 28px; font-weight: 400; color: var(--primary-text-color); white-space: nowrap; }
.total .end { margin-left: auto; }
.prof { padding: 0 16px 4px; min-height: 120px; }
.prof svg { display: block; }
.bar-fill, .prof .bar { fill: var(--primary-color); }
.calc { display: grid; grid-template-columns: 300px minmax(0, 1fr); }
.calc .in { padding: 0 16px 16px; display: grid; gap: 10px; align-content: start; border-right: 1px solid var(--divider-color); }
.calc td { height: 72px; }
.calc td.r { white-space: nowrap; }
.in label { display: grid; grid-template-columns: 1fr 112px; align-items: center; }
.in .field { height: 36px; }
.in .out { display: flex; justify-content: space-between; padding-top: 4px; font-weight: 500; }
.src { display: block; font-size: 12px; line-height: 16px; color: var(--secondary-text-color); }

.li { display: grid; grid-template-columns: 40px 1fr auto 40px; align-items: center; gap: 0 8px; min-height: 64px; padding: 6px 8px; border-top: 1px solid var(--divider-color); font-variant-numeric: tabular-nums; }
.li.three { grid-template-columns: 40px 1fr auto; padding-right: 16px; }
.li.rates { grid-template-columns: 1fr auto auto; gap: 0 20px; padding: 8px 16px; }
.li.off { color: var(--disabled-text-color); }
.li .swatch { margin: 0; }
.li .name { display: block; }
.li span.sec { font-size: 12px; line-height: 16px; display: block; }
.li.on { background: var(--co2-primary-tint); }
.li .val { text-align: right; font-size: 16px; white-space: nowrap; }
.li .val small { font-size: 12px; color: var(--secondary-text-color); }
.li .ib:not(:disabled) { color: var(--co2-primary-ink); }
.slot { border-top: 1px solid var(--divider-color); padding: 10px 12px; display: grid; gap: 8px; }
.slot-h { display: flex; align-items: center; gap: 10px; }
.slot-h b { margin-left: auto; }
.slot-g { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.slot-g .src { margin-bottom: 2px; }
.ppl { display: grid; gap: 8px; padding: 8px 12px 12px; }
.ppl > div { display: grid; grid-template-columns: 1fr 78px 32px; gap: 8px; align-items: center; }
.ppl.profiles > div { grid-template-columns: 1fr 104px 78px 32px; }
.ppl .field { height: 36px; }

.mobile .top { padding-left: 4px; padding-right: 4px; }
.mobile .top .pick { width: 132px; margin-right: 0; }
.mobile .page { padding: 12px 12px 24px; gap: 12px; }
.mobile .bar { gap: 8px; }
.mobile .seg { width: 100%; }
.mobile .seg button { flex: 1; padding: 0 6px; }
.mobile .bar .push { margin-left: 0; width: 100%; }
.mobile .pills { width: 100%; }
.mobile .pills .chip { flex: 1; justify-content: center; }
.mobile .datenav { width: 100%; justify-content: space-between; }
.mobile .datenav .field { flex: 1; }
.mobile .kpis, .mobile .kpis.avg { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.mobile .kpi { padding: 10px 12px 12px; }
.mobile .v { font-size: 24px; line-height: 32px; }
.mobile .v small { font-size: 14px; }
.mobile .wide { grid-column: 1 / -1; }
.mobile .chart { margin: 0 4px 0 0; }
.mobile .scatter { margin: 0 12px; }
.mobile .legend { gap: 0 16px; }
.mobile .lg { min-height: 32px; }
.mobile .card-h h2 { font-size: 18px; }
.mobile .more { padding: 0 4px; }
.mobile .alert.info { flex-wrap: wrap; justify-content: flex-end; }
.mobile .alert.info > span { flex-basis: calc(100% - 40px); }
.mobile .strip { padding: 12px; }
.mobile .week { gap: 3px; }
.mobile .day .val { font-size: 14px; }
.mobile .cal { grid-template-columns: repeat(6, minmax(0, 1fr)); }
.mobile .acts { width: 100%; justify-content: flex-end; }
.mobile .doubt .txt, .mobile .detail > .ic + .txt { flex-basis: calc(100% - 40px); }
.mobile .formula { margin-left: 0; }
.mobile .two, .mobile .calc { grid-template-columns: minmax(0, 1fr); gap: 12px; }
.mobile .calc { gap: 0; }
.mobile .calc .in { border-right: 0; }
.mobile .cmp { gap: 0 20px; font-size: 12px; }
.mobile .total { gap: 12px 18px; }
.mobile .total .end { width: 100%; }
`;

export const cardStyles = `${base}
:host { height: 100%; }
ha-card { display: flex; flex-direction: column; height: 100%; overflow: hidden; }
.head { display: flex; align-items: center; gap: 10px; padding: 10px 10px 8px; }
.round { width: 36px; height: 36px; border-radius: 50%; display: grid; place-items: center; background: var(--co2-primary-tint); color: var(--co2-primary-ink); flex: none; }
.head div { flex: 1; min-width: 0; }
.head b { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.head div span { font-size: 12px; line-height: 16px; display: block; }
.age { white-space: nowrap; }
.age[data-tier="aging"], .age[data-tier="stale"] { color: var(--co2-warn-ink); font-weight: 500; }
.badge { min-height: 28px; border-radius: 14px; border: 1px solid var(--divider-color); padding: 0 10px; display: inline-flex; align-items: center; gap: 4px; font-size: 12px; font-weight: 500; white-space: nowrap; }
.badge.q { padding-left: 6px; }
.modes { padding: 4px 12px 10px; }
.modes .seg button { flex: 1; }
.m3 { display: grid; grid-template-columns: 1fr 1fr 1.25fr; padding: 4px 16px 8px; gap: 12px; }
.m3 span { font-size: 12px; line-height: 16px; display: block; }
.m3 b { font-weight: 400; font-size: 24px; line-height: 32px; white-space: nowrap; }
.m3 small { font-size: 12px; margin-left: 3px; color: var(--secondary-text-color); }
.legend { gap: 0 14px; }
.chart { margin: 0 4px 8px 0; }
.chart.spark { margin: 4px 0 0; }
.cap { font-size: 12px; line-height: 16px; padding: 4px 16px 12px; display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0 12px; }
.chart + .cap { margin-top: -4px; }
.chart.spark + .cap { margin-top: 0; }
.why { padding: 0 16px 12px; font-size: 12px; line-height: 16px; }
.why b { color: var(--primary-text-color); }
.days { border-top: 1px solid var(--divider-color); margin-top: auto; min-height: 48px; padding: 6px 16px; display: flex; align-items: center; justify-content: space-between; gap: 12px; color: inherit; text-decoration: none; }
.days:hover { background: var(--co2-control-fill); }
.days:focus-visible { outline-offset: -2px; }
.days + .foot { margin-top: 0; }
.dots { display: flex; gap: 8px; }
.dots > span { display: grid; justify-items: center; align-items: center; grid-template-rows: 14px 14px; width: 14px; }
.dots small { font-size: 11px; line-height: 14px; color: var(--secondary-text-color); }
.none { padding: 12px 16px; }
.alert { margin: 0 12px 8px; }
.foot { border-top: 1px solid var(--divider-color); margin-top: auto; padding: 4px 8px; }
`;

export const editorStyles = `${base}
.form { display: grid; gap: 16px; padding: 8px 0; }
label { display: grid; gap: 4px; }
label > span { font-weight: 500; }
label > small { font-size: 12px; line-height: 16px; color: var(--secondary-text-color); }
input, select { width: 100%; height: 48px; padding: 0 12px; border-radius: 8px; border: 1px solid var(--divider-color); background: var(--card-background-color); }
input:focus, select:focus { outline: 2px solid var(--primary-color); outline-offset: -1px; }
`;
