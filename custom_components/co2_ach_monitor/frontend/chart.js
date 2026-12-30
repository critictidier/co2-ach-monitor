/* SVG charts. Paint comes from CSS custom properties and hosts carry data-host for morph(). */

import {
  CO2_GAP_MS,
  HOUR,
  MIN_WINDOW_MS,
  MINUTE,
  WIND_GAP_MS,
  esc,
  indexAt,
} from "./helpers.js";

const SNAP_MS = 5 * MINUTE;
let clipCount = 0;

/** Longer strips label and rule only every few days. */
export const dayStep = (count) => Math.ceil(count / 8);

/** Distance from the chart's edges to its plot area. Day strips use it to line up with the plot. */
export const chartMargins = (wind) => ({ l: 44, r: wind ? 36 : 12 });

/** Keep the last result while its inputs are the same. Tracing thousands of readings is the slow part. */
function memo(state, name, inputs, compute) {
  const cache = (state.memo ??= new Map());
  const last = cache.get(name);
  if (last && last.inputs.length === inputs.length && last.inputs.every((v, i) => Object.is(v, inputs[i])))
    return last.value;
  const value = compute();
  cache.set(name, { inputs, value });
  return value;
}

function niceStep(span, count) {
  const raw = span / count;
  const unit = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map((k) => k * unit).find((step) => step >= raw * 0.999);
}

/** Split at null samples and long silences. Includes one sample either side of the range. */
export function segments(points, [start, end], maxGap) {
  const result = [];
  let run = [];
  const first = Math.max(0, indexAt(points, start));
  const last = Math.min(points.length - 1, indexAt(points, end) + 1);
  for (let i = first; i <= last; i++) {
    const point = points[i];
    if (point[1] === null || (run.length && point[0] - run.at(-1)[0] > maxGap)) {
      if (run.length) result.push(run);
      run = [];
    }
    if (point[1] !== null) run.push(point);
  }
  if (run.length) result.push(run);
  return result.filter((part) => part.at(-1)[0] >= start && part[0][0] <= end);
}

/** Keep the extremes of each pixel column, so dense history stays fast without losing peaks. */
function linePath(run, x, y) {
  const out = [];
  for (let first = 0; first < run.length; ) {
    const px = Math.round(x(run[first][0]));
    let low = first, high = first, last = first;
    while (last + 1 < run.length && Math.round(x(run[last + 1][0])) === px) {
      last++;
      if (run[last][1] < run[low][1]) low = last;
      if (run[last][1] > run[high][1]) high = last;
    }
    const earlier = Math.min(low, high);
    const later = Math.max(low, high);
    out.push(run[first]);
    if (earlier > first && earlier < last) out.push(run[earlier]);
    if (later > earlier && later < last) out.push(run[later]);
    if (last > first) out.push(run[last]);
    first = last + 1;
  }
  const path = out.map((p, i) => `${i ? "L" : "M"}${x(p[0]).toFixed(1)} ${y(p[1]).toFixed(1)}`).join("");
  return out.length === 1 ? `${path}h.01` : path; // A lone reading shows as a dot.
}

function timeTicks(fmt, [start, end], narrow) {
  const hours = (end - start) / HOUR;
  const ticks = [];
  if (hours <= 49) {
    const step = hours <= 6 ? 1 : (narrow ? 6 : 3) * (hours > 30 ? 2 : 1);
    const p = fmt.parts(start);
    for (let h = 0; ; h += step) {
      const t = fmt.epoch(p.year, p.month, p.day, h);
      if (t > end) return ticks;
      if (t >= start && t !== ticks.at(-1)?.[0])
        ticks.push([t, fmt.parts(t).hour ? fmt.time(t) : fmt.day(t)]);
    }
  }
  const step = Math.max(1, Math.ceil(hours / 24 / (narrow ? 5 : 11)));
  for (let i = 0; ; i += step) {
    const t = fmt.dayStart(start, i);
    if (t > end) return ticks;
    if (t >= start) ticks.push([t, fmt.day(t)]);
  }
}

/** The value a reader should see at t: nothing during an outage, otherwise the closest sample. */
function valueAt(points, t, maxGap) {
  const i = indexAt(points, t);
  const here = i >= 0 ? points[i] : null;
  if (here && here[1] === null) return null;
  const next = points[i + 1]?.[1] != null ? points[i + 1] : null;
  if (here && next && next[0] - here[0] > maxGap) return null;
  const nearest = !here || (next && next[0] - t < t - here[0]) ? next : here;
  return nearest && Math.abs(nearest[0] - t) <= maxGap ? nearest[1] : null;
}

/** Sample the analytic fit, so sparse sensors and fits without a returned curve get a smooth line. */
export function fitCurve(fit) {
  const start = fit.fitted_curve?.length ? fit.fitted_curve[0][0] : fit.start_ms;
  const end = fit.fitted_curve?.length ? fit.fitted_curve.at(-1)[0] : fit.end_ms;
  const amplitude = fit.fitted_start_ppm - fit.fitted_baseline_ppm;
  return Array.from({ length: 61 }, (_, i) => {
    const t = start + ((end - start) * i) / 60;
    return [t, fit.fitted_baseline_ppm + amplitude * Math.exp((-fit.ach * (t - start)) / HOUR)];
  });
}

/**
 * Time series chart.
 * width (content width, measured here when unknown), range, series [{id,name,color,points}], wind,
 * bands [{start,end,label,found}], skipped [{start,end,label}] for outlined falls, window [ms,ms],
 * curve [[ms,ppm]], focus (room id), gap (ms), daily, spark, until (ms, where readings end),
 * onSelect(window), onPick(skipped fall), days [ms] for midnight lines in place of the time axis,
 * which a day strip then provides.
 */
export function drawChart(host, options) {
  const state = (host.chartState ??= {});
  state.options = options;
  if (state.drag) return; // Redrawn when the drag ends.
  const { fmt, range, series, height, spark, bands = [], curve, focus, onSelect } = options;
  const gap = options.gap ?? CO2_GAP_MS;
  const width = Math.round(options.width ?? host.clientWidth);
  if (!width) return;
  const wind = options.wind?.length ? options.wind : null;
  const { days, skipped = [] } = options;
  const lane = wind ? 64 : 0;
  const margin = spark ? { l: 0, r: 0, t: 4, b: 4 } : { ...chartMargins(wind), t: 14, b: days ? 8 : 26 };
  const plotWidth = width - margin.l - margin.r;
  const bottom = height - margin.b;
  const laneTop = bottom - lane;
  const plotHeight = laneTop - margin.t - (lane ? 14 : 0);
  const x = (t) => margin.l + ((t - range[0]) / (range[1] - range[0])) * plotWidth;
  const time = (px) => range[0] + ((px - margin.l) / plotWidth) * (range[1] - range[0]);

  const extent = (runs) => {
    let low = Infinity;
    let high = -Infinity;
    for (const run of runs)
      for (const [t, v] of run)
        if (t >= range[0] && t <= range[1]) {
          low = Math.min(low, v);
          high = Math.max(high, v);
        }
    return [low, high];
  };
  const trace = (name, points, maxGap) =>
    memo(state, `runs ${name}`, [points, ...range, maxGap], () => {
      const runs = segments(points, range, maxGap);
      return { runs, extent: extent(runs) };
    });
  const lines = series.map((s) => ({ ...s, ...trace(s.id, s.points, gap) }));
  const extents = [...lines.map((line) => line.extent), extent(curve ? [curve] : [])];
  let low = Math.min(...extents.map((e) => e[0]));
  let high = Math.max(...extents.map((e) => e[1]));
  const empty = low === Infinity;
  if (empty) [low, high] = [400, 1200];
  if (high - low < 40) [low, high] = [low - 20, high + 20];
  const step = niceStep(high - low, options.ticks || 5);
  const pad = (high - low) * 0.08;
  const bounds = spark
    ? [low - pad, high + pad]
    : [Math.floor(low / step) * step, Math.ceil(high / step) * step];
  const y = (v) => margin.t + plotHeight * (1 - (v - bounds[0]) / (bounds[1] - bounds[0]));

  const clip = (state.clip ??= `co2-clip-${++clipCount}`);
  const right = width - margin.r;
  const out = [
    `<defs><clipPath id="${clip}"><rect x="${margin.l}" y="0" width="${plotWidth}" height="${height}"/></clipPath></defs>`,
  ];
  if (!spark) {
    for (let v = bounds[0]; v <= bounds[1] + step / 10; v += step)
      out.push(
        `<line class="grid" x1="${margin.l}" x2="${right}" y1="${y(v)}" y2="${y(v)}"/><text class="tick" x="${margin.l - 8}" y="${y(v) + 4}" text-anchor="end">${fmt.num(v)}</text>`
      );
    const narrow = width < 560;
    if (days)
      for (const [i, t] of days.entries()) {
        if (i % dayStep(days.length)) continue;
        const px = x(t);
        if (px > margin.l + 1 && px < right - 1)
          out.push(`<line class="grid" x1="${px.toFixed(1)}" x2="${px.toFixed(1)}" y1="${margin.t}" y2="${height}"/>`);
      }
    for (const [t, label] of days ? [] : memo(state, "ticks", [fmt.key, ...range, narrow], () => timeTicks(fmt, range, narrow))) {
      const px = x(t);
      if (px >= margin.l + 14 && px <= right - 12)
        out.push(`<text class="tick" x="${px.toFixed(1)}" y="${height - 7}" text-anchor="middle">${esc(label)}</text>`);
    }
  }
  for (const band of bands) {
    const left = Math.max(margin.l, x(band.start));
    const end = Math.min(right, x(band.end));
    if (end - left < 1) continue;
    out.push(`<rect class="band${band.found ? " found" : ""}" x="${left}" y="${margin.t}" width="${end - left}" height="${bottom - margin.t}"/>`);
    if (band.label)
      out.push(`<text class="band-label" x="${(left + end) / 2}" y="${margin.t + 14}" text-anchor="middle">${esc(band.label)}</text>`);
  }
  const labels = [];
  for (const fall of skipped) {
    const left = Math.max(margin.l + 1, x(fall.start));
    const end = Math.min(right - 1, x(fall.end));
    if (end - left < 2) continue;
    out.push(`<rect class="skipped" x="${left.toFixed(1)}" y="${margin.t}" width="${(end - left).toFixed(1)}" height="${bottom - margin.t}" rx="6"/>`);
    const text = end - left > 170 ? fall.label : end - left > 64 ? "Skipped" : "";
    const middle = (left + end) / 2;
    // Leave the first line to the axis unit when both would share the corner.
    const drop = middle - (text.length * 7) / 2 < margin.l + 74 ? 32 : 18;
    if (text) labels.push(`<text class="skipped-label" x="${middle.toFixed(1)}" y="${margin.t + drop}" text-anchor="middle">${esc(text)}</text>`);
  }
  if (options.window || onSelect) {
    const grip = `<rect class="win-grip" y="${margin.t + plotHeight / 2 - 14}" width="8" height="28" rx="4"/>`;
    const edge = `<line class="win-edge" y1="${margin.t}" y2="${bottom}"/>`;
    out.push(
      `<g class="selection" clip-path="url(#${clip})"><rect class="win" y="${margin.t}" height="${bottom - margin.t}"/>${spark ? "" : edge + edge}</g>${onSelect ? `<g class="grips">${grip}${grip}</g>` : ""}`
    );
  }
  if (wind) {
    const { runs, extent: windExtent } = trace("wind", wind, options.windGap ?? WIND_GAP_MS);
    const peak = Math.max(4, windExtent[1]);
    const top = Math.ceil(peak / 4) * 4;
    const yWind = (v) => bottom - (v / top) * lane;
    out.push(
      `<line class="grid" x1="${margin.l}" x2="${right}" y1="${laneTop}" y2="${laneTop}"/><line class="axis" x1="${margin.l}" x2="${right}" y1="${bottom}" y2="${bottom}"/>`,
      ...[0, top / 2, top].map((v) => `<text class="tick" x="${right + 8}" y="${yWind(v) + 4}">${v}</text>`),
      `<g clip-path="url(#${clip})">`
    );
    out.push(
      memo(state, "path wind", [runs, width, height, margin.b, top], () =>
        runs
          .map((run) => {
            const path = linePath(run, x, yWind);
            return `<path class="wind-area" d="${path}L${x(run.at(-1)[0]).toFixed(1)} ${bottom}L${x(run[0][0]).toFixed(1)} ${bottom}Z"/><path class="wind" d="${path}"/>`;
          })
          .join("")
      )
    );
    out.push(`</g><text class="unit" x="${margin.l + 6}" y="${laneTop + 13}">Wind speed, m/s</text>`);
  }
  out.push(`<g clip-path="url(#${clip})">`);
  for (const line of lines)
    out.push(
      `<path class="line" data-series="${esc(line.id)}" style="stroke:${line.color}${focus && focus !== line.id ? ";opacity:.55" : ""}" d="${memo(state, `path ${line.id}`, [line.runs, width, height, lane, margin.r, margin.b, ...bounds], () => line.runs.map((run) => linePath(run, x, y)).join(""))}"/>`
    );
  if (curve) out.push(`<path class="fit" d="${linePath(curve, x, y)}"/>`);
  out.push("</g>", ...labels);
  if (!spark && !bands.some((band) => band.label && x(band.start) < margin.l + 70))
    out.push(`<text class="unit" x="${margin.l + 6}" y="${margin.t + 12}">CO₂, ppm</text>`);
  if (empty)
    out.push(`<text class="empty" x="${margin.l + plotWidth / 2}" y="${margin.t + plotHeight / 2}" text-anchor="middle">${esc(options.emptyText || "No CO₂ readings in this period")}</text>`);
  if (!spark) out.push(`<line class="cross" y1="${margin.t}" y2="${bottom}" visibility="hidden"/>`);

  const markup = `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(options.label || "CO₂ chart")}">${out.join("")}</svg><div class="tip" hidden></div>`;
  const changed = state.markup !== markup;
  if (changed) {
    cancelAnimationFrame(state.frame);
    state.frame = null;
    host.innerHTML = markup;
    state.markup = markup;
  }
  const svg = host.firstElementChild;
  const placeWindow = (selected) => {
    const rect = svg.querySelector(".win");
    if (!rect) return;
    const set = (el, name, value) => {
      if (el.getAttribute(name) !== String(value)) el.setAttribute(name, value);
    };
    svg.querySelectorAll(".selection,.grips").forEach((g) => set(g, "visibility", selected ? "visible" : "hidden"));
    if (!selected) return;
    const px = selected.map(x);
    set(rect, "x", px[0]);
    set(rect, "width", Math.max(0, px[1] - px[0]));
    svg.querySelectorAll(".win-edge").forEach((el, i) => {
      set(el, "x1", px[i]);
      set(el, "x2", px[i]);
    });
    svg.querySelectorAll(".win-grip").forEach((el, i) => {
      set(el, "x", px[i] - 4);
      set(el, "visibility", px[i] < margin.l - 1 || px[i] > right + 1 ? "hidden" : "inherit");
    });
  };
  placeWindow(options.window);
  if (spark) return;

  const tip = host.lastElementChild;
  const cross = svg.querySelector(".cross");
  const showTip = (px) => {
    const t = time(px);
    const row = (mark, name, value) => `<span>${mark}${esc(name)}<em>${value}</em></span>`;
    const heading = options.daily ? fmt.day(t) : `${fmt.day(t)}, ${fmt.time(Math.round(t / MINUTE) * MINUTE)}`;
    const reading = (points, max, digits, unit) => {
      const value = valueAt(points, t, max);
      return value === null ? "No data" : `${fmt.num(value, digits)} ${unit}`;
    };
    tip.innerHTML =
      `<b>${esc(heading)}</b>` +
      lines.map((line) => row(`<i style="background:${line.color}"></i>`, line.name, reading(line.points, gap, 0, "ppm"))).join("") +
      (wind ? row('<i class="w"></i>', "Wind", reading(wind, options.windGap ?? WIND_GAP_MS, 1, "m/s")) : "");
    tip.hidden = false;
    const tipWidth = tip.offsetWidth;
    const left = px + tipWidth + 24 > width ? px - tipWidth - 12 : px + 12;
    tip.style.left = `${Math.max(0, left)}px`;
    tip.style.top = `${margin.t}px`;
    cross.setAttribute("x1", px);
    cross.setAttribute("x2", px);
    cross.setAttribute("visibility", "visible");
  };
  const last = Math.min(range[1], options.until ?? Infinity);
  // The SVG can stay identical while the underlying readings or selection change.
  state.move = (px) => {
    if (!state.drag) return showTip(px);
    const t = Math.round(time(px) / SNAP_MS) * SNAP_MS;
    const clamped = Math.max(range[0], Math.min(last, t));
    state.drag.window = [state.drag.anchor, clamped].sort((a, b) => a - b);
    placeWindow(state.drag.window);
  };
  state.start = (px, reach) => {
    const selected = state.options.window;
    const distances = selected ? selected.map((t) => Math.abs(x(t) - px)) : [];
    const edge = distances.indexOf(Math.min(...distances));
    const anchor =
      distances[edge] <= reach
        ? selected[1 - edge] // Hold the opposite edge while this handle moves.
        : Math.max(range[0], Math.min(last, Math.round(time(px) / SNAP_MS) * SNAP_MS));
    state.drag = { anchor, pressed: time(px) };
  };
  if (!changed) return;

  let rect;
  let latestX;
  const measure = () => (rect = svg.getBoundingClientRect());
  const pointer = (event) =>
    Math.max(margin.l, Math.min(right, event.clientX - (rect || measure()).left));
  const cancelMove = () => {
    cancelAnimationFrame(state.frame);
    state.frame = null;
  };
  const move = () => {
    state.frame = null;
    state.move(latestX);
  };
  const hideTip = () => {
    cancelMove();
    tip.hidden = true;
    cross.setAttribute("visibility", "hidden");
  };
  svg.onpointerenter = measure;
  svg.onpointermove = (event) => {
    latestX = pointer(event);
    state.frame ??= requestAnimationFrame(move);
  };
  svg.onpointerleave = () => {
    if (!state.drag) hideTip();
  };
  if (!onSelect) return;
  svg.style.cursor = "crosshair";
  svg.style.touchAction = "pan-y";
  svg.onpointerdown = (event) => {
    if (event.button) return;
    measure();
    state.start(pointer(event), event.pointerType === "touch" ? 22 : 10);
    hideTip();
    svg.setPointerCapture(event.pointerId);
  };
  const finish = (commit) => () => {
    const drag = state.drag;
    if (!drag) return;
    if (state.frame != null) {
      cancelMove();
      if (commit) move(); // A fast drag can end before the next frame.
    }
    state.drag = null;
    if (commit && drag.window && drag.window[1] - drag.window[0] >= MIN_WINDOW_MS)
      state.options.onSelect?.(drag.window);
    else if (commit && !drag.window) {
      const fall = state.options.skipped?.find((f) => drag.pressed >= f.start && drag.pressed <= f.end);
      if (fall) state.options.onPick?.(fall);
    }
    drawChart(host, state.options);
  };
  svg.onpointerup = finish(true);
  svg.onpointercancel = finish(false);
}

/** Daily air change rate against wind speed. points: [{wind, ach, marked, label}]. */
export function drawScatter(host, { fmt, points, width = Math.round(host.clientWidth) }) {
  if (!width) return;
  const key = JSON.stringify([width, fmt.key, points]);
  if (host.firstElementChild && host.scatterKey === key) return;
  host.scatterKey = key;
  const height = 180;
  const margin = { l: 32, r: 12, t: 30, b: 26 };
  const top = Math.max(0.5, Math.ceil(Math.max(...points.map((p) => p.ach)) / 0.5) * 0.5);
  const far = Math.max(4, Math.ceil(Math.max(...points.map((p) => p.wind)) / 4) * 4);
  const x = (v) => margin.l + (v / far) * (width - margin.l - margin.r);
  const y = (v) => height - margin.b - (v / top) * (height - margin.t - margin.b);
  const title = `Daily ACH against wind speed${width < 380 ? "" : ", compared days highlighted"}`;
  const out = [`<text class="unit" x="4" y="12">${title}</text>`];
  for (let i = 0; i <= 2; i++) {
    const v = (top * i) / 2;
    out.push(
      `<line class="grid" x1="${margin.l}" x2="${width - margin.r}" y1="${y(v)}" y2="${y(v)}"/><text class="tick" x="${margin.l - 6}" y="${y(v) + 4}" text-anchor="end">${fmt.num(v, 2).replace(/0$/, "")}</text>`
    );
  }
  for (let i = 0; i <= 4; i++) {
    const v = (far * i) / 4;
    out.push(
      `<text class="tick" x="${x(v)}" y="${height - 8}" text-anchor="${i === 4 ? "end" : "middle"}">${v}${i === 4 ? " m/s" : ""}</text>`
    );
  }
  for (const p of [...points].sort((a, b) => a.marked - b.marked))
    out.push(
      `<g><circle class="hit" cx="${x(p.wind)}" cy="${y(p.ach)}" r="12"/><circle class="dot ${p.marked ? "on" : ""}" cx="${x(p.wind)}" cy="${y(p.ach)}" r="4.5"/><title>${esc(`${p.label}: ${fmt.num(p.wind, 1)} m/s, ${fmt.num(p.ach, 2)} ACH`)}</title></g>`
    );
  host.innerHTML = `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Daily air change rate against wind speed, ${points.length} days">${out.join("")}</svg>`;
}

/** CO₂ production through the day, from calculate_schedule intervals. */
export function drawProfile(host, { fmt, intervals, width = Math.round(host.clientWidth - 32) }) {
  if (width <= 0) return;
  const key = JSON.stringify([width, fmt.key, intervals]);
  if (host.firstElementChild && host.profileKey === key) return;
  host.profileKey = key;
  const height = 116;
  const margin = { l: 28, r: 4, t: 30, b: 22 };
  const hour = (text) => Number(text.slice(0, 2)) + Number(text.slice(3)) / 60;
  const top = Math.max(20, Math.ceil(Math.max(0, ...intervals.map((i) => i.liters_per_hour)) / 40) * 40);
  const x = (h) => margin.l + (h / 24) * (width - margin.l - margin.r);
  const y = (v) => height - margin.b - (v / top) * (height - margin.t - margin.b);
  const out = ['<text class="unit" x="0" y="10">CO₂ production, L/h</text>'];
  for (const v of [0, top / 2, top])
    out.push(
      `<line class="grid" x1="${margin.l}" x2="${width - margin.r}" y1="${y(v)}" y2="${y(v)}"/><text class="tick" x="${margin.l - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`
    );
  for (const row of intervals) {
    if (!row.liters_per_hour) continue;
    const left = x(hour(row.start));
    out.push(
      `<rect class="bar" x="${left + 1}" y="${y(row.liters_per_hour)}" width="${Math.max(1, x(hour(row.end)) - left - 2)}" height="${y(0) - y(row.liters_per_hour)}" rx="2"><title>${esc(`${row.start}–${row.end}: ${fmt.num(row.liters_per_hour, 1)} L/h`)}</title></rect>`
    );
  }
  for (let h = 0; h <= 24; h += width < 560 ? 6 : 3)
    out.push(
      `<text class="tick" x="${x(h)}" y="${height - 5}" text-anchor="${h === 24 ? "end" : h ? "middle" : "start"}">${String(h).padStart(2, "0")}:00</text>`
    );
  host.innerHTML = `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="CO₂ production over the day">${out.join("")}</svg>`;
}
