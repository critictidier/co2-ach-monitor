/* Browser checks for the panel, card and editor.
 *
 *   node tests/frontend/run.mjs [--only text] [--shard 1/3] [--shots folder [--scale 2] [--fonts folder]]
 *
 * server.py runs the integration's real request schemas, handlers and analysis over simulated
 * readings, so every payload is checked against the backend. HOUSEHOLDS below adds scenarios with
 * days that have no decay. PYTHON selects the interpreter.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Browser, sleep } from "./browser.mjs";

const option = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);
const only = option("--only");
const shots = option("--shots");
const scale = Number(option("--scale") || 1);
// Home Assistant ships Roboto. Pass hass_frontend/static/fonts/roboto to match a real installation.
const fonts = Object.entries(shots && option("--fonts") ? { 400: "Regular", 500: "Medium" } : {}).map(
  ([weight, name]) => [weight, readFileSync(join(option("--fonts"), `Roboto-${name}.woff2`)).toString("base64")]
);
const [shard, shards] = (option("--shard") || "1/1").split("/").map(Number);
const PARALLEL = Number(process.env.BROWSER_PARALLEL || (process.env.CI ? 1 : 3));
const HOUR = 3600e3;
const NOW = Date.UTC(2026, 0, 31, 20); // The clock of index.html. London is on UTC in January.
const MIDNIGHT = Date.UTC(2026, 0, 31);
const DAY = 24 * HOUR;
const checks = [];
const check = (name, options, run) => checks.push({ name, options, run });
const near = (actual, expected, tolerance, what) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${what}: ${actual}, expected about ${expected}`);

/** Page helpers. `q` and `qa` search inside the shadow root of the first element under test. */
const PREPARE = `
  window.root = (i = 0) => harness.elements[i].shadowRoot;
  window.q = (selector, i) => root(i).querySelector(selector);
  window.qa = (selector, i) => [...root(i).querySelectorAll(selector)];
  window.text = (selector, i) => q(selector, i)?.textContent.replace(/\\s+/g, " ").trim();
  window.texts = (selector, i) => qa(selector, i).map((el) => el.textContent.replace(/\\s+/g, " ").trim());
  window.sent = (type) => harness.calls.map((c) => c.message).filter((m) => m.type === "co2_ach_monitor/" + type);
  window.type = (selector, value, event = "input") => { const el = q(selector); el.focus(); el.value = value; el.dispatchEvent(new Event(event, { bubbles: true })); };
  window.settled = () => harness.ready && !q(".spinner") && !q(".spin") && !q(".stale") && !q(".pending") && !/Fitting|Refining|Applying/.test(root().lastElementChild.textContent);
`;

const helpers = (page) => ({
  settle: () => page.until("settled()", "the page to settle"),
  sent: (type) => page.eval(`sent("${type}")`),
  forget: () => page.eval("void (harness.calls.length = 0)"),
  text: (selector) => page.eval(`text(${JSON.stringify(selector)})`),
  texts: (selector) => page.eval(`texts(${JSON.stringify(selector)})`),
  async click(selector) {
    const box = await page.eval(`(() => {
      const el = q(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: "center", inline: "center" });
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`);
    assert.ok(box, `Nothing matches ${selector}`);
    await page.mouse("mouseMoved", box.x, box.y, { button: "none" });
    await page.mouse("mousePressed", box.x, box.y, { buttons: 1 });
    await page.mouse("mouseReleased", box.x, box.y);
  },
  /** Screen position on the main chart for a time, using the panel's own visible range. */
  at: (ms, dy = 0.3) =>
    page.eval(`(() => {
      const r = q("#chart svg").getBoundingClientRect(), c = q("#chart clipPath rect");
      const [a, b] = harness.elements[0].shownRange();
      return { x: r.x + +c.getAttribute("x") + (${ms} - a) / (b - a) * +c.getAttribute("width"), y: r.y + r.height * ${dy} };
    })()`),
});

/** The day rows, windows and view that the panel currently holds. */
const PANEL = `(() => { const { decay, selection, fits, day } = harness.elements[0];
  return { view: decay.view, ctx: decay.ctx, rows: decay.data.daily_status, windows: decay.data.windows,
    rejected: decay.data.rejected_candidates, selection, day, fitted: Object.values(fits).filter((f) => f.ok).length } })()`;
const inLondon = (ms, options) => new Date(ms).toLocaleString("en-GB", { timeZone: "Europe/London", ...options });
const isMidnight = (ms) => inLondon(ms, { hour: "2-digit", minute: "2-digit" }) === "00:00";
const SERIES_KEYS = ["type", "entry_id", "start_iso", "end_iso"];
const exact = (message, keys) => assert.deepEqual(Object.keys(message).sort(), [...keys].sort());
const FIT_KEYS = ["type", "entry_id", "room_id", "start_iso", "end_iso", "refine"];
const fitRooms = (fits, ...ids) =>
  assert.deepEqual(fits.map((f) => f.room_id), ids.map((i) => `house-room${i}`));
const SCHEDULE_KEYS = ["type", "entry_id", "occupants", "schedule", "interpolate_age", "save"];

/* ---------- Decay ---------- */

check("decay: loads the latest window with its fits in one request", {}, async (page, h) => {
  const [config, ...more] = await h.sent("get_config");
  assert.equal(more.length, 0);
  assert.deepEqual(config, { type: "co2_ach_monitor/get_config" });
  const [series] = await h.sent("get_series");
  exact(series, [...SERIES_KEYS, "days"]);
  assert.deepEqual(series.days.map((d) => d.start_ms), [6, 5, 4, 3, 2, 1, 0].map((n) => MIDNIGHT - n * DAY), "one row per local day");
  assert.equal(series.days.at(-1).end_ms, NOW, "today ends now");
  near(Date.parse(series.end_iso) - Date.parse(series.start_iso), 7 * 24 * HOUR, 1, "loaded period");
  assert.equal((await h.sent("fit_decay")).length, 0, "get_series already returned every room fit");
  assert.equal((await h.sent("calculate_schedule")).length, 0);
  const { view, windows, selection, fitted } = await page.eval(PANEL);
  assert.deepEqual(view, [NOW - DAY, NOW], "the real last 24 hours");
  const latest = windows.at(-1);
  assert.deepEqual(selection, [latest.start_ms, latest.end_ms]);
  assert.equal(fitted, 5);
  // The tiles must follow from the per-room results: medians, then 0.336 x ACH x V.
  const { ach, volume, valid } = await page.eval(`(() => { const p = harness.elements[0]; const s = p.fitSummary();
    return { ach: s.ach, volume: p.decay.data.total_volume_m3, valid: Object.values(p.fits).filter((f) => f.ok).map((f) => f.ach) } })()`);
  const sorted = valid.sort((a, b) => a - b);
  const middle = sorted.length / 2;
  near(ach, latest.room_median_ach, 1e-12, "the backend's own room median");
  near(ach, sorted.length % 2 ? sorted[Math.floor(middle)] : (sorted[middle - 1] + sorted[middle]) / 2, 1e-12, "median");
  const tiles = await h.texts(".kpi .v");
  assert.equal(tiles[0], `${ach.toFixed(2)}ACH`);
  assert.equal(tiles[3], `${(0.336 * ach * volume).toFixed(1)}W/K`);
  assert.match((await h.texts(".kpi-s"))[3], new RegExp(`${(0.336 * ach * volume * 23).toFixed(0)} W at 23 K design.*Excludes fabric loss$`));
  assert.match(await page.eval(`q(".kpi:nth-child(4)").title`), /^Air-change heat loss only — excludes fabric loss/);
  assert.equal(await h.text(".day[aria-pressed=true] .val"), ach.toFixed(2), "the day cell agrees with the tile");
  assert.equal(await page.eval(`qa(".week .day").length`), 7);
  assert.equal(await page.eval(`!!q("[data-key=notice]")`), false);
  assert.match(await h.text(".formula"), /fit: \d+ \+ \d+ · exp\(−0\.\d\d t\)/);
  assert.ok(await page.eval(`q(".fit").getAttribute("d").length > 50`));
});

check("decay: dragging the chart runs a quick fit on the snapped window", {}, async (page, h) => {
  const night = Date.UTC(2026, 0, 30, 23);
  // Open the night before: living spaces decay while the bedrooms fill.
  await page.eval(`(() => { const p = harness.elements[0]; p.decay.view = [${night} - 12 * 36e5, ${night} + 12 * 36e5]; p._render(); })()`);
  await sleep(50);
  await h.forget();
  await page.drag(await h.at(night + 0.25 * HOUR), await h.at(night + 7 * HOUR));
  await h.settle();
  const fits = await h.sent("fit_decay");
  const quick = fits.filter((f) => !f.refine);
  fitRooms(quick, 0, 1, 2);
  quick.forEach((fit) => exact(fit, FIT_KEYS));
  near(Date.parse(quick[0].start_iso), night + 0.25 * HOUR, 6 * 60e3, "start");
  near(Date.parse(quick[0].end_iso), night + 7 * HOUR, 6 * 60e3, "end");
  assert.equal(Date.parse(quick[0].start_iso) % (5 * 60e3), 0);
  const rows = await h.texts("[data-key^=d-]");
  assert.match(rows[0], /Living room\d+ ppm0\.\d\d ACH0\.9\d+\d\.\d m\/sRefine/);
  assert.match(rows[3], /Main bedroomRising, room occupied/);
  assert.match(rows[5], /Home officeDrop under 120 ppm/);
  assert.deepEqual(
    await page.eval(`qa("[data-act=refine]").map((b) => b.disabled)`),
    [false, false, false, true, true, true]
  );
});

check("decay: handles and time fields move one edge", {}, async (page, h) => {
  const [start, end] = await page.eval("harness.elements[0].selection");
  await h.forget();
  await page.drag(await h.at(end), await h.at(end - 2 * HOUR));
  await h.settle();
  let selection = await page.eval("harness.elements[0].selection");
  assert.equal(selection[0], start);
  near(selection[1], end - 2 * HOUR, 6 * 60e3, "moved edge");
  await h.forget();
  const clock = (ms) => new Date(ms).toISOString().slice(11, 16);
  await page.eval(`type('[data-field=window][data-id="0"]', "${clock(start + HOUR)}", "change")`);
  await page.until(`sent("fit_decay").length >= 3`, "fits after typing");
  await h.settle();
  const typed = await h.sent("fit_decay");
  fitRooms(typed.filter((f) => !f.refine), 1, 3, 4);
  const [fit] = typed;
  near(Date.parse(fit.start_iso), start + HOUR, 60e3, "typed start");
  assert.equal(fit.refine, false);
  await h.forget();
  await page.eval(`type('[data-field=window][data-id="1"]', "${clock(start + HOUR + 10 * 60e3)}", "change")`);
  await sleep(500);
  assert.match(await h.text(".foot .err"), /at least 25 minutes/);
  assert.equal((await h.sent("fit_decay")).length, 0);
});

check("decay: short windows are explained", {}, async (page, h) => {
  const [start] = await page.eval("harness.elements[0].selection");
  await page.drag(await h.at(start + HOUR), await h.at(start + 2 * HOUR));
  await h.settle();
  assert.deepEqual(new Set(await h.texts("td.sec")), new Set(["Window too short"]));
  assert.equal((await h.texts(".kpi-s"))[0], "No decay in this window");
  assert.equal((await h.texts(".kpi .v"))[0], "–");
  const before = await page.eval("harness.elements[0].selection");
  await page.drag(await h.at(start + 3 * HOUR), await h.at(start + 3 * HOUR + 10 * 60e3));
  assert.deepEqual(await page.eval("harness.elements[0].selection"), before, "a 10 minute drag is ignored");
});

check("decay: refine, focus and room toggles", {}, async (page, h) => {
  await h.forget();
  await h.click('[data-act=refine][data-id="house-room1"]');
  await h.settle();
  const [refine, ...others] = await h.sent("fit_decay");
  assert.equal(others.length, 0);
  exact(refine, FIT_KEYS);
  assert.equal(refine.room_id, "house-room1");
  assert.equal(refine.refine, true);
  assert.match(await h.text("tr.on"), /Kitchen/);
  assert.match(await h.text(".formula"), /Kitchen fit/);
  await h.click('td [data-act=focus][data-id="house-room2"]');
  assert.match(await h.text("tr.on"), /Dining room/);
  const count = await page.eval("harness.elements[0].fitSummary().count");
  await h.click('.swatch[data-id="house-room2"]');
  await page.until(`harness.elements[0].fitSummary().count === ${count - 1}`);
  assert.equal(await page.eval(`q('.lg[data-id="house-room2"]').getAttribute("aria-pressed")`), "false");
  assert.equal(await page.eval(`qa("path.line").length`), 5);
  await h.click('.lg[data-id="house-room2"]');
  await page.until(`harness.elements[0].fitSummary().count === ${count}`);
});

check("decay: day cells open their window without a request", {}, async (page, h) => {
  await h.forget();
  await h.click(".week .day:nth-child(3)");
  await h.settle();
  const { rows, view, selection, fitted } = await page.eval(PANEL);
  const { window } = rows[2];
  assert.deepEqual(selection, [window.start_ms, window.end_ms]);
  assert.ok(view[0] <= window.start_ms && view[1] >= window.end_ms && view[1] - view[0] === DAY, "the view moved to that day");
  assert.equal(fitted, 5);
  assert.equal(await page.eval(`q(".day[aria-pressed=true]").dataset.id`), String(rows[2].start_ms));
  // Hidden rooms leave the median but not the backend's value for the day.
  await h.click('.swatch[data-id="house-room0"]');
  await h.click(".week .day:nth-child(4)");
  await h.settle();
  assert.match(await h.text(".kpi-s"), /Median of 4 rooms/);
  assert.match(await h.text("[data-key=week] .sec"), /all rooms$/);
  assert.equal(await page.eval("harness.calls.length"), 0);
});

check("decay: ranges, shifting and custom dates", {}, async (page, h) => {
  const load = async (act) => {
    await h.forget();
    await act();
    await sleep(30);
    await h.settle();
    return h.sent("get_series");
  };
  const [week] = await load(() => h.click('[data-act=range][data-id="7d"]'));
  assert.deepEqual([Date.parse(week.start_iso), Date.parse(week.end_iso)], [MIDNIGHT - 6 * DAY, NOW], "whole local days up to now");
  assert.equal(await page.eval(`q("[data-field=window]").type`), "datetime-local");
  assert.ok(await page.eval(`q('[data-act=shift][data-id="1"]').disabled`));
  const [earlier] = await load(() => h.click('[data-act=shift][data-id="-1"]'));
  assert.deepEqual([Date.parse(earlier.start_iso), Date.parse(earlier.end_iso)], [MIDNIGHT - 13 * DAY, MIDNIGHT - 6 * DAY], "previous week");
  await load(() => h.click('[data-act=range][data-id="custom"]'));
  await h.forget();
  await page.eval(`type('[data-field=custom][data-id="0"]', "2026-01-05", "change")`);
  await page.eval(`type('[data-field=custom][data-id="1"]', "2026-01-08", "change")`);
  await page.until(`sent("get_series").length`, "the custom range");
  await h.settle();
  const custom = (await h.sent("get_series")).at(-1);
  assert.deepEqual([custom.start_iso, custom.end_iso], ["2026-01-05T00:00:00.000Z", "2026-01-09T00:00:00.000Z"]);
  await load(() => h.click('[data-act=range][data-id="24h"]'));
  assert.deepEqual((await page.eval(PANEL)).view, [NOW - DAY, NOW], "24h always means the last 24 hours");
  await load(() => h.click('[data-act=range][data-id="7d"]'));
  assert.equal((await load(() => h.click('[data-act=range][data-id="24h"]'))).length, 0, "zooming in reuses loaded data");
  await load(() => h.click('[data-act=shift][data-id="-1"]'));
});

check("decay: a pending custom date stays with its view", {}, async (page, h) => {
  await h.click('[data-act=range][data-id="custom"]');
  await h.settle();
  await h.forget();
  await page.eval(`type('[data-field=custom][data-id="0"]', "2026-01-23", "change"); q('[data-act=mode][data-id="occupants"]').click()`);
  await page.until(`sent("get_series").some((m) => m.start_iso === "2026-01-23T00:00:00.000Z")`);
  await h.settle();
  assert.equal(await page.eval("harness.elements[0].decay.ctx[0]"), Date.UTC(2026, 0, 23));
  assert.equal(await page.eval("harness.elements[0].average.view[0]"), Date.UTC(2026, 0, 2), "average range is unchanged");
});

/* ---------- Days with and without a decay ---------- */

const LAST_DECAY = [Date.UTC(2026, 0, 29, 8), Date.UTC(2026, 0, 29, 16, 15)]; // In the mixed household.

check("skipped: the last 24 hours stay on screen and say why nothing counted", { scenario: "mixed" }, async (page, h) => {
  const { view, selection, rejected } = await page.eval(PANEL);
  assert.deepEqual(view, [NOW - DAY, NOW], "no silent jump to an older decay");
  assert.equal(selection, null);
  assert.equal((await h.sent("fit_decay")).length, 0);
  assert.deepEqual((await h.texts(".kpi .v")).slice(0, 1), ["–"]);
  assert.match((await h.texts(".kpi-s"))[0], /^Last: 0\.\d\d ACH, Jan 29$/);
  assert.match(await h.text("[data-key=notice]"), /^No decay in the last 24 hoursCO₂ fell 60 ppm, Fri 19:15 – Sat 10:10\. Detection needs 120 ppm\.InspectShow last decay, Thu, Jan 29$/);
  const outline = await page.eval(`qa(".skipped").map((r) => [getComputedStyle(r).strokeDasharray, getComputedStyle(r).fill])`);
  assert.equal(outline.length, 1);
  assert.notEqual(outline[0][0], "none", "a dashed outline");
  assert.deepEqual(await h.texts(".skipped-label"), ["Skipped: small drop"]);

  await h.forget();
  await h.click("[data-act=inspect]");
  await h.settle();
  const fall = rejected.at(-1);
  const fits = await h.sent("fit_decay");
  fitRooms(fits, 0, 1, 2, 3, 4, 5);
  for (const fit of fits) {
    exact(fit, FIT_KEYS);
    assert.deepEqual([Date.parse(fit.start_iso), Date.parse(fit.end_iso), fit.refine], [fall.start_ms, fall.end_ms, true], "exact endpoints");
  }
  assert.equal((await h.texts(".kpi-s"))[0], "Skipped fall, not counted");
  assert.match((await h.texts(".kpi .v"))[0], /^0\.\d\dACH$/);
  assert.match(await h.text("[data-key=notice]"), /^Skipped fall, not counted.*It is not counted in any result\.Done$/);
  assert.doesNotMatch(await h.text("[data-key=decay-rooms]"), /Drop under|too short/);
  assert.match(await h.text(".day[aria-pressed=true]"), /Small drop/, "the day keeps its own status");
  await h.click("[data-act=done]");
  await h.settle();
  assert.equal((await h.texts(".kpi .v"))[0], "–");

  // The outline itself is a target too.
  const target = await page.eval(`(() => { const r = q(".skipped").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`);
  await page.mouse("mouseMoved", target.x, target.y, { button: "none" });
  await page.mouse("mousePressed", target.x, target.y, { buttons: 1 });
  await page.mouse("mouseReleased", target.x, target.y);
  await page.until(`text(".kpi-s") === "Skipped fall, not counted"`, "the outline to open the fall");
  await h.settle();
});

check("skipped: show last decay, then return to the last 24 hours", { scenario: "mixed" }, async (page, h) => {
  await h.forget();
  await h.click("[data-act=last]");
  await h.settle();
  const { view, selection, fitted } = await page.eval(PANEL);
  assert.deepEqual(selection, LAST_DECAY);
  assert.ok(view[0] < selection[0] && view[1] > selection[1] && view[1] - view[0] === DAY);
  assert.equal(fitted, 5);
  assert.match((await h.texts(".kpi-s"))[0], /^Median of 5 rooms, Jan 29$/);
  assert.equal(await page.eval(`!!q("[data-key=notice]")`), false);
  await h.click('[data-act=range][data-id="24h"]');
  await h.settle();
  const back = await page.eval(PANEL);
  assert.deepEqual([back.view, back.selection], [[NOW - DAY, NOW], null]);
  assert.match(await h.text("[data-key=notice]"), /No decay in the last 24 hours/);
  assert.equal(await page.eval("harness.calls.length"), 0);
});

check("skipped: the compact week marks decays, reasons and missing readings", { scenario: "mixed" }, async (page, h) => {
  const { rows } = await page.eval(PANEL);
  assert.deepEqual(rows.map((r) => r.status), ["detected", "no_decay", "no_readings", "detected", "detected", "no_decay", "no_decay"]);
  assert.deepEqual(await page.eval(`qa(".week .g").map((g) => g.className)`), rows.map((r) => `g ${r.status}`));
  const words = [rows[0].room_median_ach.toFixed(2), "Occupied", "No readings", rows[3].room_median_ach.toFixed(2), rows[4].room_median_ach.toFixed(2), "Occupied", "Small drop"];
  assert.deepEqual(await h.texts(".week .val, .week .why"), words);
  const primary = await page.eval(`(() => { const s = (c) => getComputedStyle(q(".week .g." + c)); const probe = document.createElement("i"); probe.style.color = "var(--primary-color)"; document.body.append(probe);
    return { filled: s("detected").backgroundColor, primary: getComputedStyle(probe).color, hollow: s("no_decay").backgroundColor } })()`);
  assert.equal(primary.filled, primary.primary, "filled marks use the theme's primary colour");
  assert.equal(primary.hollow, "rgba(0, 0, 0, 0)");
  await h.click(".week .day:nth-child(2)");
  await h.settle();
  assert.match(await h.text("[data-key=notice]"), /^No decay on Mon, Jan 26CO₂ fell 294 ppm, 07:55 – 16:25, but a room was occupied\. Detection needs 2 h without people\./);
  await h.click(".week .day:nth-child(3)");
  await h.settle();
  assert.match(await h.text("[data-key=notice]"), /^No decay on Tue, Jan 27Readings cover \d+% of this day\. At least 50% is needed\./);
});

check("days: the 7-day strip lines up with local midnights", { scenario: "mixed" }, async (page, h) => {
  await h.forget();
  await h.click('[data-act=range][data-id="7d"]');
  await sleep(30);
  await h.settle();
  const [request, ...more] = await h.sent("get_series");
  assert.equal(more.length, 0);
  assert.ok(request.days.every((d) => isMidnight(d.start_ms)) && isMidnight(Date.parse(request.start_iso)));
  const { view, rows, windows, selection } = await page.eval(PANEL);
  assert.deepEqual(view, [MIDNIGHT - 6 * DAY, MIDNIGHT + DAY], "today keeps its full width");
  assert.equal(rows.at(-1).end_ms, NOW);
  assert.deepEqual(selection, LAST_DECAY, "the latest decay is selected");
  // Every cell sits under its own part of the plot.
  const { cells, plot } = await page.eval(`(() => { const r = q("#chart svg").getBoundingClientRect(), c = q("#chart clipPath rect"), x = r.x + +c.getAttribute("x"), w = +c.getAttribute("width");
    return { plot: [x, w], cells: qa(".week .day").map((el) => { const b = el.getBoundingClientRect(); return [b.left, b.right] }) } })()`);
  assert.equal(cells.length, 7);
  cells.forEach(([left, right], i) => {
    near(left, plot[0] + (i / 7) * plot[1], 5, `cell ${i} left`);
    near(right, plot[0] + ((i + 1) / 7) * plot[1], 5, `cell ${i} right`);
  });
  assert.equal(await page.eval(`qa(".band.found").length`), windows.length - 1, "every other decay is shaded softly");
  assert.equal(await page.eval(`qa(".win").length`), 1);
  // Cells, tiles and the backend agree on every detected day, and none of them needs a request.
  await h.forget();
  for (const [i, row] of rows.entries()) {
    if (!row.window) continue;
    await h.click(`.week .day:nth-child(${i + 1})`);
    await h.settle();
    const value = row.room_median_ach.toFixed(2);
    assert.equal(await h.text(".day[aria-pressed=true] .val"), value);
    assert.equal((await h.texts(".kpi .v"))[0], `${value}ACH`);
    assert.match(await h.text("[data-key=detail]"), new RegExp(`Jan ${25 + i}: ${value} ACH.*CO₂ fell \\d+ ppm.*Open in 24h$`));
    assert.deepEqual((await page.eval(PANEL)).view, view, "choosing a day does not move the week");
  }
  assert.equal(await page.eval("harness.calls.length"), 0);
  // The cell keeps the day's latest rate, but the detail follows the selected decay.
  await page.eval(`(() => {
    const p = harness.elements[0], row = p.activeDay(), w = row.window;
    const first = { ...w, start_ms: row.start_ms + 36e5, end_ms: row.start_ms + 5 * 36e5,
      duration_hours: 4, room_median_ach: 0.31,
      room_fits: Object.fromEntries(Object.entries(w.room_fits).map(([id, fit]) => [id, fit && { ...fit, ach: 0.31 }])) };
    p.decay.data.windows.splice(p.decay.data.windows.indexOf(p.detected), 0, first);
    p._render();
  })()`);
  await h.click(".more-windows [data-act=window]");
  await h.settle();
  assert.match(await h.text("[data-key=detail] b"), /0\.31 ACH/);
  assert.equal((await h.texts(".kpi .v"))[0], "0.31ACH");
  assert.notEqual(await h.text(".day[aria-pressed=true] .val"), "0.31");
});

check("days: skipped days explain themselves and open in 24h", { scenario: "mixed" }, async (page, h) => {
  await h.click('[data-act=range][data-id="7d"]');
  await sleep(30);
  await h.settle();
  await h.forget();
  await h.click(".week .day:nth-child(2)");
  await h.settle();
  assert.match(await h.text("[data-key=detail]"), /^Mon, Jan 26: No decay, occupiedCO₂ fell 294 ppm.*InspectOpen in 24h$/);
  assert.match((await h.texts(".kpi-s"))[0], /^No decay on Jan 26$/);
  assert.equal((await h.sent("fit_decay")).length, 0);
  await h.click("[data-act=inspect]");
  await h.settle();
  const [fit] = await h.sent("fit_decay");
  assert.deepEqual([fit.start_iso, fit.end_iso, fit.refine], ["2026-01-26T07:55:00.000Z", "2026-01-26T16:25:00.000Z", true]);
  assert.match(await h.text("[data-key=detail]"), /Skipped fall, not counted/);
  await h.click("[data-act=open-day]");
  await h.settle();
  const { view, selection } = await page.eval(PANEL);
  assert.ok(view[1] - view[0] === DAY && view[0] < selection[0] && view[1] > selection[1]);
  assert.equal(await page.eval(`q('[data-act=range][data-id="24h"]').getAttribute("aria-pressed")`), "true");
  assert.match(await h.text("[data-key=notice]"), /Skipped fall, not counted/);
  assert.match(await h.text(".day[aria-pressed=true]"), /Mon 26/);
  assert.equal((await h.sent("get_series")).length, 0);
});

const openMonth = async (h) => {
  await h.click('[data-act=range][data-id="30d"]');
  await sleep(30);
  await h.settle();
};

/** The sentence under a month, worked out here from the backend's rows. */
function tallyOf(rows) {
  const count = (test) => rows.filter(test).length;
  return { found: count((r) => r.status === "detected"), missed: count((r) => r.status === "no_decay"), silent: count((r) => r.status === "no_readings") };
}

check("days: the month is a barcode with a tally of reasons", { scenario: "mixed" }, async (page, h) => {
  await openMonth(h);
  const { rows, view } = await page.eval(PANEL);
  assert.deepEqual(view, [MIDNIGHT - 29 * DAY, MIDNIGHT + DAY]);
  assert.deepEqual(await page.eval(`qa(".bars .cell").map((c) => c.classList[1])`), rows.map((r) => r.status));
  assert.equal(rows.length, 30);
  assert.equal(await page.eval(`!!q(".cal")`), false);
  const { found, missed, silent } = tallyOf(rows);
  const tally = await h.text("[data-key=tally]");
  assert.ok(tally.startsWith(`${found} of 30 days had a clean decay`), tally);
  assert.match(tally, new RegExp(`Median 0\\.\\d\\d ACH, range 0\\.\\d\\d–0\\.\\d\\d\\. No decay on ${missed} days: 5 occupied, 2 too short, 2 window open, 1 small drop\\. No readings on ${silent} days\\.$`));
  await h.forget();
  await h.click(".bars .cell:nth-child(6)"); // 7 January
  assert.match(await h.text("[data-key=detail]"), /^Wed, Jan 7: No decay, too shortCO₂ fell 199 ppm in 1\.6 h, then rose again\. Detection needs 2 h\./);
  await h.click(".bars .cell:nth-child(10)"); // 11 January
  assert.match(await h.text("[data-key=detail]"), /^Sun, Jan 11: No decay, window openCO₂ fell 351 ppm.*a window or door was open/);
  await h.click(".bars .cell:nth-child(12)"); // 13 January
  assert.match(await h.text("[data-key=detail]"), /^Tue, Jan 13: No readingsReadings cover 0% of this day/);
  await h.click(".bars .cell:nth-child(17)");
  assert.match(await h.text("[data-key=detail]"), /^Sun, Jan 18: 0\.\d\d ACH/);
  await h.click("[data-act=open-day]");
  await h.settle();
  assert.deepEqual((await page.eval(PANEL)).selection, [Date.UTC(2026, 0, 18, 8), Date.UTC(2026, 0, 18, 23, 25)]);
  assert.equal(await page.eval("harness.calls.length"), 0);
});

check("days: the month is a tappable calendar on a phone", { scenario: "mixed", width: 360, height: 800, touch: true }, async (page, h) => {
  await openMonth(h);
  const boxes = await page.eval(`qa(".cal .day").map((el) => { const r = el.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), r.width, r.height] })`);
  assert.equal(boxes.length, 30);
  assert.equal(new Set(boxes.map(([x]) => x)).size, 6, "six columns");
  assert.equal(new Set(boxes.map(([, y]) => y)).size, 5, "five rows");
  assert.ok(boxes.every(([, , w, h]) => w >= 44 && h >= 44), "comfortable touch targets");
  assert.equal(await page.eval(`!!q(".bars")`), false);
  assert.match(await h.text("[data-key=tally]"), /of 30 days had a clean decay/);
  await h.click(".cal .day:nth-child(29)");
  assert.match(await h.text("[data-key=detail]"), /^Fri, Jan 30: No decay, occupied/);
  assert.deepEqual(await page.eval(CUT(".day, .detail, .foot, .txt")), []);
  assert.ok((await page.eval("document.documentElement.scrollWidth")) <= 360);
});

check("days: long custom periods use the calendar", { scenario: "mixed" }, async (page, h) => {
  await h.click('[data-act=range][data-id="custom"]');
  await page.eval(`type('[data-field=custom][data-id="0"]', "2025-12-05", "change")`);
  await page.until(`sent("get_series").some((m) => m.start_iso === "2025-12-05T00:00:00.000Z")`);
  await h.settle();
  const { rows } = await page.eval(PANEL);
  assert.equal(rows.length, 58);
  assert.equal(await page.eval(`qa(".cal.long .day").length`), 58);
  assert.ok((await page.eval("document.documentElement.scrollWidth")) <= 1184);
});

check("days: an uncertain baseline is explained in place", { scenario: "mixed" }, async (page, h) => {
  await openMonth(h);
  await h.click(".bars .cell:nth-child(20)"); // 21 January
  await h.settle();
  const hint = await h.text("[data-key=doubt]");
  assert.match(hint, /^Uncertain baseline in \d of 5 rooms[\w ]+: The .*With the baseline held at the outdoor level the rate is 0\.\d\d instead of 0\.\d\d ACH\.$/);
  assert.ok(await page.eval(`q("[data-key=doubt]").offsetHeight > 30 && !q("[data-key=doubt]").title`), "visible, not a tooltip");
  await h.click(".bars .cell:nth-child(7)"); // 8 January
  await h.settle();
  assert.equal(await page.eval(`!!q("[data-key=doubt]")`), false);
});

check("average: a neutral lane shows readings instead of decays", { scenario: "mixed" }, async (page, h) => {
  await h.click('[data-act=mode][data-id="average"]');
  await h.settle();
  const request = (await h.sent("get_series")).at(-1);
  assert.equal(request.include_decay, false);
  const rows = await page.eval("harness.elements[0].average.data.daily_status");
  assert.equal(rows.length, 30);
  assert.ok(rows.every((r) => r.window === null && r.candidate === null && r.status !== "detected"), "the backend skipped detection");
  const level = (pct) => (pct >= 75 ? "full" : pct >= 1 ? "part" : "gone");
  assert.deepEqual(await page.eval(`qa(".cov > span").map((c) => c.className)`), rows.map((r) => level(r.coverage_pct)));
  assert.ok(["full", "part", "gone"].every((name) => rows.some((r) => level(r.coverage_pct) === name)), "all three levels occur");
  assert.match(await h.text("[data-key=readings]"), /^Readings per dayCompletePartialNone4 of 30 days have missing readings\. Average ACH uses every hour/);
  assert.equal(await page.eval(`!!q(".g, .bars, .cal, .week, .win, .band.found, .skipped, [data-act=day]")`), false, "no decay marks");
  const colors = await page.eval(`qa(".cov .full u, .cov .part u, .cov-key i").map((el) => getComputedStyle(el).backgroundColor)`);
  const primary = await page.eval(`(() => { const probe = document.createElement("i"); probe.style.color = "var(--primary-color)"; document.body.append(probe); return getComputedStyle(probe).color })()`);
  assert.ok(!colors.includes(primary), "the lane is not coloured like a decay");
});

check("panel: a dashboard link opens the week", { scenario: "mixed", query: "&range=7d" }, async (page, h) => {
  const [request, ...more] = await h.sent("get_series");
  assert.equal(more.length, 0, "the week is the first request");
  assert.equal(Date.parse(request.start_iso), MIDNIGHT - 6 * DAY);
  assert.equal(await page.eval(`q('[data-act=range][data-id="7d"]').getAttribute("aria-pressed")`), "true");
  await h.click('[data-act=range][data-id="24h"]');
  await h.settle();
  // Home Assistant can move the same element. The old link must not override the later choice.
  await page.eval(`(() => { const p = harness.elements[0]; p.remove(); document.body.append(p); })()`);
  await sleep(50);
  await h.settle();
  assert.equal(await page.eval("harness.elements[0].decay.kind"), "24h");
});

check("performance: state updates and repaints do no extra work", { scenario: "mixed" }, async (page, h) => {
  await h.forget();
  const work = await page.eval(`(async () => {
    const p = harness.elements[0], count = { boxes: 0, sizes: 0, renders: 0, attributes: 0, nodes: 0 };
    const box = Element.prototype.getBoundingClientRect;
    const size = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
    Element.prototype.getBoundingClientRect = function () { count.boxes++; return box.call(this) };
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", { ...size, get() { count.sizes++; return size.get.call(this) } });
    const watch = new MutationObserver((list) => list.forEach((m) => count[m.type === "attributes" ? "attributes" : "nodes"]++));
    watch.observe(p.shadowRoot, { subtree: true, childList: true, attributes: true, characterData: true });
    const view = p._render; p._render = function () { count.renders++; return view.call(this) };
    for (let i = 0; i < 200; i++) p.hass = harness.hass({ states: { i } });
    await new Promise((r) => setTimeout(r, 60));
    const updates = { ...count };
    for (let i = 0; i < 5; i++) { p._render(); await new Promise((r) => setTimeout(r, 10)); }
    watch.disconnect();
    Element.prototype.getBoundingClientRect = box; Object.defineProperty(HTMLElement.prototype, "offsetWidth", size);
    return { updates, repaints: count };
  })()`);
  assert.deepEqual(work.updates, { boxes: 0, sizes: 0, renders: 0, attributes: 0, nodes: 0 }, "state changes elsewhere in Home Assistant");
  assert.deepEqual([work.repaints.boxes, work.repaints.sizes, work.repaints.nodes], [0, 0, 0], "an unchanged repaint neither measures nor rebuilds the page");
  assert.equal(await page.eval("harness.calls.length"), 0);
  const width = () => page.eval(`+q("#chart svg").getAttribute("width")`);
  const before = await width();
  await page.resize(1000, 800);
  await page.until(`+q("#chart svg").getAttribute("width") < ${before}`, "the chart to follow its container");
});

check("dates: local days survive clock changes and short mornings", {}, async (page) => {
  const result = await page.eval(`(async () => {
    const { Formatter, localDays, clipDays, dailyMeans, decayAge } = await import("/co2_ach_monitor_static/helpers.js");
    const fmt = new Formatter(harness.hass()), hour = 36e5;
    const spans = (a, b) => localDays(fmt, a, b).map(([x, y]) => (y - x) / hour);
    const spring = Date.UTC(2026, 2, 28), autumn = Date.UTC(2026, 9, 24) - hour;
    // 24 October starts at 23:00 UTC while London is on summer time.
    const steady = (from, hours) => Array.from({ length: hours * 4 + 1 }, (_, i) => [from + i * hour / 4, 700]);
    const [short] = localDays(fmt, Date.UTC(2026, 2, 29), Date.UTC(2026, 2, 29, 23));
    const mean = (hours, limit) => dailyMeans(steady(short[0], hours), [short], limit)[0][1];
    const now = Date.UTC(2026, 2, 30, 12);
    const chile = new Formatter(harness.hass({ locale: { time_zone: "server" }, config: { time_zone: "America/Santiago" } }));
    const skippedMidnight = chile.dayStart(Date.UTC(2026, 8, 6, 12));
    return {
      chile: [chile.inputValue(skippedMidnight, "datetime-local"), (chile.dayStart(skippedMidnight, 1) - skippedMidnight) / hour],
      springAge: decayAge(Date.UTC(2026, 2, 27, 23, 45), Date.UTC(2026, 2, 29, 23, 15), fmt).tier,
      repeated: fmt.parseTime("01:15", Date.UTC(2026, 9, 25, 0, 45)),
      spring: spans(spring, spring + 71 * hour), autumn: spans(autumn, autumn + 73 * hour),
      clipped: clipDays([short], short[0], short[0] + 5 * hour).map(([a, b]) => (b - a) / hour),
      half: mean(12), morning: mean(5, short[0] + 5 * hour),
      ages: [0, 2, 3, 6, 7].map((n) => decayAge(fmt.dayStart(now, -n) + hour, now, fmt).tier),
    };
  })()`);
  assert.deepEqual(result.spring, [24, 23, 24]);
  assert.deepEqual(result.autumn, [24, 25, 24]);
  assert.deepEqual(result.chile, ["2026-09-06T01:00", 23], "a skipped midnight advances to the next day");
  assert.equal(result.springAge, "aging", "three calendar days can be under 48 hours");
  assert.equal(result.repeated, Date.UTC(2026, 9, 25, 1, 15), "01:15 GMT follows 01:45 BST on the same date");
  assert.deepEqual(result.clipped, [5]);
  near(result.half, 700, 1e-6, "12 of 23 hours is more than half");
  assert.equal(result.morning, null, "five hours are not a day, even when no more have passed");
  assert.deepEqual(result.ages, ["fresh", "fresh", "aging", "aging", "stale"]);
});

/* ---------- Average ---------- */

check("average: tiles, sensitivity and production preview", {}, async (page, h) => {
  await h.click('[data-act=mode][data-id="average"]');
  await h.settle();
  const request = (await h.sent("get_series")).at(-1);
  exact(request, [...SERIES_KEYS, "days", "include_decay"]);
  assert.equal(request.include_decay, false);
  assert.deepEqual([Date.parse(request.start_iso), Date.parse(request.end_iso)], [MIDNIGHT - 29 * DAY, NOW], "30 local days up to now");
  assert.equal(request.days.length, 30);
  const a = await page.eval("harness.elements[0].average.data.average");
  assert.deepEqual((await h.texts(".kpi .v")).slice(0, 3), ["185m³", `${a.weighted_mean_co2_ppm.toFixed(0)}ppm`, `${a.ach.toFixed(2)}ACH`]);
  const bounds = (k) => [`${(a.production_ach_low * k).toFixed(2)} – ${(a.production_ach_high * k).toFixed(2)}`, `${(a.sensor_ach_low * k).toFixed(2)} – ${(a.sensor_ach_high * k).toFixed(2)}`];
  assert.deepEqual(await h.texts(".rng strong"), bounds(1));
  assert.equal(await h.text(".card-h .src"), "Daily mean");
  await h.forget();
  await page.eval(`type("[data-field=daily]", "1500")`);
  await page.until(`text(".rng strong") !== "${bounds(1)[0]}"`);
  assert.deepEqual(await h.texts(".rng strong"), bounds(1.5));
  assert.match(await h.text(".rng"), /1050–1950 L\/day/);
  assert.equal(await page.eval("harness.calls.length"), 0, "a production preview stays local");
  assert.match(await h.text(".kpi.wide:last-child"), /Preview only.*1000 L\/day/);
  await h.click('.kpi [data-id="occupants"]');
  await h.settle();
  assert.ok(await page.eval(`!!q(".sched")`));
});

check("average: wind comparison finds the calm and stormy spells", {}, async (page, h) => {
  await h.click('[data-act=mode][data-id="average"]');
  await h.settle();
  const [calm, windy] = await h.texts(".cmp h3");
  assert.match(calm, /^Calm, Jan 4 – 7$/);
  assert.match(windy, /^Windy, Jan 20 – 23$/);
  const speeds = (await h.texts(".cmp dd")).filter((t) => t.endsWith("m/s")).map(parseFloat);
  assert.ok(speeds[1] > speeds[0] + 5);
  assert.equal(await page.eval(`qa(".dot.on").length`), 8);
  assert.ok((await page.eval(`qa(".dot").length`)) >= 28);
  assert.deepEqual(await h.texts(".band-label"), ["Calm", "Windy"]);
  assert.match(await h.text(".windy .note"), /mean ΔT was \d+ K, so the ventilation heat loss was \d+ W/);
  assert.equal((await h.texts(".cmp dt")).filter((t) => t === "Vent. heat loss at 23 K").length, 2);
  await h.click('[data-act=range][data-id="7d"]');
  await sleep(30);
  await h.settle();
  assert.ok(!(await h.text(".card-h .src")), "hourly detail under 14 days");
  await h.click('[data-act=range][data-id="24h"]');
  await sleep(30);
  await h.settle();
  assert.match(await h.text(".windy"), /Not enough complete days/);
});

/* ---------- Occupants and heat loss ---------- */

const openOccupants = async (h) => {
  await h.click('[data-act=mode][data-id="occupants"]');
  await h.settle();
};

check("occupants: presets, edits and apply send valid schedules", {}, async (page, h) => {
  await openOccupants(h);
  assert.deepEqual((await h.texts(".kpi .v")).slice(0, 4), ["710L/day", "1060L/day", "1374L/day", "1000L/day"]);
  assert.match(await h.text(".scn[aria-pressed=true]"), /^Central/);
  assert.deepEqual(await page.eval(`[...q("[data-field=activity]").options].map((o) => o.value).sort()`), [
    "Away", "Cleaning", "Cooking", "Exercise", "Light activity", "Moderate activity", "Office tasks", "Play", "Sitting", "Sleeping", "Standing tasks",
  ]);
  await h.forget();
  await h.click('.scn[data-id="high"]');
  await h.settle();
  let calls = await h.sent("calculate_schedule");
  assert.equal(calls.length, 1);
  exact(calls[0], SCHEDULE_KEYS);
  assert.equal(calls[0].save, false);
  assert.match(await h.text(".total"), /1374 L\/day/);

  await h.click("[data-act=add-person]");
  await h.click("[data-act=add-row]");
  await h.settle();
  await page.eval(`type('[data-field=age][data-id="4"]', "67")`);
  await page.eval(`(() => { const s = q('tbody tr:nth-child(2) [data-person="4"]'); s.value = "Exercise"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  await page.eval(`type("tbody tr:last-child [data-field=start]", "20:15", "change"); q(":focus").blur()`);
  await sleep(300);
  await h.settle();
  assert.equal(await page.eval(`q("tbody tr:nth-child(8) [data-field=start]").value`), "20:15", "rows are sorted after editing");
  await h.forget();
  await h.click("[data-act=apply]");
  await page.until(`text("[data-act=apply]") === "Applied" && settled()`, "the applied state");
  const saves = (await h.sent("calculate_schedule")).filter((m) => m.save);
  assert.equal(saves.length, 1);
  const [saved] = saves;
  exact(saved, SCHEDULE_KEYS);
  assert.deepEqual(saved.occupants.at(-1), { gender: "average", age: 67 });
  assert.deepEqual(saved.schedule.map((r) => r.start), ["00:00", "07:30", "08:30", "12:00", "13:00", "17:00", "18:00", "20:15", "22:00"]);
  saved.schedule.forEach((row) => {
    exact(row, ["start", "person_activities"]);
    assert.equal(row.person_activities.length, 5);
  });
  assert.equal(saved.schedule[1].person_activities[4], "Exercise");
  const applied = await page.eval("harness.elements[0].config.daily_co2_liters");
  assert.ok(applied > 1374);
  assert.match((await h.texts(".kpi"))[3], new RegExp(`${applied.toFixed(0)}L/dayMatches the schedule below`));
  assert.ok((await h.sent("get_series")).length >= 2, "results refresh after saving");
});

check("occupants: applying a schedule rescales both production limits", {}, async (page, h) => {
  await openOccupants(h);
  await h.click('.scn[data-id="high"]');
  await h.settle();
  // Hold the refresh after saving, so only the save response can supply the new limits.
  await page.eval(`(() => { const p = harness.elements[0]; p._refresh = () => {}; })()`);
  await h.click("[data-act=apply]");
  await page.until(`text("[data-act=apply]") === "Applied"`, "the applied state");
  const saved = await page.eval("harness.elements[0].config");
  assert.equal(saved.daily_co2_liters.toFixed(0), "1374");
  assert.deepEqual([saved.daily_co2_low_liters, saved.daily_co2_high_liters], [962, 1786]);
  await h.click('[data-act=mode][data-id="average"]');
  await h.settle();
  const a = await page.eval("harness.elements[0].averageResult()");
  assert.match(await h.text(".rng"), /962–1786 L\/day/);
  assert.equal((await h.texts(".rng strong"))[0], `${a.production_ach_low.toFixed(2)} – ${a.production_ach_high.toFixed(2)}`);
  near(a.production_ach_low / a.ach, 962 / saved.daily_co2_liters, 1e-9, "low bar");
  near(a.production_ach_high / a.ach, 1786 / saved.daily_co2_liters, 1e-9, "high bar");
});

check("occupants: people show only an age until rate profiles are opened", {}, async (page, h) => {
  await openOccupants(h);
  assert.equal(await page.eval(`qa("[data-field=profile]").length`), 0);
  assert.equal(await page.eval(`qa("[data-field=age]").length`), 4);
  assert.match(await h.text(".sched .person"), /^Person 1 ?yr$/);
  assert.doesNotMatch(await page.eval("root().querySelector('.root').textContent"), /male|\bsex\b|gender/i);
  assert.equal(await page.eval(`q("[data-act=profiles]").getAttribute("aria-expanded")`), "false");
  assert.match(await h.text("[data-act=profiles]"), /^Adjust CO₂ rate profile \(match OpenEnergyMonitor\)$/);
  await h.click("[data-act=add-person]");
  await h.settle();
  assert.deepEqual((await h.sent("calculate_schedule")).at(-1).occupants.at(-1), { gender: "average", age: 30 });

  await h.click("[data-act=profiles]");
  await page.until(`qa("[data-field=profile]").length === 5`);
  assert.deepEqual(await page.eval(`[...q("[data-field=profile]").options].map((o) => [o.value, o.text])`), [
    ["average", "Average"], ["female", "Lower"], ["male", "Higher"],
  ]);
  const total = () => page.eval("harness.elements[0].schedule.preview.daily_co2_liters");
  const pick = async (value) => {
    await page.eval(`(() => { const s = q("[data-field=profile]"); s.value = "${value}"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await sleep(300);
    await h.settle();
    return total();
  };
  const average = await total();
  const lower = await pick("female");
  const higher = await pick("male");
  assert.ok(lower < average && average < higher);
  near((lower + higher) / 2, average, 1e-6, "average is the midpoint");
  assert.equal((await h.sent("calculate_schedule")).at(-1).occupants[0].gender, "male");
  await h.click("[data-act=profiles]");
  await page.until(`!q("[data-field=profile]")`);
  assert.match(await h.text("[data-act=profiles]"), /1 adjusted$/, "a closed section still reports changed profiles");
});

check("occupants: saved rate profiles open automatically", { scenario: "profiles" }, async (page, h) => {
  await openOccupants(h);
  assert.deepEqual(await page.eval(`qa("[data-field=profile]").map((s) => s.selectedOptions[0].text)`), ["Higher", "Lower"]);
  assert.equal(await page.eval(`q("[data-act=profiles]").getAttribute("aria-expanded")`), "true");
});

check("occupants: invalid and out-of-range schedules cannot be applied", {}, async (page, h) => {
  await openOccupants(h);
  await h.forget();
  await page.eval(`type("tbody tr:nth-child(3) [data-field=start]", "07:30", "change")`);
  await sleep(350);
  assert.match(await h.text(".adds .err"), /Two rows start at 07:30/);
  assert.equal((await h.sent("calculate_schedule")).length, 0);
  assert.ok(await page.eval(`q("[data-act=apply]").disabled`));
  await page.eval(`type("tbody tr:nth-child(3) [data-field=start]", "09:00", "change"); q(":focus").blur()`);
  await sleep(300);
  await h.settle();
  assert.ok(!(await page.eval(`q("[data-act=apply]").disabled`)));
  for (let i = 0; i < 7; i++) await h.click("[data-act=drop-row]");
  for (let i = 0; i < 3; i++) await h.click("[data-act=drop-person]");
  await page.eval(`(() => { const s = q("[data-field=activity]"); s.value = "Away"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  await sleep(300);
  await h.settle();
  assert.match(await h.text(".adds .err"), /100 to 5000 L\/day/);
  assert.ok(await page.eval(`q("[data-act=apply]").disabled`));
  assert.equal(await page.eval(`qa("[data-act=drop-row]").length`), 0, "midnight row stays");
  for (let i = 0; i < 8; i++) await page.eval(`q("[data-act=add-person]").click()`);
  await page.until(`qa("[data-field=age]").length === 6`);
});

check("heat loss: scenarios follow the formula and the editable inputs", {}, async (page, h) => {
  await openOccupants(h);
  const rows = await page.eval(`qa(".calc tbody tr").map((r) => [...r.cells].slice(0, 5).map((c) => parseFloat(c.textContent)))`);
  assert.equal(
    await h.text("[data-key=heat] .card-h .src"),
    "Air-change loss only — add fabric loss (walls, roof, windows, floor) for total house heat loss."
  );
  assert.match(await h.text("[data-key=heat] .note"), /adds \d+ W of ventilation heat loss over the average rate/);
  const names = await h.texts(".calc td:first-child b");
  assert.deepEqual(names, ["Decay", "Average", "Windy storm"]);
  assert.match(await h.text(".calc tbody tr:nth-child(3)"), /Windiest days, Jan 20 – 23/);
  for (const [, ach, perDegree, , design] of rows) {
    near(perDegree, 0.336 * ach * 185, 0.4, "W/K");
    near(design, perDegree * 23, 2, "design W");
  }
  await page.eval(`type('[data-field=heat][data-id="storm"]', "2")`);
  await page.eval(`type('[data-field=heat][data-id="design"]', "20")`);
  await page.eval(`type('[data-field=heat][data-id="indoor"]', "21")`);
  await page.eval(`type('[data-field=heat][data-id="outdoor"]', "1")`);
  await page.until(`text(".calc tbody tr:nth-child(3)").includes("2486 W2486 W")`, "20 K now and by design");
  assert.match(await h.text(".calc tbody tr:nth-child(3)"), /Your scenario2\.00 ACH124\.3 W\/K/);
});

/* ---------- Volume coverage and outdoor level ---------- */

check("volume: whole-home volume drives the results and is labelled", { scenario: "whole-home" }, async (page, h) => {
  assert.equal(await page.eval(`!!q(".alert.info")`), false);
  await h.click('[data-act=mode][data-id="average"]');
  await h.settle();
  assert.equal((await h.texts(".kpi .v"))[0], "240m³");
  assert.equal((await h.texts(".kpi-s"))[0], "240 m³ building · 185 m³ monitored");
  assert.match(await h.text("[data-key^=a-]"), /Living room45 m³24\.3%/, "weights use the monitored volume");
  await openOccupants(h);
  assert.equal(await page.eval(`q('[data-field=heat][data-id="volume"]').value`), "240");
  assert.match(await h.text(".calc .in"), /240 m³ building · 185 m³ monitored/);
  const [ach, perDegree] = await page.eval(`[...q(".calc tbody tr:nth-child(2)").cells].slice(1, 3).map((c) => parseFloat(c.textContent))`);
  near(perDegree, 0.336 * ach * 240, 0.45, "W/K");
});

check("volume: one small room explains its partial coverage", { scenario: "one-room" }, async (page, h) => {
  for (const mode of ["average", "occupants"]) {
    await h.click(`[data-act=mode][data-id="${mode}"]`);
    await h.settle();
    assert.match(await h.text(".alert.info"), /cover 45 m³ only.*enter Whole-home air volume in Settings/);
  }
  await h.click(".alert.info [data-act=settings]");
  assert.equal((await page.until("harness.events.at(-1)")).path, "/config/integrations/integration/co2_ach_monitor");
});

check("volume: readers are sent to an administrator", { scenario: "one-room-reader" }, async (page, h) => {
  assert.match(await h.text(".alert.info"), /ask an administrator to enter Whole-home air volume/);
  assert.equal(await page.eval(`!!q("[data-act=settings]")`), false);
});

check("outdoor level: fallback without a sensor", {}, async (page, h) => {
  assert.equal((await h.texts(".kpi-s"))[1], "Fallback 420 ppm · No outdoor sensor");
  assert.equal(await page.eval(`!!q(".alert.info")`), false);
});

check("outdoor level: sensor coverage and a baseline per day and spell", { scenario: "outdoor" }, async (page, h) => {
  assert.match((await h.texts(".kpi-s"))[1], /^4\d\d ppm · Outdoor sensor \((99|100)% coverage\)$/);
  await h.click('[data-act=mode][data-id="average"]');
  await h.settle();
  const request = (await h.sent("get_series")).at(-1);
  exact(request, [...SERIES_KEYS, "days", "include_decay", "subperiods"]);
  assert.equal(request.subperiods.length, 30);
  assert.equal(request.subperiods[0].start_ms, Date.parse(request.start_iso));
  assert.equal(request.subperiods.at(-1).end_ms, Date.parse(request.end_iso));
  assert.match((await h.texts(".kpi-s"))[1], /^Weighted by room volume4\d\d ppm · Outdoor sensor/);
  const { days, sent, spells, whole, volume } = await page.eval(`(() => { const d = harness.elements[0].average.data;
    return { days: d.days.map((x) => x.baseline), sent: d.subperiod_baselines.map((x) => x.baseline_ppm), spells: d.spells, whole: d.baseline_ppm, volume: d.total_volume_m3 } })()`);
  assert.deepEqual(days, sent, "days use the backend's own baselines");
  assert.ok(spells.windy.baseline < whole - 5 && spells.calm.baseline > whole + 2, "spells differ from the whole period");
  const rates = (await h.texts(".cmp dd")).filter((t) => t.endsWith("ACH"));
  const ach = ({ ppm, baseline }) => 1000 / 24 / (volume * 1e-3 * (ppm - baseline));
  assert.deepEqual(rates, [spells.calm, spells.windy].map((s) => `${ach(s).toFixed(2)} ACH`));
});

check("outdoor level: sparse readings fall back per period", { scenario: "outdoor-sparse" }, async (page, h) => {
  assert.match((await h.texts(".kpi-s"))[1], /^4\d\d ppm · Outdoor sensor \(42% coverage\)$/, "three of seven days");
  await h.click('[data-act=mode][data-id="average"]');
  await h.settle();
  assert.match((await h.texts(".kpi-s"))[1], /Fallback 420 ppm · Outdoor sensor too sparse \(10% coverage\)$/);
  const days = await page.eval("harness.elements[0].average.data.days.map((d) => d.baseline)");
  assert.equal(days[0], 420);
  assert.ok(days.at(-2) > 420, "recent days use the sensor");
});

check("outdoor level: Open-Meteo model with a baseline per day and spell", { scenario: "open-meteo" }, async (page, h) => {
  const label = /4\d\d ppm · Open-Meteo model \(100% coverage\)$/;
  assert.match((await h.texts(".kpi-s"))[1], label);
  assert.equal(await h.text("[data-key=credit]"), "Air quality data by Open-Meteo.com (Copernicus CAMS)");
  assert.equal(await page.eval(`!!q("[data-key=offset]")`), false);
  await h.click('[data-act=mode][data-id="average"]');
  await h.settle();
  assert.match((await h.texts(".kpi-s"))[1], label);
  assert.equal((await h.sent("get_series")).at(-1).subperiods.length, 30);
  const { days, sent, spells, whole } = await page.eval(`(() => { const d = harness.elements[0].average.data;
    return { days: d.days.map((x) => x.baseline), sent: d.subperiod_baselines.map((x) => x.baseline_ppm), spells: d.spells, whole: d.baseline_ppm } })()`);
  assert.deepEqual(days, sent);
  assert.ok(spells.windy.baseline < whole - 5 && spells.calm.baseline > whole + 2, "spells differ from the whole period");
  await openOccupants(h);
  assert.equal(await page.eval(`!!q("[data-key=credit]")`), false, "no model readings on this view");
});

check("outdoor level: Open-Meteo offline falls back", { scenario: "open-meteo-offline" }, async (page, h) => {
  for (const mode of ["decay", "average"]) {
    await h.click(`[data-act=mode][data-id="${mode}"]`);
    await h.settle();
    assert.match((await h.texts(".kpi-s"))[1], /Fallback 420 ppm · Open-Meteo unavailable$/);
    assert.equal(await page.eval(`!!q(".alert") || !!q("[data-key=credit]")`), false);
  }
});

check("outdoor level: sparse Open-Meteo readings state their coverage", { scenario: "open-meteo-sparse" }, async (page, h) => {
  await h.click('[data-act=mode][data-id="average"]');
  await h.settle();
  assert.match((await h.texts(".kpi-s"))[1], /Fallback 420 ppm · Open-Meteo coverage too low \(10%\)$/);
  const days = await page.eval("harness.elements[0].average.data.days.map((d) => d.baseline)");
  assert.equal(days[0], 420);
  assert.ok(days.at(-2) > 420, "recent days use the model");
  assert.ok(await h.text("[data-key=credit]"), "single days still use model readings");
});

for (const [scenario, source] of [["open-meteo-offset", "The Open-Meteo model"], ["outdoor-offset", "Your outdoor sensor"]])
  for (const [device, width] of [["desktop", 1184], ["mobile", 390]])
    check(`outdoor level: offset notice (${scenario}, ${device})`, { scenario, width }, async (page, h, shot) => {
      for (const mode of ["decay", "average"]) {
        await h.click(`[data-act=mode][data-id="${mode}"]`);
        await h.settle();
        const { baseline_ppm: level, indoor_floor_ppm: floor } = await page.eval(`harness.elements[0].${mode}.data`);
        assert.ok(level - floor > 15);
        const notice = await h.text("[data-key=offset]");
        assert.ok(notice.startsWith(`${source} (${level.toFixed(0)} ppm) reads higher than your lowest indoor readings (${floor.toFixed(0)} ppm).`), notice);
        assert.match(notice, /inflate Average ACH.*calibration of your indoor sensors outdoors, or switch Outdoor CO₂ source to the fixed fallback \(420 ppm\)\. Refine/);
        assert.ok((await page.eval("document.documentElement.scrollWidth")) <= width, `${mode} does not overflow`);
        await shot(mode);
      }
      await openOccupants(h);
      assert.equal(await page.eval(`!!q("[data-key=offset]")`), false);
      await h.click('[data-act=mode][data-id="average"]');
      await h.click("[data-key=offset] [data-act=settings]");
      assert.equal((await page.until("harness.events.at(-1)")).path, "/config/integrations/integration/co2_ach_monitor");
    });

check("outdoor level: readers are told who can change the source", { scenario: "open-meteo-offset-reader" }, async (page, h) => {
  assert.match(await h.text("[data-key=offset]"), /or ask an administrator to switch Outdoor CO₂ source/);
  assert.equal(await page.eval(`!!q("[data-act=settings]")`), false);
});

/* ---------- States ---------- */

check("state: no wind sensor", { scenario: "no-wind" }, async (page, h) => {
  assert.equal(await page.eval(`!!q("[data-act=wind]") || !!q(".wind")`), false);
  assert.ok(!(await h.text("thead")).includes("Wind"));
  await h.click('[data-act=mode][data-id="average"]');
  await h.settle();
  assert.equal(await page.eval(`!!q(".windy")`), false);
  await openOccupants(h);
  assert.match(await h.text(".calc"), /Twice the average/);
});

check("state: no temperature sensors", { scenario: "no-temps" }, async (page, h) => {
  assert.match((await h.texts(".kpi-s"))[3], /^\d+ W at 23 K design ΔTExcludes fabric loss$/);
  await openOccupants(h);
  assert.doesNotMatch(await h.text(".calc"), /Indoor|Outdoor|Current ΔT|Now,/);
  assert.match(await h.text(".calc"), /W\/K.*Design, 23 K|Design, 23 K/);
});

check("state: non-administrators preview only", { scenario: "non-admin" }, async (page, h) => {
  assert.equal(await page.eval(`!!q("[data-act=settings]")`), false);
  await openOccupants(h);
  assert.match(await h.text(".total"), /Only administrators can apply this/);
  assert.equal(await page.eval(`!!q("[data-act=apply]")`), false);
  await h.click('.scn[data-id="low"]');
  await h.settle();
  assert.match(await h.text(".total"), /710 L\/day/);
  assert.ok((await h.sent("calculate_schedule")).every((m) => m.save === false));
});

for (const scenario of ["no-rooms", "no-entry"])
  check(`state: no sensors configured (${scenario})`, { scenario }, async (page, h) => {
    assert.match(await h.text(".setup"), /No CO₂ sensors configured/);
    assert.equal(await page.eval(`!!q(".alert")`), false);
    await h.click(".setup [data-act=settings]");
    const event = await page.until("harness.events.at(-1)");
    assert.equal(event.name, "location-changed");
    assert.equal(event.path, "/config/integrations/integration/co2_ach_monitor");
  });

check("state: no decay windows", { scenario: "no-decay" }, async (page, h) => {
  assert.equal((await h.texts(".kpi-s"))[0], "No decay in this window");
  assert.match(await h.text("[data-key=notice]"), /No decay in the last 24 hours.*hardly fell\. Detection needs 120 ppm/);
  assert.equal(await page.eval(`!!q("[data-act=inspect]") || !!q("[data-act=last]") || !!q(".skipped")`), false);
  assert.equal((await h.sent("fit_decay")).length, 0);
  const now = Date.UTC(2026, 0, 31, 20);
  await page.drag(await h.at(now - 12 * HOUR), await h.at(now - 6 * HOUR));
  await h.settle();
  assert.deepEqual(new Set(await h.texts("td.sec")), new Set(["Drop under 120 ppm"]));
});

check("state: outages and silent sensors leave gaps", { scenario: "outage" }, async (page, h) => {
  const now = Date.UTC(2026, 0, 31, 20);
  await page.eval(`(() => { const p = harness.elements[0]; p.decay.view = [${now} - 24 * 36e5, ${now}]; p._select([${now} - 14 * 36e5, ${now} - 8 * 36e5], false); })()`);
  await sleep(50);
  await h.settle();
  const moves = (i) => page.eval(`(q('[data-series="house-room${i}"]').getAttribute("d").match(/M/g) || []).length`);
  assert.equal(await moves(1), 1, "silent at the start of the view, then one line");
  assert.equal(await moves(2), 1);
  const first = await page.eval(`(() => { const d = (i) => parseFloat(q('[data-series="house-room' + i + '"]').getAttribute("d").slice(1)); return [d(0), d(1), d(2)] })()`);
  const width = await page.eval(`+q("#chart clipPath rect").getAttribute("width")`);
  near(first[0] - first[2], (19 / 24) * width, 12, "living room resumes after 19 h");
  near(first[1] - first[2], (4 / 24) * width, 12, "kitchen resumes after 4 h");
  assert.match((await h.texts("[data-key^=d-]"))[0], /Sensor unavailable/);
  const point = await h.at(now - 12 * HOUR);
  await page.mouse("mouseMoved", point.x, point.y, { button: "none" });
  assert.match(await h.text(".tip"), /Living room ?No data/);
});

check("state: loading keeps the layout and failures can be retried", { query: "&delay=250", raw: true }, async (page, h) => {
  await page.until(`harness.ready && q("#chart, .wait")`);
  assert.ok(await page.eval(`!!q(".spinner")`));
  await page.until(`q(".kpis") && q(".wait .spinner")`, "tiles around a chart spinner");
  await h.settle();
  const tile = (await h.texts(".kpi .v"))[0];
  await page.eval(`harness.delay = 0; harness.fail = { code: "unknown_error", message: "Boom" }`);
  await h.click("[data-act=refresh]");
  await page.until(`q("[role=alert]")`);
  assert.match(await h.text("[role=alert]"), /could not complete the analysis/);
  assert.equal((await h.texts(".kpi .v"))[0], tile, "previous values stay visible");
  await page.eval("harness.fail = null");
  await h.click(".alert [data-act=refresh]");
  await page.until(`!q("[role=alert]")`);
  await h.settle();
  await page.eval(`harness.delay = 300`);
  await h.click("[data-act=refresh]");
  await page.until(`q("[data-act=refresh].spin") && text(".kpi .v") === "${tile}"`, "spinner with old values");
  await h.settle();
  await page.eval(`harness.delay = 0; harness.fail = { code: "unknown_error" }; harness.failOnly = "fit_decay"`);
  assert.equal((await h.sent("get_series")).at(-1).force_refresh, true);
  await h.forget();
  await h.click(".day[aria-pressed=true]");
  await h.click(".day[aria-pressed=false]");
  await h.settle();
  assert.equal(await page.eval("harness.calls.length"), 0);
  await h.click('[data-act=refine][data-id="house-room1"]');
  await page.until(`q("[role=alert]")`);
  await h.settle();
});

check("state: revoked access clears previous readings", {}, async (page, h) => {
  await page.eval('harness.fail = { code: "unauthorized" }');
  await h.click("[data-act=refresh]");
  await page.until('q("[role=alert]")');
  assert.match(await h.text("[role=alert]"), /do not have access/);
  assert.equal(await page.eval('!!q("#chart, .kpis") || !!harness.elements[0].schedule.rows.length'), false);
});

check("state: several buildings", { scenario: "buildings" }, async (page, h) => {
  assert.deepEqual(await page.eval(`[...q("[data-field=entry]").options].map((o) => o.text)`), ["House", "Garden annexe"]);
  await h.forget();
  await page.eval(`(() => { const s = q("[data-field=entry]"); s.value = "annexe"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  await page.until(`qa("tbody tr").length === 1`);
  await h.settle();
  const calls = await page.eval("harness.calls.map((c) => c.message)");
  assert.ok(calls.length === 2 && calls.every((m) => m.entry_id === "annexe"));
  await page.eval(`(() => {
    const card = harness.card = document.createElement("co2-ach-card");
    card.setConfig({ entry_id: "annexe" });
    card.hass = harness.hass();
    document.body.append(card);
  })()`);
  await page.until('harness.card.shadowRoot.querySelector(".days") !== null');
  assert.equal(await page.eval('harness.card.shadowRoot.querySelector(".foot a").search'), "?entry_id=annexe");
  await page.eval(`(() => {
    harness.card.shadowRoot.querySelector(".days").click();
    const panel = harness.panel = document.createElement("co2-ach-panel");
    panel.hass = harness.hass();
    document.body.append(panel);
  })()`);
  await page.until("harness.panel.decay.data && !harness.panel.busy");
  assert.deepEqual(await page.eval("[harness.panel.config.entry_id, harness.panel.decay.kind]"), ["annexe", "7d"]);
});

check("state: configured names and colours are never treated as markup", { scenario: "hostile" }, async (page, h) => {
  assert.match(await h.text(".legend"), /<img src=x/);
  await h.click('[data-act=mode][data-id="average"]');
  await h.settle();
  assert.equal(await page.eval(`window.hacked || root().querySelectorAll("img,script").length`), 0);
});

check("panel: header events, mobile layout and touch selection", { width: 390, height: 844, touch: true }, async (page, h) => {
  assert.ok(await page.eval(`q(".root").classList.contains("mobile") && !q("table")`));
  await h.click("[data-act=menu]");
  assert.equal((await page.until("harness.events.at(-1)")).name, "hass-toggle-menu");
  assert.equal(await page.eval(`qa(".li [data-act=refine]").every((b) => b.getAttribute("aria-label"))`), true);
  const [start] = await page.eval("harness.elements[0].selection");
  await page.eval(`q("#chart").scrollIntoView({ block: "center" })`);
  await h.forget();
  await page.touchDrag(await h.at(start + 3 * HOUR), await h.at(start + 6 * HOUR)); // Clear of both handles.
  await h.settle();
  near(await page.eval("harness.elements[0].selection[0]"), start + 3 * HOUR, 10 * 60e3, "touch start");
  assert.equal((await h.sent("fit_decay")).length, 0, "every room drops less than 120 ppm");
  await page.touchDrag(await h.at(start + HOUR), await h.at(start + 5 * HOUR));
  await h.settle();
  const quick = (await h.sent("fit_decay")).filter((f) => !f.refine);
  fitRooms(quick, 1, 3, 4);
  near(Date.parse(quick[0].start_iso), start + HOUR, 10 * 60e3, "touch fit start");
  for (const mode of ["decay", "average", "occupants"]) {
    await h.click(`[data-act=mode][data-id="${mode}"]`);
    await h.settle();
    assert.ok((await page.eval("document.documentElement.scrollWidth")) <= 390, `${mode} fits a phone`);
  }
  await h.click("[data-act=settings]");
  assert.equal((await page.until("harness.events.at(-1)")).path, "/config/integrations/integration/co2_ach_monitor");
});

check("panel: locale, server time zone and theme changes", { timezone: "America/New_York" }, async (page, h) => {
  const local = await page.eval(`q("[data-field=window]").value`);
  await page.eval(`harness.locale = { language: "de", number_format: "decimal_comma", time_format: "24", time_zone: "server" }; harness.elements[0].hass = harness.hass()`);
  await page.until(`text(".kpi .v").includes(",")`);
  const server = await page.eval(`q("[data-field=window]").value`);
  assert.equal((Number(server.slice(0, 2)) - Number(local.slice(0, 2)) + 24) % 24, 5);
  const ink = `getComputedStyle(harness.elements[0]).getPropertyValue("--co2-primary-ink")`;
  const light = await page.eval(ink);
  assert.equal(await page.eval('getComputedStyle(q("path.line")).stroke'), "rgb(66, 105, 208)");
  await page.eval('document.documentElement.style.setProperty("--color-1", "#123456")');
  assert.equal(await page.eval('getComputedStyle(q("path.line")).stroke'), "rgb(18, 52, 86)");
  assert.equal(await page.eval('getComputedStyle(q(".lg i")).backgroundColor'), "rgb(18, 52, 86)");
  await page.eval("harness.theme(true)");
  assert.notEqual(await page.eval(ink), light);
  assert.ok(await page.eval(`harness.elements[0].hasAttribute("data-dark")`));
});

check("panel: the refresh icon respects reduced motion", {}, async (page) => {
  const animation = () => page.eval(`(() => { const b = q("[data-act=refresh]"); b.classList.add("spin"); return getComputedStyle(b.firstElementChild).animationName })()`);
  assert.equal(await animation(), "co2-spin");
  await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  assert.equal(await animation(), "none");
});

check("panel: focus and half-typed values survive updates", {}, async (page, h) => {
  await openOccupants(h);
  const ok = await page.eval(`(async () => {
    const el = q('[data-field=age][data-id="0"]'); el.focus(); el.value = "";
    el.dispatchEvent(new Event("input", { bubbles: true }));
    harness.elements[0]._render(); await new Promise((r) => setTimeout(r, 50));
    return root().activeElement === el && el.value === "" && el.isConnected; })()`);
  assert.ok(ok);
  await page.eval(`root().activeElement.blur()`);
  await page.until(`q('[data-field=age][data-id="0"]').value === "38"`, "the stored age to return");
});

/* ---------- Card ---------- */

const card = (...configs) => `&element=card&configs=${encodeURIComponent(JSON.stringify(configs))}`;

check("card: compact", { query: card({}), width: 420 }, async (page, h) => {
  assert.equal((await h.sent("fit_decay")).length, 0);
  exact((await h.sent("get_series"))[0], [...SERIES_KEYS, "days"]);
  assert.match(await h.text(".head"), /CO2 ACH MonitorLast decay today.*R² 0\.9\d\d/);
  assert.match(await h.text(".cap"), /^Living room, Sat \d\d:\d\d – \d\d:\d\d ?Baseline \d+ ppm(, uncertain)?$/);
  assert.match(await h.text(".m3"), /Decay0\.\d\dACHAverage\d\.\d\dACHVent\. heat loss\d+\.\dW\/K\d+ W at 23 K/);
  assert.equal(await page.eval(`q(".m3 div:last-child").title`), "Ventilation (air-change) heat loss only — excludes fabric heat loss");
  assert.ok(await page.eval(`!!q("#chart .fit") && !!q("#chart .line") && !q(".seg")`));
  assert.ok(await page.eval(`window.customCards.filter((c) => c.type === "co2-ach-card").length === 1`));
  assert.deepEqual(await page.eval(`harness.elements[0].getGridOptions()`), { columns: 12, min_columns: 9, rows: "auto" });
  assert.equal(await page.eval(`harness.elements[0].getCardSize()`), 5);
  await h.click("[data-act=open]");
  assert.equal((await page.until("harness.events.at(-1)")).path, "/co2-ach-monitor");
});

check("card: expanded, mode switch and tooltip", { query: card({ layout: "expanded", title: "Air", design_delta_t: 10 }), width: 420 }, async (page, h) => {
  assert.match(await h.text(".head"), /^AirLast decay today/);
  assert.match(await h.text(".m3"), /W at 10 K/);
  const box = await page.eval(`(() => { const r = q("#chart svg").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + 60, height: r.height } })()`);
  assert.equal(box.height, 200);
  await page.mouse("mouseMoved", box.x, box.y, { button: "none" });
  await page.until(`!q(".tip").hidden`);
  assert.match(await h.text(".tip"), /Living room ?\d+ ppm/);
  const decayLoss = await h.text(".m3 div:last-child b");
  await h.click('[data-act=mode][data-id="average"]');
  await page.until(`text(".badge").endsWith("ACH")`);
  assert.notEqual(await h.text(".m3 div:last-child b"), decayLoss);
  assert.match(await h.text(".head"), /Last 7 days/);
  assert.equal(await page.eval(`!!q(".win") || !!q(".fit")`), false);
});

check("card: states", { scenario: "no-decay", query: card({}, { layout: "expanded" }), width: 420 }, async (page, h) => {
  assert.match(await h.text(".head"), /No decay in the last 7 days/);
  assert.match(await h.text(".m3"), /Decay–.*from average/);
  await page.until(`qa("path.line", 1).length === 6`);
});
check("card: no sensors", { scenario: "no-entry", query: card({}) }, async (page, h) => {
  assert.match(await h.text("ha-card"), /No CO₂ sensors configured/);
});
check("card: errors and invalid configuration", { query: card({ entry_id: "gone" }) }, async (page, h) => {
  await page.until(`q("[role=alert]")`);
  assert.match(await h.text("[role=alert]"), /not found.*Retry/);
  const messages = await page.eval(`[{ layout: "huge" }, { mode: "x" }, { design_delta_t: -1 }, undefined].map((c) => { try { harness.elements[0].setConfig(c); return null } catch (e) { return e.message } })`);
  assert.ok(messages.every(Boolean), JSON.stringify(messages));
});

/** WCAG contrast of an element's text against the card behind it. */
const CONTRAST = (selector) => `(() => {
  const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const light = (color) => { context.fillStyle = color; context.fillRect(0, 0, 1, 1);
    const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const probe = document.createElement("i"); probe.style.color = "var(--card-background-color)"; document.body.append(probe);
  const pair = [light(getComputedStyle(probe).color), light(getComputedStyle(q(${JSON.stringify(selector)})).color)].sort((a, b) => b - a);
  return (pair[0] + 0.05) / (pair[1] + 0.05); })()`;

for (const [scenario, tier, sub, dots, why] of [
  ["mixed", "fresh", "Last decay 2 days ago", "detected no_decay no_readings detected detected no_decay no_decay", null],
  ["aging", "aging", "Last decay 4 days ago", "detected detected detected no_decay no_decay no_decay no_decay", null],
  ["stale", "stale", "Last decay 9 days ago", "no_decay no_decay no_decay no_decay no_decay no_decay no_decay", /^Occupied, Sat\. CO₂ fell \d+ ppm, .*Detection needs 2 h without people\.$/],
  ["no-decay", "stale", "No decay in the last 7 days", "no_decay no_decay no_decay no_decay no_decay no_decay no_decay", /^Small drop, Sat\. CO₂ hardly fell\. Detection needs 120 ppm\.$/],
])
  for (const theme of ["light", "dark"])
    check(`card: freshness and recent days (${scenario}, ${theme})`, { scenario, query: card({}) + (theme === "dark" ? "&dark=1" : ""), width: 360 }, async (page, h) => {
      assert.equal(await h.text(".sub"), sub);
      assert.ok(await page.eval(`q(".age").dataset.tier === "${tier}"`));
      const contrast = await page.eval(CONTRAST(".age"));
      assert.ok(contrast >= 4.5, `subtitle contrast ${contrast.toFixed(2)}`);
      const quiet = await page.eval(`getComputedStyle(q(".age")).color === getComputedStyle(q(".m3 .sec")).color`);
      assert.equal(quiet, tier === "fresh", "only an old decay is coloured");
      assert.deepEqual(await page.eval(`qa(".dots .g").map((g) => g.classList[1])`), dots.split(" "));
      assert.match(await h.text(".days"), new RegExp(`^Decay on ${dots.split(" ").filter((d) => d === "detected").length} of 7 days`));
      if (why) assert.match(await h.text(".why"), why);
      else assert.equal(await page.eval(`!!q(".why")`), false);
      assert.equal((await h.sent("fit_decay")).length, 0);
      assert.deepEqual(await page.eval(CUT(".m3 > div, .days, .cap, .why, .head > div")), []);
      assert.equal(await page.eval(`q(".m3 div:last-child span").offsetHeight`), 16);
      await h.click("[data-key=days]");
      await page.until("harness.events.length");
      assert.equal(await page.eval("location.pathname + location.search"), "/co2-ach-monitor?range=7d");
    });

check("card: cards and the panel share one read", { scenario: "mixed", query: card({}, { layout: "expanded" }), width: 1184 }, async (page, h) => {
  assert.equal((await h.sent("get_config")).length, 1);
  assert.equal((await h.sent("get_series")).length, 1);
  await page.eval(`(() => { const p = document.createElement("co2-ach-panel"); p.hass = harness.hass(); document.body.append(p); harness.panel = p; })()`);
  await page.until(`harness.panel.decay.data && !harness.panel.busy`);
  assert.equal(await page.eval("harness.calls.length"), 2, "the panel reuses what the cards loaded");
  await page.eval("harness.panel._refresh(true)");
  const calls = await page.eval("harness.calls.slice(2).map((c) => c.message)");
  assert.deepEqual(calls.map((c) => c.type), ["co2_ach_monitor/get_config", "co2_ach_monitor/get_series"]);
  assert.equal(calls[1].force_refresh, true, "a manual refresh bypasses the shared read");
});

check("card: state updates do not reload or repaint", { scenario: "mixed", query: card({}), width: 420 }, async (page, h) => {
  await h.forget();
  const work = await page.eval(`(async () => {
    const el = harness.elements[0], count = { loads: 0, changes: 0 };
    const load = el._load; el._load = function (...a) { count.loads++; return load.apply(this, a) };
    const watch = new MutationObserver((list) => (count.changes += list.length));
    watch.observe(el, { attributes: true }); watch.observe(el.shadowRoot, { subtree: true, childList: true, attributes: true });
    for (let i = 0; i < 200; i++) el.hass = harness.hass({ states: { i } });
    await new Promise((r) => setTimeout(r, 60));
    return count; })()`);
  assert.deepEqual(work, { loads: 0, changes: 0 });
  assert.equal(await page.eval("harness.calls.length"), 0);
  // Midnight moves with the time zone, so the days have to be read again.
  await page.eval(`(() => { harness.locale = { ...harness.locale, time_zone: "server" }; harness.elements[0].hass = harness.hass({ config: { time_zone: "Asia/Tokyo" } }); })()`);
  await page.until(`sent("get_series").length`, "a reload for the new time zone");
  assert.equal((await h.sent("get_series"))[0].days.at(-1).start_ms, Date.UTC(2026, 0, 31, 15), "midnight in Tokyo");
});

check("editor: builds a configuration without YAML", { scenario: "buildings", query: "&element=editor&configs=" + encodeURIComponent('[{"layout":"compact","mode":"decay"}]') }, async (page, h) => {
  await page.until(`q("[name=entry_id]").options.length === 3`);
  const change = (name, value) => page.eval(`type("[name=${name}]", ${JSON.stringify(value)}, "change")`);
  assert.equal(await page.eval(`!!q("[name=mode]")`), false);
  await change("layout", "expanded");
  await page.until(`q("[name=mode]")`);
  await change("mode", "average");
  await change("entry_id", "annexe");
  await change("title", "Air quality");
  await change("design_delta_t", "21.5");
  const last = "harness.events.filter((e) => e.name === 'config-changed').at(-1).detail.config";
  assert.deepEqual(await page.eval(last), {
    type: "custom:co2-ach-card", layout: "expanded", mode: "average", entry_id: "annexe", title: "Air quality", design_delta_t: 21.5,
  });
  await change("design_delta_t", "");
  await change("entry_id", "");
  assert.deepEqual(Object.keys(await page.eval(last)).sort(), ["layout", "mode", "title", "type"]);
  assert.deepEqual(await page.eval(`customElements.get("co2-ach-card").getStubConfig()`), { layout: "compact", mode: "decay" });
});

/* ---------- Every screen in both themes and widths ---------- */

/** Elements whose content is wider than their box. Cards clip, so the page width alone hides these. */
const CUT = (selector) =>
  `harness.elements.flatMap((_, i) => qa(${JSON.stringify(selector)}, i)).filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent)`;

for (const theme of ["light", "dark"])
  for (const [device, width] of [["desktop", 1184], ["mobile", 390], ["narrow", 360]]) {
    const query = theme === "dark" ? "&dark=1" : "";
    check(`screens: panel ${device} ${theme}`, { scenario: "demo", width, height: 800, query }, async (page, h, shot) => {
      for (const mode of ["decay", "average", "occupants"]) {
        await h.click(`[data-act=mode][data-id="${mode}"]`);
        await h.settle();
        await page.mouse("mouseMoved", 1, 1, { button: "none" });
        assert.ok((await page.eval("document.documentElement.scrollWidth")) <= width, `${mode} does not overflow`);
        assert.deepEqual(await page.eval(CUT(".kpi, .kpi-h, .card-h, .cmp dl, .calc")), [], `${mode} fits its cards`);
        assert.doesNotMatch(await page.eval("root().querySelector('.root').textContent"), /(?<!ventilation |vent\. |house |occupants & )heat loss/i, `${mode} names the kind of heat loss`);
        assert.equal(await page.eval(`qa("svg").some((s) => s.outerHTML.includes("NaN") || s.outerHTML.includes("undefined"))`), false);
        assert.doesNotMatch(await page.eval("root().querySelector('.root').textContent"), /NaN|undefined|null|\[object/);
        await shot(mode);
      }
    });
    check(`screens: cards ${device} ${theme}`, { scenario: "mixed", width, height: 480, query: query + card({}, { layout: "expanded" }, { layout: "expanded", mode: "average" }) }, async (page, h, shot) => {
      await page.until(`harness.elements.every((_, i) => q("#chart svg", i))`);
      assert.ok((await page.eval("document.documentElement.scrollWidth")) <= width);
      assert.deepEqual(await page.eval(CUT(".m3 > div")), []);
      assert.ok(await page.eval(`harness.elements.every((_, i) => q(".m3 div:last-child span", i).offsetHeight === 16)`), "the label stays on one line");
      assert.doesNotMatch(await page.eval("harness.elements.map((e) => e.shadowRoot.querySelector('ha-card').textContent).join()"), /NaN|undefined|null/);
      await shot("cards");
    });
  }
for (const theme of ["light", "dark"])
  for (const [device, width] of [["desktop", 1184], ["mobile", 390], ["narrow", 360]]) {
    const query = theme === "dark" ? "&dark=1" : "";
    check(`screens: days ${device} ${theme}`, { scenario: "mixed", width, height: 800, query }, async (page, h, shot) => {
      const look = async (name) => {
        await sleep(30);
        await h.settle();
        await page.mouse("mouseMoved", 1, 1, { button: "none" });
        assert.ok((await page.eval("document.documentElement.scrollWidth")) <= width, `${name} does not overflow`);
        assert.deepEqual(await page.eval(CUT(".kpi, .kpi-h, .card-h, .foot, .detail, .txt, .day, .lane, .lane-h, .strip, .notice")), [], `${name} fits its boxes`);
        const words = await page.eval("root().querySelector('.root').textContent");
        assert.doesNotMatch(words, /NaN|undefined|null|\[object/);
        assert.doesNotMatch(words, /(?<!ventilation |vent\. |house |occupants & )heat loss/i);
        assert.doesNotMatch(await page.eval(`root().querySelector(".root").innerHTML`), /NaN|undefined|="null"/);
        await shot(name);
      };
      await look("24h");
      await h.click("[data-act=inspect]");
      await look("inspect");
      await h.click("[data-act=done]");
      await h.click('[data-act=range][data-id="7d"]');
      await look("7d");
      await h.click('[data-act=range][data-id="30d"]');
      await sleep(30);
      await h.settle();
      await h.click("[data-act=day]:nth-child(20)");
      await look("30d");
      await h.click('[data-act=mode][data-id="average"]');
      await look("average");
      await h.click('[data-act=mode][data-id="occupants"]');
      await look("occupants");
    });
    check(`screens: recent cards ${device} ${theme}`, { scenario: "stale", width, height: 480, query: query + card({}, { layout: "expanded" }) }, async (page, h, shot) => {
      await page.until(`harness.elements.every((_, i) => q("#chart svg", i))`);
      assert.ok((await page.eval("document.documentElement.scrollWidth")) <= width);
      assert.deepEqual(await page.eval(CUT(".m3 > div, .days, .cap, .why, .head > div")), []);
      assert.ok(await page.eval(`harness.elements.every((_, i) => q(".m3 div:last-child span", i).offsetHeight === 16)`));
      assert.doesNotMatch(await page.eval("harness.elements.map((e) => e.shadowRoot.querySelector('ha-card').innerHTML).join()"), /NaN|undefined|="null"/);
      await shot("cards");
    });
  }
check("screens: editor and long averages", { scenario: "fortnight", query: card({ layout: "expanded", mode: "average" }), width: 420 }, async (page, h, shot) => {
  assert.match(await h.text(".head"), /Last 14 days, daily mean/);
  await shot("card");
});

/* ---------- Extra households ---------- */

/** Extends server.py with days that do not qualify, so the real analysis produces every skip reason. */
const HOUSEHOLDS = String.raw`
import sys

sys.path.insert(0, sys.argv[1])
import server

HOURS = server.HISTORY_DAYS * 24
LAST = server.HISTORY_DAYS  # Day index of 31 January. Day 0 is the first, partial one.
# Day of January: what kept that day from having a clean decay. Every other day has one.
MIXED = {4: "home", 7: "short", 10: "home", 11: "airing", 16: "short", 17: "home", 18: "trip",
         24: "airing", 26: "home", 30: "leaving", 31: "trip"}
OUTAGES = ((12, 14, 14, 9), (26, 20, 27, 15))  # From day and hour, to day and hour.


def household(plan):
    """Mass balance as in server.py, with people, an occupancy sensor and a window per day."""
    data = {k: v for k, v in server.HISTORY.items() if not k.startswith("sensor.room")}
    levels = [600.0] * len(server.ROOMS)
    traces = [[] for _ in levels]
    gates = {"sensor.presence": [], "sensor.opening": []}
    first = server.NOW.hour
    for n in range(int(HOURS / server.STEP) + 1):
        t = n * server.STEP
        day, hour = int((first + t) // 24), (first + t) % 24
        kind = plan.get(day - LAST + 31)
        away = 8 <= hour < 16.5
        if kind == "home":
            away = False
        elif kind == "short":
            away = 8 <= hour < 9.75
        elif kind == "leaving":
            away = hour >= 18
        elif kind == "trip":
            away = hour < 15 if day == LAST else hour >= 8 or plan.get(day - LAST + 30) == "trip"
        opened = (kind == "airing" and 8 <= hour < 15) or (kind == "leaving" and 18 <= hour < 19.25)
        wind = server._wind(day, hour)
        for i, (_, _, offset, sources) in enumerate(server.ROOMS):
            rate = (0.26 + 0.05 * wind + 0.02 * i) * (2.2 if opened else 1)
            source = 0 if away else sum(ppm for a, b, ppm in sources if a <= hour < b)
            if not away and 8 <= hour < 16.5:
                source = 45 if kind in ("home", "leaving") else 130
            levels[i] += (source - rate * (levels[i] - 420 - offset)) * server.STEP
            ripple = 3 * server.math.sin(n * 1.7 + i) + 2 * server.math.sin(n * 0.61 + 2 * i)
            traces[i].append((t, round(levels[i] + ripple, 1)))
        # The presence sensor notices a return a quarter of an hour late.
        late = kind == "short" and 9.75 <= hour < 10
        gates["sensor.presence"].append((t, "off" if away or late else "on"))
        gates["sensor.opening"].append((t, "on" if opened else "off"))
    for name, points in gates.items():
        data[name] = [p for i, p in enumerate(points) if not i or p[1] != points[i - 1][1]]
    for i, trace in enumerate(traces):
        if plan is MIXED:
            for a, b, c, d in OUTAGES:
                ago = [(31 - x) * 24 + server.NOW.hour - y for x, y in ((a, b), (c, d))]
                trace = server._hole(trace, *ago)
        data[f"sensor.room{i}_co2"] = trace
    return data


def quiet(last):
    """Somebody stays home every day after the last decay."""
    return dict.fromkeys(range(last + 1, 32), "home")


PLANS = {"mixed": (MIXED, 7), "aging": (quiet(27), 7), "stale": (quiet(22), 14)}
DATA = {}
original = server._session


def session(scenario):
    if scenario not in PLANS:
        return original(scenario)
    plan, days = PLANS[scenario]
    state = original("demo")
    house = state.hass.data[server.const.DOMAIN]["entries"]["house"]
    if scenario not in DATA:
        DATA[scenario] = household(plan)
    house.scenario, house.data = scenario, DATA[scenario]
    house.config["averaging_days"] = days
    house.config["rooms"][0]["occupancy_entity"] = "sensor.presence"
    house.config["rooms"][1]["window_entity"] = "sensor.opening"
    return state


server._session = session

if __name__ == "__main__":
    server.Handler.extensions_map[".js"] = "text/javascript"
    http = server.Server(("127.0.0.1", 0), server.Handler)
    print(http.server_address[1], flush=True)
    http.serve_forever()
`;

/* ---------- Runner ---------- */

const python = process.env.PYTHON || "python3";
const server = spawn(python, ["-c", HOUSEHOLDS, import.meta.dirname], { stdio: ["ignore", "pipe", "inherit"] });
const lines = createInterface({ input: server.stdout });
const port = await new Promise((resolve, reject) => {
  lines.once("line", resolve);
  server.once("exit", (code) => reject(new Error(`server.py exited with ${code}`)));
});
const browser = await Browser.launch();
if (shots) mkdirSync(shots, { recursive: true });
const started = Date.now();
const queue = checks.filter((c, i) => (!only || c.name.includes(only)) && i % shards === shard - 1);
const total = queue.length;
let failures = 0;

async function runOne({ name, options, run }, index) {
  const { scenario = "house", query = "", raw, ...pageOptions } = options;
  const begun = Date.now();
  let page;
  try {
    page = await browser.page(`http://127.0.0.1:${port}/index.html?scenario=${scenario}&session=${index}${query}`, { ...pageOptions, prepare: PREPARE });
    const h = helpers(page);
    if (!raw) await h.settle();
    await run(page, h, async (label) => {
      if (!shots) return;
      for (const [weight, data] of fonts)
        await page.eval(`(async () => { const f = new FontFace("Roboto", "url(data:font/woff2;base64,${data})", { weight: "${weight}" }); document.fonts.add(await f.load()); })()`);
      await page.eval("scrollTo(0, 0)"); // The header is sticky.
      await sleep(100);
      await page.screenshot(join(shots, `${name}-${label}.png`.replace(/[^\w.-]+/g, "-")), scale);
    });
    const rejected = await page.eval(`harness.calls.filter((c) => c.error?.code === "invalid_format").map((c) => JSON.stringify(c))`);
    assert.deepEqual(rejected, [], "requests rejected by the backend schema");
    assert.deepEqual(page.problems, [], "console output");
    console.log(`ok   ${name} (${Date.now() - begun} ms)`);
  } catch (err) {
    failures++;
    console.log(`FAIL ${name}\n     ${String(err.stack || err).replace(/\n/g, "\n     ")}`);
    if (page?.problems.length) console.log(`     console: ${page.problems.join("\n              ")}`);
    if (page && shots) await page.screenshot(join(shots, `FAIL-${index}.png`)).catch(() => {});
  } finally {
    await page?.close().catch(() => {});
  }
}

const indexed = queue.map((item, i) => [item, i]);
await Promise.all(
  Array.from({ length: PARALLEL }, async () => {
    while (indexed.length) await runOne(...indexed.shift());
  })
);
await browser.close();
server.removeAllListeners("exit");
server.kill();
console.log(`${total - failures} of ${total} browser checks passed in ${((Date.now() - started) / 1000).toFixed(1)} s`);
process.exit(failures || !total ? 1 : 0);
