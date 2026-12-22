/* <co2-ach-panel>: sidebar panel at /co2-ach-monitor. State and events live here, markup in panel-views.js. */

import { drawChart, drawProfile, drawScatter, fitCurve } from "./chart.js";
import {
  DAY,
  Formatter,
  MINUTE,
  MIN_WINDOW_MS,
  PRESETS,
  SETTINGS_URL,
  averageAch,
  calendarDays,
  callApi,
  dailyMeans,
  errorText,
  fitRoom,
  getSeries,
  hourlyMeans,
  isNum,
  morph,
  navigate,
  nextStart,
  periodBaseline,
  presetSchedule,
  roomColor,
  summarizeFits,
  timeMean,
  viewAround,
  windSpells,
} from "./helpers.js";
import { panelView } from "./panel-views.js";
import { panelStyles } from "./styles.js";

const RANGE_DAYS = { "24h": 1, "7d": 7, "30d": 30 };
const DAILY_FROM_DAYS = 14;
const MOBILE_WIDTH = 720;
let rowIds = 0;

const withIds = (rows) =>
  rows.map((row) => ({ id: ++rowIds, start: row.start, person_activities: [...row.person_activities] }));
/** Fixed key order, so schedules compare reliably whatever order storage returns. */
const plainSchedule = (occupants, rows) => ({
  occupants: occupants.map(({ gender, age }) => ({ gender, age })),
  schedule: [...rows].sort(byStart).map(({ start, person_activities }) => ({
    start,
    person_activities: [...person_activities],
  })),
});
const customProfile = (person) => person.gender !== "average";
const byStart = (a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0);

class Co2AchPanel extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" }).innerHTML = `<style>${panelStyles}</style><div class="root"></div>`;
    this._root = this.shadowRoot.querySelector(".root");
    this._timers = new Map();
    this.mode = "decay";
    this.showWind = true;
    this._resetBuilding();
    for (const type of ["click", "change", "input", "focusout"])
      this._root.addEventListener(type, (event) => this[`_on_${type}`](event));
    this._resize = new ResizeObserver(([entry]) => {
      const width = Math.round(entry.contentRect.width);
      if (width === this._width) return;
      const mobile = this.mobile;
      this._width = width;
      if (mobile !== this.mobile) this._render();
      else this._paintFrame ??= requestAnimationFrame(() => {
        this._paintFrame = null;
        this._paint();
      });
    });
  }

  connectedCallback() {
    this._resize.observe(this);
    this._render();
  }

  disconnectedCallback() {
    this._resize.disconnect();
    cancelAnimationFrame(this._paintFrame);
    this._paintFrame = null;
    this._clearTimers();
  }

  _clearTimers() {
    for (const timer of this._timers.values()) clearTimeout(timer);
    this._timers.clear();
  }

  /* ---------- Properties set by Home Assistant ---------- */

  set hass(hass) {
    const previous = this._hass;
    this._hass = hass;
    this.toggleAttribute("data-dark", Boolean(hass?.themes?.darkMode));
    if (
      !previous ||
      previous.locale !== hass.locale ||
      previous.config?.time_zone !== hass.config?.time_zone
    ) {
      const key = this.fmt?.key;
      this.fmt = new Formatter(hass);
      if (previous && key !== this.fmt.key) {
        if (this.average.data) this._prepare(this.average.data, true);
        this._render();
      }
    }
    if (!previous) this._refresh();
    else if (previous.connected === false && hass.connected) this._refresh();
  }

  get hass() {
    return this._hass;
  }

  set narrow(value) {
    if (this._narrow === Boolean(value)) return;
    this._narrow = Boolean(value);
    this._render();
  }

  get narrow() {
    return Boolean(this._narrow);
  }

  /* ---------- Derived state read by the views ---------- */

  get mobile() {
    return this.narrow || (this._width || Infinity) < MOBILE_WIDTH;
  }

  get isAdmin() {
    return this.config?.can_save ?? Boolean(this._hass?.user?.is_admin);
  }

  get busy() {
    return this._loading > 0 || this.decay.busy || this.average.busy;
  }

  get visibleRooms() {
    return (this.decay.data?.rooms || []).filter((room) => !this.hiddenRooms.has(room.id));
  }

  shownRange() {
    return this.mode === "decay" ? this.decay.view : this.average.range;
  }

  atNow(end) {
    return end >= Date.now() - 5 * MINUTE;
  }

  fitSummary() {
    return summarizeFits(
      this.visibleRooms.map((room) => this.fits[room.id]),
      this.decay.data?.total_volume_m3
    );
  }

  dailyLiters() {
    return this.daily ?? this.config.daily_co2_liters;
  }

  /** People whose CO₂ rate differs from the default average profile. */
  customProfiles() {
    return this.schedule.occupants.filter(customProfile).length;
  }

  /** Every average rate is proportional to production, so a preview only needs this factor. */
  productionRatio() {
    return this.dailyLiters() / this.config.daily_co2_liters;
  }

  averageResult() {
    const data = this.average.data;
    if (!data) return null;
    const ratio = this.dailyLiters() / data.dailyLiters;
    const scaled = Object.entries(data.average).map(([key, value]) => [
      key,
      isNum(value) && key.includes("ach") ? value * ratio : value,
    ]);
    const result = Object.fromEntries(scaled);
    // The limits can change with a saved schedule, so take them from the current settings.
    const bound = (liters) =>
      averageAch(
        liters * this.productionRatio(),
        result.total_volume_m3,
        result.weighted_mean_co2_ppm,
        result.outdoor_co2_ppm
      );
    result.production_ach_low = bound(this.config.daily_co2_low_liters);
    result.production_ach_high = bound(this.config.daily_co2_high_liters);
    return result;
  }

  windowInputType() {
    const [start, end] = this.decay.view;
    return end - start <= DAY ? "time" : "datetime-local";
  }

  activePreset() {
    const current = JSON.stringify(this._schedulePayload().schedule);
    return Object.keys(PRESETS).find(
      (id) => JSON.stringify(presetSchedule(id, this.schedule.occupants)) === current
    );
  }

  scheduleDirty() {
    const { occupants, rows } = this.schedule;
    const total = this.schedule.preview?.daily_co2_liters;
    return (
      JSON.stringify(plainSchedule(occupants, rows)) !==
        JSON.stringify(plainSchedule(this.config.occupants, this.config.schedule)) ||
      (isNum(total) && Math.abs(total - this.config.daily_co2_liters) > 0.5)
    );
  }

  /* ---------- Loading ---------- */

  _resetBuilding() {
    this._clearTimers();
    const now = Date.now();
    this._loading = 0;
    this._generation = (this._generation || 0) + 1;
    this.config = null;
    this.unconfigured = false;
    this.error = null;
    this.decay = { kind: "24h", ctx: [now - 7 * DAY, now], view: [now - DAY, now], live: true };
    this.average = { kind: "30d", range: [now - 30 * DAY, now], live: true };
    this.selection = this.selectionDraft = this.selectionError = null;
    this.fits = {};
    this.fitting = false;
    this.refining = new Set();
    this.focusedRoom = null;
    this.hiddenRooms = new Set();
    this.allChips = false;
    this.daily = null;
    this.heat = {};
    this.schedule = { occupants: [], rows: [], profiles: false };
    this._fitToken = (this._fitToken || 0) + 1;
    this._previewToken = (this._previewToken || 0) + 1;
  }

  /** Reload settings and every period already on screen. Existing values stay visible meanwhile. */
  async _refresh(forceRefresh = false) {
    const generation = this._generation;
    const first = !this.config;
    this._loading++;
    this.error = null;
    this._render();
    try {
      const config = await callApi(this._hass, "get_config", this.entryId);
      if (generation !== this._generation) return;
      const edited = !first && this.config.can_save === config.can_save && this.schedule.rows.length && this.scheduleDirty();
      this.entryId = config.entry_id;
      this.config = { ...config, rooms: config.rooms.map((r, i) => ({ ...r, color: roomColor(r, i) })) };
      this.unconfigured = !config.rooms.length;
      if (!edited) this._loadSchedule();
      if (this.unconfigured) return;
      const now = Date.now();
      if (this.decay.live) {
        const { ctx, view, kind } = this.decay;
        this.decay.ctx = [now - (first ? this._contextSpan() : ctx[1] - ctx[0]), now];
        if (kind !== "24h") this.decay.view = this.decay.ctx;
        else if (first || view[1] >= ctx[1]) this.decay.view = [now - DAY, now];
      }
      if (this.average.live)
        this.average.range = [now - (this.average.range[1] - this.average.range[0]), now];
      const jobs = [this._loadDecay({ keep: true, jump: first, forceRefresh })];
      if (this.average.data || this.mode !== "decay") jobs.push(this._loadSeries(this.average, forceRefresh));
      await Promise.all(jobs);
    } catch (err) {
      if (generation !== this._generation) return;
      if (err?.code === "not_found" && !this.config) this.unconfigured = true;
      else this._fail(err);
    } finally {
      if (generation === this._generation) {
        this._loading--;
        this._render();
      }
    }
  }

  _fail(err) {
    if (err?.code === "unauthorized") this._resetBuilding();
    this.error = errorText(err);
    this._render();
  }

  /** Detected windows need more history than the 24-hour view itself. */
  _contextSpan() {
    return Math.min(30, Math.max(7, this.config.averaging_days)) * DAY;
  }

  /** Slots are replaced when the building changes, so late answers write to a discarded object. */
  async _loadSeries(slot, forceRefresh = false) {
    const token = (slot.token = (slot.token || 0) + 1);
    const [start, end] = slot.ctx || slot.range;
    slot.busy = true;
    this._render();
    try {
      // Only the average view compares days, and a fixed outdoor level is the same for all of them.
      const fmt = this.fmt;
      const days =
        slot === this.average && this.config.outdoor_co2_mode !== "fallback"
          ? calendarDays(fmt, start, end)
          : undefined;
      const series = await getSeries(this._hass, this.entryId, start, end, days, forceRefresh);
      if (token !== slot.token || !this.config) return false;
      const colors = new Map(this.config.rooms.map((room) => [room.id, room.color]));
      const data = {
        ...series,
        rooms: series.rooms.map((room, i) => ({ ...room, color: colors.get(room.id) || roomColor(room, i) })),
        start,
        end,
        dailyLiters: this.config.daily_co2_liters,
      };
      slot.data = this._prepare(data, slot === this.average, fmt === this.fmt ? days : undefined);
      return slot === this.decay || slot === this.average;
    } catch (err) {
      if (token === slot.token && (slot === this.decay || slot === this.average)) this._fail(err);
      return false;
    } finally {
      if (token === slot.token) {
        slot.busy = false;
        this._render();
      }
    }
  }

  /** Daily figures depend on the time zone, so they are derived once per load. */
  _prepare(data, isAverage, days) {
    if (!isAverage) return data;
    days ??= calendarDays(this.fmt, data.start, data.end);
    data.daily = data.end - data.start >= DAILY_FROM_DAYS * DAY - MINUTE;
    if (data.daily) {
      data.chartRooms = data.rooms.map((room) => ({ ...room, co2: dailyMeans(room.co2, days) }));
      data.chartWind = hourlyMeans(data.wind_speed, data.start, data.end);
    } else {
      data.chartRooms = data.rooms;
      data.chartWind = data.wind_speed;
    }
    data.days = days.map(([start, end]) => {
      const complete = ({ mean, covered }) => (covered >= DAY * 0.75 ? mean : null);
      return {
        start,
        end,
        wind: complete(timeMean(data.wind_speed, start, end)),
        ppm: complete(timeMean(data.weighted_co2, start, end)),
        baseline: this._baseline(data, start, end),
      };
    });
    data.spells = windSpells(data.days);
    for (const spell of Object.values(data.spells || {}))
      spell.baseline = this._baseline(data, spell.start, spell.end);
    return data;
  }

  _baseline(data, start, end) {
    return periodBaseline(data, start, end, this.config.baseline_ppm);
  }

  /* ---------- Decay ---------- */

  async _loadDecay({ keep = false, jump = false, forceRefresh = false } = {}) {
    if (!(await this._loadSeries(this.decay, forceRefresh))) return;
    const { data, ctx, kind } = this.decay;
    if (keep && this.selection && this.selection[0] >= ctx[0] && this.selection[1] <= ctx[1]) {
      if (kind === "24h") this.decay.view = viewAround(this.selection, ctx);
      this._fit();
      return;
    }
    const [from, to] = jump ? ctx : this.decay.view;
    this._selectLatest(data.windows, from, to);
  }

  /** Pick the most recent detected window that lies mostly inside the period. */
  _selectLatest(windows, from, to) {
    const latest = windows.findLast((w) => {
      const middle = (w.start_ms + w.end_ms) / 2;
      return middle > from && middle < to;
    });
    this._select(latest ? [latest.start_ms, latest.end_ms] : null, true);
  }

  _select(window, refine) {
    this.selection = window;
    this.selectionDraft = this.selectionError = null;
    this.selectionRefine = refine;
    if (window && this.decay.kind === "24h") {
      const [from, to] = this.decay.view;
      if (window[0] < from || window[1] > to) this.decay.view = viewAround(window, this.decay.ctx);
    }
    this._fit();
  }

  async _fit() {
    const token = ++this._fitToken;
    clearTimeout(this._timers.get("fit"));
    this.refining.clear();
    const window = this.selection;
    if (!window) {
      this.fits = {};
      this.fitting = false;
      this._render();
      return;
    }
    const refine = this.selectionRefine;
    this.fitting = true;
    this._render();
    let fits = {};
    let failure = null;
    try {
      const rooms = this.visibleRooms;
      const results = await Promise.all(
        rooms.map((room) => fitRoom(this._hass, this.config, room, window, refine, this.fmt))
      );
      fits = Object.fromEntries(results.map((fit, i) => [rooms[i].id, fit]));
    } catch (err) {
      failure = err;
    }
    if (token !== this._fitToken) return;
    this.fits = fits;
    this.fitting = false;
    this._keepFocus();
    if (failure) this._fail(failure);
    this._render();
  }

  async _fitOne(id, refine) {
    const token = this._fitToken;
    const room = this.decay.data?.rooms.find((r) => r.id === id);
    if (!room || !this.selection) return;
    this.refining.add(id);
    this._render();
    try {
      const fit = await fitRoom(this._hass, this.config, room, this.selection, refine, this.fmt);
      if (token === this._fitToken) this.fits = { ...this.fits, [id]: fit };
    } catch (err) {
      if (token === this._fitToken) this._fail(err);
    }
    if (token !== this._fitToken) return;
    this.refining.delete(id);
    this._keepFocus();
    this._render();
  }

  _keepFocus() {
    const good = this.visibleRooms.filter((room) => this.fits[room.id]?.ok);
    if (!good.some((room) => room.id === this.focusedRoom)) this.focusedRoom = good[0]?.id ?? null;
  }

  _toggleRoom(id) {
    if (this.hiddenRooms.delete(id)) {
      if (!this.fits[id] && this.selection && !this.fitting) this._fitOne(id, this.selectionRefine);
      else if (this.fitting) this._fit();
    } else this.hiddenRooms.add(id);
    this._keepFocus();
  }

  _editWindow(index, value) {
    const draft = [...(this.selectionDraft || this.selection || [null, null])];
    const [from, to] = this.decay.view;
    draft[index] =
      this.windowInputType() === "time" ? this.fmt.parseTime(value, from) : this.fmt.parseDateTime(value);
    this.selectionDraft = draft;
    this.selectionError = null;
    if (!isNum(draft[0]) || !isNum(draft[1])) return;
    if (draft[1] - draft[0] < MIN_WINDOW_MS)
      this.selectionError = "End must be at least 25 minutes after the start";
    else if (draft[0] < from - MINUTE || draft[1] > to + MINUTE)
      this.selectionError = "Choose times inside the period shown";
    if (this.selectionError) return;
    this.selection = [Math.max(from, draft[0]), Math.min(to, draft[1])];
    this.selectionDraft = null;
    this.selectionRefine = false;
    this.fitting = true;
    this._fitToken++; // Answers for the previous window no longer apply.
    this._later("fit", 400, () => this._fit());
  }

  /* ---------- Periods ---------- */

  _setRange(kind) {
    const now = Date.now();
    const isDecay = this.mode === "decay";
    const slot = this[this.mode];
    const current = slot.range || slot.ctx;
    slot.pending = null;
    slot.kind = kind;
    if (isDecay && kind === "24h") {
      if (this.selection) slot.view = viewAround(this.selection, slot.ctx);
      else slot.view = [Math.max(slot.ctx[0], slot.ctx[1] - DAY), slot.ctx[1]];
      return;
    }
    const range =
      kind === "custom"
        ? [this.fmt.dayStart(current[0]), current[1]]
        : [now - RANGE_DAYS[kind] * DAY, now];
    this._setPeriod(range, { live: kind !== "custom" });
  }

  _setPeriod(range, { live = false, slot = this[this.mode] } = {}) {
    slot.pending = null;
    if (slot === this.decay) {
      Object.assign(this.decay, { ctx: range, view: range, live });
      this._loadDecay({ keep: true });
    } else {
      Object.assign(this.average, { range, live });
      this._loadSeries(this.average);
    }
  }

  _shift(direction) {
    const now = Date.now();
    const [start, end] = this.shownRange();
    const span = end - start;
    const newEnd = Math.min(now, end + direction * span);
    const range = [newEnd - span, newEnd];
    if (this.mode !== "decay" || this.decay.kind !== "24h") {
      this._setPeriod(range, { live: this.atNow(newEnd) });
      return;
    }
    const { ctx } = this.decay;
    this.decay.view = range;
    if (range[0] >= ctx[0] && range[1] <= ctx[1] && this.decay.data) {
      this._selectLatest(this.decay.data.windows, ...range);
      return;
    }
    const right = Math.min(now, newEnd + 3 * DAY);
    this.decay.ctx = [Math.min(range[0], right - this._contextSpan()), right];
    this.decay.live = right === now;
    this._loadDecay();
  }

  _editCustom(index, value) {
    const slot = this[this.mode];
    const range = [...(slot.pending || slot.range || slot.ctx)];
    const day = this.fmt.parseDateTime(value);
    const now = Date.now();
    // Typing a year passes through values such as 0002 before it is complete.
    if (!isNum(day) || day > now || this.fmt.parts(day).year < 2000) return;
    if (index) range[1] = Math.min(now, this.fmt.dayStart(day, 1));
    else range[0] = day;
    if (range[0] >= range[1]) {
      if (index) range[0] = day;
      else range[1] = Math.min(now, this.fmt.dayStart(day, 1));
    }
    slot.pending = range;
    // A delayed date edit belongs to the original view, even after a tab switch.
    this._later(`custom-${this.mode}`, 500, () => {
      if (slot.pending === range) this._setPeriod(range, { slot });
    });
  }

  _setMode(mode) {
    this.mode = mode;
    if (mode === "occupants" && !this.schedule.preview && !this.schedule.pending) this._previewSoon(0);
    if (mode !== "decay" && !this.average.data && !this.average.busy) this._loadSeries(this.average);
  }

  /* ---------- Schedule ---------- */

  _loadSchedule() {
    const { occupants, schedule } = this.config;
    const copy = {
      occupants: occupants.map((p) => ({ ...p })),
      rows: withIds(schedule),
      profiles: this.schedule.profiles || occupants.some(customProfile), // Never hide saved choices.
    };
    clearTimeout(this._timers.get("preview"));
    this._previewToken++;
    this.schedule = { ...this.schedule, ...copy, pending: false, error: null };
    if (this.mode === "occupants") this._previewSoon(0);
    else this.schedule.preview = null;
  }

  _schedulePayload() {
    return {
      ...plainSchedule(this.schedule.occupants, this.schedule.rows),
      interpolate_age: Boolean(this.config?.interpolate_age),
    };
  }

  _calculate(payload, save) {
    return callApi(this._hass, "calculate_schedule", this.entryId, { ...payload, save });
  }

  _previewSoon(delay = 250) {
    const s = this.schedule;
    const starts = s.rows.map((row) => row.start);
    const repeated = starts.find((start, i) => starts.indexOf(start) !== i);
    s.error = repeated ? `Two rows start at ${repeated}. Each start time must be different.` : null;
    this._previewToken++;
    s.pending = !s.error;
    if (s.error) clearTimeout(this._timers.get("preview"));
    else this._later("preview", delay, () => this._preview());
  }

  async _preview() {
    const token = this._previewToken;
    const s = this.schedule;
    const payload = this._schedulePayload();
    const household = JSON.stringify([payload.occupants, payload.interpolate_age]);
    const calls = [this._calculate(payload, false)];
    const names = Object.keys(PRESETS);
    if (household !== s.presetHousehold)
      for (const name of names)
        calls.push(
          this._calculate({ ...payload, schedule: presetSchedule(name, payload.occupants) }, false)
        );
    try {
      const [preview, ...presets] = await Promise.all(calls);
      if (token !== this._previewToken) return;
      s.preview = preview;
      if (presets.length) {
        s.presetTotals = Object.fromEntries(names.map((name, i) => [name, presets[i].daily_co2_liters]));
        s.presetHousehold = household;
      }
    } catch (err) {
      if (token !== this._previewToken) return;
      s.error = errorText(err);
    }
    s.pending = false;
    this._render();
  }

  async _apply() {
    const s = this.schedule;
    if (!this.config.can_save || s.applying || s.pending || s.error) return;
    const generation = this._generation;
    const payload = this._schedulePayload();
    s.applying = true;
    this._render();
    try {
      const result = await this._calculate(payload, true);
      if (generation !== this._generation) return;
      this.config = {
        ...this.config,
        occupants: payload.occupants,
        schedule: payload.schedule,
        daily_co2_liters: result.daily_co2_liters,
        daily_co2_low_liters: result.daily_co2_low_liters,
        daily_co2_high_liters: result.daily_co2_high_liters,
      };
      this.daily = null;
      s.applying = false;
      this._refresh();
    } catch (err) {
      if (generation === this._generation) this._fail(err);
    } finally {
      s.applying = false;
      this._render();
    }
  }

  /* ---------- Events ---------- */

  _later(name, delay, run) {
    clearTimeout(this._timers.get(name));
    this._timers.set(name, setTimeout(run, delay));
  }

  _on_click(event) {
    const target = event.target.closest("[data-act]");
    if (!target || target.disabled) return;
    const { act, id } = target.dataset;
    if (act === "chip" && target.getAttribute("aria-pressed") === "true") return;
    const s = this.schedule;
    const actions = {
      menu: () => this.dispatchEvent(new CustomEvent("hass-toggle-menu", { bubbles: true, composed: true })),
      refresh: () => this._refresh(true),
      settings: () => navigate(SETTINGS_URL),
      dismiss: () => (this.error = null),
      mode: () => this._setMode(id),
      range: () => this._setRange(id),
      shift: () => this._shift(Number(id)),
      wind: () => (this.showWind = !this.showWind),
      toggle: () => this._toggleRoom(id),
      focus: () => {
        if (this.fits[id]?.ok && !this.hiddenRooms.has(id)) this.focusedRoom = id;
      },
      refine: () => {
        this.focusedRoom = id;
        this._fitOne(id, true);
      },
      chip: () => {
        const window = this.decay.data.windows.find((w) => String(w.start_ms) === id);
        const selection = [window.start_ms, window.end_ms];
        this.decay.kind = "24h";
        this.decay.view = viewAround(selection, this.decay.ctx);
        this._select(selection, true);
      },
      "all-chips": () => (this.allChips = true),
      preset: () => {
        s.rows = withIds(presetSchedule(id, s.occupants));
        this._previewSoon(0);
      },
      "add-row": () => {
        const start = nextStart(s.rows);
        if (!start) return;
        const before = s.rows.findLast((row) => row.start < start);
        s.rows.push(...withIds([{ start, person_activities: before.person_activities }]));
        s.rows.sort(byStart);
        this._previewSoon();
      },
      "drop-row": () => {
        s.rows = s.rows.filter((row) => String(row.id) !== id);
        this._previewSoon();
      },
      "add-person": () => {
        if (s.occupants.length >= 6) return;
        s.occupants.push({ gender: "average", age: 30 });
        for (const row of s.rows) row.person_activities.push(row.person_activities[0]);
        this._previewSoon();
      },
      profiles: () => (s.profiles = !s.profiles),
      "drop-person": () => {
        if (s.occupants.length < 2) return;
        s.occupants.splice(Number(id), 1);
        for (const row of s.rows) row.person_activities.splice(Number(id), 1);
        this._previewSoon();
      },
      apply: () => this._apply(),
    };
    actions[act]?.();
    this._render();
  }

  _on_input(event) {
    const { field, id } = event.target.dataset;
    const text = event.target.value;
    const value = text.trim() === "" ? NaN : Number(text);
    if (field === "daily") {
      if (!(value > 0)) return;
      this.daily = value;
    } else if (field === "heat") {
      if (!isNum(value)) return;
      if (["volume", "design", "storm"].includes(id) && value < 0) return;
      this.heat = { ...this.heat, [id]: value };
    } else if (field === "age") {
      if (!(value >= 0 && value <= 120)) return;
      this.schedule.occupants[id].age = value;
      this._previewSoon();
    } else return;
    this._render();
  }

  _on_change(event) {
    const { field, id, person } = event.target.dataset;
    const { value } = event.target;
    const s = this.schedule;
    const row = s.rows.find((r) => String(r.id) === id);
    if (field === "entry") {
      this._resetBuilding();
      this.entryId = value;
      this._refresh();
    } else if (field === "window") this._editWindow(Number(id), value);
    else if (field === "custom") this._editCustom(Number(id), value);
    else if (field === "profile") {
      s.occupants[id].gender = value;
      this._previewSoon();
    } else if (field === "activity") {
      row.person_activities[person] = value;
      this._previewSoon();
    } else if (field === "start" && value && row !== s.rows[0]) {
      row.start = value.slice(0, 5); // Rows keep their place until the field loses focus.
      this._previewSoon();
    } else return;
    this._render();
  }

  _on_focusout(event) {
    if (event.target.localName !== "input") return;
    if (event.target.dataset.field === "start") this.schedule.rows.sort(byStart);
    // Restore the stored value when an edit was left incomplete.
    setTimeout(() => this._render());
  }

  /* ---------- Rendering ---------- */

  _render() {
    if (this._queued || !this.isConnected || !this.fmt) return;
    this._queued = true;
    queueMicrotask(() => {
      this._queued = false;
      if (!this.isConnected) return;
      this._root.className = this.mobile ? "root mobile" : "root";
      morph(this._root, panelView(this));
      this._paint();
    });
  }

  _paint() {
    const { fmt } = this;
    const find = (id) => this._root.querySelector(`#${id}`);
    const chart = find("chart");
    if (chart) {
      const isDecay = this.mode === "decay";
      const { data } = this[this.mode];
      const rooms = (isDecay ? data.rooms : data.chartRooms).filter((room) => !this.hiddenRooms.has(room.id));
      const fit = isDecay && !this.fitting ? this.fits[this.focusedRoom] : null;
      const spells = !isDecay && this.config.wind_speed_entity ? data.spells : null;
      drawChart(chart, {
        fmt,
        range: isDecay ? this.decay.view : [data.start, data.end],
        height: this.mobile ? 300 : 380,
        series: rooms.map(({ id, name, color, co2 }) => ({ id, name: this._roomName(id, name), color, points: co2 })),
        ...(!isDecay && data.daily ? { gap: 1.5 * DAY, daily: true } : {}),
        wind:
          this.showWind && this.config.wind_speed_entity
            ? isDecay
              ? data.wind_speed
              : data.chartWind
            : null,
        bands: spells
          ? [
              { ...spells.calm, label: "Calm" },
              { ...spells.windy, label: "Windy" },
            ]
          : isDecay && this.decay.kind !== "24h"
            ? data.windows.map((w) => ({ start: w.start_ms, end: w.end_ms }))
            : [],
        window: isDecay ? this.selection : null,
        curve: fit?.ok ? fitCurve(fit) : null,
        focus: isDecay && fit?.ok ? this.focusedRoom : null,
        onSelect: isDecay ? (window) => this._select(window, false) : null,
        emptyText: rooms.length ? undefined : "All rooms are hidden",
        label: `CO₂ concentration by room, ${fmt.days(...this.shownRange(), true)}`,
      });
    }
    const scatter = find("scatter");
    if (scatter) {
      const data = this.average.data;
      const { calm, windy } = data.spells;
      const marked = (d) => [calm, windy].some((s) => d.start >= s.start && d.end <= s.end);
      const points = data.days
        .map((d) => ({
          wind: d.wind,
          ach: averageAch(this.dailyLiters(), data.total_volume_m3, d.ppm, d.baseline),
          marked: marked(d),
          label: fmt.day(d.start),
        }))
        .filter((point) => isNum(point.wind) && isNum(point.ach));
      if (points.length) drawScatter(scatter, { fmt, points });
      else scatter.textContent = "";
    }
    const profile = find("prof");
    if (profile) drawProfile(profile, { fmt, intervals: this.schedule.preview?.intervals || [] });
  }

  _roomName(id, fallback) {
    return this.config.rooms.find((room) => room.id === id)?.name ?? fallback;
  }
}

if (!customElements.get("co2-ach-panel")) customElements.define("co2-ach-panel", Co2AchPanel);
