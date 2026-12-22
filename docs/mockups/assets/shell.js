/* Shared helpers: theme and width from the URL, icons, fake HA shell. */
(function () {
  const q = new URLSearchParams(location.search), root = document.documentElement;
  const theme = q.get('theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  root.dataset.theme = theme;
  const mob = () => root.classList.toggle('mobile', innerWidth < 720); mob();
  window.UI = {
    q, mob, isMobile: () => root.classList.contains('mobile'),
    link: (page, extra = {}) => page + '?' + new URLSearchParams({ ...(q.get('theme') ? { theme } : {}), ...extra }),
    ic: (n, c = '') => `<svg class="ic ${c}" viewBox="0 0 24 24" aria-hidden="true"><path d="${MDI[n]}"/></svg>`,
    side(on) {
      const it = (id, i, t, href) => `<a class="nav ${on === id ? 'on' : ''}" ${href ? `href="${href}"` : ''}>${UI.ic(i)}${t}</a>`;
      return `<nav class="side" aria-label="Home Assistant"><div class="side-head">${UI.ic('menu')}Home Assistant</div>
        ${it('home', 'view-dashboard', 'Overview', UI.link('card.html'))}${it('energy', 'lightning-bolt', 'Energy')}${it('map', 'map', 'Map')}${it('act', 'format-list-bulleted-type', 'Activity')}${it('hist', 'chart-box', 'History')}${it('co2', 'molecule-co2', 'CO2 ACH Monitor', UI.link('panel.html'))}
        <div class="gap"></div>${it('set', 'cog', 'Settings')}${it('bell', 'bell', 'Notifications')}${it('user', 'account', 'User')}</nav>`;
    },
  };
})();
