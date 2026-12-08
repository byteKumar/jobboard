// One scrape: fetch every board and list, keep tech roles in the US/Canada (or unknown location),
// tag them, and write site/data/jobs.json for the static site.
//
// Env:
//   PREV_URL       where the live site's jobs.json is (state between runs: first-seen dates, tags of
//                  jobs whose descriptions were read, and jobs on boards not fetched this run)
//   MAX_AGE_DAYS   drop postings older than this (default 30)
//   WORKDAY_SLICES Workday boards are split into this many groups, one group per run (default 4)
//   DETAIL_CAP     description fetches per run for list/Workday jobs (default 300)
//   LIMIT_BOARDS   fetch only the first N boards of each platform (testing)
//   SOURCES        comma list of platforms/lists to fetch (testing), e.g. greenhouse,simplify
import fs from 'node:fs';
import path from 'node:path';
import { BOARD_FETCHERS, LIST_FETCHERS, fetchDetail } from './fetchers.js';
import { stats, workdayState } from './http.js';
import { log, pool, normCompany, nextWorkdayGroup } from './util.js';
import { fieldsOf, levelOf, yearsOf, salaryOf, sponsorshipOf, clearanceOf, countryOf, workplaceOf, skillsOf } from './classify.js';
import { canonUrl, titleKey } from './dedupe.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const OUT = path.join(ROOT, 'site/data/jobs.json');
const env = process.env;
const MAX_AGE_DAYS = +(env.MAX_AGE_DAYS || 30);
const SLICES = +(env.WORKDAY_SLICES || 4);
const DETAIL_CAP = +(env.DETAIL_CAP || 300);
const LIMIT = env.LIMIT_BOARDS ? +env.LIMIT_BOARDS : Infinity;
const SOURCES = env.SOURCES ? new Set(env.SOURCES.split(',')) : null;
const want = (s) => !SOURCES || SOURCES.has(s);
const NOW = Date.now();
const sec = (iso) => (iso ? Math.floor(Date.parse(iso) / 1000) || null : null);

const PLACEHOLDER_LOC = /^\s*(\d+\s+locations?|multiple locations|various locations|several locations)\s*$/i;
const SOURCE_RANK = { greenhouse: 0, ashby: 0, lever: 0, workday: 0, oracle: 0, simplify: 1, early_career_radar: 2, speedyapply: 3, hn: 4 };

async function loadPrev() {
  try {
    if (env.PREV_URL) {
      const r = await fetch(env.PREV_URL, { signal: AbortSignal.timeout(30000) });
      if (r.ok) return await r.json();
      log(`previous jobs.json: HTTP ${r.status} (first run?)`);
    } else if (fs.existsSync(OUT)) return JSON.parse(fs.readFileSync(OUT, 'utf8'));
  } catch (e) {
    log(`previous jobs.json unreadable: ${e.message}`);
  }
  return { jobs: [] };
}

function h1bLookup() {
  const { employers } = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/h1b.json'), 'utf8'));
  const byFirst = new Map();
  for (const n of Object.keys(employers)) {
    const f = n.split(' ')[0];
    if (!byFirst.has(f)) byFirst.set(f, []);
    byFirst.get(f).push(n);
  }
  // Same matching as hunt's lca.js: exact, then the biggest filer that starts with the name, then shorter prefixes.
  return (company) => {
    const n = normCompany(company);
    if (!n) return 0;
    if (employers[n]) return employers[n];
    const longer = (byFirst.get(n.split(' ')[0]) || []).filter((k) => k.startsWith(`${n} `));
    if (longer.length) return Math.max(...longer.map((k) => employers[k]));
    const w = n.split(' ');
    for (let k = w.length - 1; k >= 1; k--) {
      const pre = w.slice(0, k).join(' ');
      if (pre.length >= 4 && employers[pre]) return employers[pre];
    }
    return 0;
  };
}

/** Workday boards are many and rate-limited, so each run takes one group of them in turn. */
function workdaySlice(boards, prevGroup) {
  const turn = nextWorkdayGroup(prevGroup, SLICES, NOW);
  return { turn, boards: boards.filter((_, i) => i % SLICES === turn) };
}

/** A job from the last run whose tags were read from a full description (and has every tag this version makes). */
const hasTags = (old) => !!(old?.e && old.k);

function tagFromText(p) {
  const text = p.description || '';
  const years = yearsOf(text);
  return {
    y: years,
    s: p.salary || salaryOf(p.pay) || salaryOf(text),
    sp: { yes: 'y', no: 'n' }[sponsorshipOf(text, p.listSponsorship)] ?? null,
    cl: clearanceOf(text, p.listSponsorship) ? 1 : 0,
    k: skillsOf(`${p.title} ${text}`),
    e: text.length > 200 ? 1 : 0, // 1 when tags came from a real description
  };
}

async function main() {
  const started = Date.now();
  const prev = await loadPrev();
  const prevById = new Map((prev.jobs || []).map((j) => [j.id, j]));
  const h1b = h1bLookup();
  const { boards } = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/boards.json'), 'utf8'));

  const byPlatform = {};
  for (const b of boards) (byPlatform[b.platform] ||= []).push(b);
  const wd = workdaySlice(byPlatform.workday || [], prev.stats?.workdayGroup);
  byPlatform.workday = wd.boards;
  const todo = Object.entries(byPlatform)
    .filter(([pl]) => want(pl) && BOARD_FETCHERS[pl])
    .flatMap(([, bs]) => bs.slice(0, LIMIT));
  log(`${todo.length} boards this run (Workday group ${wd.turn + 1} of ${SLICES}: ${wd.boards.length})`);

  /* ---- fetch boards (different hosts run in parallel; each host keeps its own pacing) ---- */
  const fetched = new Set(); // board ids read successfully this run
  const failed = [];
  const postings = [];
  let done = 0;
  await pool(todo, 24, async (b) => {
    const id = `${b.platform}:${b.url}`;
    try {
      const ps = await BOARD_FETCHERS[b.platform](b, { maxAgeDays: Math.min(MAX_AGE_DAYS, 14), maxPages: 10 });
      for (const p of ps) postings.push({ ...p, board: id });
      fetched.add(id);
    } catch (e) {
      failed.push({ board: id, error: String(e.message).slice(0, 160) });
    }
    if (++done % 250 === 0) log(`  ${done}/${todo.length} boards, ${postings.length} postings`);
  });
  log(`boards: ${fetched.size} read, ${failed.length} failed, ${postings.length} postings`);

  /* ---- public lists ---- */
  const listOk = new Set();
  for (const [name, fn] of Object.entries(LIST_FETCHERS)) {
    if (!want(name)) continue;
    try {
      const ps = await fn(MAX_AGE_DAYS);
      for (const p of ps) postings.push({ ...p, board: `list:${name}` });
      listOk.add(`list:${name}`);
      log(`  ${name}: ${ps.length}`);
    } catch (e) {
      failed.push({ board: `list:${name}`, error: String(e.message).slice(0, 160) });
    }
  }

  /* ---- keep tech roles in the US / Canada / unknown, posted recently ---- */
  const cutoff = NOW - MAX_AGE_DAYS * 864e5;
  const kept = [];
  for (const p of postings) {
    if (!p.title || !p.url) continue;
    const fl = fieldsOf(p.title);
    if (!fl.length) continue;
    const co = countryOf(p.location);
    if (co === 'other') continue;
    const firstSeen = prevById.get(p.id)?.f ?? Math.floor(NOW / 1000);
    const when = p.postedAt ? Date.parse(p.postedAt) : firstSeen * 1000;
    if (when < cutoff) continue;
    kept.push({ p, fl, co, firstSeen });
  }

  // Dedupe: the company's own board beats a list's copy of the same job.
  kept.sort((a, b) => (SOURCE_RANK[a.p.source] ?? 9) - (SOURCE_RANK[b.p.source] ?? 9) || (a.p.id < b.p.id ? -1 : 1));
  const seen = new Map();
  const unique = [];
  for (const k of kept) {
    const { p } = k;
    const c = normCompany(p.company);
    const keys = [`u|${canonUrl(p.url)}`, `t|${c}|${titleKey(p.title)}|${String(p.location || '').toLowerCase().replace(/[^a-z]/g, '').slice(0, 12)}`];
    const hit = keys.map((x) => seen.get(x)).find(Boolean);
    if (hit) {
      // A list knows things the board doesn't say: that it's a new-grad or intern role, and its sponsorship flag.
      hit.p.list ||= p.list;
      hit.p.listSponsorship ||= p.listSponsorship;
      continue;
    }
    keys.forEach((x) => seen.set(x, k));
    unique.push(k);
  }

  // One role posted separately per city ("Software Engineer" x 12 offices) becomes one job with every location.
  const groups = new Map();
  for (const k of unique) {
    const g = `${normCompany(k.p.company)}|${titleKey(k.p.title)}`;
    const first = groups.get(g);
    if (!first) {
      groups.set(g, k);
      k.locs = k.p.location ? [k.p.location] : [];
      continue;
    }
    if (k.p.location) first.locs.push(k.p.location);
    if (k.co === 'us' || (!first.co && k.co)) first.co = k.co;
    if ((Date.parse(k.p.postedAt || 0) || 0) > (Date.parse(first.p.postedAt || 0) || 0)) first.p.postedAt = k.p.postedAt;
    first.firstSeen = Math.min(first.firstSeen, k.firstSeen);
    first.p.list ||= k.p.list;
    k.merged = true;
  }
  unique.splice(0, unique.length, ...unique.filter((k) => !k.merged));
  for (const k of unique) k.p.location = [...new Set(k.locs.flatMap((l) => l.split(/\s*;\s*/)).filter(Boolean))].join('; ');

  /* ---- descriptions for jobs that came without one (Workday, lists) ---- */
  const need = unique.filter((k) => !k.p.description && k.p.detail && !hasTags(prevById.get(k.p.id)));
  need.sort((a, b) => (Date.parse(b.p.postedAt || 0) || 0) - (Date.parse(a.p.postedAt || 0) || 0));
  const detailQueue = need.slice(0, DETAIL_CAP);
  let detailOk = 0;
  await pool(detailQueue, 8, async (k) => {
    try {
      const full = await fetchDetail(k.p);
      k.p.description = full.description || '';
      // "6 Locations" is a Workday list placeholder: the detail page has the real cities.
      if (full.location && (!k.p.location || PLACEHOLDER_LOC.test(k.p.location))) {
        k.p.location = full.location;
        k.co = countryOf(full.location) ?? k.co;
        if (k.co === 'other') k.drop = true;
      }
      detailOk++;
    } catch {
      /* keep title-only tags */
    }
  });
  log(`descriptions: ${detailOk}/${detailQueue.length} fetched, ${need.length - detailQueue.length} left for later runs`);

  /* ---- build records ---- */
  const jobs = [];
  for (const { p, fl, co, firstSeen, drop } of unique) {
    if (drop) continue;
    const old = prevById.get(p.id);
    const tags = p.description ? tagFromText(p) : hasTags(old) ? { y: old.y, s: old.s, sp: old.sp, cl: old.cl, k: old.k, e: 1 } : tagFromText(p);
    jobs.push({
      id: p.id,
      t: p.title.trim(),
      c: p.company.trim(),
      l: (p.location || '').trim().slice(0, 600),
      u: p.url,
      p: sec(p.postedAt),
      f: firstSeen,
      fl,
      lv: levelOf(p.title, tags.y, p.list),
      w: workplaceOf(p),
      co,
      ...tags,
      src: p.source,
      b: p.board,
    });
  }

  /* ---- carry over jobs from boards this run didn't read (other Workday groups, failures) ---- */
  const readThisRun = new Set([...fetched, ...listOk]);
  const have = new Set(jobs.map((j) => j.id));
  let carried = 0;
  for (const j of prev.jobs || []) {
    if (have.has(j.id) || readThisRun.has(j.b)) continue;
    // Re-check against today's rules, so a rule change applies to carried jobs too.
    const fl = fieldsOf(j.t);
    if (!fl.length) continue;
    j.fl = fl;
    const when = (j.p || j.f) * 1000;
    // A board that keeps failing stops vouching for its jobs after 2 days.
    if (when < cutoff || NOW - (j.seen || j.f) * 1000 > (SLICES * 2 + 48) * 3600e3) continue;
    jobs.push(j);
    carried++;
  }
  for (const j of jobs) if (readThisRun.has(j.b)) j.seen = Math.floor(NOW / 1000);

  // Company H-1B filings go in one map instead of on every job.
  const companies = {};
  for (const j of jobs) if (!(j.c in companies)) companies[j.c] = h1b(j.c);
  for (const k of Object.keys(companies)) if (!companies[k]) delete companies[k];

  jobs.sort((a, b) => (b.p || b.f) - (a.p || a.f));
  const count = (key) => jobs.reduce((m, j) => ([].concat(j[key]).forEach((v) => (m[v] = (m[v] || 0) + 1)), m), {});
  const out = {
    generated: new Date().toISOString(),
    sha: env.BUILD_SHA || null, // commit that built this file; the workflow redeploys when the code is newer
    stats: {
      jobs: jobs.length,
      companies: new Set(jobs.map((j) => j.c)).size,
      boards: boards.length,
      boardsRead: fetched.size,
      boardsFailed: failed.length,
      carried,
      byField: count('fl'),
      byLevel: count('lv'),
      seconds: Math.round((Date.now() - started) / 1000),
      requests: stats.requests,
      workdayBlocked: workdayState.blocked,
      workdayGroup: wd.turn, // the next run reads the group after this one
    },
    companies,
    jobs,
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out));
  fs.writeFileSync(path.join(ROOT, 'site/data/failures.json'), JSON.stringify({ generated: out.generated, failed }, null, 1));
  log(`wrote ${jobs.length} jobs (${carried} carried over) from ${out.stats.companies} companies, ${(fs.statSync(OUT).size / 1e6).toFixed(1)} MB, ${out.stats.seconds}s`);
  log(JSON.stringify(out.stats));
}

await main();
