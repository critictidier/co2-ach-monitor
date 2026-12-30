/* <co2-ach-card>: dashboard card, with <co2-ach-card-editor> for the visual editor. */

import { drawChart, fitCurve } from "./chart.js";
import {
  DAY,
  Formatter,
  MINUTE,
  PANEL_URL,
  SETTINGS_URL,
  WidthTracker,
  callApi,
  clipDays,
  dailyMeans,
  decayAge,
  errorText,
  esc,
  getConfig,
  getSeries,
  heatLoss,
  isNum,
  knownFit,
  localDays,
  measuredDelta,
  morph,
  navigate,
  quality,
  reasonName,
  roomColor,
  skipText,
  summarizeFits,
  viewAround,
} from "./helpers.js";
import { icon } from "./icons.js";
import { cardStyles, editorStyles } from "./styles.js";

const CARD = "co2-ach-card";
const EDITOR = "co2-ach-card-editor";
const LAYOUTS = ["compact", "expanded"];
const MODES = ["decay", "average"];
const RELOAD_MS = 15 * MINUTE; // The integration refreshes at the same interval.

function panelUrl(config, week = false) {
  const query = new URLSearchParams();
  if (week) query.set("range", "7d");
  if (config?.entries?.length > 1) query.set("entry_id", config.entry_id);
  return query.size ? `${PANEL_URL}?${query}` : PANEL_URL;
}

class Co2AchCard extends HTMLElement {
  static getConfigElement() {
    return document.createElement(EDITOR);
  }

  static getStubConfig() {
    return { layout: "compact", mode: "decay" };
  }

  constructor() {
    super();
    this.attachShadow({ mode: "open" }).innerHTML = `<style>${cardStyles}</style><ha-card></ha-card>`;
    this._card = this.shadowRoot.querySelector("ha-card");
    this._card.addEventListener("click", (event) => this._onClick(event));
    this._widths = new WidthTracker(() => {
      this._paintFrame ??= requestAnimationFrame(() => {
        this._paintFrame = null;
        this._paint();
      });
    });
  }

  connectedCallback() {
    this._load();
    this._render();
  }

  disconnectedCallback() {
    this._widths.disconnect();
    cancelAnimationFrame(this._paintFrame);
    this._paintFrame = null;
  }

  setConfig(config) {
    const { layout = "compact", mode = "decay", design_delta_t: delta } = config || {};
    if (!config) throw new Error("Card configuration is missing");
    if (!LAYOUTS.includes(layout)) throw new Error('layout must be "compact" or "expanded"');
    if (!MODES.includes(mode)) throw new Error('mode must be "decay" or "average"');
    if (delta !== undefined && delta !== null && !(isNum(Number(delta)) && Number(delta) > 0))
      throw new Error("design_delta_t must be a positive number of kelvin");
    const previous = this._config;
    this._config = { ...config, layout, mode };
    if (previous?.mode !== mode) this._mode = mode;
    if (previous && previous.entry_id !== config.entry_id) {
      this._data = this._error = null;
      this._loadedAt = 0;
      this._token = (this._token || 0) + 1;
      this._loading = false;
    }
    this._load();
    this._render();
  }

  set hass(hass) {
    const previous = this._hass;
    this._hass = hass;
    const dark = Boolean(hass?.themes?.darkMode);
    if (dark !== this._dark) this.toggleAttribute("data-dark", (this._dark = dark));
    const previousZone = this._fmt?.timeZone;
    if (!previous || previous.locale !== hass.locale || previous.config?.time_zone !== hass.config?.time_zone) {
      this._fmt = new Formatter(hass);
      this._render();
    }
    const moved = previous && previousZone !== this._fmt.timeZone; // Midnight is somewhere else now.
    if (moved || (previous?.connected === false && hass.connected)) this._loadedAt = 0;
    // Home Assistant sets this property on every state change, so skip the call while data is fresh.
    if (!this._fresh()) this._load();
  }

  _fresh() {
    return Date.now() - (this._loadedAt || 0) < RELOAD_MS;
  }

  getCardSize() {
    return this._config?.layout === "expanded" ? 9 : 5;
  }

  getGridOptions() {
    return { columns: 12, min_columns: 9, rows: "auto" };
  }

  get _displayMode() {
    return this._config.layout === "expanded" ? this._mode : "decay";
  }

  async _load(forceRefresh = false) {
    if (!this._hass || !this._config || !this.isConnected || this._loading) return;
    if (!forceRefresh && this._fresh()) return;
    const token = (this._token = (this._token || 0) + 1);
    const current = () => token === this._token;
    this._loading = true;
    this._loadedAt = Date.now();
    this._render();
    try {
      const entry = this._config.entry_id;
      // Use the same exact time range even when cards mount a few milliseconds apart.
      const { config, end } = await getConfig(this._hass, entry, forceRefresh);
      if (!current()) return;
      if (!config.rooms.length) {
        this._data = { config };
        this._error = null;
        return;
      }
      const start = end - config.averaging_days * DAY;
      const fmt = this._fmt;
      const days = clipDays(localDays(fmt, start, end), start, end);
      const raw = await getSeries(this._hass, config.entry_id, start, end, { days, forceRefresh });
      if (!current()) return;
      const series = { ...raw, rooms: raw.rooms.map((room, i) => ({ ...room, color: roomColor(room, i) })) };
      const latest = series.windows.at(-1);
      const window = latest ? [latest.start_ms, latest.end_ms] : null;
      const fits = window ? series.rooms.map((room) => knownFit(series, room, window, config, fmt)) : [];
      this._data = {
        config, series, latest, window, fits,
        start: Date.parse(series.start_iso), end: Date.parse(series.end_iso),
      };
      this._error = null;
    } catch (err) {
      if (!current()) return;
      if (err?.code === "unauthorized") this._data = null;
      if (err?.code === "not_found" && !this._config.entry_id) this._data = { config: { rooms: [] } };
      else this._error = errorText(err);
    } finally {
      if (current()) {
        this._loading = false;
        this._render();
      }
    }
  }

  _onClick(event) {
    const target = event.target.closest("[data-act]");
    if (!target) return;
    const { act, id } = target.dataset;
    if (act === "mode") {
      this._mode = id;
    } else if (act === "retry") {
      this._load(true);
    } else if (act === "open") {
      if (event.ctrlKey || event.metaKey || event.shiftKey) return; // Let the link open a new tab.
      event.preventDefault();
      navigate(target.getAttribute("href"));
    }
    this._render();
  }

  _render() {
    if (this._queued || !this._config || !this._fmt || !this.isConnected) return;
    this._queued = true;
    queueMicrotask(() => {
      this._queued = false;
      if (!this.isConnected) return;
      const model = this._model();
      morph(this._card, this._view(model));
      this._paint(model);
    });
  }

  /** Everything both layouts show, from one load. */
  _model() {
    const data = this._data;
    const expanded = this._config.layout === "expanded";
    const mode = this._displayMode;
    if (!data?.series) return { expanded, mode, config: data?.config };
    const { config, series, fits } = data;
    const volume = series.total_volume_m3;
    const sum = summarizeFits(fits, volume);
    const lead = series.rooms.findIndex((_, i) => fits[i]?.ok);
    const useAverage = mode === "average" || !sum.count;
    const ach = useAverage ? series.average.ach : sum.ach;
    const configured = Number(this._config.design_delta_t);
    const deltaT = configured > 0 ? configured : config.design_delta_t_k;
    return {
      expanded,
      mode,
      ...data,
      sum,
      lead: lead < 0 ? null : { room: series.rooms[lead], fit: fits[lead] },
      deltaT,
      wattsPerKelvin: heatLoss(ach, volume),
      watts: heatLoss(ach, volume, deltaT),
      measured: measuredDelta(config, series),
      fromAverage: useAverage && mode === "decay" && isNum(ach),
      valid: series.rooms.filter((_, i) => fits[i]?.ok),
    };
  }

  _view(m) {
    const fmt = this._fmt;
    const { config, series, sum } = m;
    const several = (config?.entries?.length || 0) > 1;
    const title = this._config.title || (several ? config.name : "CO2 ACH Monitor");
    const head = (sub, badge = "") =>
      `<div class="head"><span class="round">${icon("molecule-co2")}</span><div><b>${esc(title)}</b><span class="sec sub">${sub}</span></div>${badge}</div>`;
    const link = (href, text) =>
      `<div class="foot" data-key="foot"><a class="btn text" data-act="open" href="${esc(href)}">${text}</a></div>`;
    const failure = this._error
      ? `<div class="alert" role="alert" data-key="error">${icon("alert-circle-outline")}<span>${esc(this._error)}</span><button class="btn text sm" data-act="retry">Retry</button></div>`
      : "";
    if (config && !config.rooms.length) {
      const admin = config.can_save ?? this._hass.user?.is_admin;
      return `${head("No CO₂ sensors configured")}<p class="none sec">${
        admin ? "Add rooms and their CO₂ sensors to measure air change rates." : "Ask an administrator to add rooms and their CO₂ sensors."
      }</p>${admin ? link(SETTINGS_URL, "Configure sensors") : ""}`;
    }
    const days = config?.averaging_days;
    const period = days ? `Last ${fmt.num(days)} day${days === 1 ? "" : "s"}` : "";
    let sub = this._error ? "Not available" : "Loading…";
    let badge = "";
    if (series) {
      const average = series.average;
      if (m.mode === "average") {
        sub = m.end - m.start >= 14 * DAY ? `${period}, daily mean` : period;
        if (isNum(average.production_ach_low) && isNum(average.production_ach_high))
          badge = `<span class="badge" title="Range for ${fmt.num(config.daily_co2_low_liters)} to ${fmt.num(config.daily_co2_high_liters)} L/day">${fmt.num(average.production_ach_low, 2)} – ${fmt.num(average.production_ach_high, 2)} ACH</span>`;
      } else {
        const { tier, text } = decayAge(m.latest?.end_ms, Date.now(), fmt);
        sub = `<span class="age" data-tier="${tier}">${text || `No decay in the last ${days === 1 ? "day" : `${fmt.num(days)} days`}`}</span>`;
        if (sum.count) {
          const q = quality(sum.r2);
          badge = `<span class="badge q ${q.cls}" title="${q.text}">${icon(q.icon)}R² ${fmt.num(sum.r2, 3)}</span>`;
        }
      }
    }
    const metric = (label, value, digits, unit, extra = "", tip = "") =>
      `<div${tip ? ` title="${tip}"` : ""}><span class="sec">${label}</span><b>${fmt.num(value, digits)}</b><small>${unit}</small>${extra ? `<span class="sec">${extra}</span>` : ""}</div>`;
    const loss = isNum(m.watts)
      ? `${fmt.num(m.watts)} W at ${fmt.num(m.deltaT)} K${m.fromAverage ? ", from average" : ""}`
      : "";
    const metrics = `<div class="m3">${metric("Decay", sum?.ach, 2, "ACH")}${metric("Average", series?.average.ach, 2, "ACH")}${metric("Vent. heat loss", m.wattsPerKelvin, 1, "W/K", loss, "Ventilation (air-change) heat loss only — excludes fabric heat loss")}</div>`;
    const modes = m.expanded
      ? `<div class="modes" data-key="modes"><div class="seg" role="group" aria-label="Mode">${MODES.map(
          (id) => `<button data-act="mode" data-id="${id}" aria-pressed="${m.mode === id}">${id === "decay" ? "Decay" : "Average"}</button>`
        ).join("")}</div></div>`
      : "";
    const recent = series && m.mode === "decay" ? this._staleReason(m) : "";
    const strip = series && m.mode === "decay" ? this._days(m) : "";
    return `${head(sub, badge)}${failure}${modes}${metrics}${recent}${this._chartArea(m)}${strip}${link(panelUrl(config), "Open full analysis")}`;
  }

  /** After a week without a decay the card says what stopped the latest one. */
  _staleReason(m) {
    const { series, config, latest } = m;
    if (decayAge(latest?.end_ms, Date.now(), this._fmt).tier !== "stale") return "";
    const row = series.daily_status.findLast((day) => day.reason);
    if (!row) return "";
    const text = skipText(row.reason, row.candidate, config, this._fmt, row.coverage_pct);
    return `<p class="why sec" data-key="why"><b>${reasonName(row.reason)}, ${esc(this._fmt.weekday(row.start_ms))}.</b> ${esc(text)}</p>`;
  }

  /** One mark per recent day, as in the panel. The whole strip opens its 7-day view. */
  _days(m) {
    const fmt = this._fmt;
    const rows = m.series.daily_status.slice(-7);
    const found = rows.filter((row) => row.window).length;
    const days = rows.length === 1 ? "1 day" : `${fmt.num(rows.length)} days`;
    const label = `A decay on ${fmt.num(found)} of the last ${days}. Open the 7-day view.`;
    return `<a class="days" data-key="days" data-act="open" href="${esc(panelUrl(m.config, true))}" aria-label="${label}"><span>Decay on ${fmt.num(found)} of ${days}</span><span class="dots">${rows
      .map((row) => `<span><i class="g ${row.status}"></i><small>${esc(fmt.weekday(row.start_ms, "narrow"))}</small></span>`)
      .join("")}</span></a>`;
  }

  _caption(m, room = "") {
    const fmt = this._fmt;
    // The caption shows the median room, which a minority of doubtful fits does not move much.
    const good = m.fits.filter((fit) => fit?.ok);
    const unsure = good.filter((fit) => fit.baseline_unstable).length * 2 >= good.length ? ", uncertain" : "";
    return `<div class="cap sec" data-key="cap"><span>${esc(room + fmt.span(...m.window, true))}</span><span>Baseline ${fmt.num(m.sum.baseline)} ppm${unsure}</span></div>`;
  }

  _chartArea(m) {
    const height = m.expanded ? 200 : 72;
    if (!m.series)
      return this._error
        ? ""
        : `<div class="wait" data-key="wait" style="height:${height}px" role="status" aria-label="Loading"><div class="spinner"></div></div>`;
    if (m.expanded) {
      const rooms = this._expandedRooms(m);
      const legend = rooms
        .map((room) => `<span class="lg"><i style="background:${room.color}"></i>${esc(room.name)}</span>`)
        .join("");
      return `<div class="legend" data-key="legend">${legend}</div><div class="chart" id="chart" data-host data-key="chart" style="height:${height}px"></div>${m.mode === "decay" && m.lead ? this._caption(m) : ""}`;
    }
    if (!m.lead) return "";
    return `<div class="chart spark" id="chart" data-host data-key="spark" style="height:${height}px"></div>${this._caption(m, `${m.lead.room.name}, `)}`;
  }

  /** Decay mode shows the rooms that were fitted, or every room when there is no decay. */
  _expandedRooms(m) {
    return m.mode === "decay" && m.valid.length ? m.valid : m.series.rooms;
  }

  _paint(m) {
    const host = this._card.querySelector("#chart");
    if (!host) return;
    m ??= this._model();
    const fmt = this._fmt;
    const width = this._widths.of(host);
    const series = (rooms) => rooms.map(({ id, name, color, co2 }) => ({ id, name, color, points: co2 }));
    const curve = m.lead ? fitCurve(m.lead.fit) : null;
    if (!m.expanded) {
      drawChart(host, {
        fmt,
        width,
        spark: true,
        height: 72,
        range: m.window,
        window: m.window,
        series: series([m.lead.room]),
        curve,
        label: `${m.lead.room.name} CO₂ decay and fitted curve`,
      });
      return;
    }
    const isDecay = m.mode === "decay";
    const whole = [m.start, m.end];
    const daily = !isDecay && m.end - m.start >= 14 * DAY;
    let rooms = this._expandedRooms(m);
    if (daily) {
      if (this._data.dailyZone !== fmt.timeZone) {
        const days = localDays(fmt, ...whole);
        this._data.dailyRooms = rooms.map((room) => ({ ...room, co2: dailyMeans(room.co2, days, m.end) }));
        this._data.dailyZone = fmt.timeZone;
      }
      rooms = this._data.dailyRooms;
    }
    drawChart(host, {
      fmt,
      width,
      height: 200,
      ticks: 4,
      range: isDecay ? (m.window ? viewAround(m.window, whole) : [Math.max(m.start, m.end - DAY), m.end]) : whole,
      series: series(rooms),
      ...(daily ? { daily: true, gap: 1.5 * DAY } : {}),
      window: isDecay && m.lead ? m.window : null,
      curve: isDecay ? curve : null,
      label: isDecay ? "CO₂ decay by room" : "CO₂ concentration by room",
    });
  }
}

class Co2AchCardEditor extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" }).innerHTML = `<style>${editorStyles}</style><div class="form"></div>`;
    this._form = this.shadowRoot.querySelector(".form");
    this._form.addEventListener("change", (event) => this._changed(event));
    this._form.addEventListener("input", (event) => {
      if (event.target.localName === "input") this._changed(event);
    });
  }

  setConfig(config) {
    this._config = { ...config };
    this._render();
  }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    this.toggleAttribute("data-dark", Boolean(hass?.themes?.darkMode));
    if (first) this._loadEntries();
  }

  connectedCallback() {
    this._render();
  }

  async _loadEntries() {
    try {
      const config = await callApi(this._hass, "get_config");
      this._entries = config.entries;
      this._delta = config.design_delta_t_k;
    } catch {
      this._entries = []; // The card itself reports connection and access problems.
    }
    this._render();
  }

  _changed(event) {
    const { name } = event.target;
    if (!name) return;
    const config = { ...this._config };
    const value = event.target.value.trim();
    if (name === "design_delta_t") {
      if (value === "") delete config[name];
      else if (Number(value) > 0) config[name] = Number(value);
      else return;
    } else if (value === "") delete config[name];
    else config[name] = value;
    if (JSON.stringify(config) === JSON.stringify(this._config)) return;
    this._config = config;
    this._render();
    this.dispatchEvent(new CustomEvent("config-changed", { detail: { config }, bubbles: true, composed: true }));
  }

  _render() {
    if (!this._config || !this.isConnected) return;
    const { layout = "compact", mode = "decay", entry_id = "", title = "", design_delta_t: delta } = this._config;
    const select = (name, label, value, options, help = "") =>
      `<label data-key="${name}"><span>${label}</span><select name="${name}" data-value="${esc(value)}">${options
        .map(([id, text]) => `<option value="${esc(id)}" ${id === value ? "selected" : ""}>${esc(text)}</option>`)
        .join("")}</select>${help ? `<small>${help}</small>` : ""}</label>`;
    const entries = (this._entries || []).map((entry) => [entry.entry_id, entry.name]);
    if (entry_id && !entries.some(([id]) => id === entry_id)) entries.push([entry_id, entry_id]);
    morph(
      this._form,
      `${select("layout", "Layout", layout, [
        ["compact", "Compact"],
        ["expanded", "Expanded, with chart"],
      ])}${
        layout === "expanded"
          ? select("mode", "Mode shown first", mode, [
              ["decay", "Decay"],
              ["average", "Average"],
            ])
          : ""
      }${select("entry_id", "Building", entry_id, [["", "First available building"], ...entries])}<label data-key="title"><span>Title</span><input name="title" type="text" value="${esc(title)}" placeholder="CO2 ACH Monitor"></label><label data-key="delta"><span>Design ΔT (K)</span><input name="design_delta_t" type="number" inputmode="decimal" min="1" step="1" value="${esc(delta ?? "")}" placeholder="${esc(this._delta ?? "")}"><small>Leave empty to use the building's own setting.</small></label>`
    );
  }
}

if (!customElements.get(CARD)) customElements.define(CARD, Co2AchCard);
if (!customElements.get(EDITOR)) customElements.define(EDITOR, Co2AchCardEditor);

window.customCards = window.customCards || [];
if (!window.customCards.some((card) => card.type === CARD))
  window.customCards.push({
    type: CARD,
    name: "CO2 ACH Monitor",
    description: "Air change rate, fit quality and ventilation heat loss from CO₂ sensors.",
    preview: true,
    documentationURL: "https://github.com/critictidier/co2-ach-monitor",
  });
