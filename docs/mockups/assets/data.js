/* Sample data for the mockups. SIMULATED: shaped to reproduce the public worked
   examples on docs.openenergymonitor.org (185 m³, 810 ppm, 1000 L/day, January 2024). */
(function () {
  const V = 185, OUT = 420, H = 3600e3, JAN = (d, h = 0) => Date.UTC(2024, 0, d) + h * H;
  const rooms = [
    { id: 'living',  name: 'Living Room',  vol: 45, mean: 742, color: 'var(--co2-series-1)' },
    { id: 'kitchen', name: 'Kitchen',      vol: 32, mean: 768, color: 'var(--co2-series-2)' },
    { id: 'dining',  name: 'Dining Room',  vol: 28, mean: 735, color: 'var(--co2-series-3)' },
    { id: 'bed1',    name: 'Main Bedroom', vol: 34, mean: 968, color: 'var(--co2-series-4)' },
    { id: 'bed2',    name: 'Bedroom 2',    vol: 26, mean: 912, color: 'var(--co2-series-5)' },
    { id: 'office',  name: 'Home Office',  vol: 20, mean: 733, color: 'var(--co2-series-6)' },
  ];
  const rng = s => () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const noise = (n, seed, rho = .8) => { const r = rng(seed), o = []; let x = 0; for (let i = 0; i < n; i++) { x = rho * x + (r() + r() + r() - 1.5) * 1.15 * Math.sqrt(1 - rho * rho) * 1.7; o.push(x); } return o; };

  /* C(t) = base + A·e^(−ACH·t). For a fixed ACH, base and A are linear, so only ACH is searched. */
  function linFit(pts, ach) {
    const t0 = pts[0][0], n = pts.length; let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (const [t, c] of pts) { const x = Math.exp(-ach * (t - t0) / H); sx += x; sy += c; sxx += x * x; sxy += x * c; }
    const A = (n * sxy - sx * sy) / (n * sxx - sx * sx), base = (sy - A * sx) / n; let sse = 0, sst = 0;
    for (const [t, c] of pts) { sse += (c - base - A * Math.exp(-ach * (t - t0) / H)) ** 2; sst += (c - sy / n) ** 2; }
    return { ach, base, A, sse, r2: 1 - sse / sst, t0 };
  }
  function fit(pts, fine = true) {
    if (pts.length < 8) return { ok: false, why: 'Window too short' };
    const head = pts.slice(0, 4).reduce((s, p) => s + p[1], 0) / 4, tail = pts.slice(-4).reduce((s, p) => s + p[1], 0) / 4;
    if (tail - head > 60) return { ok: false, why: 'Rising, room occupied' };
    if (head - tail < 120) return { ok: false, why: 'Drop under 120 ppm' };
    let best = null;
    for (let a = .05; a <= 4; a += fine ? .02 : .1) { const f = linFit(pts, a); if (!best || f.sse < best.sse) best = f; }
    if (fine) { let lo = best.ach - .02, hi = best.ach + .02; for (let i = 0; i < 40; i++) { const a = lo + (hi - lo) / 3, b = hi - (hi - lo) / 3; if (linFit(pts, a).sse < linFit(pts, b).sse) hi = b; else lo = a; } best = linFit(pts, (lo + hi) / 2); }
    if (best.r2 < .8 || best.base < 300) return { ok: false, why: 'No clean decay' };
    return { ok: true, ...best };
  }

  /* Overnight windows; ACH and wind from the published January 2024 table */
  const windows = [
    { d: 14, ach: .35, wind: 2 }, { d: 17, ach: .35, wind: 2 }, { d: 18, ach: .55, wind: 1 }, { d: 19, ach: .54, wind: 6 },
    { d: 20, ach: .53, wind: 11 }, { d: 23, ach: .75, wind: 6 }, { d: 25, ach: .42, wind: 7 },
  ].map(w => ({ ...w, t0: JAN(w.d, -1), t1: JAN(w.d, 7), label: 'Jan ' + w.d }));

  const bump = (h, a, b, e = .6) => 1 / (1 + Math.exp(-(h - a) / e * 4)) * (1 - 1 / (1 + Math.exp(-(h - b) / e * 4)));
  const src = { // ppm/h added by occupants, h = hours since noon
    living: h => 330 * bump(h, 5, 10.9) + 120 * bump(h, .2, 2) + 170 * bump(h, 19.3, 22.5),
    kitchen: h => 560 * bump(h, 4.8, 7) + 230 * bump(h, 7, 10.8) + 330 * bump(h, 19.2, 20.8),
    dining: h => 420 * bump(h, 6.3, 8) + 190 * bump(h, 8, 10.8) + 230 * bump(h, 19.4, 20.9),
    bed1: h => 470 * bump(h, 10.6, 19.2), bed2: h => 400 * bump(h, 8.6, 19.4), office: h => 55 * bump(h, 2, 6),
  };
  const spread = { living: [1, 428, .994], kitchen: [1.06, 424, .996], dining: [.943, 431, .991] };
  const nights = {};
  function night(w) {
    if (nights[w.d]) return nights[w.d];
    const t0 = JAN(w.d, -12), dt = 5, n = 24 * 60 / dt + 1, i0 = 11 * 12, i1 = 19 * 12, out = {};
    rooms.forEach((r, k) => {
      const nz = noise(n, w.d * 100 + k), tgt = spread[r.id], ach = tgt ? Math.round(w.ach * tgt[0] * 100) / 100 : w.ach * .95 + .1;
      const base = tgt ? tgt[1] : 432; let c = base + (r.id === 'office' ? 75 : r.id.startsWith('bed') ? 160 : 130); const pts = [];
      for (let i = 0; i < n; i++) {
        c += (src[r.id](i * dt / 60) - ach * (c - base)) * dt / 60;
        pts.push([t0 + i * dt * 60e3, c + nz[i] * 9]);
        if (i === i0 && tgt) { // exact exponential + noise shaped to the published fit quality
          const C0 = c - base; let win = [], sc = 12;
          for (let j = i0; j <= i1; j++) win.push([t0 + j * dt * 60e3, base + C0 * Math.exp(-ach * (j - i0) * dt / 60) + nz[j] * sc]);
          for (let it = 0; it < 14; it++) {
            const f = fit(win); if (!f.ok) break;
            const m = win.map(p => p[1] - f.base - f.A * Math.exp(-f.ach * (p[0] - win[0][0]) / H)), q = Math.sqrt((1 - tgt[2]) / (1 - f.r2));
            win = win.map((p, j) => [p[0], base + C0 * Math.exp(-ach * j * dt / 60) + m[j] * q]);
          }
          win.forEach((p, j) => pts[i0 + j] = p); c = base + C0 * Math.exp(-ach * (i1 - i0) * dt / 60); i = i1;
        }
      }
      out[r.id] = pts;
    });
    const raw = noise(97, w.d + 7, .9), mid = raw.slice(44, 77).reduce((a, b) => a + b, 0) / 33, wn = raw.map(x => x - mid);
    out.wind = wn.map((x, i) => [t0 + i * 15 * 60e3, Math.max(.2, w.wind + x * Math.min(1.1, .25 + w.wind * .12))]);
    return nights[w.d] = { co2: out, t0, t1: t0 + 24 * H, step: dt };
  }

  /* Month, hourly. Calibrated so period and room means equal the published values. */
  const wd = [5, 7, 5, 2.2, 2, 1.8, 2.4, 4, 5, 3, 2.5, 3, 2.5, 2, 3, 3, 2, 1.2, 6, 11, 14.2, 10, 7, 8, 7, 5, 4, 6, 5, 4, 6];
  const month = (function () {
    const N = 31 * 24, lerp = (a, x) => { const i = Math.max(0, Math.min(a.length - 1.0001, x)), f = Math.floor(i); return a[f] + (a[Math.min(a.length - 1, f + 1)] - a[f]) * (i - f); };
    const wn = noise(N, 5, .85), wind = []; for (let i = 0; i < N; i++) wind.push([JAN(1, i), Math.max(.2, lerp(wd, i / 24 - .5) + wn[i] * .7)]);
    const pk = Math.max(...wind.map(p => p[1])); wind.forEach(p => { if (p[1] > 12) p[1] = 12 + (p[1] - 12) * 3.4 / (pk - 12); });
    const shp = {
      living: h => .35 + 1.6 * bump(h, 17.5, 23.2, 2) + .5 * bump(h, 7, 9, 1), kitchen: h => .4 + 1.9 * bump(h, 17, 20.5, 1.5) + .9 * bump(h, 6.8, 9, 1) + .5 * bump(h, 12, 13.5, 1),
      dining: h => .45 + 1.7 * bump(h, 18, 21, 1.5) + .6 * bump(h, 7, 9, 1), bed1: h => .3 + 1.7 * (bump(h, -3, 7.2, 2.5) + bump(h, 22, 31, 2)), bed2: h => .35 + 1.6 * (bump(h, -4, 7.4, 2.5) + bump(h, 20.6, 31, 2)),
      office: h => .5 + 1.4 * bump(h, 9.5, 16.5, 2),
    };
    const kind = d => d >= 4 && d <= 7 ? 'calm' : d >= 20 && d <= 23 ? 'storm' : 'rest', E = wd.map((w, i) => (kind(i + 1) === 'rest' ? 520 / (1 + .09 * w) : kind(i + 1) === 'calm' ? 568 : 182));
    const f = Object.fromEntries(rooms.map(r => [r.id, 1])), nz = Object.fromEntries(rooms.map((r, k) => [r.id, noise(N, 40 + k, .6)])); let s;
    const build = () => { s = {}; rooms.forEach(r => s[r.id] = Array.from({ length: N }, (_, i) => [JAN(1, i), OUT + f[r.id] * lerp(E, i / 24 - .5) * shp[r.id](i % 24) * (1 + .07 * nz[r.id][i])])); };
    const avg = (k) => { let a = 0, n = 0; for (let i = 0; i < N; i++) if (!k || kind(Math.floor(i / 24) + 1) === k) { rooms.forEach(r => a += r.vol * (s[r.id][i][1] - OUT)); n++; } return a / n / V; };
    for (let it = 0; it < 60; it++) { build();
      const a = { calm: 568 / avg('calm'), storm: 182 / avg('storm') }; E.forEach((e, i) => { const k = kind(i + 1); if (a[k]) E[i] = e * a[k]; });
      build(); const t = (31 * 390 - 4 * 568 - 4 * 182) / 23 / avg('rest'); E.forEach((e, i) => { if (kind(i + 1) === 'rest') E[i] = e * t; });
      if (it < 50) { build(); rooms.forEach(r => { const m = s[r.id].reduce((q, p) => q + p[1] - OUT, 0) / N; f[r.id] *= (r.mean - OUT) / m; }); }
    }
    build(); return { co2: { ...s, wind }, t0: JAN(1), t1: JAN(32), step: 60 };
  })();
  function slice(d0, d1) { const t0 = JAN(d0), t1 = JAN(d1 + 1), co2 = {}; for (const k in month.co2) co2[k] = month.co2[k].filter(p => p[0] >= t0 && p[0] < t1); return { co2, t0, t1, step: 60 }; }

  const mean = pts => pts.reduce((s, p) => s + p[1], 0) / pts.length;
  const buildingMean = ds => rooms.reduce((s, r) => s + r.vol / V * mean(ds.co2[r.id]), 0);
  const achAvg = (lday, ppm) => lday / 24 / (V * 1000 * 1e-6 * (ppm - OUT));
  const heat = (ach, dt = 1, v = V) => .336 * ach * v * dt;
  const median = a => { a = [...a].sort((x, y) => x - y); const m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
  /* Daily means, matching what recorder statistics return with period "day" */
  const daily = pts => { const o = []; for (let i = 0; i + 24 <= pts.length; i += 24) o.push([pts[i][0] + 12 * H, mean(pts.slice(i, i + 24))]); return o; };
  window.CO2 = { daily, V, OUT, H, JAN, rooms, windows, night, month, slice, fit, mean, buildingMean, achAvg, heat, median };
})();
