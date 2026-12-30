/* <co2-ach-panel>: sidebar panel at /co2-ach-monitor. State and events live here, markup in panel-views.js. */

import { drawChart, drawProfile, drawScatter, fitCurve } from "./chart.js";
import {
  DAY,
  Formatter,
  MINUTE,
  MIN_WINDOW_MS,
  PRESETS,
  SETTINGS_URL,
  WidthTracker,
  averageAch,
  callApi,
  clipDays,
  dailyMeans,
  errorText,
  fitRoom,
  forgetReads,
  getConfig,
  getSeries,
  hourlyMeans,
  isFall,
  isNum,
  knownFit,
  localDays,
  morph,
  navigate,
  nextStart,
  periodBaseline,
  presetSchedule,
  reasonName,
  roomColor,
  summarizeFits,
  timeMean,
  viewAround,
  windSpells,
  windowAt,
} from "./helpers.js";
import { panelView } from "./panel-views.js";
import { panelStyles } from "./styles.js";

const RANGE_DAYS = { "24h": 1, "7d": 7, "30d": 30 };
const DAILY_FROM_DAYS = 14;
const MAX_SKIPPED = 3;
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
    this._widths = new WidthTracker((targets) => {
      const mobile = this.mobile;
      if (targets.includes(this)) this._width = this._widths.of(this);
      if (mobile !== this.mobile) this._render();
      else this._paintFrame ??= requestAnimationFrame(() => {
        this._paintFrame = null;
        this._paint();
      });
    });
  }

  connectedCallback() {
    this._widths.of(this);
    this._readUrl();
    this._render();
  }

  disconnectedCallback() {
    this._widths.disconnect();
    cancelAnimationFrame(this._paintFrame);
    this._paintFrame = null;
    this._clearTimers();
  }

  /**
   * The dashboard card links to ?range=7d. Home Assistant can detach and reattach this same
   * element, so a link applies once and never overrides a later choice.
   */
  _readUrl() {
    if (location.search === this._search) return;
    this._search = location.search;
    const query = new URLSearchParams(location.search);
    const entry = query.get("entry_id");
    if (entry && entry !== this.entryId) {
      const reload = this.config || this._loading;
      this._resetBuilding();
      this.entryId = entry;
      if (reload) this._refresh();
    }
    const kind = query.get("range");
    if (!Object.hasOwn(RANGE_DAYS, kind ?? "")) return;
    this.mode = "decay";
    if (this.config && !this.unconfigured) this._setRange(kind);
    else this.decay.kind = kind; // The first load uses it.
  }

  _clearTimers() {
    for (const timer of this._timers.values()) clearTimeout(timer);
    this._timers.clear();
  }

  /* ---------- Properties set by Home Assistant ---------- */

  set hass(hass) {
    const previous = this._hass;
    this._hass = hass;
    const dark = Boolean(hass?.themes?.darkMode);
    if (dark !== this._dark) this.toggleAttribute("data-dark", (this._dark = dark));
    if (
      !previous ||
      previous.locale !== hass.locale ||
      previous.config?.time_zone !== hass.config?.time_zone
    ) {
      const { key, timeZone } = this.fmt || {};
      this.fmt = new Formatter(hass);
      if (previous && key !== this.fmt.key) {
        this._render();
        if (timeZone !== this.fmt.timeZone) return void this._refresh(); // Midnight moved.
      }
    }
    if (!previous) {
      this._readUrl(); // HA can set hass before connecting the element.
      this._refresh();
    } else if (previous.connected === false && hass.connected) this._refresh();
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
    return Boolean(this._loading > 0 || this.decay.busy || this.average.busy);
  }

  get visibleRooms() {
    return (this.decay.data?.rooms || []).filter((room) => !this.hiddenRooms.has(room.id));
  }

  shownRange() {
    return this.mode === "decay" ? this.decay.view : this.average.view;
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

  /* A fall belongs to the day on which it ends, everywhere in the panel. */

  get dayRows() {
    return this.decay.data?.daily_status || [];
  }

  rowAt(ms) {
    return this.dayRows.find((row) => row.start_ms < ms && ms <= row.end_ms) || null;
  }

  inView(items) {
    const [from, to] = this.decay.view;
    return items.filter((item) => item.end_ms > from && item.end_ms <= to);
  }

  /** The detected window behind the current selection, if it is one. */
  get detected() {
    return windowAt(this.decay.data?.windows || [], this.selection);
  }

  /** The day marked in the strip. A window dragged by hand belongs to none. */
  activeDay() {
    const fall = this.inspecting || this.detected;
    if (fall) return this.rowAt(fall.end_ms);
    if (this.selection) return null;
    const chosen = this.dayRows.find((row) => row.start_ms === this.day);
    return chosen || (this.decay.kind === "24h" ? this.rowAt(this.decay.view[1]) : null);
  }

  /**
   * The 24-hour view without a detected decay: what fell, and why it was not counted.
   * Null when a decay is in view, or when a day chosen in the strip has one.
   */
  skipped() {
    const { data, kind, view } = this.decay;
    if (!data || kind !== "24h") return null;
    const chosen = this.dayRows.find((row) => row.start_ms === this.day);
    if (chosen ? chosen.window : this.inView(data.windows).length) return null;
    const falls = (
      chosen
        ? data.rejected_candidates.filter((c) => c.end_ms > chosen.start_ms && c.end_ms <= chosen.end_ms)
        : this.inView(data.rejected_candidates)
    )
      .filter((c) => isFall(c, this.config))
      .sort((a, b) => b.drop_ppm - a.drop_ppm)
      .slice(0, MAX_SKIPPED);
    // The day containing the end of the view explains it, unless a decay later that day does.
    const row = chosen || [this.rowAt(view[1]), this.rowAt(view[0] + MINUTE)].find((r) => r?.reason);
    return {
      day: chosen,
      row,
      falls,
      best: falls[0] || null,
      reason: falls[0]?.reason ?? row?.reason ?? null,
      last: data.windows.findLast((w) => w.end_ms <= (chosen ? chosen.start_ms : view[0])) || null,
    };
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

  /** Day cells wide enough to sit under their part of the chart replace its time axis. */
  alignedDays() {
    return !this.mobile && this.decay.kind !== "24h" && this.dayRows.length > 1 && this.dayRows.length <= 45;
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
    // `view` is the period on screen and `ctx` the loaded one, which never extends past now.
    this.decay = { kind: "24h", ctx: [now - 7 * DAY, now], view: [now - DAY, now], live: true };
    this.average = { kind: "30d", ctx: [now - 30 * DAY, now], view: [now - 30 * DAY, now], live: true };
    this.selection = this.selectionDraft = this.selectionError = null;
    this.selectionKind = null; // "window" when detected, "inspect" when skipped, "manual" otherwise.
    this.inspecting = null;
    this.day = null;
    this.fits = {};
    this.fitting = false;
    this.refining = new Set();
    this.focusedRoom = null;
    this.hiddenRooms = new Set();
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
      const { config, end: now } = await getConfig(this._hass, this.entryId, forceRefresh);
      if (generation !== this._generation) return;
      const edited = !first && this.config.can_save === config.can_save && this.schedule.rows.length && this.scheduleDirty();
      this.entryId = config.entry_id;
      this.config = { ...config, rooms: config.rooms.map((r, i) => ({ ...r, color: roomColor(r, i) })) };
      this.unconfigured = !config.rooms.length;
      if (!edited) this._loadSchedule();
      if (this.unconfigured) return;
      const { decay, average } = this;
      if (decay.live) {
        if (decay.kind !== "24h") Object.assign(decay, this._period(decay, now));
        else {
          const latest = first || decay.view[1] >= decay.ctx[1];
          decay.ctx = [now - (first ? this._contextSpan() : decay.ctx[1] - decay.ctx[0]), now];
          if (latest) decay.view = [now - DAY, now];
        }
      }
      if (average.live) Object.assign(average, this._period(average, now));
      const jobs = [this._loadDecay({ keep: true, forceRefresh })];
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

  /** Whole local days ending tonight for 7d and 30d, a rolling day for 24h and typed dates as they are. */
  _period({ kind, view }, now) {
    const days = RANGE_DAYS[kind];
    if (!days) return { view, ctx: [view[0], Math.min(view[1], now)] };
    if (days === 1) return { view: [now - DAY, now], ctx: [now - DAY, now] };
    const start = this.fmt.dayStart(now, 1 - days);
    return { view: [start, this.fmt.dayStart(now, 1)], ctx: [start, now] };
  }

  /** Detected windows need more history than the 24-hour view itself. */
  _contextSpan() {
    return Math.min(30, Math.max(7, this.config.averaging_days)) * DAY;
  }

  /** Slots are replaced when the building changes, so late answers write to a discarded object. */
  async _loadSeries(slot, forceRefresh = false) {
    const token = (slot.token = (slot.token || 0) + 1);
    const [start, end] = slot.ctx;
    const isAverage = slot === this.average;
    slot.busy = true;
    this._render();
    try {
      const days = localDays(this.fmt, start, end);
      const elapsed = clipDays(days, start, end);
      const series = await getSeries(this._hass, this.entryId, start, end, {
        days: elapsed,
        includeDecay: !isAverage,
        // Only the average view compares days, and a fixed outdoor level is the same for all of them.
        subperiods: isAverage && this.config.outdoor_co2_mode !== "fallback" ? elapsed : undefined,
        forceRefresh,
      });
      if (token !== slot.token || !this.config) return false;
      const colors = new Map(this.config.rooms.map((room) => [room.id, room.color]));
      const data = {
        ...series,
        rooms: series.rooms.map((room, i) => ({ ...room, color: colors.get(room.id) || roomColor(room, i) })),
        // A cached analysis may stop before the requested end. Do not extend held readings.
        start: Date.parse(series.start_iso),
        end: Date.parse(series.end_iso),
        view: slot.view,
        dailyLiters: this.config.daily_co2_liters,
      };
      slot.data = isAverage ? this._prepare(data, days) : data;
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

  /** Daily figures, judged against the whole local day so that a short morning never counts as one. */
  _prepare(data, days) {
    const { start: first, end: now } = data;
    data.daily = days.length >= DAILY_FROM_DAYS;
    if (data.daily) {
      data.chartRooms = data.rooms.map((room) => ({ ...room, co2: dailyMeans(room.co2, days, now) }));
      data.chartWind = hourlyMeans(data.wind_speed, first, now);
    } else {
      data.chartRooms = data.rooms;
      data.chartWind = data.wind_speed;
    }
    data.days = days.map(([start, end]) => {
      const mean = (points) => {
        const { mean, covered } = timeMean(points, start, Math.min(end, now));
        return covered >= (end - start) * 0.75 ? mean : null;
      };
      return {
        start,
        end,
        wind: mean(data.wind_speed),
        ppm: mean(data.weighted_co2),
        baseline: this._baseline(data, start, Math.min(end, now)),
      };
    });
    data.spells = windSpells(data.days);
    for (const spell of Object.values(data.spells || {}))
      spell.baseline = this._baseline(data, spell.start, Math.min(spell.end, now));
    return data;
  }

  _baseline(data, start, end) {
    return periodBaseline(data, start, end, this.config.baseline_ppm);
  }

  /* ---------- Decay ---------- */

  async _loadDecay({ keep = false, forceRefresh = false } = {}) {
    if (!(await this._loadSeries(this.decay, forceRefresh))) return;
    const { data, ctx, kind } = this.decay;
    const { selection } = this;
    const loaded = selection && selection[0] >= ctx[0] && selection[1] <= ctx[1];
    if (!keep) return this._selectLatest();
    if (loaded && this.selectionKind !== "window") return void this._fit();
    if (loaded) {
      // New readings can move the edges of a window that was still open.
      const again = data.windows.findLast((w) => w.start_ms < selection[1] && w.end_ms > selection[0]);
      if (again && (kind !== "24h" || this.inView([again]).length))
        return this._select([again.start_ms, again.end_ms], "window");
    }
    const row = !selection && this.dayRows.find((r) => r.start_ms === this.day);
    if (row) return this._selectDay(row);
    this._selectLatest();
  }

  /** Select the latest detected window of the period on screen, without ever moving that period. */
  _selectLatest() {
    const { data, kind } = this.decay;
    const latest = this.inView(data.windows).at(-1);
    // The strips of longer periods always have a selected day, so its reason is visible.
    this.day = kind === "24h" || latest ? null : this.dayRows.at(-1)?.start_ms ?? null;
    this._select(latest ? [latest.start_ms, latest.end_ms] : null, "window");
  }

  /** Mark one day and select its latest window, or nothing when it has none. */
  _selectDay(row) {
    this.day = row.start_ms;
    this._select(row.window && [row.window.start_ms, row.window.end_ms], "window");
  }

  /** Show one day in the 24-hour view, centred on the fall that it is about. */
  _openDay(row, fall = row.window || (isFall(row.candidate, this.config) ? row.candidate : null)) {
    const { ctx, live } = this.decay;
    this.decay.kind = "24h";
    const right = Math.min(row.end_ms, ctx[1]);
    const latest = live && row === this.dayRows.at(-1) && (!fall || fall.start_ms >= right - DAY);
    this.decay.view =
      fall && !latest
        ? viewAround([fall.start_ms, fall.end_ms], ctx)
        : [Math.max(ctx[0], right - DAY), right];
  }

  /** Fit a fall that detection skipped, on its exact endpoints. It never becomes a detection. */
  _inspect(fall) {
    if (this.decay.kind !== "24h") this.day = this.rowAt(fall.end_ms)?.start_ms ?? null;
    this._select([fall.start_ms, fall.end_ms], "inspect", fall);
  }

  _select(window, kind, fall = null) {
    this.selection = window;
    this.selectionDraft = this.selectionError = null;
    this.selectionKind = window ? kind : null;
    this.inspecting = fall;
    if (kind === "manual") this.day = null;
    this._fit();
  }

  /** Fits that get_series already returned are used as they are. Only other windows need requests. */
  async _fit() {
    const token = ++this._fitToken;
    clearTimeout(this._timers.get("fit"));
    this.refining.clear();
    const window = this.selection;
    const { data } = this.decay;
    const known = {};
    if (window && data)
      for (const room of data.rooms) {
        const fit = knownFit(data, room, window, this.config, this.fmt);
        if (fit) known[room.id] = fit;
      }
    const missing = window ? this.visibleRooms.filter((room) => !known[room.id]) : [];
    if (!missing.length || this.detected) {
      this.fits = known;
      this.fitting = false;
      this._keepFocus();
      this._render();
      return;
    }
    this.fitting = true;
    this._render();
    let fits = known;
    let failure = null;
    try {
      const results = await Promise.all(missing.map((room) => this._request(room, window)));
      fits = { ...known, ...Object.fromEntries(results.map((fit, i) => [missing[i].id, fit])) };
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

  _request(room, window, refine = this.selectionKind !== "manual") {
    return fitRoom(this._hass, this.config, room, window, refine, this.fmt, Boolean(this.inspecting));
  }

  async _fitOne(id, refine) {
    const token = this._fitToken;
    const room = this.decay.data?.rooms.find((r) => r.id === id);
    if (!room || !this.selection) return;
    this.refining.add(id);
    this._render();
    try {
      const fit = await this._request(room, this.selection, refine);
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
      if (!this.fits[id] && this.selection && !this.fitting) this._fitOne(id);
      else if (this.fitting) this._fit();
    } else this.hiddenRooms.add(id);
    this._keepFocus();
  }

  _editWindow(index, value) {
    const draft = [...(this.selectionDraft || this.selection || [null, null])];
    // A detected window can start before the last 24 hours, and its end stays editable.
    const from = Math.min(this.decay.view[0], index ? draft[0] ?? Infinity : Infinity);
    const to = Math.min(this.decay.view[1], this.decay.ctx[1]);
    const earliest = index ? draft[0] ?? from : from;
    draft[index] =
      this.windowInputType() === "time" ? this.fmt.parseTime(value, earliest) : this.fmt.parseDateTime(value, earliest);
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
    this.selectionKind = "manual";
    this.inspecting = null;
    this.day = null;
    this.fitting = true;
    this._fitToken++; // Answers for the previous window no longer apply.
    this._later("fit", 400, () => this._fit());
  }

  /* ---------- Periods ---------- */

  _setRange(kind) {
    const now = Date.now();
    const slot = this[this.mode];
    slot.pending = null;
    if (kind === "custom") {
      const start = this.fmt.dayStart(slot.view[0]);
      slot.kind = kind;
      return this._setPeriod([start, this.fmt.dayStart(slot.view[1] - 1, 1)]);
    }
    slot.kind = kind;
    const { view } = this._period(slot, now);
    if (this.mode === "decay" && kind === "24h") {
      this.day = null;
      slot.view = view;
      // Longer periods up to now already contain the last 24 hours.
      if (slot.data && slot.data.end === slot.ctx[1] && this.atNow(slot.ctx[1]) && slot.ctx[0] <= view[0]) {
        slot.view = [slot.ctx[1] - DAY, slot.ctx[1]];
        this._selectLatest();
        return;
      }
      Object.assign(slot, { ctx: [now - this._contextSpan(), now], live: true });
      this._loadDecay();
      return;
    }
    this._setPeriod(view);
  }

  _setPeriod(view, slot = this[this.mode]) {
    const now = Date.now();
    Object.assign(slot, { pending: null, view, ctx: [view[0], Math.min(view[1], now)], live: this.atNow(view[1]) });
    if (slot === this.decay) this._loadDecay({ keep: true });
    else this._loadSeries(slot);
  }

  _shift(direction) {
    const now = Date.now();
    const slot = this[this.mode];
    const [start, end] = this.shownRange();
    const days = RANGE_DAYS[slot.kind];
    if (days > 1) {
      // Step by calendar days, so every edge stays on a local midnight when clocks change.
      const right = Math.min(this.fmt.dayStart(now, 1), this.fmt.dayStart(end, direction * days));
      return this._setPeriod([this.fmt.dayStart(right, -days), right]);
    }
    const span = end - start;
    const newEnd = Math.min(now, end + direction * span);
    const range = [newEnd - span, newEnd];
    if (this.mode !== "decay") return this._setPeriod(range);
    const { ctx } = this.decay;
    this.decay.view = range;
    this.day = null;
    if (range[0] >= ctx[0] && range[1] <= ctx[1] && this.decay.data) {
      this._selectLatest();
      return;
    }
    const right = Math.min(now, newEnd + 3 * DAY);
    this.decay.ctx = [Math.min(range[0], right - this._contextSpan()), right];
    this.decay.live = right === now;
    this._loadDecay();
  }

  _editCustom(index, value) {
    const slot = this[this.mode];
    const range = [...(slot.pending || slot.view)];
    const day = this.fmt.parseDateTime(value);
    const now = Date.now();
    // Typing a year passes through values such as 0002 before it is complete.
    if (!isNum(day) || day > now || this.fmt.parts(day).year < 2000) return;
    if (index) range[1] = this.fmt.dayStart(day, 1);
    else range[0] = day;
    if (range[0] >= range[1]) {
      if (index) range[0] = day;
      else range[1] = this.fmt.dayStart(day, 1);
    }
    slot.pending = range;
    // A delayed date edit belongs to the original view, even after a tab switch.
    this._later(`custom-${this.mode}`, 500, () => {
      if (slot.pending === range) this._setPeriod(range, slot);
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
      forgetReads(this._hass);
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
      day: () => {
        const row = this.dayRows.find((r) => String(r.start_ms) === id);
        if (this.decay.kind === "24h") this._openDay(row);
        this._selectDay(row);
      },
      "open-day": () => {
        const row = this.activeDay();
        const fall = this.inspecting || this.detected || undefined;
        this.day = row.start_ms;
        this._openDay(row, fall);
      },
      window: () => {
        const found = this.decay.data.windows.find((w) => String(w.start_ms) === id);
        this._select([found.start_ms, found.end_ms], "window");
      },
      last: () => {
        const { last } = this.skipped();
        this.day = this.rowAt(last.end_ms)?.start_ms ?? null;
        this.decay.view = viewAround([last.start_ms, last.end_ms], this.decay.ctx);
        this._select([last.start_ms, last.end_ms], "window");
      },
      inspect: () => {
        const fall = this.decay.data.rejected_candidates.find((c) => String(c.start_ms) === id);
        this._inspect(fall);
      },
      done: () => this._select(null),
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
      const skipped = isDecay ? this.skipped() : null;
      const { detected, inspecting } = this;
      drawChart(chart, {
        fmt,
        width: this._widths.of(chart),
        range: isDecay ? this.decay.view : data.view,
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
          : isDecay
            ? data.windows
                .filter((w) => w !== detected)
                .map((w) => ({ start: w.start_ms, end: w.end_ms, found: true }))
            : [],
        skipped: (skipped?.falls || [])
          .filter((c) => c.start_ms !== inspecting?.start_ms)
          .map((c) => ({ start: c.start_ms, end: c.end_ms, label: `Skipped: ${reasonName(c.reason).toLowerCase()}`, fall: c })),
        days: isDecay && this.alignedDays() ? this.dayRows.map((row) => row.start_ms) : null,
        window: isDecay ? this.selection : null,
        until: data.end,
        curve: fit?.ok ? fitCurve(fit) : null,
        focus: isDecay && fit?.ok ? this.focusedRoom : null,
        onSelect: isDecay ? (window) => this._select(window, "manual") : null,
        onPick: ({ fall }) => this._inspect(fall),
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
      if (points.length) drawScatter(scatter, { fmt, points, width: this._widths.of(scatter) });
      else scatter.textContent = "";
    }
    const profile = find("prof");
    if (profile) drawProfile(profile, { fmt, width: this._widths.of(profile), intervals: this.schedule.preview?.intervals || [] });
  }

  _roomName(id, fallback) {
    return this.config.rooms.find((room) => room.id === id)?.name ?? fallback;
  }
}

if (!customElements.get("co2-ach-panel")) customElements.define("co2-ach-panel", Co2AchPanel);
