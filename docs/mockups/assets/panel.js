(function () {
  const { ic, isMobile } = UI, C = CO2, H = C.H, app = document.getElementById('app'), f2 = n => n.toFixed(2), $ = s => app.querySelector(s);
  const A = 'Away', S = 'Sleeping', T = 'Standing tasks', P = 'Play', I = 'Sitting', K = 'Cooking', L = 'Light activity';
  const base = [['00:00', S, S, S, S], ['07:30', T, T, P, P], ['08:30', A, A, A, A], ['12:00', K, I, I, P], ['13:00', L, I, P, P], ['17:00', I, K, I, I], ['18:00', I, I, P, P], ['22:00', S, S, S, S]];
  const presets = {
    low: { name: 'Low', sub: 'Everyone out all day', rows: base.filter(r => r[0] !== '12:00' && r[0] !== '13:00') },
    central: { name: 'Central', sub: 'Out for the morning', rows: base },
    high: { name: 'High', sub: 'Everyone home all day', rows: base.map(r => r[0] === '08:30' ? ['08:30', 'Office tasks', 'Cleaning', P, P] : r) },
  };
  const st = {
    mode: UI.q.get('mode') || 'decay', range: UI.q.get('range'), win: C.windows[0], sel: null, hidden: new Set(), focus: 'living', fits: {}, wind: true, lday: 1000, applied: 1000,
    people: [['male', 38], ['female', 38], ['female', 4], ['male', 0]].map(([sex, age]) => ({ sex, age })), scn: 'central', rows: base.map(r => [...r]), custom: [1, 31],
    heat: { v: C.V, tin: 20.5, tout: 6.5, design: 23, storm: 1.24 },
  };
  st.range ||= st.mode === 'average' ? '30d' : '24h'; st.sel = [st.win.t0, st.win.t1];
  const ds = () => st.range === '24h' ? C.night(st.win) : st.range === '7d' ? C.slice(...(st.week || [14, 20])) : st.range === '30d' ? C.month : C.slice(...st.custom);
  const refit = fine => C.rooms.forEach(r => st.fits[r.id] = { ...C.fit(C.night(st.win).co2[r.id].filter(p => p[0] >= st.sel[0] && p[0] <= st.sel[1]), fine), fine }); refit(true);
  const shown = () => C.rooms.filter(r => !st.hidden.has(r.id)), good = () => shown().map(r => st.fits[r.id]).filter(f => f.ok);
  const med = k => good().length ? C.median(good().map(f => f[k])) : null;
  const wAvg = () => { const w = C.night(st.win).co2.wind.filter(p => p[0] >= st.sel[0] && p[0] <= st.sel[1]); return C.mean(w); };
  const qual = r => r >= .98 ? ['good', 'check-circle', 'Good fit'] : r >= .9 ? ['fair', 'alert-circle-outline', 'Fair fit'] : ['poor', 'alert-circle-outline', 'Poor fit'];
  const kpi = (t, i, v, s, c = '') => `<div class="card kpi ${c}"><div class="kpi-h">${t}${ic(i)}</div><div class="v">${v}</div><div class="kpi-s">${s}</div></div>`;
  const hours = r => { const h = s => +s.slice(0, 2) + s.slice(3) / 60; return r.map((x, i) => [h(x[0]), i + 1 < r.length ? h(r[i + 1][0]) : 24]); };
  const rate = r => st.people.reduce((s, p, k) => s + PERSILY.rate(p.age, p.sex, r[k + 1] || S), 0);
  const total = rows => hours(rows).reduce((s, [a, b], i) => s + rate(rows[i]) * Math.max(0, b - a), 0);
  const sw = r => `<button class="swatch" data-tog="${r.id}" aria-pressed="${!st.hidden.has(r.id)}" aria-label="Show ${r.name} on chart"><i style="border-color:${r.color};background:${st.hidden.has(r.id) ? 'transparent' : r.color}"></i></button>`;

  const header = () => `<header class="top">${isMobile() ? `<button class="ib" aria-label="Menu">${ic('menu')}</button>` : ''}<h1>CO2 ACH Monitor</h1><button class="ib" data-act="refresh" aria-label="Refresh" title="Refresh">${ic('refresh')}</button><button class="ib" aria-label="Settings" title="Settings">${ic('cog')}</button></header>`;
  const modes = () => `<div class="seg" role="group" aria-label="Mode">${[['decay', 'Decay'], ['average', 'Average'], ['occupants', isMobile() ? 'Occupants' : 'Occupants & Heat Loss']].map(([k, t]) => `<button data-mode="${k}" aria-pressed="${st.mode === k}">${t}</button>`).join('')}</div>`;
  function toolbar() {
    if (st.mode === 'occupants') return `<div class="bar">${modes()}</div>`;
    const d = ds(), lab = `${fmtT.day(d.t0)} – ${fmtT.day(d.t1 - 1)} 2024`;
    const nav = st.range === 'custom' ? `<div class="datenav" style="gap:8px"><label class="field" style="width:104px"><input data-cus="0" type="number" min="1" max="31" value="${st.custom[0]}" aria-label="From day"><span>Jan</span></label>–<label class="field" style="width:104px"><input data-cus="1" type="number" min="1" max="31" value="${st.custom[1]}" aria-label="To day"><span>Jan</span></label></div>`
      : `<div class="datenav"><button class="ib" data-act="prev" aria-label="Earlier">${ic('chevron-left')}</button>${lab}<button class="ib" data-act="next" aria-label="Later">${ic('chevron-right')}</button></div>`;
    return `<div class="bar">${modes()}<div class="push">${nav}</div><div class="pills" role="group" aria-label="Range">${[['24h', '24h'], ['7d', '7d'], ['30d', '30d'], ['custom', 'Custom']].map(([k, t]) => `<button class="chip" data-range="${k}" aria-pressed="${st.range === k}">${t}</button>`).join('')}</div></div>`;
  }
  const coarse = () => { const d = ds(); return st.mode === 'average' && d.t1 - d.t0 >= 14 * 24 * H; };
  const chartCard = foot => `<section class="card"><div class="card-h"><h2>CO₂ concentration${coarse() ? '<span class="src">Daily mean</span>' : ''}</h2><button class="sw" role="switch" aria-checked="${st.wind}" data-act="wind"><i><b></b></i>Wind speed</button></div>
    <div class="legend">${C.rooms.map(r => `<button class="lg" data-tog="${r.id}" aria-pressed="${!st.hidden.has(r.id)}"><i style="background:${r.color}"></i>${r.name}</button>`).join('')}</div><div class="chart" id="chart"></div>${foot}</section>`;

  function decay() {
    const a = med('ach'), b = med('base'), r = med('r2'), n = good().length, w = wAvg(), hl = a && C.heat(a), Q = r && qual(r), F = st.fits[st.focus], fr = C.rooms.find(x => x.id === st.focus);
    const sub = `Median of ${n} room${n === 1 ? '' : 's'}, ${st.win.label}`, none = '–';
    const rows = C.rooms.map(x => { const f = st.fits[x.id], off = st.hidden.has(x.id), on = x.id === st.focus && f.ok && !off;
      if (isMobile()) return `<div class="li ${on ? 'on' : ''}" data-focus="${x.id}">${sw(x)}<div><b>${x.name}</b><span class="sec">${f.ok ? `${f.base.toFixed(0)} ppm · R² ${f.r2.toFixed(3)} · ${w.toFixed(1)} m/s` : f.why}</span></div><div class="val">${f.ok ? `${f2(f.ach)} <small>ACH</small>` : none}</div>${f.ok ? `<button class="ib" data-refine="${x.id}" aria-label="Refine ${x.name}">${ic('sync')}</button>` : '<span></span>'}</div>`;
      return `<tr class="pickable ${on ? 'on' : ''} ${off ? 'off' : ''}" data-focus="${x.id}"><td style="width:48px">${sw(x)}</td><td><b>${x.name}</b></td>${f.ok ? `<td class="r">${f.base.toFixed(0)} ppm</td><td class="r"><b>${f2(f.ach)} ACH</b></td><td class="r"><span class="q ${qual(f.r2)[0]}">${ic(qual(f.r2)[1])}${f.r2.toFixed(3)}</span></td>` : `<td colspan="3" class="r sec">${f.why}</td>`}<td class="r">${w.toFixed(1)} m/s</td><td class="r" style="width:120px"><button class="btn line sm" data-refine="${x.id}" ${f.ok ? '' : 'disabled'}>Refine</button></td></tr>`; }).join('');
    const foot = `<div class="foot chips-x"><span class="sec" style="white-space:nowrap">Detected decay windows</span>${C.windows.map((x, i) => `<button class="chip" data-win="${i}" aria-pressed="${st.win === x}">${x.label} · ${f2(x.ach)} ACH · ${x.wind} m/s</button>`).join('')}</div>`;
    const seld = st.range === '24h' ? `<div class="foot"><span class="sec">Window</span><label class="field"><input type="time" data-sel="0" value="${fmtT.hm(st.sel[0])}" aria-label="Window start"></label>–<label class="field"><input type="time" data-sel="1" value="${fmtT.hm(st.sel[1])}" aria-label="Window end"></label><span class="sec">${((st.sel[1] - st.sel[0]) / H).toFixed(1)} h</span>${F.ok && !st.hidden.has(st.focus) ? `<span class="formula"><i class="dash"></i>${fr.name} fit: ${F.base.toFixed(0)} + ${F.A.toFixed(0)} · exp(−${f2(F.ach)} t)</span>` : ''}</div>` : `<div class="foot"><span class="sec">Pick a detected window to open that night and fit it.</span></div>`;
    return `<div class="kpis">${kpi(isMobile() ? 'Air change rate' : 'Decay air change rate', 'air-filter', a ? `${f2(a)}<small>ACH</small>` : none, a ? sub : 'No decay in this window')}${kpi('Fitted baseline', 'format-vertical-align-bottom', b ? `${b.toFixed(0)}<small>ppm</small>` : none, isMobile() ? 'Outdoors: 420 ppm' : 'Outdoor level is about 420 ppm')}${kpi('Fit quality', 'chart-bell-curve', r ? `<small style="margin:0 6px 0 0">R²</small>${r.toFixed(3)}` : none, Q ? `<span class="q ${Q[0]}">${ic(Q[1])}${Q[2]}</span>` : '')}${kpi(isMobile() ? 'Heat loss' : 'Ventilation heat loss', 'radiator', a ? `${hl.toFixed(1)}<small>W/K</small>` : none, a ? `${(hl * st.heat.design).toFixed(0)} W at ${st.heat.design} K design ΔT` : '')}</div>
      ${chartCard(seld + foot)}
      <section class="card"><div class="card-h"><h2>Decay by room</h2></div>${isMobile() ? rows : `<table><thead><tr><th></th><th>Room</th><th class="r">Fitted baseline</th><th class="r">Air change rate</th><th class="r">R²</th><th class="r">Wind speed</th><th></th></tr></thead><tbody>${rows}</tbody></table>`}</section>`;
  }

  function average() {
    const d = ds(), m = C.buildingMean(d), ach = C.achAvg(st.lday, m), k = st.lday / 1000, lo = C.achAvg(st.lday * .7, m), hi = C.achAvg(st.lday * 1.3, m), clo = C.achAvg(st.lday, m + 100), chi = C.achAvg(st.lday, m - 100), MX = Math.max(1.2, hi * 1.15, chi * 1.1);
    const pct = x => Math.max(0, Math.min(100, x / MX * 100)).toFixed(1) + '%', rg = (l, a, b, c) => `<span>${l}</span><div class="t ${c}"><i style="left:${pct(a)};width:calc(${pct(b)} - ${pct(a)})"></i><b style="left:${pct(ach)}"></b></div><strong>${f2(a)} – ${f2(b)}</strong>`;
    const rows = C.rooms.map(r => { const mm = C.mean(d.co2[r.id]).toFixed(0), p = (r.vol / C.V * 100).toFixed(1), off = st.hidden.has(r.id);
      return isMobile() ? `<div class="li" style="grid-template-columns:40px 1fr auto;padding-right:16px">${sw(r)}<div><b>${r.name}</b><span class="sec">${r.vol} m³ · ${p}% weight</span></div><div class="val">${mm} <small>ppm</small></div></div>` : `<tr class="${off ? 'off' : ''}"><td style="width:48px">${sw(r)}</td><td><b>${r.name}</b></td><td class="r">${r.vol} m³</td><td class="r">${p}%</td><td class="r"><b>${mm} ppm</b></td></tr>`; }).join('');
    const per = (a, b) => { const s = C.slice(a, b), mm = C.buildingMean(s), x = +f2(C.achAvg(st.lday, mm)); return { w: C.mean(s.co2.wind), m: mm, x, q: C.heat(x, st.heat.design) }; }, ca = per(4, 7), sto = per(20, 23);
    const col = (t, i, p) => `<div><h3>${ic(i)}${t}</h3><dl><dt>Wind speed</dt><dd>${p.w.toFixed(1)} m/s</dd><dt>Mean CO₂</dt><dd>${p.m.toFixed(0)} ppm</dd><dt>Air change rate</dt><dd>${f2(p.x)} ACH</dd><dt>Heat loss at ${st.heat.design} K</dt><dd>${p.q.toFixed(0)} W</dd></dl></div>`;
    return `<div class="kpis avg">${kpi('Total volume', 'cube-outline', `${C.V}<small>m³</small>`, '6 rooms measured')}${kpi('Mean CO₂', 'molecule-co2', `${m.toFixed(0)}<small>ppm</small>`, 'Weighted by room volume')}
      <div class="card kpi wide"><div class="kpi-h">Average air change rate${ic('air-filter')}</div><div class="v">${f2(ach)}<small>ACH</small></div><div class="rng">${rg(`${(700 * k).toFixed(0)}–${(1300 * k).toFixed(0)} L/day`, lo, hi, 'a')}${rg('CO₂ ±100 ppm', clo, chi, '')}</div></div>
      <div class="card kpi wide"><div class="kpi-h">Daily CO₂ production${ic('account-group')}</div><label class="field" style="margin-top:8px"><input data-lday type="number" step="10" min="50" value="${st.lday}" aria-label="Daily CO₂ production"><span>L/day</span></label><button class="btn text sm" data-mode="occupants" style="align-self:flex-start;margin:6px 0 -6px -12px">Work it out from occupants</button></div></div>
      ${chartCard('')}
      <div class="two"><section class="card"><div class="card-h"><h2>Average by room</h2></div>${isMobile() ? rows : `<table><thead><tr><th></th><th>Room</th><th class="r">Volume</th><th class="r">Weight</th><th class="r">Mean CO₂</th></tr></thead><tbody>${rows}</tbody></table>`}</section>
      <section class="card" style="display:flex;flex-direction:column"><div class="card-h"><h2>Effect of wind</h2></div><div class="cmp">${col('Calm, 4–7 Jan', 'weather-windy', ca)}${col('Storm, 20–23 Jan', 'weather-hurricane', sto)}</div><div class="scatter" id="scatter" style="padding:0 8px;flex:1"></div>
      <div class="note">${ic('information-outline')}<p>Air changes roughly tripled in the storm. But 21 January was mild (ΔT 11 K), so the actual loss was ${C.heat(sto.x, 11).toFixed(0)} W. The same wind at ${st.heat.design} K would cost ${sto.q.toFixed(0)} W.</p></div></section></div>`;
  }
  function scatter() {
    const el = $('#scatter'); if (!el) return; const W = el.clientWidth - 16, h = 180, m = { l: 32, r: 12, t: 30, b: 26 };
    const pts = Array.from({ length: 31 }, (_, i) => { const s = C.slice(i + 1, i + 1); return { d: i + 1, w: C.mean(s.co2.wind), a: C.achAvg(st.lday, C.buildingMean(s)) }; }), my = Math.ceil(Math.max(...pts.map(p => p.a)) / .5) * .5;
    const X = v => m.l + v / 16 * (W - m.l - m.r), Y = v => h - m.b - v / my * (h - m.t - m.b); let s = '';
    for (let v = 0; v <= my + .01; v += my / 3) s += `<line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${Y(v)}" y2="${Y(v)}"/><text class="tick" x="${m.l - 8}" y="${Y(v) + 4}" text-anchor="end">${v.toFixed(1)}</text>`;
    [0, 4, 8, 12, 16].forEach(v => s += `<text class="tick" x="${X(v)}" y="${h - 8}" text-anchor="${v === 16 ? 'end' : 'middle'}">${v}${v === 16 ? ' m/s' : ''}</text>`);
    pts.forEach(p => { const k = p.d >= 20 && p.d <= 23 || p.d >= 4 && p.d <= 7; s += `<circle cx="${X(p.w)}" cy="${Y(p.a)}" r="4.5" style="fill:${k ? 'var(--primary-color)' : 'var(--disabled-text-color)'};stroke:var(--ha-card-background);stroke-width:2"><title>${p.d} Jan: ${p.w.toFixed(1)} m/s, ${f2(p.a)} ACH</title></circle>`; });
    el.innerHTML = `<svg width="${W}" height="${h}" viewBox="0 0 ${W} ${h}" role="img" aria-label="Daily air change rate against wind speed"><text class="unit" x="${m.l - 28}" y="12">Daily ACH against wind speed, calm and storm days in blue</text>${s}</svg>`;
  }

  const acts = Object.keys(PERSILY.activity_met);
  const pick = (v, opts, attr, lab) => `<span class="pick ${v === A ? 'off' : ''}"><select ${attr} aria-label="${lab}">${opts.map(o => `<option ${o === v ? 'selected' : ''}>${o}</option>`).join('')}</select>${ic('chevron-down', 's')}</span>`;
  const cap = s => s[0].toUpperCase() + s.slice(1);
  function occupants() {
    const t = total(st.rows), m = 810, x = C.achAvg(t, m), hs = hours(st.rows), dirty = Math.round(t) !== st.applied, h = st.heat, dT = h.tin - h.tout;
    const tiles = Object.entries(presets).map(([k, p]) => { const q = st.scn === k ? t : total(p.rows); return `<button class="card kpi scn" data-scn="${k}" aria-pressed="${st.scn === k}"><div class="kpi-h">${p.name}</div><div class="v">${q.toFixed(0)}<small>L/day</small></div><div class="kpi-s">${p.sub} · ${f2(C.achAvg(q, m))} ACH</div></button>`; }).join('');
    const timeF = (r, i) => `<label class="field time"><input type="time" value="${r[0]}" data-time="${i}" ${i ? '' : 'readonly'} aria-label="Start time"></label>`, del = i => i ? `<button class="mini" data-delrow="${i}" aria-label="Remove ${st.rows[i][0]}">${ic('delete', 's')}</button>` : '<span class="mini"></span>';
    const age = (p, k) => `<label class="field"><input type="number" min="0" max="110" value="${p.age}" data-age="${k}" aria-label="Age"><span>yr</span></label>`, sex = (p, k) => pick(cap(p.sex), ['Male', 'Female'], `data-sex="${k}"`, 'Sex');
    const grid = isMobile() ? `<div class="ppl">${st.people.map((p, k) => `<div><span>Person ${k + 1}</span>${sex(p, k)}${age(p, k)}<button class="mini" data-delp="${k}" aria-label="Remove person ${k + 1}">${ic('close', 's')}</button></div>`).join('')}</div>` + st.rows.map((r, i) => `<div class="slot"><div class="slot-h">${timeF(r, i)}<b class="num">${rate(r).toFixed(1)} L/h</b>${del(i)}</div><div class="slot-g">${st.people.map((p, k) => `<div><span class="src">Person ${k + 1}</span>${pick(r[k + 1], acts, `data-cell="${i},${k}"`, 'Activity')}</div>`).join('')}</div></div>`).join('')
      : `<div class="hscroll"><table class="sched"><thead><tr><th style="width:120px">From</th>${st.people.map((p, k) => `<th style="min-width:180px"><div class="who"><span>Person ${k + 1}</span><button class="mini" data-delp="${k}" aria-label="Remove person ${k + 1}">${ic('close', 's')}</button><div class="two2">${sex(p, k)}${age(p, k)}</div></div></th>`).join('')}<th class="r" style="width:92px">CO₂</th><th style="width:52px"></th></tr></thead><tbody>${st.rows.map((r, i) => `<tr><td>${timeF(r, i)}</td>${st.people.map((p, k) => `<td>${pick(r[k + 1], acts, `data-cell="${i},${k}"`, 'Activity')}</td>`).join('')}<td class="r"><b>${rate(r).toFixed(1)} L/h</b></td><td>${del(i)}</td></tr>`).join('')}</tbody></table></div>`;
    const S3 = [['Decay', 'Median, 14 Jan', .35], ['Average', 'January mean', .58], ['Windy storm', '20–23 Jan', h.storm]], mxq = C.heat(Math.max(...S3.map(q => q[2])), h.design, h.v), W = n => n.toFixed(0) + ' W';
    const nf = (k, l, sub, u) => `<label><span>${l}<span class="src">${sub}</span></span><span class="field"><input type="number" step="0.5" value="${h[k]}" data-heat="${k}"><span>${u}</span></span></label>`;
    return `<div class="kpis">${tiles}${kpi('Used by the integration', 'home-thermometer', `${st.applied}<small>L/day</small>`, dirty ? 'Schedule below is not applied yet' : 'Matches the schedule below')}</div>
      <section class="card"><div class="card-h"><h2>Occupant schedule</h2></div><div class="prof" id="prof"></div>${grid}
        <div class="adds"><button class="btn text" data-act="addrow">${ic('plus', 's')}Add time</button><button class="btn text" data-act="addp" ${st.people.length > 5 ? 'disabled' : ''}>${ic('account-plus', 's')}Add person</button></div>
        <div class="total"><div><b>${t.toFixed(0)} L/day</b>Total production</div><div><b>${(t / 24).toFixed(1)} L/h</b>Daily average</div><div><b>${f2(x)} ACH</b>At ${m} ppm mean CO₂</div><button class="btn solid" data-act="apply" ${dirty ? '' : 'disabled'}>${dirty ? 'Apply to integration' : 'Applied'}</button></div></section>
      <section class="card"><div class="card-h"><h2>Ventilation heat loss</h2>${isMobile() ? '' : '<span class="sec">0.336 × ACH × V × ΔT</span>'}</div><div class="calc"><div class="in">${nf('v', 'Volume', 'Sum of rooms', 'm³')}${nf('tin', 'Indoor', 'Mean of rooms', '°C')}${nf('tout', 'Outdoor', 'Weather sensor', '°C')}<div class="out"><span>ΔT now</span><span class="num">${dT.toFixed(0)} K</span></div>${nf('design', 'Design ΔT', 'Coldest day', 'K')}${nf('storm', 'Storm rate', 'Editable scenario', 'ACH')}</div>
        ${isMobile() ? `<div>${S3.map(q => `<div class="li" style="grid-template-columns:1fr auto auto;gap:0 20px;padding:8px 16px"><div><b>${q[0]}</b><span class="sec">${f2(q[2])} ACH · ${C.heat(q[2], 1, h.v).toFixed(1)} W/K</span></div><div class="val">${W(C.heat(q[2], dT, h.v))}<span class="sec">now</span></div><div class="val">${W(C.heat(q[2], h.design, h.v))}<span class="sec">at ${h.design} K</span></div></div>`).join('')}</div>`
        : `<table><thead><tr><th>Scenario</th><th class="r">Air change rate</th><th class="r">Per degree</th><th class="r">Now, ${dT.toFixed(0)} K</th><th class="r">Design, ${h.design} K</th><th style="width:26%"></th></tr></thead><tbody>${S3.map(q => `<tr style="height:72px"><td><b>${q[0]}</b><span class="src">${q[1]}</span></td><td class="r">${f2(q[2])} ACH</td><td class="r">${C.heat(q[2], 1, h.v).toFixed(1)} W/K</td><td class="r">${W(C.heat(q[2], dT, h.v))}</td><td class="r"><b>${W(C.heat(q[2], h.design, h.v))}</b></td><td><span class="bar-t"><i style="width:${(C.heat(q[2], h.design, h.v) / mxq * 100).toFixed(1)}%"></i></span></td></tr>`).join('')}</tbody></table>`}</div>
        <div class="note">${ic('information-outline')}<p>At design temperature, a windy spell needs ${W(C.heat(h.storm - .58, h.design, h.v))} more heat than the average rate suggests.</p></div></section>`;
  }
  function profile() {
    const el = $('#prof'); if (!el) return; const W = el.clientWidth - 32, h = 116, m = { l: 28, r: 4, t: 30, b: 22 }, hs = hours(st.rows), rs = st.rows.map(rate), mx = Math.max(20, Math.ceil(Math.max(...rs) / 40) * 40), X = v => m.l + v / 24 * (W - m.l - m.r), Y = v => h - m.b - v / mx * (h - m.t - m.b); let s = '';
    [0, mx / 2, mx].forEach(v => s += `<line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${Y(v)}" y2="${Y(v)}"/><text class="tick" x="${m.l - 6}" y="${Y(v) + 4}" text-anchor="end">${v}</text>`);
    hs.forEach(([a, b], i) => { if (b > a && rs[i]) s += `<rect class="b" x="${X(a) + 1}" y="${Y(rs[i])}" width="${Math.max(1, X(b) - X(a) - 2)}" height="${Y(0) - Y(rs[i])}" rx="2"><title>${st.rows[i][0]}: ${rs[i].toFixed(1)} L/h</title></rect>`; });
    (isMobile() ? [0, 6, 12, 18, 24] : [0, 3, 6, 9, 12, 15, 18, 21, 24]).forEach(v => s += `<text class="tick" x="${X(v)}" y="${h - 5}" text-anchor="${v === 24 ? 'end' : v ? 'middle' : 'start'}">${String(v).padStart(2, '0')}:00</text>`);
    el.innerHTML = `<svg width="${W}" height="${h}" viewBox="0 0 ${W} ${h}" role="img" aria-label="CO₂ production over the day"><text class="unit" x="0" y="10">CO₂ production, L/h</text>${s}</svg>`;
  }

  function paint() {
    const el = $('#chart'); if (!el) return; const d = ds(), dec = st.mode === 'decay', nt = st.range === '24h';
    drawChart(el, { x: [d.t0, d.t1], height: isMobile() ? 300 : 380, series: C.rooms.map(r => ({ ...r, pts: coarse() ? C.daily(d.co2[r.id]) : d.co2[r.id], visible: !st.hidden.has(r.id) })), wind: d.co2.wind, showWind: st.wind,
      window: dec && nt ? st.sel : null, fit: dec && nt && st.fits[st.focus].ok && !st.hidden.has(st.focus) ? st.fits[st.focus] : null, focus: dec && nt ? st.focus : null,
      bands: dec ? (nt ? [] : C.windows) .map(w => ({ t0: w.t0, t1: w.t1, label: '' })) : nt ? [] : [{ t0: C.JAN(4), t1: C.JAN(8), label: 'Calm' }, { t0: C.JAN(20), t1: C.JAN(24), label: 'Storm' }],
      onBrush: dec && nt ? s => { st.sel = s; refit(false); render(); } : null });
  }
  function render() { UI.mob(); app.innerHTML = `${UI.side('co2')}<div class="main">${header()}<main class="page">${toolbar()}${({ decay, average, occupants })[st.mode]()}</main></div>`; paint(); scatter(); profile(); }

  app.addEventListener('click', e => {
    const b = e.target.closest('[data-tog],[data-mode],[data-range],[data-win],[data-act],[data-refine],[data-scn],[data-delrow],[data-delp],[data-focus]'); if (!b || b.disabled) return; const d = b.dataset;
    if (d.tog) st.hidden.has(d.tog) ? st.hidden.delete(d.tog) : st.hidden.add(d.tog);
    else if (d.mode) { st.mode = d.mode; if (d.mode === 'average' && st.range === '24h') st.range = '30d'; if (d.mode === 'decay') st.range = '24h'; }
    else if (d.range) st.range = d.range;
    else if (d.win) { st.win = C.windows[d.win]; st.sel = [st.win.t0, st.win.t1]; st.range = '24h'; refit(true); }
    else if (d.refine) { const n = C.night(st.win); st.fits[d.refine] = { ...C.fit(n.co2[d.refine].filter(p => p[0] >= st.sel[0] && p[0] <= st.sel[1]), true), fine: true }; st.focus = d.refine; }
    else if (d.scn) { st.scn = d.scn; st.people = st.people.slice(0, 4); st.rows = presets[d.scn].rows.map(r => [...r]); }
    else if (d.delrow) st.rows.splice(+d.delrow, 1);
    else if (d.delp) { if (st.people.length > 1) { st.people.splice(+d.delp, 1); st.rows.forEach(r => r.splice(+d.delp + 1, 1)); } }
    else if (d.act === 'wind') st.wind = !st.wind;
    else if (d.act === 'refresh') { b.classList.add('spin'); setTimeout(render, 800); return; }
    else if (d.act === 'prev' || d.act === 'next') { const s = d.act === 'next' ? 1 : -1; if (st.range === '24h') { const i = C.windows.indexOf(st.win) + s; if (C.windows[i]) { st.win = C.windows[i]; st.sel = [st.win.t0, st.win.t1]; refit(true); } } else if (st.range === '7d') { const a = Math.max(1, Math.min(25, (st.week || [14])[0] + 7 * s)); st.week = [a, a + 6]; } }
    else if (d.act === 'addrow') { const l = [...st.rows.at(-1)]; l[0] = String(Math.min(23, +l[0].slice(0, 2) + 1)).padStart(2, '0') + ':00'; st.rows.push(l); }
    else if (d.act === 'addp') { st.people.push({ sex: 'female', age: 30 }); st.rows.forEach(r => r.push(r[1])); }
    else if (d.act === 'apply') { st.applied = Math.round(total(st.rows)); st.lday = st.applied; }
    else if (d.focus) { if (!st.fits[d.focus].ok) return; st.focus = d.focus; }
    render();
  });
  app.addEventListener('change', e => {
    const t = e.target, d = t.dataset;
    if ('lday' in d) { const v = Math.round(+t.value); if (v > 0) st.lday = st.applied = v; }
    else if (d.cell) { const [i, k] = d.cell.split(',').map(Number); st.rows[i][k + 1] = t.value; }
    else if (d.age) st.people[d.age].age = Math.max(0, +t.value || 0); else if (d.sex) st.people[d.sex].sex = t.value.toLowerCase();
    else if (d.time) { st.rows[d.time][0] = t.value || '00:00'; st.rows.sort((a, b) => a[0] < b[0] ? -1 : 1); }
    else if (d.heat) { const v = parseFloat(t.value); if (!isNaN(v)) st.heat[d.heat] = v; }
    else if (d.cus) { st.custom[d.cus] = Math.max(1, Math.min(31, +t.value || 1)); st.custom.sort((a, b) => a - b); }
    else if (d.sel) { const [h, m] = t.value.split(':').map(Number), n = C.night(st.win); let x = Math.floor(n.t0 / (24 * H)) * 24 * H + h * H + m * 60e3; if (x < n.t0) x += 24 * H; const s = [...st.sel]; s[d.sel] = x; if (s[1] - s[0] > .4 * H) { st.sel = s; refit(true); } }
    render();
  });
  let w = innerWidth; addEventListener('resize', () => { if (innerWidth !== w) { w = innerWidth; render(); } }); render();
})();
