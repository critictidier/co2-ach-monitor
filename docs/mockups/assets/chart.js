/* SVG line chart used by the panel and the card. All paint comes from CSS custom properties. */
(function () {
  const H = 3600e3, DAY = 24 * H, W3 = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const p2 = n => String(n).padStart(2, '0');
  const hm = t => { const d = new Date(t); return p2(d.getUTCHours()) + ':' + p2(d.getUTCMinutes()); };
  const day = t => new Date(t).getUTCDate() + ' Jan';
  const nice = (lo, hi, n) => { const r = (hi - lo) / n, m = 10 ** Math.floor(Math.log10(r)), s = [1, 2, 2.5, 5, 10].map(k => k * m).find(k => k >= r); return s; };
  window.fmtT = { hm, day, W3 };

  window.drawChart = function (el, o) {
    const W = Math.max(240, Math.round(el.clientWidth)), wind = o.showWind && o.wind, lane = wind ? (o.compact ? 0 : 64) : 0;
    const h = o.height, m = o.spark ? { l: 0, r: 0, t: 4, b: 4 } : { l: 44, r: wind ? 36 : 12, t: 14, b: 26 };
    const pw = W - m.l - m.r, bot = h - m.b, laneTop = bot - lane, ph = laneTop - m.t - (lane ? 14 : 0), [x0, x1] = o.x;
    const vis = o.series.filter(s => s.visible !== false && s.pts.length);
    let lo = Infinity, hi = -Infinity; vis.forEach(s => s.pts.forEach(p => { lo = Math.min(lo, p[1]); hi = Math.max(hi, p[1]); }));
    if (!vis.length) { lo = 400; hi = 1200; }
    if (o.spark) { const pad = (hi - lo) * .08; lo -= pad; hi += pad; }
    const step = nice(lo, hi, o.ticks || 5); const y0 = o.spark ? lo : Math.floor(lo / step) * step, y1 = o.spark ? hi : Math.ceil(hi / step) * step;
    const X = t => m.l + (t - x0) / (x1 - x0) * pw, Y = v => m.t + ph - (v - y0) / (y1 - y0) * ph, T = x => x0 + (x - m.l) / pw * (x1 - x0);
    const path = (pts, yf) => { const k = Math.max(1, Math.floor(pts.length / pw * 1.6)); let d = ''; for (let i = 0; i < pts.length; i += k) d += (i ? 'L' : 'M') + X(pts[i][0]).toFixed(1) + ' ' + yf(pts[i][1]).toFixed(1); return d; };
    let s = '';
    if (!o.spark) for (let v = y0; v <= y1 + .1; v += step) s += `<line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${Y(v)}" y2="${Y(v)}"/><text class="tick" x="${m.l - 8}" y="${Y(v) + 4}" text-anchor="end">${v}</text>`;
    if (!o.spark) {
      const span = (x1 - x0) / H, st = span <= 30 ? (W < 560 ? 6 : 3) : span <= 24 * 8 ? 24 : 24 * (W < 560 ? 7 : 3);
      for (let t = Math.ceil(x0 / (st * H)) * st * H; t <= x1; t += st * H) { const x = X(t); if (x < m.l + 14 || x > W - m.r - 12) continue; s += `<text class="tick" x="${x}" y="${h - 7}" text-anchor="middle">${span <= 30 && new Date(t).getUTCHours() ? hm(t) : day(t)}</text>`; }
    }
    (o.bands || []).forEach(b => { const a = X(Math.max(b.t0, x0)), z = X(Math.min(b.t1, x1)); if (z - a < 1) return; s += `<rect class="band ${b.kind || ''}" x="${a}" y="${m.t}" width="${z - a}" height="${bot - m.t}"/>`; if (b.label) s += `<text class="band-label" x="${(a + z) / 2}" y="${m.t + 14}" text-anchor="middle">${b.label}</text>`; });
    if (o.window) { const a = X(o.window[0]), z = X(o.window[1]); s += `<rect class="win" x="${a}" y="${m.t}" width="${Math.max(0, z - a)}" height="${bot - m.t}"/>`; if (!o.spark) s += [a, z].map(x => `<line class="win-edge" x1="${x}" x2="${x}" y1="${m.t}" y2="${bot}"/>${o.onBrush ? `<rect class="win-grip" x="${x - 4}" y="${m.t + ph / 2 - 14}" width="8" height="28" rx="4"/>` : ''}`).join(''); }
    if (lane) {
      const mx = Math.max(4, Math.ceil(Math.max(...o.wind.map(p => p[1])) / 4) * 4), YW = v => bot - v / mx * lane;
      s += `<line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${laneTop}" y2="${laneTop}"/><line class="axis" x1="${m.l}" x2="${W - m.r}" y1="${bot}" y2="${bot}"/>` + [0, mx / 2, mx].map(v => `<text class="tick" x="${W - m.r + 8}" y="${YW(v) + 4}">${v}</text>`).join('');
      s += `<path class="wind-area" d="${path(o.wind, YW)}L${X(o.wind.at(-1)[0]).toFixed(1)} ${bot}L${X(o.wind[0][0]).toFixed(1)} ${bot}Z"/><path class="wind" d="${path(o.wind, YW)}"/><text class="unit" x="${m.l + 6}" y="${laneTop + 13}">Wind speed, m/s</text>`;
    }
    vis.forEach(q => { s += `<path class="line" style="stroke:${q.color};${o.focus && o.focus !== q.id ? 'opacity:.55' : ''}" d="${path(q.pts, Y)}"/>`; });
    if (o.fit) { const f = o.fit, a = []; for (let i = 0; i <= 60; i++) { const t = o.window[0] + (o.window[1] - o.window[0]) * i / 60; a.push([t, f.base + f.A * Math.exp(-f.ach * (t - f.t0) / H)]); } const d = path(a, Y); s += `<path class="fit" d="${d}"/>`; }
    if (!o.spark) s += `<text class="unit" x="${m.l + 6}" y="${m.t + 12}">${o.bands && o.bands.length ? '' : 'CO₂, ppm'}</text>`;
    el.innerHTML = `<svg width="${W}" height="${h}" viewBox="0 0 ${W} ${h}" role="img" aria-label="${o.label || 'CO₂ chart'}">${s}</svg>`;
    if (o.spark) return;

    const svg = el.firstChild, tip = document.createElement('div'), cross = document.createElementNS(svg.namespaceURI, 'line');
    tip.className = 'tip'; tip.hidden = true; el.append(tip); cross.setAttribute('class', 'cross'); cross.setAttribute('y1', m.t); cross.setAttribute('y2', bot); cross.style.display = 'none'; svg.append(cross);
    const near = (pts, t) => pts[Math.max(0, Math.min(pts.length - 1, Math.round((t - pts[0][0]) / (pts[1][0] - pts[0][0]))))];
    const rel = e => { const r = svg.getBoundingClientRect(); return Math.max(m.l, Math.min(W - m.r, e.clientX - r.left)); };
    let drag = null;
    const hide = () => { tip.hidden = true; cross.style.display = 'none'; };
    svg.onpointermove = e => {
      const x = rel(e), t = T(x);
      if (drag) { const a = Math.min(drag.from, t), z = Math.max(drag.from, t), R = svg.querySelector('.win'), E = svg.querySelectorAll('.win-edge'), G = svg.querySelectorAll('.win-grip'); drag.now = [a, z]; if (R) { R.setAttribute('x', X(a)); R.setAttribute('width', X(z) - X(a)); [a, z].forEach((v, i) => { E[i].setAttribute('x1', X(v)); E[i].setAttribute('x2', X(v)); G[i].setAttribute('x', X(v) - 4); }); } hide(); return; }
      cross.style.display = ''; cross.setAttribute('x1', x); cross.setAttribute('x2', x);
      tip.innerHTML = `<b>${day(t)}, ${hm(Math.round(t / 300e3) * 300e3)}</b>` + vis.map(q => `<span><i style="background:${q.color}"></i>${q.name}<em>${Math.round(near(q.pts, t)[1])} ppm</em></span>`).join('') + (wind ? `<span><i class="w"></i>Wind<em>${near(o.wind, t)[1].toFixed(1)} m/s</em></span>` : '');
      tip.hidden = false; const tw = tip.offsetWidth; tip.style.left = (x + tw + 24 > W ? x - tw - 12 : x + 12) + 'px'; tip.style.top = m.t + 'px';
    };
    svg.onpointerleave = hide;
    if (o.onBrush) {
      svg.style.cursor = 'crosshair'; svg.style.touchAction = 'pan-y';
      svg.onpointerdown = e => { const x = rel(e); let from = T(x); if (o.window) { if (Math.abs(x - X(o.window[0])) < 12) from = o.window[1]; else if (Math.abs(x - X(o.window[1])) < 12) from = o.window[0]; } drag = { from }; svg.setPointerCapture(e.pointerId); };
      svg.onpointerup = () => { const d = drag; drag = null; if (d && d.now && d.now[1] - d.now[0] > .4 * H) o.onBrush(d.now.map(t => Math.round(t / 300e3) * 300e3)); };
    }
  };
})();
