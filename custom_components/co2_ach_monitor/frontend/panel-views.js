/* Markup for the three panel screens. Views read panel state and never change it. */

import { chartMargins, dayStep } from "./chart.js";
import { icon } from "./icons.js";
import {
  HOUR,
  PRESETS,
  averageAch,
  baselineDoubt,
  esc,
  hasData,
  heatLoss,
  isFall,
  isNum,
  lastValue,
  measuredDelta,
  median,
  quality,
  reasonName,
  skipText,
  timeMean,
} from "./helpers.js";

const kpi = (title, glyph, value, sub, cls = "", tip = "") =>
  `<div class="card kpi ${cls}"${tip ? ` title="${tip}"` : ""}><div class="kpi-h">${title}${icon(glyph)}</div><div class="v">${value}</div><div class="kpi-s">${sub}</div></div>`;

const swatch = (p, room) => {
  const on = !p.hiddenRooms.has(room.id);
  return `<button class="swatch" data-act="toggle" data-id="${esc(room.id)}" aria-pressed="${on}" aria-label="Show ${esc(room.name)} on chart"><i style="border-color:${room.color};background:${on ? room.color : "transparent"}"></i></button>`;
};

/** Native selects keep working on touch screens and with assistive technology. */
const select = (value, options, attrs, label, cls = "") =>
  `<span class="pick ${cls}"><select ${attrs} data-value="${esc(value)}" aria-label="${esc(label)}">${options
    .map(([id, text]) => `<option value="${esc(id)}" ${id === value ? "selected" : ""}>${esc(text)}</option>`)
    .join("")}</select>${icon("chevron-down", "s")}</span>`;

const plain = (value, digits) => (isNum(value) ? String(Number(value.toFixed(digits))) : "");

export function panelView(p) {
  return `${header(p)}<main class="page">${p.error ? errorBanner(p) : ""}${body(p)}</main>`;
}

function body(p) {
  if (p.unconfigured) return setupCard(p);
  if (!p.config) return p.error ? "" : `<div class="wait" data-key="boot" style="height:320px" role="status" aria-label="Loading"><div class="spinner"></div></div>`;
  return toolbar(p) + coverageNotice(p) + offsetNotice(p) + { decay, average, occupants }[p.mode](p) + modelCredit(p);
}

/** One small room without a whole-home volume: the building figures probably cover too little air. */
function coverageNotice(p) {
  const { fmt, config } = p;
  if (!config.partial_coverage_warning) return "";
  return `<div class="alert info" role="note" data-key="coverage">${icon("information-outline")}<span><b>Results cover ${volumeText(fmt, config.effective_volume_m3)} only.</b> Average ACH and ventilation heat loss use the volume of your one monitored room. If its sensor represents the whole home, ${
    p.isAdmin ? "enter" : "ask an administrator to enter"
  } <b>Whole-home air volume</b> in Settings.</span>${p.isAdmin ? '<button class="btn text sm" data-act="settings">Open settings</button>' : ""}</div>`;
}

/** The outdoor level reads above the lowest indoor readings, so one of the two sources is probably off. */
function offsetNotice(p) {
  const { fmt, config } = p;
  const data = p[p.mode]?.data;
  if (!data?.baseline_offset_warning) return "";
  const source = data.baseline_source === "open_meteo" ? "The Open-Meteo model" : "Your outdoor sensor";
  const fix =
    config.baseline_ppm < data.baseline_ppm
      ? `, or ${p.isAdmin ? "switch" : "ask an administrator to switch"} <b>Outdoor CO₂ source</b> to the fixed fallback (${fmt.num(config.baseline_ppm)} ppm)`
      : "";
  return `<div class="alert info warn" role="note" data-key="offset">${icon("alert-circle-outline")}<span><b>${source} (${fmt.num(data.baseline_ppm)} ppm) reads higher than your lowest indoor readings (${fmt.num(data.indoor_floor_ppm)} ppm).</b> This can inflate Average ACH. Check the calibration of your indoor sensor${config.rooms.length === 1 ? "" : "s"} outdoors${fix}. <b>Refine</b> in the Decay view fits its own baseline.</span>${p.isAdmin ? '<button class="btn text sm" data-act="settings">Open settings</button>' : ""}</div>`;
}

/** Credit required wherever model readings contribute, including to single days of a fallback period. */
function modelCredit(p) {
  const data = p[p.mode]?.data;
  return data?.outdoor_co2_mode === "open_meteo" && hasData(data.outdoor_co2)
    ? '<p class="src" data-key="credit">Air quality data by Open-Meteo.com (Copernicus CAMS)</p>'
    : "";
}

const volumeText = (fmt, volume) => `${fmt.num(volume, volume % 1 ? 1 : 0)} m³`;

const coverageText = ({ fmt, config }) =>
  `${volumeText(fmt, config.building_volume_m3)} building · ${volumeText(fmt, config.room_volume_total_m3)} monitored`;

/** Where the outdoor level comes from. Coverage is rounded down so 24.9% never reads as enough. */
function baselineText({ fmt, config }, data) {
  if (!data) return config.outdoor_co2_mode === "fallback" ? `Fallback ${fmt.num(config.baseline_ppm)} ppm` : "Loading…";
  const level = `${fmt.num(data.baseline_ppm)} ppm`;
  const covered = Math.floor(data.outdoor_coverage_pct ?? 0);
  const percent = `${fmt.num(covered)}%`;
  if (data.baseline_source === "outdoor_sensor") return `${level} · Outdoor sensor (${percent} coverage)`;
  if (data.baseline_source === "open_meteo") return `${level} · Open-Meteo model (${percent} coverage)`;
  const reason = {
    sensor: `Outdoor sensor too sparse (${percent} coverage)`,
    open_meteo: covered ? `Open-Meteo coverage too low (${percent})` : "Open-Meteo unavailable",
  }[data.outdoor_co2_mode];
  return `Fallback ${level} · ${reason || "No outdoor sensor"}`;
}

function header(p) {
  const entries = p.config?.entries || [];
  return `<header class="top">${p.narrow ? `<button class="ib" data-act="menu" aria-label="Menu">${icon("menu")}</button>` : ""}<h1>CO2 ACH Monitor</h1>${
    entries.length > 1
      ? select(p.config.entry_id, entries.map((e) => [e.entry_id, e.name]), 'data-field="entry"', "Building")
      : ""
  }<button class="ib ${p.busy ? "spin" : ""}" data-act="refresh" aria-label="Refresh" title="Refresh" aria-busy="${p.busy}">${icon("refresh")}</button>${
    p.isAdmin ? `<button class="ib" data-act="settings" aria-label="Settings" title="Settings">${icon("cog")}</button>` : ""
  }</header>`;
}

const errorBanner = (p) =>
  `<div class="alert" role="alert" data-key="error">${icon("alert-circle-outline")}<span>${esc(p.error)}</span><button class="btn text sm" data-act="refresh">Retry</button><button class="mini" data-act="dismiss" aria-label="Dismiss">${icon("close", "s")}</button></div>`;

const setupCard = (p) =>
  `<section class="card setup" data-key="setup">${icon("molecule-co2")}<h2>No CO₂ sensors configured</h2><p class="sec">${
    p.isAdmin
      ? "Add at least one room with a CO₂ sensor and its volume to measure air change rates."
      : "Ask an administrator to add rooms and their CO₂ sensors."
  }</p>${p.isAdmin ? '<button class="btn solid" data-act="settings">Configure sensors</button>' : ""}</section>`;

function toolbar(p) {
  const modes = [
    ["decay", "Decay"],
    ["average", "Average"],
    ["occupants", p.mobile ? "Occupants" : "Occupants &amp; Heat Loss"],
  ];
  const seg = `<div class="seg" role="group" aria-label="Mode">${modes
    .map(([id, text]) => `<button data-act="mode" data-id="${id}" aria-pressed="${p.mode === id}">${text}</button>`)
    .join("")}</div>`;
  if (p.mode === "occupants") return `<div class="bar">${seg}</div>`;
  const slot = p[p.mode];
  const [start, end] = slot.pending || p.shownRange();
  const day = (index, ms, label) =>
    `<label class="field"><input type="date" data-field="custom" data-id="${index}" value="${p.fmt.inputValue(ms, "date")}" max="${p.fmt.inputValue(Date.now(), "date")}" aria-label="${label}"></label>`;
  const nav =
    slot.kind === "custom"
      ? `<div class="datenav custom">${day(0, start, "From day")}–${day(1, end - 1, "To day")}</div>`
      : `<div class="datenav"><button class="ib" data-act="shift" data-id="-1" aria-label="Earlier">${icon("chevron-left")}</button><span>${esc(p.fmt.days(start, end, true))}</span><button class="ib" data-act="shift" data-id="1" aria-label="Later" ${p.atNow(end) ? "disabled" : ""}>${icon("chevron-right")}</button></div>`;
  return `<div class="bar">${seg}<div class="push">${nav}</div><div class="pills" role="group" aria-label="Range">${["24h", "7d", "30d", "custom"]
    .map((id) => `<button class="chip" data-act="range" data-id="${id}" aria-pressed="${slot.kind === id}">${id === "custom" ? "Custom" : id}</button>`)
    .join("")}</div></div>`;
}

function chartCard(p, foot = "") {
  const data = p[p.mode].data;
  const daily = p.mode === "average" && data?.daily;
  const height = p.mobile ? 300 : 380;
  const legend = p.config.rooms
    .map(
      (room) =>
        `<button class="lg" data-act="toggle" data-id="${esc(room.id)}" aria-pressed="${!p.hiddenRooms.has(room.id)}"><i style="background:${room.color}"></i>${esc(room.name)}</button>`
    )
    .join("");
  return `<section class="card" data-key="chart-card"><div class="card-h"><h2>CO₂ concentration${daily ? '<span class="src">Daily mean</span>' : ""}</h2>${
    p.config.wind_speed_entity
      ? `<button class="sw" role="switch" aria-checked="${p.showWind}" data-act="wind"><i><b></b></i>Wind speed</button>`
      : ""
  }</div><div class="legend">${legend}</div>${
    data
      ? `<div class="chart" id="chart" data-host data-key="chart" style="height:${height}px"></div>`
      : `<div class="wait" data-key="chart-wait" style="height:${height}px" role="status" aria-label="Loading chart">${p.busy ? '<div class="spinner"></div>' : ""}</div>`
  }${foot}</section>`;
}

/* ---------- Screen 1 ---------- */

function decay(p) {
  const { fmt, config } = p;
  const data = p.decay.data;
  const sum = p.fitSummary();
  const q = isNum(sum.r2) ? quality(sum.r2) : null;
  const cls = p.fitting ? "stale" : "";
  const none = "–";
  const status = !data ? "Loading…" : p.fitting ? "Fitting…" : emptyStatus(p);
  const deltaT = data && measuredDelta(config, data);
  const design = config.design_delta_t_k;
  const watts = (k) => fmt.num(heatLoss(sum.ach, data.total_volume_m3, k));
  const heatSub = !sum.count
    ? ""
    : isNum(deltaT)
      ? `${watts(deltaT)} W at ${fmt.num(deltaT)} K mean ΔT · ${watts(design)} W at ${fmt.num(design)} K design`
      : `${watts(design)} W at ${fmt.num(design)} K design ΔT`;
  const tiles = [
    kpi(
      p.mobile ? "Air change rate" : "Decay air change rate",
      "air-filter",
      sum.count ? `${fmt.num(sum.ach, 2)}<small>ACH</small>` : none,
      sum.count
        ? p.inspecting
          ? "Skipped fall, not counted"
          : `Median of ${sum.count} room${sum.count === 1 ? "" : "s"}, ${esc(fmt.day(p.selection[1]))}`
        : status,
      cls
    ),
    kpi(
      "Fitted baseline",
      "format-vertical-align-bottom",
      sum.count ? `${fmt.num(sum.baseline)}<small>ppm</small>` : none,
      baselineText(p, data),
      cls
    ),
    kpi(
      "Fit quality",
      "chart-bell-curve",
      q ? `<small class="pre">R²</small>${fmt.num(sum.r2, 3)}` : none,
      q ? `<span class="q ${q.cls}">${icon(q.icon)}${q.text}</span>` : "",
      cls
    ),
    kpi(
      p.mobile ? "Vent. heat loss" : "Ventilation heat loss",
      "radiator",
      sum.count ? `${fmt.num(sum.wattsPerKelvin, 1)}<small>W/K</small>` : none,
      heatSub && `${heatSub}<span class="src">Excludes fabric loss</span>`,
      cls,
      "Air-change heat loss only — excludes fabric loss through walls, roof, windows, and floor"
    ),
  ];
  return `<div class="kpis">${tiles.join("")}</div>${chartCard(p, data ? decayFoot(p) : "")}<section class="card" data-key="decay-rooms"><div class="card-h"><h2>Decay by room</h2></div>${decayRooms(p)}</section>`;
}

/** Without a fit the first tile still says where the last rate can be found. */
function emptyStatus(p) {
  const last = p.selection ? null : p.skipped()?.last;
  if (p.detected) return "No single room had a clean fit";
  if (p.decay.kind !== "24h" && !p.selection && p.activeDay()) return `No decay on ${esc(p.fmt.day(p.activeDay().start_ms))}`;
  return last && isNum(last.room_median_ach)
    ? `Last: ${p.fmt.num(last.room_median_ach, 2)} ACH, ${esc(p.fmt.day(last.end_ms))}`
    : "No decay in this window";
}

function decayFoot(p) {
  return p.decay.kind === "24h"
    ? skipNotice(p) + windowControls(p) + doubtHint(p) + weekStrip(p)
    : dayStrip(p) + dayDetail(p) + doubtHint(p) + monthTally(p) + windowControls(p);
}

/* ---------- Day marks: filled for a decay, hollow for none, a dash without readings ---------- */

const mark = (status) => `<i class="g ${status}"></i>`;
const markKey = `<span class="key"><span>${mark("detected")}Decay</span><span>${mark("no_decay")}No decay</span><span>${mark("no_readings")}No readings</span></span>`;

/** A fall counts on the day it ends, so an earlier day must not claim that CO₂ hardly fell. */
const endsLater = (p, row) =>
  row.reason === "small_drop" && !isFall(row.candidate, p.config)
    ? p.decay.data.windows.find((w) => w.start_ms < row.end_ms && w.end_ms > row.end_ms)
    : null;

const rowName = (p, row) => (endsLater(p, row) ? "Ended later" : reasonName(row.reason));
const rowReason = (p, row) => {
  const later = endsLater(p, row);
  return later
    ? `The fall that began on this day ended on ${p.fmt.date(later.end_ms)} and counts there.`
    : skipText(row.reason, row.candidate, p.config, p.fmt, row.coverage_pct);
};
const running = (p, row) => row.end_ms < p.fmt.dayStart(row.start_ms, 1);

function rowTitle(p, row, window = row.window) {
  if (window) return isNum(window.room_median_ach) ? `${p.fmt.num(window.room_median_ach, 2)} ACH` : "Decay without a clean room fit";
  return row.status === "no_readings" ? "No readings" : `No decay, ${rowName(p, row).toLowerCase()}`;
}

function windowText(p, w) {
  const { fmt } = p;
  const wind = isNum(w.avg_wind_speed) ? ` Wind ${fmt.num(w.avg_wind_speed, 1)}\u00a0m/s.` : "";
  return `${fmt.span(w.start_ms, w.end_ms)}, ${fmt.num(w.duration_hours, 1)} h. CO₂ fell ${fmt.num(w.drop_ppm)} ppm.${wind}`;
}

const rowText = (p, row) => (row.window ? windowText(p, row.window) : rowReason(p, row));

/** One selectable day. `form` is full (weekday, date and reason), short (weekday) or date. */
function dayCell(p, row, form, active) {
  const { fmt } = p;
  const label = `${fmt.date(row.start_ms)}${running(p, row) ? ", so far" : ""}: ${rowTitle(p, row)}. ${rowText(p, row)}`;
  const attrs = `data-act="day" data-id="${row.start_ms}" data-key="day-${row.start_ms}" aria-pressed="${row === active}" aria-label="${esc(label)}" title="${esc(label)}"`;
  if (form === "bar") return `<button class="cell ${row.status}" ${attrs}><i></i></button>`;
  const full = form === "full";
  const { day } = fmt.parts(row.start_ms);
  const when = full ? `${fmt.weekday(row.start_ms)} ${day}` : form === "short" ? fmt.weekday(row.start_ms) : day === 1 ? fmt.day(row.start_ms) : day;
  const rate = `${full ? mark("detected") : ""}${fmt.num(row.room_median_ach, 2)}`;
  const body = row.window
    ? `<span class="val">${rate}</span>`
    : `<span class="why">${mark(row.status)}${full ? rowName(p, row) : ""}</span>`;
  return `<button class="day ${row.status}" ${attrs}><small>${esc(when)}</small>${body}</button>`;
}

const stripHead = (text) => `<div class="lane-h"><span class="sec">${text}</span>${markKey}</div>`;
const hiddenNote = (p) => (p.hiddenRooms.size ? ", all rooms" : "");

/** The seven days around the one on screen, below the 24-hour chart. */
function weekStrip(p) {
  const rows = p.dayRows;
  if (rows.length < 2) return "";
  const active = p.activeDay();
  const shown = rows.indexOf(active ?? p.rowAt(p.decay.view[1]));
  const end = Math.min(rows.length, Math.max(7, (shown < 0 ? rows.length : shown) + 4));
  const week = rows.slice(Math.max(0, end - 7), end);
  const recent = end === rows.length && p.atNow(p.decay.ctx[1]);
  const title = recent ? `Last ${week.length} days` : esc(p.fmt.days(week[0].start_ms, week.at(-1).end_ms));
  return `<div class="foot strip" data-key="week">${stripHead(`${title}, ACH by day${hiddenNote(p)}`)}<div class="week" role="group" aria-label="Decay by day">${week
    .map((row) => dayCell(p, row, p.mobile ? "short" : "full", active))
    .join("")}</div></div>`;
}

/** Column widths follow each day's length, so cells stay under the chart when clocks change. */
const columns = (p, rows) =>
  rows.map((row) => `minmax(0,${(p.fmt.dayStart(row.start_ms, 1) - row.start_ms) / HOUR}fr)`).join(" ");
const plotInset = (wind) => {
  const { l, r } = chartMargins(wind);
  return `margin-left:${l + 8}px;margin-right:${r + 8}px`;
};
const windShown = (p, points) => p.showWind && p.config.wind_speed_entity && points.length;

/** Date labels every few days, centred under their cells. */
function dateRow(p, rows, grid) {
  const every = dayStep(rows.length);
  return `<div class="dates" style="grid-template-columns:${grid}">${rows
    .map((row, i) => `<span>${i % every ? "" : esc(p.fmt.day(row.start_ms))}</span>`)
    .join("")}</div>`;
}

function dayStrip(p) {
  const rows = p.dayRows;
  if (!rows.length) return "";
  const active = p.activeDay();
  const cells = (form) => rows.map((row) => dayCell(p, row, form, active)).join("");
  const group = 'role="group" aria-label="Decay by day"';
  if (p.alignedDays()) {
    const grid = columns(p, rows);
    const inset = plotInset(windShown(p, p.decay.data.wind_speed));
    if (rows.length <= 10)
      return `<div class="week aligned" data-key="days" ${group} style="${inset};grid-template-columns:${grid}">${cells("full")}</div>`;
    return `<div class="aligned" data-key="bars" style="${inset}"><div class="bars" ${group} style="grid-template-columns:${grid}">${cells("bar")}</div>${dateRow(p, rows, grid)}${markKey}</div>`;
  }
  const head = stripHead(`ACH by day${hiddenNote(p)}`);
  if (rows.length <= 7)
    return `<div class="strip" data-key="days">${head}<div class="week" ${group}>${cells(p.mobile ? "short" : "full")}</div></div>`;
  return `<div class="strip" data-key="calendar">${head}<div class="cal ${rows.length > 45 ? "long" : ""}" ${group}>${cells("date")}</div></div>`;
}

const inspectButton = (p, fall) =>
  isFall(fall, p.config) ? `<button class="btn text sm" data-act="inspect" data-id="${fall.start_ms}">Inspect</button>` : "";

const inspectText = (p) =>
  `${skipText(p.inspecting.reason, p.inspecting, p.config, p.fmt)} It is not counted in any result.`;

/** Every decay of a day that had several. The strip itself opens the latest. */
function dayWindows(p, row) {
  const found = p.decay.data.windows.filter((w) => w.end_ms > row.start_ms && w.end_ms <= row.end_ms);
  if (found.length < 2) return "";
  const { fmt } = p;
  return `<div class="more-windows">${found
    .map(
      (w) =>
        `<button class="chip" data-act="window" data-id="${w.start_ms}" aria-pressed="${w === p.detected}">${esc(`${fmt.span(w.start_ms, w.end_ms)} · ${fmt.num(w.room_median_ach, 2)} ACH`)}</button>`
    )
    .join("")}</div>`;
}

/** Shared by every strip outside the 24-hour view, so touch never depends on hovering. */
function dayDetail(p) {
  const row = p.activeDay();
  if (!row)
    return '<div class="foot" data-key="detail"><span class="sec">Choose a day to see its decay, or why it has none.</span></div>';
  const { fmt } = p;
  const window = p.detected || row.window;
  const title = p.inspecting ? "Skipped fall, not counted" : rowTitle(p, row, window);
  const text = p.inspecting ? inspectText(p) : window ? windowText(p, window) : rowReason(p, row);
  const action = p.inspecting
    ? '<button class="btn text sm" data-act="done">Done</button>'
    : row.window
      ? ""
      : inspectButton(p, row.candidate);
  return `<div class="foot detail" data-key="detail"><div class="txt" aria-live="polite"><b>${esc(fmt.date(row.start_ms))}${running(p, row) ? ", so far" : ""}: ${title}</b><span class="sec">${esc(text)}</span></div>${dayWindows(p, row)}<div class="acts">${action}<button class="btn line sm" data-act="open-day">Open in 24h</button></div></div>`;
}

/** The 24-hour view says why nothing was counted instead of moving to an older decay. */
function skipNotice(p) {
  const { fmt } = p;
  const skip = p.skipped();
  if (p.inspecting)
    return `<div class="foot detail" data-key="notice"><div class="txt" aria-live="polite"><b>Skipped fall, not counted</b><span class="sec">${esc(inspectText(p))}</span></div><div class="acts"><button class="btn line sm" data-act="done">Done</button></div></div>`;
  if (!skip) {
    const row = p.activeDay();
    const several = row && dayWindows(p, row);
    return several ? `<div class="foot" data-key="notice"><span class="sec">Several decays on ${esc(fmt.date(row.start_ms))}</span>${several}</div>` : "";
  }
  if (p.selection) return "";
  const title = skip.day && !(p.atNow(p.decay.view[1]) && skip.day === p.dayRows.at(-1))
    ? `No decay on ${esc(fmt.date(skip.day.start_ms))}`
    : p.atNow(p.decay.view[1])
      ? "No decay in the last 24 hours"
      : "No decay in these 24 hours";
  const others = skip.falls.length > 1 ? ` ${fmt.num(skip.falls.length - 1)} smaller fall${skip.falls.length > 2 ? "s were" : " was"} skipped too.` : "";
  return `<div class="foot detail" data-key="notice" role="status">${icon("information-outline")}<div class="txt"><b>${title}</b><span class="sec">${esc((skip.best || !skip.row ? skipText(skip.reason, skip.best, p.config, fmt) : rowReason(p, skip.row)) + others)}</span></div><div class="acts">${inspectButton(p, skip.best)}${
    skip.last ? `<button class="btn line sm" data-act="last">Show last decay, ${esc(fmt.date(skip.last.end_ms))}</button>` : ""
  }</div></div>`;
}

/** Visible advice when the baseline, and so the rate, could reasonably have come out differently. */
function doubtHint(p) {
  if (p.fitting || !p.selection) return "";
  const rooms = p.visibleRooms.filter((room) => p.fits[room.id]?.ok);
  const doubtful = rooms.filter((room) => p.fits[room.id].baseline_unstable);
  const lead = doubtful.find((room) => room.id === p.focusedRoom) || doubtful[0];
  const whole = !lead && p.detected?.baseline_unstable;
  if (!lead && !whole) return "";
  const title = whole
    ? "Uncertain baseline for the building average"
    : rooms.length === 1
      ? "Uncertain baseline"
      : `Uncertain baseline in ${doubtful.length} of ${rooms.length} rooms`;
  const text = baselineDoubt(whole ? p.detected : p.fits[lead.id], p.fmt);
  return `<div class="foot detail doubt" data-key="doubt" role="note">${icon("alert-circle-outline")}<div class="txt"><b>${title}</b><span class="sec">${esc(rooms.length > 1 && lead ? `${p.config.rooms.find((room) => room.id === lead.id)?.name ?? lead.name}: ${text}` : text)}</span></div></div>`;
}

/** How often a decay was found, and what stopped the other days. */
function monthTally(p) {
  const { fmt, dayRows: rows } = p;
  if (rows.length <= 10) return "";
  const days = (n) => `${fmt.num(n)} day${n === 1 ? "" : "s"}`;
  const found = rows.filter((row) => row.window);
  const rates = found.map((row) => row.room_median_ach).filter(isNum);
  const silent = rows.filter((row) => row.status === "no_readings").length;
  const reasons = new Map();
  for (const row of rows)
    if (row.status === "no_decay") reasons.set(rowName(p, row), (reasons.get(rowName(p, row)) || 0) + 1);
  const missed = [...reasons.values()].reduce((sum, n) => sum + n, 0);
  const text = [
    rates.length &&
      `Median ${fmt.num(median(rates), 2)} ACH, range ${fmt.num(Math.min(...rates), 2)}–${fmt.num(Math.max(...rates), 2)}.`,
    missed &&
      `No decay on ${days(missed)}: ${[...reasons]
        .sort((a, b) => b[1] - a[1])
        .map(([name, n]) => `${fmt.num(n)} ${name.toLowerCase()}`)
        .join(", ")}.`,
    silent && `No readings on ${days(silent)}.`,
  ].filter(Boolean);
  return `<div class="foot" data-key="tally"><div class="txt"><b>${fmt.num(found.length)} of ${days(rows.length)} had a clean decay</b><span class="sec">${text.join(" ")}</span></div></div>`;
}

function windowControls(p) {
  const { fmt } = p;
  const type = p.windowInputType();
  const shown = p.selectionDraft || p.selection || [null, null];
  const input = (index, label) =>
    `<label class="field" data-key="${type}-${index}"><input type="${type}" data-field="window" data-id="${index}" value="${isNum(shown[index]) ? fmt.inputValue(shown[index], type) : ""}" aria-label="${label}"></label>`;
  const fit = p.fits[p.focusedRoom];
  const room = p.config.rooms.find((r) => r.id === p.focusedRoom);
  const amplitude = fit?.ok ? fit.fitted_start_ppm - fit.fitted_baseline_ppm : 0;
  const hint = p.selectionError
    ? `<span class="err" role="alert">${esc(p.selectionError)}</span>`
    : p.selection
      ? `<span class="sec">${fmt.num((p.selection[1] - p.selection[0]) / HOUR, 1)} h</span>`
      : '<span class="sec">Drag on the chart or enter times. 3 to 8 hours works best.</span>';
  return `<div class="foot" data-key="window"><span class="sec">Window</span>${input(0, "Window start")}–${input(1, "Window end")}${hint}${
    room && fit?.ok && !p.fitting
      ? `<span class="formula" title="t in hours from the start of the window"><i class="dash"></i>${esc(room.name)} fit: ${fmt.num(fit.fitted_baseline_ppm)} + ${fmt.num(amplitude)} · exp(−${fmt.num(fit.ach, 2)} t)</span>`
      : ""
  }</div>`;
}

function decayRooms(p) {
  const { fmt, config, selection } = p;
  const hasWind = Boolean(config.wind_speed_entity);
  const measured = selection && hasWind && p.decay.data ? timeMean(p.decay.data.wind_speed, ...selection).mean : null;
  const rows = config.rooms.map((room) => {
    const fit = p.fits[room.id];
    const off = p.hiddenRooms.has(room.id);
    const ok = Boolean(fit?.ok);
    const on = ok && room.id === p.focusedRoom;
    const id = esc(room.id);
    const name = esc(room.name);
    const q = ok && quality(fit.r_squared);
    const reason = off
      ? "Hidden"
      : fit
        ? fit.reason
        : !p.decay.data
          ? "Loading…"
          : p.fitting
            ? "Fitting…"
            : selection
              ? "–"
              : "No window selected";
    const wind = `${fmt.num(fit?.avg_wind_speed ?? measured, 1)} m/s`;
    const refining = p.refining.has(room.id);
    const disabled = !ok || off || refining || p.fitting ? "disabled" : "";
    const title = fit?.refined ? "Baseline and rate already refined" : "Refit with a free baseline";
    if (p.mobile)
      return `<div class="li ${on ? "on" : ""} ${off ? "off" : ""}" data-key="d-${id}" data-act="focus" data-id="${id}">${swatch(p, room)}<div><button class="name" data-act="focus" data-id="${id}">${name}</button><span class="sec">${
        ok ? `${fmt.num(fit.fitted_baseline_ppm)} ppm · R² ${fmt.num(fit.r_squared, 3)}${hasWind ? ` · ${wind}` : ""}` : esc(reason)
      }</span></div><div class="val">${ok ? `${fmt.num(fit.ach, 2)} <small>ACH</small>` : "–"}</div><button class="ib ${refining ? "spin" : ""}" data-act="refine" data-id="${id}" aria-label="Refine ${name}" title="${title}" ${disabled}>${icon("sync")}</button></div>`;
    return `<tr class="${ok ? "pickable" : ""} ${on ? "on" : ""} ${off ? "off" : ""}" data-key="d-${id}" data-act="focus" data-id="${id}"><td class="c-sw">${swatch(p, room)}</td><td><button class="name" data-act="focus" data-id="${id}">${name}</button></td>${
      ok
        ? `<td class="r">${fmt.num(fit.fitted_baseline_ppm)} ppm</td><td class="r"><b>${fmt.num(fit.ach, 2)} ACH</b></td><td class="r"><span class="q ${q.cls}" title="${q.text}">${icon(q.icon)}${fmt.num(fit.r_squared, 3)}</span></td>`
        : `<td colspan="3" class="r sec">${esc(reason)}</td>`
    }${hasWind ? `<td class="r">${wind}</td>` : ""}<td class="r c-act"><button class="btn line sm" data-act="refine" data-id="${id}" aria-label="Refine ${name}" title="${title}" ${disabled}>${refining ? "Refining…" : "Refine"}</button></td></tr>`;
  });
  if (p.mobile) return rows.join("");
  return `<table><thead><tr><th></th><th>Room</th><th class="r">Fitted baseline</th><th class="r">Air change rate</th><th class="r">R²</th>${hasWind ? '<th class="r">Wind speed</th>' : ""}<th></th></tr></thead><tbody>${rows.join("")}</tbody></table>`;
}

/* ---------- Screen 2 ---------- */

function average(p) {
  const { fmt, config } = p;
  const data = p.average.data;
  const avg = p.averageResult();
  const none = "–";
  const upper = Math.max(1.2, (avg?.production_ach_high || 0) * 1.15, (avg?.sensor_ach_high || 0) * 1.1);
  const pct = (v) => `${Math.max(0, Math.min(100, (v / upper) * 100)).toFixed(1)}%`;
  const bar = (label, low, high, cls) =>
    `<span>${label}</span><div class="t ${cls}"><i style="left:${pct(low)};width:calc(${isNum(high) ? pct(high) : "100%"} - ${pct(low)})"></i><b style="left:${pct(avg.ach)}"></b></div><strong>${fmt.num(low, 2)} – ${isNum(high) ? fmt.num(high, 2) : "no limit"}</strong>`;
  const ranges = isNum(avg?.ach)
    ? `<div class="rng" title="Two separate sensitivities on one scale">${bar(
        `${fmt.num(config.daily_co2_low_liters * p.productionRatio())}–${fmt.num(config.daily_co2_high_liters * p.productionRatio())} L/day`,
        avg.production_ach_low,
        avg.production_ach_high,
        "a"
      )}${bar(`CO₂ ±${fmt.num(config.ppm_uncertainty)} ppm`, avg.sensor_ach_low, avg.sensor_ach_high, "")}</div>`
    : `<div class="kpi-s">${
        !data
          ? "Loading…"
          : isNum(avg.weighted_mean_co2_ppm)
            ? "Mean CO₂ is not above the outdoor level"
            : "Every room needs readings in this period"
      }</div>`;
  const edited = p.daily !== null && p.daily !== config.daily_co2_liters;
  const rooms = config.rooms.length;
  const tiles = `<div class="kpis avg">${kpi(
    "Total volume",
    "cube-outline",
    data ? `${fmt.num(avg.total_volume_m3)}<small>m³</small>` : none,
    isNum(config.building_volume_m3) ? coverageText(p) : `${rooms} room${rooms === 1 ? "" : "s"} measured`
  )}${kpi(
    "Mean CO₂",
    "molecule-co2",
    isNum(avg?.weighted_mean_co2_ppm) ? `${fmt.num(avg.weighted_mean_co2_ppm)}<small>ppm</small>` : none,
    `Weighted by room volume<br>${baselineText(p, data)}`
  )}<div class="card kpi wide"><div class="kpi-h">Average air change rate${icon("air-filter")}</div><div class="v">${
    isNum(avg?.ach) ? `${fmt.num(avg.ach, 2)}<small>ACH</small>` : none
  }</div>${ranges}</div><div class="card kpi wide"><div class="kpi-h">Daily CO₂ production${icon("account-group")}</div><label class="field"><input data-field="daily" type="number" inputmode="decimal" step="10" min="1" value="${plain(p.dailyLiters(), 0)}" aria-label="Daily CO₂ production"><span>L/day</span></label>${
    edited
      ? `<div class="kpi-s">Preview only. The integration uses ${fmt.num(config.daily_co2_liters)} L/day.</div>`
      : ""
  }<button class="btn text sm" data-act="mode" data-id="occupants">Work it out from occupants</button></div></div>`;
  const wind = Boolean(config.wind_speed_entity);
  return `${tiles}${chartCard(p, readingsLane(p))}<div class="two ${wind ? "" : "single"}"><section class="card" data-key="avg-rooms"><div class="card-h"><h2>Average by room</h2></div>${averageRooms(p)}</section>${wind ? windCard(p) : ""}</div>`;
}

/** How complete each day is. Average ACH needs readings, not decays, so no decay marks belong here. */
function readingsLane(p) {
  const { fmt } = p;
  const data = p.average.data;
  const rows = data?.daily_status || [];
  if (p.average.kind === "24h" || rows.length < 2) return "";
  const level = ({ coverage_pct: pct }) => (pct >= 75 ? "full" : pct >= 1 ? "part" : "gone");
  const missing = rows.filter((row) => level(row) !== "full").length;
  const text = missing
    ? `${fmt.num(missing)} of ${fmt.num(rows.length)} days ${missing === 1 ? "has" : "have"} missing readings.`
    : `All ${fmt.num(rows.length)} days have complete readings.`;
  const grid = columns(p, rows);
  const { l, r } = chartMargins(windShown(p, data.chartWind));
  const edge = p.mobile ? 0 : 8;
  const inset = `margin-left:${l + edge}px;margin-right:${r + edge + (p.mobile ? 4 : 0)}px`;
  const describe = (row) =>
    `${fmt.date(row.start_ms)}: ${fmt.num(Math.floor(row.coverage_pct))}% of readings${running(p, row) ? " so far" : ""}`;
  // Bars thinner than a few pixels would say nothing, so long periods keep the sentence only.
  const lane =
    rows.length > (p.mobile ? 45 : 120)
      ? ""
      : `<div class="cov" style="${inset};grid-template-columns:${grid}" role="img" aria-label="${esc(text)}">${rows
          .map((row) => `<span class="${level(row)}" title="${esc(describe(row))}"><i><u style="width:${Math.min(100, row.coverage_pct).toFixed(0)}%"></u></i></span>`)
          .join("")}</div>`;
  return `<div class="lane" data-key="readings"><div class="lane-h"><span class="sec">Readings per day</span><span class="key cov-key"><span><i class="full"></i>Complete</span><span><i class="part"></i>Partial</span><span><i class="gone"></i>None</span></span></div>${lane}<p class="sec">${text} Average ACH uses every hour that has readings, with or without a decay.</p></div>`;
}

function averageRooms(p) {
  const { fmt, config } = p;
  const volume = config.room_volume_total_m3;
  const rows = config.rooms.map((room) => {
    const mean = p.average.data?.rooms.find((r) => r.id === room.id)?.mean_co2_ppm;
    const share = `${fmt.num((room.volume_m3 / volume) * 100, 1)}%`;
    const off = p.hiddenRooms.has(room.id) ? "off" : "";
    const size = `${fmt.num(room.volume_m3, room.volume_m3 % 1 ? 1 : 0)} m³`;
    const key = `data-key="a-${esc(room.id)}"`;
    if (p.mobile)
      return `<div class="li three ${off}" ${key}>${swatch(p, room)}<div><b class="name">${esc(room.name)}</b><span class="sec">${size} · ${share} weight</span></div><div class="val">${fmt.num(mean)} <small>ppm</small></div></div>`;
    return `<tr class="${off}" ${key}><td class="c-sw">${swatch(p, room)}</td><td><b>${esc(room.name)}</b></td><td class="r">${size}</td><td class="r">${share}</td><td class="r"><b>${fmt.num(mean)} ppm</b></td></tr>`;
  });
  if (p.mobile) return rows.join("");
  return `<table><thead><tr><th></th><th>Room</th><th class="r">Volume</th><th class="r">Weight</th><th class="r">Mean CO₂</th></tr></thead><tbody>${rows.join("")}</tbody></table>`;
}

function windCard(p) {
  const { fmt, config } = p;
  const data = p.average.data;
  const spells = data?.spells;
  const title = '<div class="card-h"><h2>Effect of wind</h2></div>';
  const open = '<section class="card windy" data-key="wind-card">';
  if (!spells) {
    const text = !data
      ? "Loading…"
      : hasData(data.wind_speed)
        ? "Not enough complete days to compare. Choose a longer range."
        : "No wind readings in this period.";
    return `${open}${title}<p class="note sec">${text}</p></section>`;
  }
  const design = config.design_delta_t_k;
  const volume = data.total_volume_m3;
  const rate = (spell) => averageAch(p.dailyLiters(), volume, spell.ppm, spell.baseline);
  const column = (name, glyph, spell) => {
    const ach = rate(spell);
    return `<div><h3>${icon(glyph)}${name}, ${esc(fmt.days(spell.start, spell.end))}</h3><dl><dt>Wind speed</dt><dd>${fmt.num(spell.wind, 1)} m/s</dd><dt>Mean CO₂</dt><dd>${fmt.num(spell.ppm)} ppm</dd><dt>Air change rate</dt><dd>${fmt.num(ach, 2)} ACH</dd><dt title="Air-change heat loss only — excludes fabric heat loss">Vent. heat loss at ${fmt.num(design)} K</dt><dd>${fmt.num(heatLoss(ach, volume, design))} W</dd></dl></div>`;
  };
  const calmAch = rate(spells.calm);
  const windyAch = rate(spells.windy);
  let note = "";
  if (isNum(calmAch) && isNum(windyAch)) {
    const { start, end } = spells.windy;
    const inside = timeMean(data.indoor_temp, start, Math.min(end, data.end)).mean;
    const outside = timeMean(data.outdoor_temp, start, Math.min(end, data.end)).mean;
    const actual = isNum(inside) && isNum(outside) ? inside - outside : null;
    const at = (k) => `${fmt.num(heatLoss(windyAch, volume, k))} W`;
    note = `Air changes were ${fmt.num(windyAch / calmAch, 1)} times the calm rate in the windy period. ${
      isNum(actual)
        ? `The mean ΔT was ${fmt.num(actual)} K, so the ventilation heat loss was ${at(actual)}. The same wind at ${fmt.num(design)} K costs ${at(design)}.`
        : `The same wind at ${fmt.num(design)} K causes ${at(design)} of ventilation heat loss.`
    }`;
  }
  return `${open}${title}<div class="cmp">${column("Calm", "weather-windy", spells.calm)}${column("Windy", "weather-hurricane", spells.windy)}</div><div class="scatter" id="scatter" data-host data-key="scatter" style="min-height:180px"></div>${
    note ? `<div class="note">${icon("information-outline")}<p>${note}</p></div>` : ""
  }</section>`;
}

/* ---------- Screen 3 ---------- */

function occupants(p) {
  const { fmt, config, schedule: s } = p;
  const avg = p.average.data?.average;
  const rate = (liters) =>
    avg ? averageAch(liters, avg.total_volume_m3, avg.weighted_mean_co2_ppm, avg.outdoor_co2_ppm) : null;
  const active = p.activePreset();
  const presets = Object.entries(PRESETS).map(([id, preset]) => {
    const total = s.presetTotals?.[id];
    const ach = rate(total);
    return `<button class="card kpi scn" data-act="preset" data-id="${id}" aria-pressed="${active === id}"><div class="kpi-h">${preset.name}</div><div class="v">${fmt.num(total)}<small>L/day</small></div><div class="kpi-s">${preset.text}${isNum(ach) ? ` · ${fmt.num(ach, 2)} ACH` : ""}</div></button>`;
  });
  const total = s.preview?.daily_co2_liters;
  const dirty = p.scheduleDirty();
  const tiles = `<div class="kpis">${presets.join("")}${kpi(
    "Used by the integration",
    "home-thermometer",
    `${fmt.num(config.daily_co2_liters)}<small>L/day</small>`,
    dirty ? "Schedule below is not applied yet" : "Matches the schedule below"
  )}</div>`;
  const ach = rate(total);
  const outside = isNum(total) && (total < 100 || total > 5000);
  let end;
  if (!config.can_save) end = '<span class="end sec">Only administrators can apply this</span>';
  else {
    const ready = dirty && !s.pending && !s.error && !s.applying && isNum(total) && !outside;
    end = `<button class="btn solid end" data-act="apply" ${ready ? "" : "disabled"}>${s.applying ? "Applying…" : dirty ? "Apply to integration" : "Applied"}</button>`;
  }
  const card = `<section class="card" data-key="schedule"><div class="card-h"><h2>Occupant schedule</h2>${profileToggle(p)}</div>${s.profiles ? profileHelp : ""}<div class="prof" id="prof" data-host data-key="prof"></div>${p.mobile ? scheduleList(p) : scheduleTable(p)}<div class="adds"><button class="btn text" data-act="add-row">${icon("plus", "s")}Add time</button><button class="btn text" data-act="add-person" ${s.occupants.length >= 6 ? "disabled" : ""}>${icon("account-plus", "s")}Add person</button>${
    s.error || (outside && config.can_save)
      ? `<span class="err" role="alert">${esc(s.error || "The integration accepts 100 to 5000 L/day")}</span>`
      : ""
  }</div><div class="total ${s.pending ? "pending" : ""}"><div><b>${fmt.num(total)} L/day</b>Total production</div><div><b>${fmt.num(isNum(total) ? total / 24 : null, 1)} L/h</b>Daily average</div><div><b>${fmt.num(ach, 2)} ACH</b>${
    isNum(avg?.weighted_mean_co2_ppm) ? `At ${fmt.num(avg.weighted_mean_co2_ppm)} ppm mean CO₂` : "Needs mean CO₂"
  }</div>${end}</div></section>`;
  return tiles + card + heatCard(p);
}

/** Neutral names for the two published tables and their midpoint. The API calls this field `gender`. */
const profiles = [
  ["average", "Average"],
  ["female", "Lower"],
  ["male", "Higher"],
];

function profileToggle(p) {
  const { profiles: open } = p.schedule;
  const count = p.customProfiles();
  return `<button class="btn text sm more" data-act="profiles" aria-expanded="${open}">${p.mobile ? "Adjust CO₂ rates" : "Adjust CO₂ rate profile (match OpenEnergyMonitor)"}${
    count && !open ? ` · ${count} adjusted` : ""
  }${icon("chevron-down", "s")}</button>`;
}

const profileHelp =
  '<p class="sec help" data-key="profile-help">Average suits most homes. Lower and Higher are the female and male rate tables in the OpenEnergyMonitor calculator, and Average is their midpoint.</p>';

function scheduleParts(p) {
  const { fmt, config, schedule: s } = p;
  const activities = config.activities.map((name) => [name, name]);
  const rates = new Map(s.preview?.intervals.map((row) => [row.start, row.liters_per_hour]));
  const duplicate = (row) => s.rows.some((other) => other !== row && other.start === row.start);
  return {
    profile: (person, i) =>
      s.profiles ? select(person.gender, profiles, `data-field="profile" data-id="${i}"`, `Person ${i + 1} CO₂ rate profile`) : "",
    age: (person, i) =>
      `<label class="field"><input type="number" inputmode="decimal" min="0" max="120" value="${plain(person.age, 2)}" data-field="age" data-id="${i}" aria-label="Person ${i + 1} age"><span>yr</span></label>`,
    dropPerson: (i) =>
      `<button class="mini" data-act="drop-person" data-id="${i}" aria-label="Remove person ${i + 1}" ${s.occupants.length > 1 ? "" : "hidden"}>${icon("close", "s")}</button>`,
    time: (row, i) =>
      `<label class="field time ${duplicate(row) ? "bad" : ""}"><input type="time" value="${esc(row.start)}" data-field="start" data-id="${row.id}" ${i ? "" : "readonly tabindex=-1"} aria-label="${i ? "Start time" : "Start time, fixed at midnight"}"></label>`,
    dropRow: (row, i) =>
      i ? `<button class="mini" data-act="drop-row" data-id="${row.id}" aria-label="Remove ${esc(row.start)}">${icon("delete", "s")}</button>` : "",
    activity: (row, i) => {
      const value = row.person_activities[i];
      return select(value, activities, `data-field="activity" data-id="${row.id}" data-person="${i}"`, `Person ${i + 1} activity from ${row.start}`, value === "Away" ? "off" : "");
    },
    rate: (row) => `${fmt.num(rates.get(row.start), 1)} L/h`,
  };
}

function scheduleTable(p) {
  const { occupants: people, rows } = p.schedule;
  const part = scheduleParts(p);
  return `<div class="hscroll" data-key="sched-table" tabindex="-1"><table class="sched ${p.schedule.profiles ? "profiles" : ""}"><thead><tr><th>From</th>${people
    .map(
      (person, i) =>
        `<th class="person"><div class="who"><span>Person ${i + 1}</span>${part.dropPerson(i)}<div class="two2">${part.profile(person, i)}${part.age(person, i)}</div></div></th>`
    )
    .join("")}<th class="r">CO₂</th><th></th></tr></thead><tbody>${rows
    .map(
      (row, i) =>
        `<tr data-key="r-${row.id}"><td>${part.time(row, i)}</td>${people.map((_, k) => `<td>${part.activity(row, k)}</td>`).join("")}<td class="r"><b>${part.rate(row)}</b></td><td>${part.dropRow(row, i)}</td></tr>`
    )
    .join("")}</tbody></table></div>`;
}

function scheduleList(p) {
  const { occupants: people, rows } = p.schedule;
  const part = scheduleParts(p);
  return `<div class="ppl ${p.schedule.profiles ? "profiles" : ""}" data-key="people">${people
    .map((person, i) => `<div><span>Person ${i + 1}</span>${part.profile(person, i)}${part.age(person, i)}${part.dropPerson(i)}</div>`)
    .join("")}</div>${rows
    .map(
      (row, i) =>
        `<div class="slot" data-key="r-${row.id}"><div class="slot-h">${part.time(row, i)}<b class="num">${part.rate(row)}</b>${part.dropRow(row, i)}</div><div class="slot-g">${people
          .map((_, k) => `<div><span class="src">Person ${k + 1}</span>${part.activity(row, k)}</div>`)
          .join("")}</div></div>`
    )
    .join("")}`;
}

/** Values behind the heat loss table. Edits override measurements until the building changes. */
export function heatInputs(p) {
  const data = p.average.data;
  const measured = Boolean(data && isNum(measuredDelta(p.config, data)));
  const spell = data?.spells?.windy;
  const avg = p.averageResult()?.ach;
  const spellAch = spell ? averageAch(p.dailyLiters(), data.total_volume_m3, spell.ppm, spell.baseline) : null;
  const defaults = {
    volume: p.config.effective_volume_m3,
    indoor: measured ? lastValue(data.indoor_temp) : null,
    outdoor: measured ? lastValue(data.outdoor_temp) : null,
    design: p.config.design_delta_t_k,
    storm: spellAch ?? (isNum(avg) ? avg * 2 : null),
  };
  return { measured, spell: isNum(spellAch) ? spell : null, ...defaults, ...p.heat };
}

function heatCard(p) {
  const { fmt } = p;
  const h = heatInputs(p);
  const now = h.measured ? h.indoor - h.outdoor : null;
  // An inspected fall failed the limits, so it must not become the Decay scenario.
  const fits = p.inspecting ? { count: 0 } : p.fitSummary();
  const periodMedian = p.decay.data?.decay_ach;
  const avgData = p.average.data;
  const scenarios = [
    {
      name: "Decay",
      sub: fits.count
        ? `Median of rooms, ${fmt.day(p.selection[1])}`
        : isNum(periodMedian)
          ? "Median of detected windows"
          : "No decay available",
      ach: fits.count ? fits.ach : periodMedian,
    },
    {
      name: "Average",
      sub: avgData ? `Mean, ${fmt.days(avgData.start, avgData.end)}` : "Loading…",
      ach: p.averageResult()?.ach,
    },
    {
      name: "Windy storm",
      sub: isNum(p.heat.storm) ? "Your scenario" : h.spell ? `Windiest days, ${fmt.days(h.spell.start, h.spell.end)}` : "Twice the average",
      ach: h.storm,
    },
  ];
  const watts = (ach, k) => `${fmt.num(heatLoss(ach, h.volume, k))} W`;
  const top = Math.max(...scenarios.map((s) => s.ach || 0)) || 1;
  const field = (id, label, sub, unit, digits, step) =>
    `<label><span>${label}<span class="src">${sub}</span></span><span class="field"><input type="number" inputmode="decimal" step="${step}" value="${plain(h[id], digits)}" data-field="heat" data-id="${id}" aria-label="${label}"><span>${unit}</span></span></label>`;
  const inputs = `<div class="in">${field("volume", "Volume", isNum(p.config.building_volume_m3) ? coverageText(p) : "Sum of rooms", "m³", 1, 1)}${
    h.measured
      ? `${field("indoor", "Indoor", "Latest reading", "°C", 1, 0.5)}${field("outdoor", "Outdoor", "Latest reading", "°C", 1, 0.5)}<div class="out"><span>Current ΔT</span><span class="num">${fmt.num(now, 1)} K</span></div>`
      : ""
  }${field("design", "Design ΔT", "Coldest day", "K", 1, 1)}${field("storm", "Storm rate", "Editable scenario", "ACH", 2, 0.05)}</div>`;
  const design = `${fmt.num(h.design)} K`;
  const table = p.mobile
    ? `<div>${scenarios
        .map(
          (s) =>
            `<div class="li rates"><div><b>${s.name}</b><span class="sec">${fmt.num(s.ach, 2)} ACH · ${fmt.num(heatLoss(s.ach, h.volume), 1)} W/K</span></div>${
              h.measured ? `<div class="val">${watts(s.ach, now)}<span class="sec">now</span></div>` : "<span></span>"
            }<div class="val">${watts(s.ach, h.design)}<span class="sec">at ${design}</span></div></div>`
        )
        .join("")}</div>`
    : `<table><thead><tr><th>Scenario</th><th class="r">Air change rate</th><th class="r">Per degree</th>${h.measured ? `<th class="r">Now, ${fmt.num(now)} K</th>` : ""}<th class="r">Design, ${design}</th><th style="width:26%"></th></tr></thead><tbody>${scenarios
        .map(
          (s) =>
            `<tr><td><b>${s.name}</b><span class="src">${esc(s.sub)}</span></td><td class="r">${fmt.num(s.ach, 2)} ACH</td><td class="r">${fmt.num(heatLoss(s.ach, h.volume), 1)} W/K</td>${h.measured ? `<td class="r">${watts(s.ach, now)}</td>` : ""}<td class="r"><b>${watts(s.ach, h.design)}</b></td><td><span class="bar-t"><i style="width:${(((s.ach || 0) / top) * 100).toFixed(1)}%"></i></span></td></tr>`
        )
        .join("")}</tbody></table>`;
  const extra = heatLoss(h.storm - scenarios[1].ach, h.volume, h.design);
  return `<section class="card" data-key="heat"><div class="card-h"><div class="grow"><h2>Ventilation heat loss</h2><p class="src">Air-change loss only — add fabric loss (walls, roof, windows, floor) for total house heat loss.</p></div>${p.mobile ? "" : '<span class="sec">0.336 × ACH × V × ΔT</span>'}</div><div class="calc">${inputs}${table}</div>${
    isNum(scenarios[1].ach) && extra > 0
      ? `<div class="note">${icon("information-outline")}<p>At design temperature, a windy spell adds ${fmt.num(extra)} W of ventilation heat loss over the average rate.</p></div>`
      : ""
  }</section>`;
}
