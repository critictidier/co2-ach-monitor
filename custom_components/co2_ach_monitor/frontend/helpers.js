/* Shared logic for the panel and the card: API calls, formatting, series maths and DOM patching. */

export const DOMAIN = "co2_ach_monitor";
export const PANEL_URL = "/co2-ach-monitor";
export const SETTINGS_URL = `/config/integrations/integration/${DOMAIN}`;
export const MINUTE = 60e3;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const MIN_WINDOW_MS = 25 * MINUTE;
/** Longest silence drawn as a continuous line. Explicit nulls always break it. */
export const CO2_GAP_MS = 2 * HOUR;
export const WIND_GAP_MS = 6 * HOUR;
const HEAT_FACTOR = 0.336;
const MAX_PERIODS = 400;
const USABLE_R2 = 0.8;
const CACHE_MS = 15_000;
const reads = new WeakMap();
const baselineIndexes = new WeakMap();

export const isNum = (v) => typeof v === "number" && Number.isFinite(v);

/* ---------- Home Assistant ---------- */

/** Send one documented command. The entry is omitted only for the very first get_config. */
export const callApi = (hass, command, entryId, fields = {}) =>
  hass.callWS({
    type: `${DOMAIN}/${command}`,
    ...(entryId ? { entry_id: entryId } : {}),
    ...fields,
  });

export const iso = (ms) => new Date(ms).toISOString();

/** One cache per connection, so cards and the panel on the same page share their reads. */
function cacheOf(hass) {
  const connection = hass.connection || hass.callWS;
  if (!reads.has(connection)) reads.set(connection, new Map());
  return reads.get(connection);
}

/** Share in-flight and recently completed reads. Callers must not change the result. */
export function sharedRead(hass, key, forceRefresh, read) {
  const cache = cacheOf(hass);
  const id = JSON.stringify([hass.user?.id, ...key]);
  if (!forceRefresh && cache.has(id)) return cache.get(id);
  const request = read();
  cache.set(id, request);
  const clear = () => {
    if (cache.get(id) === request) cache.delete(id);
  };
  request.then(() => setTimeout(clear, CACHE_MS), clear);
  return request;
}

/** Saved settings change every result, so nothing read before them may be reused. */
export const forgetReads = (hass) => cacheOf(hass).clear();

/** Settings and the time they were read. Sharing `end` makes later requests identical too. */
export const getConfig = (hass, entryId, forceRefresh = false) =>
  sharedRead(hass, ["config", entryId], forceRefresh, async () => ({
    config: await callApi(hass, "get_config", entryId),
    end: Date.now(),
  }));

/**
 * `days` and `subperiods` are [start, end] pairs. Days ask for one status row each, subperiods for
 * a separate outdoor baseline each. Without decay the backend skips detection altogether.
 */
export function getSeries(
  hass,
  entryId,
  start,
  end,
  { days, subperiods, includeDecay = true, forceRefresh = false } = {}
) {
  const periods = (pairs) => pairs.slice(-MAX_PERIODS).map(([start_ms, end_ms]) => ({ start_ms, end_ms }));
  const fields = {
    start_iso: iso(start),
    end_iso: iso(end),
    ...(includeDecay ? {} : { include_decay: false }),
    ...(days ? { days: periods(days) } : {}),
    ...(subperiods ? { subperiods: periods(subperiods) } : {}),
  };
  return sharedRead(hass, ["series", entryId, fields], forceRefresh, () =>
    callApi(hass, "get_series", entryId, { ...fields, ...(forceRefresh ? { force_refresh: true } : {}) })
  );
}

export function errorText(err) {
  const text = {
    unauthorized: "You do not have access to this building or its sensors.",
    not_found: "This building was not found. It may have been removed or is still starting.",
    unknown_error: "Home Assistant could not complete the analysis. Check its log for details.",
  }[err?.code];
  return text || err?.message || "Home Assistant did not respond.";
}

export function navigate(path) {
  history.pushState(null, "", path);
  window.dispatchEvent(
    new CustomEvent("location-changed", { detail: { replace: false }, bubbles: true, composed: true })
  );
}

/* ---------- Markup ---------- */

const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (text) => String(text ?? "").replace(/[&<>"']/g, (c) => ENTITIES[c]);

// Match the stored palette (const.COLORS) by value so removing a room never reassigns its neighbours.
const ROOM_PALETTE = ["#4269D0", "#D06800", "#009F82", "#A463F2", "#C99000", "#E43872"];
export function roomColor(room, index) {
  const color = typeof room.color === "string" ? room.color : "";
  const slot = ROOM_PALETTE.indexOf(color.toUpperCase());
  if (slot >= 0) return `var(--co2-series-${slot + 1}, ${color})`;
  if (/^(#[\da-f]{3,8}|[a-z]+|var\(--[\w-]+\)|(rgb|hsl)a?\([\d\s.,%/]+\))$/i.test(color)) return color;
  return `var(--co2-series-${(index % 6) + 1}, var(--primary-color))`;
}

/**
 * Content widths reported by the browser after layout. Reading clientWidth right after a DOM
 * update would force another layout, so charts do that only until their first report arrives.
 */
export class WidthTracker {
  constructor(onChange) {
    this.widths = new Map();
    this.observer = new ResizeObserver((entries) => {
      const changed = entries.filter(({ target, contentRect }) => {
        if (!target.isConnected) {
          this.observer.unobserve(target);
          this.widths.delete(target);
          return false;
        }
        const width = Math.round(contentRect.width);
        if (this.widths.get(target) === width) return false;
        this.widths.set(target, width);
        return true;
      });
      if (changed.length) onChange(changed.map(({ target }) => target));
    });
  }

  /** The last reported width, or undefined while the first report is pending. */
  of(element) {
    if (!this.widths.has(element)) {
      this.widths.set(element, undefined);
      this.observer.observe(element);
    }
    return this.widths.get(element);
  }

  disconnect() {
    this.observer.disconnect();
    this.widths.clear();
  }
}

/** Update a subtree in place, so focus, scroll position and half-typed values survive. */
export function morph(target, html) {
  const template = document.createElement("template");
  template.innerHTML = html;
  syncChildren(target, template.content);
}

function syncChildren(from, to) {
  const keyed = new Map();
  for (const el of from.children) if (el.dataset?.key) keyed.set(el.dataset.key, el);
  let current = from.firstChild;
  for (const next of [...to.childNodes]) {
    const key = next.dataset?.key;
    let match = key ? keyed.get(key) : current?.dataset?.key ? null : current;
    if (match && match.nodeName !== next.nodeName) match = null;
    if (!match) {
      from.insertBefore(next, current);
      continue;
    }
    if (match !== current) from.insertBefore(match, current);
    syncNode(match, next);
    current = match.nextSibling;
  }
  while (current) {
    const next = current.nextSibling;
    current.remove();
    current = next;
  }
}

function syncNode(node, next) {
  if (node.nodeType !== Node.ELEMENT_NODE) {
    if (node.nodeValue !== next.nodeValue) node.nodeValue = next.nodeValue;
    return;
  }
  for (const { name } of [...node.attributes]) if (!next.hasAttribute(name)) node.removeAttribute(name);
  for (const { name, value } of next.attributes)
    if (node.getAttribute(name) !== value) node.setAttribute(name, value);
  if (node.hasAttribute("data-host")) return; // Charts own their content.
  syncChildren(node, next);
  if (node.localName === "input") {
    const value = next.getAttribute("value") ?? "";
    if (node.value !== value && node.getRootNode().activeElement !== node) node.value = value;
  } else if (node.localName === "select" && node.dataset.value !== undefined) {
    node.value = node.dataset.value;
  }
}

/* ---------- Formatting in the user's Home Assistant locale and time zone ---------- */

const NUMBER_LOCALES = {
  comma_decimal: ["en-US"],
  decimal_comma: ["de"],
  space_comma: ["fr"],
  quote_decimal: ["de-CH"],
  none: ["en-US"],
  system: undefined,
};

export class Formatter {
  constructor(hass) {
    const locale = hass?.locale || {};
    this.language = locale.language || hass?.language || "en";
    this.numberLocale =
      locale.number_format in NUMBER_LOCALES ? NUMBER_LOCALES[locale.number_format] : this.language;
    this.timeZone =
      (locale.time_zone === "server" && hass?.config?.time_zone) ||
      Intl.DateTimeFormat().resolvedOptions().timeZone;
    this.hour12 = { 12: true, 24: false }[locale.time_format];
    this.cache = new Map();
  }

  /** Changes whenever cached, time-zone-dependent results have to be recomputed. */
  get key() {
    return [this.language, this.numberLocale, this.timeZone, this.hour12].join("|");
  }

  num(value, digits = 0) {
    if (!isNum(value)) return "–";
    const id = `n${digits}`;
    if (!this.cache.has(id))
      this.cache.set(
        id,
        new Intl.NumberFormat(this.numberLocale, {
          minimumFractionDigits: digits,
          maximumFractionDigits: digits,
          useGrouping: false,
        })
      );
    return this.cache.get(id).format(value).replace(/^-(?=[0.,]*$)/, "");
  }

  _date(id, options, locale = this.language) {
    if (!this.cache.has(id))
      this.cache.set(id, new Intl.DateTimeFormat(locale, { timeZone: this.timeZone, ...options }));
    return this.cache.get(id);
  }

  time(ms) {
    const hours = this.hour12 === undefined ? {} : { hour12: this.hour12 };
    return this._date("time", { hour: "2-digit", minute: "2-digit", ...hours }).format(ms);
  }

  day(ms) {
    return this._date("day", { day: "numeric", month: "short" }).format(ms);
  }

  /** Weekday and date. A calendar cell is easier to place with both. */
  weekday(ms, width = "short") {
    return this._date(`weekday${width}`, { weekday: width }).format(ms);
  }

  date(ms) {
    return this._date("date", { weekday: "short", day: "numeric", month: "short" }).format(ms);
  }

  /** Clock times of an interval, with weekdays when it crosses midnight. */
  span(start, end, always = false) {
    const same = this.dayStart(start) === this.dayStart(end);
    const from = same && !always ? "" : `${this.weekday(start)} `;
    return `${from}${this.time(start)} – ${same ? "" : `${this.weekday(end)} `}${this.time(end)}`;
  }

  /** Calendar days covered by a half-open interval. */
  days(start, end, year = false) {
    const options = { day: "numeric", month: "short", ...(year ? { year: "numeric" } : {}) };
    return this._date(`days${year}`, options).formatRange(start, Math.max(start, end - 1));
  }

  parts(ms) {
    const format = this._date(
      "parts",
      {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23",
      },
      "en-US"
    );
    const out = {};
    for (const { type, value } of format.formatToParts(ms)) out[type] = Number(value);
    return out;
  }

  /** Wall-clock time to epoch. Out-of-range days and hours roll over like Date.UTC. */
  epoch(year, month, day, hour = 0, minute = 0, from = -Infinity) {
    const wall = Date.UTC(year, month - 1, day, hour, minute);
    const offset = (ms) => {
      const p = this.parts(ms);
      return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
    };
    // Start with the earlier offset so a repeated hour resolves to its first occurrence.
    const guess = wall - offset(wall - DAY);
    const adjusted = wall - offset(guess);
    // The first occurrence may precede the other handle during a clock rollback.
    if (adjusted < from) {
      const later = wall - offset(wall + DAY);
      if (later >= from && later + offset(later) === wall) return later;
    }
    // A skipped midnight must advance into the new day, never back into yesterday.
    return adjusted < guess && adjusted + offset(adjusted) !== wall ? guess : adjusted;
  }

  dayStart(ms, shift = 0) {
    const p = this.parts(ms);
    return this.epoch(p.year, p.month, p.day + shift);
  }

  /** Values for native date, time and datetime-local inputs. */
  inputValue(ms, type) {
    const p = this.parts(ms);
    const two = (n) => String(n).padStart(2, "0");
    const date = `${p.year}-${two(p.month)}-${two(p.day)}`;
    const time = `${two(p.hour)}:${two(p.minute)}`;
    return { date, time, "datetime-local": `${date}T${time}` }[type];
  }

  parseDateTime(value, from) {
    const m = /^(\d+)-(\d+)-(\d+)(?:T(\d+):(\d+))?/.exec(value || "");
    return m ? this.epoch(+m[1], +m[2], +m[3], +(m[4] || 0), +(m[5] || 0), from) : null;
  }

  /** The occurrence of a wall-clock time at or after `from`. */
  parseTime(value, from) {
    const m = /^(\d+):(\d+)/.exec(value || "");
    if (!m) return null;
    const p = this.parts(from);
    const earliest = Math.floor(from / MINUTE) * MINUTE;
    const today = this.epoch(p.year, p.month, p.day, +m[1], +m[2], earliest);
    return today >= earliest ? today : this.epoch(p.year, p.month, p.day + 1, +m[1], +m[2]);
  }
}

/* ---------- Series: [ms, number | null], each state holds until the next ---------- */

/** Index of the last sample at or before t, or -1. */
export function indexAt(points, t) {
  let low = 0;
  let high = points.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (points[mid][0] <= t) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}

/** Time-weighted mean over covered time, matching the backend's definition. */
export function timeMean(points, start, end) {
  let sum = 0;
  let covered = 0;
  for (let i = Math.max(0, indexAt(points, start)); i < points.length && points[i][0] < end; i++) {
    const [t, value] = points[i];
    if (value === null) continue;
    const dt = Math.min(points[i + 1]?.[0] ?? end, end) - Math.max(t, start);
    if (dt > 0) {
      sum += value * dt;
      covered += dt;
    }
  }
  return { mean: covered ? sum / covered : null, covered };
}

export const lastValue = (points) => points.findLast(([, v]) => v !== null)?.[1] ?? null;
export const hasData = (points) => points.some(([, v]) => v !== null);

/**
 * Whole local days up to the end of a range, as [midnight, next midnight]. Days have 23 or 25 hours
 * when clocks change. A partial first day is left out, while the last one can still be running.
 */
export function localDays(fmt, start, end) {
  const days = [];
  for (let t = fmt.dayStart(start); t < end; ) {
    const next = fmt.dayStart(t, 1);
    if (t >= start || next >= end) days.push([t, next]);
    t = next;
  }
  return days;
}

/** The part of each day inside the loaded range, so coverage counts elapsed time only. */
export const clipDays = (days, start, end) => days.map(([a, b]) => [Math.max(a, start), Math.min(b, end)]);

/** Bucket means placed mid-bucket. Buckets with too little coverage become gaps. */
const bucketMeans = (points, buckets, enough, limit = Infinity) =>
  buckets.map(([start, end]) => {
    const { mean, covered } = timeMean(points, start, Math.min(end, limit));
    return [(start + end) / 2, covered >= enough(end - start) ? mean : null];
  });

/** A few evening hours would misrepresent a day, so a daily mean needs half of it. */
export const dailyMeans = (points, days, limit) => bucketMeans(points, days, (length) => length / 2, limit);

export function hourlyMeans(points, start, end) {
  const buckets = [];
  for (let t = start; t < end; t += HOUR) buckets.push([t, Math.min(end, t + HOUR)]);
  return bucketMeans(points, buckets, () => MINUTE);
}

export function median(values) {
  const sorted = values.filter(isNum).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/* ---------- Ventilation ---------- */

/** W/K, or W when a temperature difference is given. */
export const heatLoss = (ach, volume, deltaT = 1) =>
  [ach, volume, deltaT].every(isNum) ? HEAT_FACTOR * ach * volume * deltaT : null;

export function averageAch(litersPerDay, volume, ppm, outdoorPpm) {
  if (![litersPerDay, volume, ppm, outdoorPpm].every(isNum) || ppm <= outdoorPpm) return null;
  return litersPerDay / 24 / (volume * 1e-3 * (ppm - outdoorPpm));
}

/**
 * Outdoor level for one day or wind spell. The backend answers for the requested days. Spells,
 * and days that moved with the time zone, apply the same 25% coverage rule to the loaded series.
 */
export function periodBaseline(series, start, end, fallback) {
  const periods = series.subperiod_baselines;
  if (periods?.length) {
    let index = baselineIndexes.get(periods);
    if (!index) {
      index = new Map(periods.map((p) => [`${p.start_ms}:${p.end_ms}`, p]));
      baselineIndexes.set(periods, index);
    }
    const known = index.get(`${start}:${end}`);
    if (known) return known.baseline_ppm;
  }
  const { mean, covered } = timeMean(series.outdoor_co2, start, end);
  return mean !== null && covered >= (end - start) / 4 ? mean : fallback;
}

/** Measured temperatures are usable only when both sensors have readings. */
export function measuredDelta(config, series) {
  const usable =
    config.indoor_temp_entity &&
    config.outdoor_temp_entity &&
    hasData(series.indoor_temp) &&
    hasData(series.outdoor_temp);
  return usable ? series.heat_loss.delta_t_k : null;
}

export const quality = (r2) =>
  r2 >= 0.98
    ? { cls: "good", icon: "check-circle", text: "Good fit" }
    : r2 >= 0.9
      ? { cls: "fair", icon: "alert-circle-outline", text: "Fair fit" }
      : { cls: "poor", icon: "alert-circle-outline", text: "Poor fit" };

/** Explain why a selection cannot be a decay, or return null when it might be one. */
export function noFitReason(points, [start, end], config, fmt) {
  if (end - start < config.min_duration_hours * HOUR) return "Window too short";
  const inside = points.slice(indexAt(points, start) + 1, indexAt(points, end) + 1);
  const span = Math.min(20 * MINUTE, (end - start) / 8);
  const head = timeMean(points, start, start + span).mean ?? inside.find(([, v]) => v !== null)?.[1];
  const tail = timeMean(points, end - span, end).mean;
  if (inside.some(([, v]) => v === null) || !isNum(head) || !isNum(tail)) return "Sensor unavailable";
  if (tail - head > config.min_drop_ppm / 2) return "Rising, room occupied";
  if (head - tail < config.min_drop_ppm) return `Drop under ${fmt.num(config.min_drop_ppm)} ppm`;
  return null;
}

const sameWindow = (item, [start, end]) => item.start_ms === start && item.end_ms === end;
export const windowAt = (windows, window) => (window && windows.find((w) => sameWindow(w, window))) || null;

/**
 * The refined fit of one room that get_series already returned for a detected window. Undefined
 * means the backend has none, so the window needs fit_decay.
 */
export function knownFit(series, room, window, config, fmt) {
  const detected = windowAt(series.windows, window);
  const own = windowAt(room.windows, window);
  const fit = detected ? detected.room_fits[room.id] : own;
  if (!detected && !own) return undefined;
  if (!fit) return { ok: false, reason: noFitReason(room.co2, window, config, fmt) || "No clean decay" };
  return {
    ...fit,
    ok: true,
    refined: true,
    start_ms: window[0],
    end_ms: window[1],
    avg_wind_speed: (detected || own).avg_wind_speed,
  };
}

/**
 * Fit one room. A quick fit holds the baseline at the outdoor level, which can fail
 * on a clean decay with a raised baseline, so retry once with a free baseline.
 * Inspecting a skipped fall shows any decaying fit, however poor: the limits already rejected it.
 */
export async function fitRoom(hass, config, room, window, refine, fmt, inspect = false) {
  const request = (free) =>
    callApi(hass, "fit_decay", config.entry_id, {
      room_id: room.id,
      start_iso: iso(window[0]),
      end_iso: iso(window[1]),
      refine: free,
    }).catch((err) => {
      if (err?.code === "invalid_input") return null;
      throw err;
    });
  const usable = (fit) =>
    fit && fit.ach > 0 && (inspect || fit.r_squared >= Math.min(USABLE_R2, config.min_r2));
  const reason = inspect ? null : noFitReason(room.co2, window, config, fmt);
  if (reason) return { ok: false, reason };
  let refined = refine;
  let fit = await request(refined);
  if (!usable(fit) && !refined) fit = await request((refined = true));
  return usable(fit)
    ? { ...fit, ok: true, refined, start_ms: window[0], end_ms: window[1] }
    : { ok: false, reason: "No clean decay" };
}

/** Medians across the rooms that produced a valid fit. */
export function summarizeFits(fits, volume) {
  const good = fits.filter((fit) => fit?.ok);
  const ach = median(good.map((fit) => fit.ach));
  return {
    count: good.length,
    ach,
    baseline: median(good.map((fit) => fit.fitted_baseline_ppm)),
    r2: median(good.map((fit) => fit.r_squared)),
    wattsPerKelvin: heatLoss(ach, volume),
  };
}

/* ---------- Why a fall was not counted ---------- */

export const REASONS = {
  small_drop: "Small drop",
  too_short: "Too short",
  poor_fit: "Poor fit",
  rate_out_of_range: "Rate out of range",
  occupied: "Occupied",
  window_open: "Window open",
  sensor_missing: "Sensor missing",
  gap: "Sensor gap",
  no_data: "No readings",
};
export const reasonName = (code) => REASONS[code] || "Not detected";

/** Smaller changes are sensor noise. The backend uses the same threshold for the day's reason. */
export const isFall = (candidate, config) =>
  Boolean(candidate) && candidate.drop_ppm >= Math.min(30, config.min_drop_ppm);

/** A measured value just below a limit must never round up to the limit itself. */
const below = (fmt, value, digits) => fmt.num(Math.floor(value * 10 ** digits + 1e-6) / 10 ** digits, digits);
const short = (fmt, value) => fmt.num(value, value % 1 ? 1 : 0);

/** One sentence with the measured value and the configured limit it missed. */
export function skipText(reason, candidate, config, fmt, coverage) {
  const hours = `${short(fmt, config.min_duration_hours)} h`;
  const drop = `${fmt.num(config.min_drop_ppm)} ppm`;
  const fall = isFall(candidate, config) ? candidate : null;
  const fell = fall && `CO₂ fell ${fmt.num(Math.floor(fall.drop_ppm))} ppm`;
  const when = fall && fmt.span(fall.start_ms, fall.end_ms);
  const lasted = fall && `${below(fmt, fall.duration_hours, 1)} h`;
  switch (reason) {
    case "no_data":
      return `Readings cover ${fmt.num(Math.floor(coverage ?? 0))}% of this day. At least 50% is needed.`;
    case "too_short":
      if (!fall) break;
      return fall.ended_by === "end"
        ? `${fell} in ${lasted} so far. Detection needs ${hours}.`
        : `${fell} in ${lasted}, then rose again. Detection needs ${hours}.`;
    case "poor_fit":
      return `${fell || "CO₂ fell"}${when ? `, ${when}` : ""}, but not along a decay curve${
        isNum(fall?.r_squared) ? ` (R² ${below(fmt, fall.r_squared, 2)})` : ""
      }. Detection needs R² ${fmt.num(config.min_r2, 2)}.`;
    case "rate_out_of_range":
      return `The fitted rate${
        isNum(fall?.ach) ? ` of ${fmt.num(fall.ach, fall.ach < 0.1 ? 3 : 2)} ACH` : ""
      } is implausible. Detection accepts ${fmt.num(0.05, 2)} to 10 ACH.`;
    case "occupied":
      return fall
        ? `${fell}, ${when}, but a room was occupied. Detection needs ${hours} without people.`
        : `The rooms were never empty for ${hours}.`;
    case "window_open":
      return fall
        ? `${fell}, ${when}, but a window or door was open. Detection needs ${hours} with them closed.`
        : `Windows and doors were never closed for ${hours} while the rooms were empty.`;
    case "sensor_missing":
      return "An occupancy or opening sensor had no usable history, so the rooms could not be confirmed as empty and closed.";
    case "gap":
      return `${fell ? `${fell} in ${lasted}, then the readings stopped` : "Readings stopped during the fall"}. Detection needs ${hours} without a gap.`;
    case "small_drop":
      if (fall) return `${fell}, ${when}. Detection needs ${drop}.`;
      return `CO₂ hardly fell. Detection needs ${drop}.`;
  }
  return `No fall met the limits: ${drop} over ${hours} with R² ${fmt.num(config.min_r2, 2)}.`;
}

/** Say what makes a fitted baseline doubtful, and what the rate is without that freedom. */
export function baselineDoubt(fit, fmt) {
  if (!fit?.baseline_unstable) return null;
  const drift = fit.baseline_drift_ppm;
  const cause = fit.baseline_hit_bound
    ? `The fitted baseline stopped at its limit of ${fmt.num(fit.fitted_baseline_ppm)} ppm.`
    : Math.abs(drift) > 80
      ? `The fitted baseline is ${fmt.num(Math.abs(drift))} ppm ${drift > 0 ? "above" : "below"} the outdoor level.`
      : "The outdoor level fits almost as well as the fitted baseline.";
  return isNum(fit.fixed_outdoor_ach)
    ? `${cause} With the baseline held at the outdoor level the rate is ${fmt.num(fit.fixed_outdoor_ach, 2)} instead of ${fmt.num(fit.ach, 2)} ACH.`
    : cause;
}

/** How old the last decay is. A few days without one is normal, a week is worth a look. */
export function decayAge(end, now, fmt) {
  if (!isNum(end)) return { tier: "stale", text: null };
  // Count calendar days at noon, so a 23- or 25-hour day still counts as one.
  const noon = (ms) => fmt.dayStart(ms) + DAY / 2;
  const days = Math.max(0, Math.round((noon(now) - noon(end)) / DAY));
  const tier = days <= 2 ? "fresh" : days < 7 ? "aging" : "stale";
  return { tier, text: days === 0 ? "Last decay today" : days === 1 ? "Last decay yesterday" : `Last decay ${fmt.num(days)} days ago` };
}

/** A 24-hour view around a window, kept inside the loaded period. */
export function viewAround([start, end], [from, to]) {
  const span = Math.max(DAY, (end - start) * 1.2);
  const right = Math.min(to, (start + end + span) / 2);
  const left = Math.max(from, right - span);
  return [left, Math.min(to, left + span)];
}

/**
 * Compare the calmest and windiest spells of consecutive days.
 * days: [{start, end, wind, ppm}] in calendar order. Four-day spells need about three weeks.
 */
export function windSpells(days) {
  const usable = days.filter((d) => isNum(d.wind) && isNum(d.ppm)).length;
  for (let size = usable >= 20 ? 4 : usable >= 8 ? 2 : 1; size; size >>= 1) {
    const spells = [];
    for (let i = 0; i + size <= days.length; i++) {
      const run = days.slice(i, i + size);
      if (run.every((d) => isNum(d.wind) && isNum(d.ppm)))
        spells.push({
          start: run[0].start,
          end: run.at(-1).end,
          wind: run.reduce((sum, d) => sum + d.wind, 0) / size,
          ppm: run.reduce((sum, d) => sum + d.ppm, 0) / size,
        });
    }
    spells.sort((a, b) => a.wind - b.wind);
    const calm = spells[0];
    const windy = spells.findLast((s) => s.start >= calm.end || s.end <= calm.start);
    if (windy && windy.wind > calm.wind) return { calm, windy };
  }
  return null;
}

/* ---------- Occupant schedules ---------- */

const [AWAY, SLEEP, STAND, PLAY, SIT, COOK, LIGHT] = [
  "Away",
  "Sleeping",
  "Standing tasks",
  "Play",
  "Sitting",
  "Cooking",
  "Light activity",
];
/** Columns are first adult, second adult, child and infant, as in the reference schedule. */
const CENTRAL = [
  ["00:00", SLEEP, SLEEP, SLEEP, SLEEP],
  ["07:30", STAND, STAND, PLAY, PLAY],
  ["08:30", AWAY, AWAY, AWAY, AWAY],
  ["12:00", COOK, SIT, SIT, PLAY],
  ["13:00", LIGHT, SIT, PLAY, PLAY],
  ["17:00", SIT, COOK, SIT, SIT],
  ["18:00", SIT, SIT, PLAY, PLAY],
  ["22:00", SLEEP, SLEEP, SLEEP, SLEEP],
];
export const PRESETS = {
  low: {
    name: "Low",
    text: "Everyone out all day",
    rows: CENTRAL.filter(([start]) => start !== "12:00" && start !== "13:00"),
  },
  central: { name: "Central", text: "Out for the morning", rows: CENTRAL },
  high: {
    name: "High",
    text: "Everyone home all day",
    rows: CENTRAL.map((row) =>
      row[0] === "08:30" ? ["08:30", "Office tasks", "Cleaning", PLAY, PLAY] : row
    ),
  },
};

/** Apply a preset's daily pattern to the household currently in the table. */
export function presetSchedule(name, occupants) {
  let adults = 0;
  const columns = occupants.map(({ age }) => (age < 3 ? 4 : age < 16 ? 3 : 1 + (adults++ % 2)));
  return PRESETS[name].rows.map((row) => ({
    start: row[0],
    person_activities: columns.map((column) => row[column]),
  }));
}

export const toMinutes = (start) => Number(start.slice(0, 2)) * 60 + Number(start.slice(3, 5));
export const toStart = (minutes) =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/** An hour after the last row, or the middle of the longest interval late in the day. */
export function nextStart(rows) {
  const times = rows.map((row) => toMinutes(row.start)).sort((a, b) => a - b);
  if (times.at(-1) + 60 < 1440) return toStart(times.at(-1) + 60);
  let best = [0, 0];
  times.forEach((t, i) => {
    const gap = (times[i + 1] ?? 1440) - t;
    if (gap > best[0]) best = [gap, t];
  });
  return best[0] >= 10 ? toStart(best[1] + Math.floor(best[0] / 10) * 5) : null;
}
