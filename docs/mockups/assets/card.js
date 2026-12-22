/* Mock of <co2-ach-card> inside a sections dashboard. */
(function () {
  const { ic } = UI, C = CO2, app = document.getElementById('app'), w = C.windows[0], n = C.night(w), f2 = x => x.toFixed(2), H = C.H, st = { mode: 'decay' };
  const fits = C.rooms.map(r => ({ r, f: C.fit(n.co2[r.id].filter(p => p[0] >= w.t0 && p[0] <= w.t1)) })), ok = fits.filter(x => x.f.ok), m = k => C.median(ok.map(x => x.f[k])), a = m('ach'), q = C.heat(a);
  const head = (sub, badge) => `<div class="lc-h"><span class="round">${ic('molecule-co2')}</span><div><b>CO2 ACH Monitor</b><span class="sec">${sub}</span></div>${badge}</div>`;
  const r2 = `<span class="badge">${ic('check-circle')}R² ${m('r2').toFixed(3)}</span>`, foot = `<div class="lc-f"><a class="btn text" href="${UI.link('panel.html')}" style="text-decoration:none">Open full analysis</a></div>`;
  const m3 = () => `<div class="m3"><div><span class="sec">Decay</span><b>${f2(a)}</b><small>ACH</small></div><div><span class="sec">Average</span><b>0.58</b><small>ACH</small></div><div><span class="sec">Heat loss</span><b>${q.toFixed(1)}</b><small>W/K</small><span class="sec">${(q * 23).toFixed(0)} W at 23 K</span></div></div>`;
  const tile = (i, t, s) => `<div class="card tile"><span class="round">${ic(i)}</span><div><b>${t}</b><span class="sec">${s}</span></div></div>`;
  function render() {
    UI.mob(); const mob = UI.isMobile(), dec = st.mode === 'decay';
    const compact = `<div class="dash-col"><h2>Ventilation</h2><section class="card">${head('Fitted baseline ' + m('base').toFixed(0) + ' ppm', r2)}${m3()}<div class="chart" id="spark" style="margin:4px 0 0"></div><div class="cap sec"><span>Living Room, 23:00</span><span>07:00</span></div>${foot}</section></div>`;
    const exp = `<div class="dash-col"><h2>Air change rate</h2><section class="card">${head(dec ? 'Overnight, 13–14 Jan' : 'January 2024, daily mean', dec ? r2 : '<span class="badge" style="padding-left:10px">0.40 – 0.75 ACH</span>')}<div style="padding:4px 12px 10px"><div class="seg">${[['decay', 'Decay'], ['average', 'Average']].map(([k, t]) => `<button style="flex:1" data-m="${k}" aria-pressed="${st.mode === k}">${t}</button>`).join('')}</div></div>${m3()}<div class="legend" style="gap:0 14px">${(dec ? ok.map(x => x.r) : C.rooms).map(r => `<span class="lg"><i style="background:${r.color}"></i>${r.name}</span>`).join('')}</div><div class="chart" id="mini" style="margin:0 4px 0 0"></div>${foot}</section></div>`;
    const ctx = mob ? '' : `<div class="dash-col"><h2>Living Room</h2>${tile('home-thermometer', 'Temperature', '20.5 °C')}${tile('molecule-co2', 'CO₂', '742 ppm')}${tile('weather-windy', 'Wind speed', '2.0 m/s')}${tile('radiator', 'Heating', 'Idle')}</div>`;
    app.innerHTML = `${UI.side('home')}<div class="main"><header class="top">${mob ? `<button class="ib" aria-label="Menu">${ic('menu')}</button>` : ''}<h1>Overview</h1><button class="ib" aria-label="Edit dashboard">${ic('pencil')}</button></header><div class="dash-grid">${ctx}${compact}${exp}</div></div>`;
    const lr = C.rooms[0], win = n.co2.living.filter(p => p[0] >= w.t0 && p[0] <= w.t1);
    drawChart(app.querySelector('#spark'), { spark: true, height: 72, x: [w.t0, w.t1], window: [w.t0, w.t1], fit: fits[0].f, series: [{ ...lr, pts: win }], label: 'Living Room decay' });
    drawChart(app.querySelector('#mini'), { height: 200, ticks: 4, x: dec ? [n.t0, n.t1] : [C.month.t0, C.month.t1], series: (dec ? ok.map(x => x.r) : C.rooms).map(r => ({ ...r, pts: dec ? n.co2[r.id] : C.daily(C.month.co2[r.id]) })), window: dec ? [w.t0, w.t1] : null, fit: dec ? fits[0].f : null, bands: [] });
  }
  app.addEventListener('click', e => { const b = e.target.closest('[data-m]'); if (b) { st.mode = b.dataset.m; render(); } });
  let ww = innerWidth; addEventListener('resize', () => { if (innerWidth !== ww) { ww = innerWidth; render(); } }); render();
})();
