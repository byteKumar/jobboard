// FreshRoles front end: loads data/jobs.json once, filters in the browser, keeps filters in the URL.
(() => {
  const $ = (s) => document.querySelector(s);
  const PAGE = 60;
  const FIELD = { swe: 'Software', data: 'Data', ai: 'AI / ML', infra: 'DevOps & Infra' };
  const LEVEL = { intern: 'Internship', entry: 'New grad / Entry', mid: 'Mid', senior: 'Senior' };
  const WORK = { remote: 'Remote', hybrid: 'Hybrid' };

  let data = { jobs: [], companies: {} };
  let shown = PAGE;
  let filtered = [];

  /* ---------- state <-> URL ---------- */
  const state = {
    q: '', loc: '', fl: [], lv: [], w: [], co: [], age: '', yrs: '', pay: '', payListed: false,
    noRefusal: false, h1b: false, noClear: false, noAcct: false, ex: '', sort: 'new',
  };
  const LISTS = ['fl', 'lv', 'w', 'co'];
  const BOOLS = ['payListed', 'noRefusal', 'h1b', 'noClear', 'noAcct'];
  // Greenhouse, Ashby and Lever application forms open without making an account.
  const NO_ACCOUNT = /(^|\.)greenhouse\.io\/|[?&]gh_jid=|jobs\.ashbyhq\.com\/|jobs\.lever\.co\//i;
  const noAccount = (j) => j._na ?? (j._na = ['greenhouse', 'ashby', 'lever'].includes(j.src) || NO_ACCOUNT.test(j.u));
  function readURL() {
    const u = new URLSearchParams(location.search);
    for (const k of Object.keys(state)) {
      if (!u.has(k)) continue;
      const v = u.get(k);
      state[k] = LISTS.includes(k) ? v.split(',').filter(Boolean) : BOOLS.includes(k) ? v === '1' : v;
    }
  }
  function writeURL() {
    const u = new URLSearchParams();
    for (const [k, v] of Object.entries(state)) {
      if (LISTS.includes(k) ? v.length : BOOLS.includes(k) ? v : v && !(k === 'sort' && v === 'new')) u.set(k, LISTS.includes(k) ? v.join(',') : BOOLS.includes(k) ? '1' : v);
    }
    const s = u.toString();
    history.replaceState(null, '', s ? `?${s}` : location.pathname);
  }

  /* ---------- controls ---------- */
  function syncControls() {
    $('#q').value = state.q;
    $('#loc').value = state.loc;
    $('#ex').value = state.ex;
    $('#yrs').value = state.yrs;
    $('#pay').value = state.pay;
    $('#sort').value = state.sort;
    for (const k of BOOLS) $(`#${k}`).checked = state[k];
    document.querySelectorAll('.chips').forEach((g) => {
      const key = g.dataset.key;
      g.querySelectorAll('button').forEach((b) => {
        const on = key === 'age' ? state.age === b.dataset.v : state[key].includes(b.dataset.v);
        b.setAttribute('aria-pressed', on);
      });
    });
    const active = ['loc', 'yrs', 'pay', 'age', 'ex'].filter((k) => state[k]).length + LISTS.reduce((n, k) => n + state[k].length, 0) + BOOLS.filter((k) => state[k]).length;
    $('#activeCount').hidden = !active;
    $('#activeCount').textContent = active;
  }

  function bind() {
    document.querySelectorAll('.chips').forEach((g) =>
      g.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        const key = g.dataset.key;
        if (key === 'age') state.age = b.dataset.v;
        else state[key] = state[key].includes(b.dataset.v) ? state[key].filter((x) => x !== b.dataset.v) : [...state[key], b.dataset.v];
        update();
      })
    );
    let t;
    const debounced = (fn) => () => (clearTimeout(t), (t = setTimeout(fn, 120)));
    $('#q').addEventListener('input', debounced(() => ((state.q = $('#q').value), update())));
    $('#loc').addEventListener('input', debounced(() => ((state.loc = $('#loc').value), update())));
    $('#ex').addEventListener('input', debounced(() => ((state.ex = $('#ex').value), update())));
    for (const id of ['yrs', 'pay', 'sort']) $(`#${id}`).addEventListener('change', (e) => ((state[id] = e.target.value), update()));
    for (const id of BOOLS) $(`#${id}`).addEventListener('change', (e) => ((state[id] = e.target.checked), update()));
    $('#reset').addEventListener('click', () => {
      Object.assign(state, { q: '', loc: '', fl: [], lv: [], w: [], co: [], age: '', yrs: '', pay: '', payListed: false, noRefusal: false, h1b: false, noClear: false, noAcct: false, ex: '', sort: 'new' });
      update();
    });
    $('#more').addEventListener('click', () => ((shown += PAGE), render()));
    $('#filtersToggle').addEventListener('click', () => {
      const open = $('#filters').classList.toggle('open');
      $('#filtersToggle').setAttribute('aria-expanded', open);
    });
  }

  /* ---------- filtering ---------- */
  const STATES = { alabama: 'al', alaska: 'ak', arizona: 'az', arkansas: 'ar', california: 'ca', colorado: 'co', connecticut: 'ct', delaware: 'de', florida: 'fl', georgia: 'ga', hawaii: 'hi', idaho: 'id', illinois: 'il', indiana: 'in', iowa: 'ia', kansas: 'ks', kentucky: 'ky', louisiana: 'la', maine: 'me', maryland: 'md', massachusetts: 'ma', michigan: 'mi', minnesota: 'mn', mississippi: 'ms', missouri: 'mo', montana: 'mt', nebraska: 'ne', nevada: 'nv', 'new hampshire': 'nh', 'new jersey': 'nj', 'new mexico': 'nm', 'new york': 'ny', 'north carolina': 'nc', 'north dakota': 'nd', ohio: 'oh', oklahoma: 'ok', oregon: 'or', pennsylvania: 'pa', 'rhode island': 'ri', 'south carolina': 'sc', 'south dakota': 'sd', tennessee: 'tn', texas: 'tx', utah: 'ut', vermont: 'vt', virginia: 'va', washington: 'wa', 'west virginia': 'wv', wisconsin: 'wi', wyoming: 'wy' };
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  function locMatcher(text) {
    const parts = text.toLowerCase().split(/[,/]| or /).map((s) => s.trim()).filter(Boolean);
    if (!parts.length) return null;
    const res = parts.map((p) => {
      const code = p.length === 2 ? p : STATES[p];
      const name = Object.keys(STATES).find((n) => STATES[n] === code);
      const alts = [esc(p)];
      if (code) alts.push(`,\\s*${code}\\b`, `\\b${code}-`);
      if (name && name !== p) alts.push(esc(name));
      if (p === 'nyc' || p === 'new york city') alts.push('new york');
      if (p === 'sf' || p === 'bay area') alts.push('san francisco', 'bay area', 'palo alto', 'mountain view', 'san jose', 'sunnyvale', 'menlo park', 'oakland');
      return new RegExp(alts.join('|'), 'i');
    });
    return (l) => res.some((r) => r.test(l));
  }

  function apply() {
    const now = Date.now() / 1000;
    const words = state.q.toLowerCase().split(/\s+/).filter(Boolean);
    const locOk = locMatcher(state.loc);
    const maxAge = state.age ? +state.age * 86400 : Infinity;
    const yrs = state.yrs === '' ? null : +state.yrs;
    const pay = state.pay ? +state.pay : 0;
    const set = (a) => (a.length ? new Set(a) : null);
    const fl = set(state.fl), lv = set(state.lv), w = set(state.w), co = set(state.co);
    const hide = state.ex.toLowerCase().split(',').map((x) => x.trim()).filter(Boolean);

    filtered = data.jobs.filter((j) => {
      if (fl && !j.fl.some((x) => fl.has(x))) return false;
      if (lv && !lv.has(j.lv)) return false;
      if (w && !w.has(j.w)) return false;
      if (co && !co.has(j.co) && j.co != null) return false;
      if (now - (j.p || j.f) > maxAge) return false;
      if (yrs != null && j.y != null && j.y > yrs) return false;
      if ((pay || state.payListed) && !j.s) return false;
      if (pay && j.s[1] < pay) return false;
      if (state.noRefusal && j.sp === 'n') return false;
      if (state.h1b && !data.companies[j.c]) return false;
      if (state.noClear && j.cl) return false;
      if (state.noAcct && !noAccount(j)) return false;
      if (hide.length) {
        const c = j.c.toLowerCase();
        if (hide.some((x) => c.includes(x))) return false;
      }
      if (locOk && !locOk(j.l) && !(j.w === 'remote' && /remote/i.test(state.loc))) return false;
      if (words.length) {
        const hay = j._hay || (j._hay = `${j.t} ${j.c} ${j.l} ${(j.k || []).join(' ')}`.toLowerCase());
        if (!words.every((x) => hay.includes(x))) return false;
      }
      return true;
    });
    if (state.sort === 'pay') filtered.sort((a, b) => (b.s ? b.s[1] : -1) - (a.s ? a.s[1] : -1));
    else filtered.sort((a, b) => (b.p || b.f) - (a.p || a.f));
  }

  /* ---------- rendering ---------- */
  function ago(ts) {
    const s = Date.now() / 1000 - ts;
    if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m ago`;
    if (s < 86400) return `${Math.round(s / 3600)}h ago`;
    const d = Math.round(s / 86400);
    return d === 1 ? 'yesterday' : `${d}d ago`;
  }
  const money = (k) => (k >= 1000 ? `$${(k / 1000).toFixed(1)}M` : `$${k}k`);

  function tag(text, cls = '', title = '') {
    const s = document.createElement('span');
    s.className = `tag ${cls}`.trim();
    s.textContent = text;
    if (title) s.title = title;
    return s;
  }

  function card(j) {
    const li = $('#card').content.firstElementChild.cloneNode(true);
    const a = li.querySelector('.title');
    a.href = j.u;
    a.textContent = j.t;
    li.querySelector('.apply').href = j.u;
    li.querySelector('.apply').setAttribute('aria-label', `Apply: ${j.t} at ${j.c}`);
    li.querySelector('.company').textContent = j.c;
    const where = li.querySelector('.where');
    const places = j.l ? j.l.split(/\s*;\s*/) : [];
    where.textContent = places.length > 2 ? `${places.slice(0, 2).join('; ')} +${places.length - 2} more` : j.l || (j.w === 'remote' ? 'Remote' : 'Location not listed');
    if (places.length > 2) where.title = j.l;
    const when = li.querySelector('.when');
    when.textContent = j.p ? ago(j.p) : `seen ${ago(j.f)}`;
    when.title = j.p ? `Posted ${new Date(j.p * 1000).toLocaleString()}` : 'No posting date on the board; this is when FreshRoles first saw it';

    const tags = li.querySelector('.tags');
    if (Date.now() / 1000 - j.f < 6 * 3600 && Date.now() / 1000 - (j.p || j.f) < 2 * 86400) tags.append(tag('New', 'new', 'First seen in the last 6 hours'));
    tags.append(tag(LEVEL[j.lv], j.lv === 'intern' || j.lv === 'entry' ? 'accent' : ''));
    for (const f of j.fl) tags.append(tag(FIELD[f]));
    if (WORK[j.w]) tags.append(tag(WORK[j.w]));
    if (j.s) tags.append(tag(j.s[0] === j.s[1] ? money(j.s[0]) : `${money(j.s[0])}–${money(j.s[1])}`));
    if (j.y != null) tags.append(tag(j.y === 0 ? 'No experience asked' : `${j.y}+ yrs`, '', 'Years of experience the posting asks for'));
    if (j.sp === 'y') tags.append(tag('Sponsors visas', 'good', 'The posting says visa sponsorship is available'));
    if (j.sp === 'n') tags.append(tag('No sponsorship', 'warn', 'The posting says it will not sponsor a visa'));
    if (j.cl) tags.append(tag('Clearance / US citizen', 'warn', 'The posting asks for a security clearance or US citizenship'));
    if (noAccount(j)) tags.append(tag('No account needed', '', 'Greenhouse, Ashby or Lever: the application form opens without signing up'));
    const h = data.companies[j.c];
    if (h && j.sp !== 'n') tags.append(tag(`H-1B: ${h.toLocaleString()} filings`, '', 'Certified software H-1B filings by this company in US Department of Labor data (FY2025-26)'));
    return li;
  }

  function render() {
    const list = $('#list');
    const frag = document.createDocumentFragment();
    for (const j of filtered.slice(0, shown)) frag.append(card(j));
    list.replaceChildren(frag);
    $('#count').textContent = `${filtered.length.toLocaleString()} ${filtered.length === 1 ? 'job' : 'jobs'}`;
    $('#more').hidden = filtered.length <= shown;
    $('#more').textContent = `Show more (${(filtered.length - shown).toLocaleString()} left)`;
    $('#empty').hidden = filtered.length > 0;
  }

  function update() {
    shown = PAGE;
    writeURL();
    syncControls();
    apply();
    render();
  }

  function showUpdated() {
    if (!data.generated) return;
    const s = data.stats || {};
    $('#updated').textContent = `${(s.jobs || data.jobs.length).toLocaleString()} jobs · ${(s.companies || 0).toLocaleString()} companies · updated ${ago(Date.parse(data.generated) / 1000)}`;
  }

  /* ---------- start ---------- */
  readURL();
  bind();
  syncControls();
  fetch('data/jobs.json', { cache: 'no-cache' })
    .then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    })
    .then((d) => {
      data = d;
      showUpdated();
      setInterval(showUpdated, 60000);
      update();
    })
    .catch((e) => {
      $('#updated').textContent = 'Could not load jobs. Refresh to try again.';
      console.error(e);
    });
})();
