// Polite fetch: robots.txt checked per host, per-host spacing, Retry-After honored.
import { log } from './util.js';

let CFG = { user_agent: 'jobboard-bot/0.1', per_host_delay_ms: 350, timeout_ms: 30000, max_retries: 3 };
export const configureHttp = (c) => (CFG = { ...CFG, ...c });

const robotsCache = new Map(); // origin -> Promise<rules[]>
const hostNext = new Map(); // host -> earliest next request time
export const stats = { requests: 0, robotsBlocked: 0, retries: 0, errors: 0 };

function parseRobots(txt) {
  // Collect rules for groups matching our UA token or '*'. Specific group wins if present.
  const ua = CFG.user_agent.split('/')[0].toLowerCase();
  const groups = [];
  let cur = null;
  let lastWasUA = false;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!m) continue;
    const [, k, v] = [m[0], m[1].toLowerCase(), m[2].trim()];
    if (k === 'user-agent') {
      if (!lastWasUA) groups.push((cur = { agents: [], rules: [] }));
      cur.agents.push(v.toLowerCase());
      lastWasUA = true;
    } else {
      lastWasUA = false;
      if (cur && (k === 'allow' || k === 'disallow')) cur.rules.push({ allow: k === 'allow', path: v });
    }
  }
  const mine = groups.filter((g) => g.agents.some((a) => a !== '*' && ua.includes(a)));
  const use = mine.length ? mine : groups.filter((g) => g.agents.includes('*'));
  return use.flatMap((g) => g.rules).filter((r) => r.path !== '' || r.allow === false);
}

function ruleMatches(rulePath, p) {
  if (rulePath === '') return false; // "Disallow:" (empty) = allow all
  const re = new RegExp('^' + rulePath.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));
  return re.test(p);
}

export async function robotsAllowed(url) {
  const u = new URL(url);
  if (!robotsCache.has(u.origin)) {
    robotsCache.set(
      u.origin,
      (async () => {
        try {
          const r = await fetch(u.origin + '/robots.txt', {
            headers: { 'User-Agent': CFG.user_agent },
            signal: AbortSignal.timeout(10000),
            redirect: 'follow',
          });
          if (r.status >= 400 && r.status < 500) return []; // no robots = allowed
          if (!r.ok) return [{ allow: false, path: '/' }]; // 5xx: treat as disallow
          return parseRobots(await r.text());
        } catch {
          return []; // unreachable robots.txt: treat as allowed (RFC 9309 says 4xx; network errors vary)
        }
      })()
    );
  }
  const rules = await robotsCache.get(u.origin);
  const p = u.pathname + u.search;
  let best = null;
  for (const r of rules) {
    if (ruleMatches(r.path, p) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)))
      best = r;
  }
  return !best || best.allow;
}

// Workday rate-limits across all its tenants (nvidia.wd5..., intel.wd1...) at once, so every
// *.myworkdayjobs.com request shares one queue with its own spacing (fetch.workday_delay_ms).
const paceKey = (host) => (/\.myworkdayjobs\.com$/i.test(host) ? 'workday' : host);
async function waitHost(host) {
  const key = paceKey(host);
  // Re-check after every sleep: a 429 elsewhere may have pushed the whole queue back meanwhile.
  for (;;) {
    const now = Date.now();
    const next = hostNext.get(key) || 0;
    if (next <= now) break;
    await new Promise((r) => setTimeout(r, next - now));
  }
  hostNext.set(key, Date.now() + (key === 'workday' ? CFG.workday_delay_ms ?? 600 : CFG.per_host_delay_ms));
}

// Workday answers a burst with a block of several minutes. Short per-request retries all fail inside
// it, so on a 429 the whole Workday queue waits 15s, 30s, 60s, 120s (reset after a success), within a
// per-run budget so a long block can't stall the run.
// If Workday refuses the first requests of a run outright (no success at all after 2 waits), it is
// blocking this client, not pacing it: the rest of the run skips Workday at once.
const workday = { strikes: 0, waited: 0, ok: 0, blocked: false };
export const workdayState = workday;

function retryAfterMs(h) {
  if (!h) return null;
  if (/^\d+$/.test(h)) return +h * 1000;
  const t = Date.parse(h);
  return isNaN(t) ? null : Math.max(0, t - Date.now());
}

export class RobotsBlocked extends Error {}

/** fetch with robots/Retry-After/backoff. Returns Response (ok) or throws. */
export async function politeFetch(url, opts = {}) {
  if (!(await robotsAllowed(url))) {
    stats.robotsBlocked++;
    throw new RobotsBlocked(`robots.txt disallows ${url}`);
  }
  const host = new URL(url).host;
  for (let attempt = 0; ; attempt++) {
    if (workday.blocked && paceKey(host) === 'workday') throw new Error('Workday is refusing our requests this run (HTTP 429 from Cloudflare); skipped');
    await waitHost(host);
    stats.requests++;
    let res;
    try {
      res = await fetch(url, {
        ...opts,
        headers: { 'User-Agent': CFG.user_agent, Accept: 'application/json, text/html;q=0.9, */*;q=0.5', ...(opts.headers || {}) },
        signal: AbortSignal.timeout(CFG.timeout_ms),
        redirect: 'follow',
      });
    } catch (e) {
      if (attempt >= CFG.max_retries) {
        stats.errors++;
        throw e;
      }
      stats.retries++;
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
      continue;
    }
    const isWorkday = paceKey(host) === 'workday';
    if (res.ok) {
      if (isWorkday) {
        workday.strikes = 0;
        workday.ok++;
      }
      return res;
    }
    if (isWorkday && res.status === 429) {
      const wait = Math.max(retryAfterMs(res.headers.get('retry-after')) ?? 0, 15000 * 2 ** Math.min(workday.strikes, 3));
      if (!workday.ok && workday.strikes >= 2) workday.blocked = true;
      if (workday.blocked || attempt >= (CFG.workday_max_retries ?? 6) || workday.waited + wait > (CFG.workday_backoff_budget_ms ?? 300000)) {
        if (workday.blocked && !workday.logged) {
          workday.logged = true;
          log('  Workday refused every request so far (HTTP 429 from Cloudflare): skipping Workday for this run');
        }
        stats.errors++;
        throw new Error(`HTTP 429 for ${url} (Workday still rate-limiting after ${Math.round(workday.waited / 1000)}s of backoff this run)`);
      }
      // Only the first request to hit the block sets the wait; the others find the queue already pushed.
      if ((hostNext.get('workday') || 0) < Date.now() + wait / 2) {
        workday.strikes++;
        workday.waited += wait;
        hostNext.set('workday', Date.now() + wait);
        log(`  429 from Workday (${host}); all Workday requests wait ${Math.round(wait / 1000)}s`);
      }
      stats.retries++;
      continue;
    }
    if ((res.status === 429 || res.status >= 500) && attempt < CFG.max_retries) {
      const wait = retryAfterMs(res.headers.get('retry-after')) ?? 1500 * 2 ** attempt;
      if (wait > 120000) {
        stats.errors++;
        throw new Error(`HTTP ${res.status} with Retry-After ${Math.round(wait / 1000)}s for ${url}; skipping this run`);
      }
      stats.retries++;
      // Push every request to this host back, not just this one.
      hostNext.set(paceKey(host), Date.now() + wait);
      log(`  ${res.status} from ${host}, waiting ${Math.round(wait / 1000)}s`);
      continue;
    }
    stats.errors++;
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
}

export const getJSON = async (url, opts) => (await politeFetch(url, opts)).json();
export const getText = async (url, opts) => (await politeFetch(url, opts)).text();
