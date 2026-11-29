// Workday pacing and backoff in scraper/http.js, and the Workday group rotation in scraper/util.js.
// fetch is replaced by a fake; each test loads a fresh copy of http.js so its queue and backoff state
// start empty. Backoff waits stay well over twice the spacing, as in production (15 s vs 1.2 s):
// a 429 only pushes the queue back when the queue isn't already that far out.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { nextWorkdayGroup } from '../scraper/util.js';

const realFetch = globalThis.fetch;
afterEach(() => (globalThis.fetch = realFetch));

let copies = 0;
const freshHttp = () => import(`../scraper/http.js?copy=${++copies}`);

const wd = (tenant) => `https://${tenant}.wd5.myworkdayjobs.com/wday/cxs/${tenant}/External/jobs`;

/** Fake fetch: robots.txt is missing (allowed); every other call is logged and answered by `reply(n)`. */
function fakeFetch(reply) {
  const calls = [];
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    if (u.pathname === '/robots.txt') return new Response('', { status: 404 });
    calls.push({ host: u.host, at: Date.now() });
    return reply(calls.length, u);
  };
  return calls;
}
const ok = () => new Response('{}', { status: 200 });
const tooMany = (retryAfter) => new Response('', { status: 429, headers: retryAfter ? { 'retry-after': String(retryAfter) } : {} });

test('Workday requests are 1.2 s apart by default, across tenants; other hosts are not held back', async () => {
  const http = await freshHttp();
  const calls = fakeFetch(() => ok());
  const start = Date.now();
  await Promise.all([http.politeFetch(wd('nvidia')), http.politeFetch(wd('intel')), http.politeFetch('https://boards-api.greenhouse.io/v1/boards/x/jobs')]);
  const [a, b] = calls.filter((c) => c.host.endsWith('myworkdayjobs.com'));
  assert.ok(b.at - a.at >= 1190, `Workday requests ${b.at - a.at} ms apart`);
  const gh = calls.find((c) => c.host.includes('greenhouse'));
  assert.ok(gh.at - start < 500, 'Greenhouse waited behind the Workday queue');
});

test('a 429 pushes the Workday queue back, then the request is retried', async () => {
  const http = await freshHttp();
  http.configureHttp({ workday_delay_ms: 10, workday_backoff_ms: 40, workday_backoff_budget_ms: 1000 });
  const calls = fakeFetch((n) => (n === 1 ? tooMany() : ok()));
  const res = await http.politeFetch(wd('nvidia'));
  assert.equal(res.status, 200);
  assert.equal(calls.length, 2);
  assert.ok(calls[1].at - calls[0].at >= 38, `retried after ${calls[1].at - calls[0].at} ms`);
  assert.equal(http.workdayState.blocked, false);
});

test('Workday refusing from the first request: stop after two waits and send nothing more', async () => {
  const http = await freshHttp();
  http.configureHttp({ workday_delay_ms: 5, workday_backoff_ms: 20, workday_backoff_budget_ms: 1000 });
  const calls = fakeFetch((n, u) => (u.host.endsWith('myworkdayjobs.com') ? tooMany() : ok()));
  await assert.rejects(http.politeFetch(wd('nvidia')), /HTTP 429/);
  assert.equal(http.workdayState.blocked, true);
  assert.match(http.workdayState.reason, /refused/);
  assert.equal(calls.length, 3); // 429, wait, 429, wait, 429: stop
  await assert.rejects(http.politeFetch(wd('intel')), /skipped for the rest of this run/);
  assert.equal(calls.length, 3, 'a Workday request was sent after Workday was stopped');
  assert.equal((await http.politeFetch('https://api.lever.co/v0/postings/x')).status, 200, 'other hosts still work');
});

test('once the backoff budget is spent, the rest of the run sends no Workday requests', async () => {
  const http = await freshHttp();
  http.configureHttp({ workday_delay_ms: 5, workday_backoff_ms: 30, workday_backoff_budget_ms: 100 });
  const calls = fakeFetch((n) => (n === 1 ? ok() : tooMany()));
  await http.politeFetch(wd('nvidia')); // one success: Workday is pacing us, not refusing us
  await assert.rejects(http.politeFetch(wd('intel')), /HTTP 429/); // waits 30 ms, 60 ms; the next 120 ms is over budget
  assert.equal(http.workdayState.blocked, true);
  assert.match(http.workdayState.reason, /backoff/);
  const sent = calls.length;
  assert.equal(sent, 4);
  await assert.rejects(http.politeFetch(wd('abbott')), /skipped/);
  await assert.rejects(http.politeFetch(wd('maersk')), /skipped/);
  assert.equal(calls.length, sent, 'requests kept going to Workday after the budget was spent');
});

test('a Retry-After longer than the budget stops Workday at once, including requests already waiting in line', async () => {
  const http = await freshHttp();
  http.configureHttp({ workday_delay_ms: 100, workday_backoff_ms: 30, workday_backoff_budget_ms: 1000 });
  const calls = fakeFetch((n) => (n === 2 ? tooMany(3600) : ok()));
  const results = await Promise.allSettled([http.politeFetch(wd('nvidia')), http.politeFetch(wd('intel')), http.politeFetch(wd('abbott'))]);
  assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected', 'rejected']);
  assert.equal(http.workdayState.blocked, true);
  assert.equal(calls.length, 2, 'the request waiting in line was still sent after Workday stopped');
});

test('Workday groups take turns by run, however far apart the runs are', () => {
  assert.equal(nextWorkdayGroup(0, 4), 1);
  assert.equal(nextWorkdayGroup(3, 4), 0);
  assert.equal(nextWorkdayGroup(5, 4), 2, 'a group number from a run with more groups still lands in range');
  // No earlier run on record: one group per 2-hour slot of the clock, as before.
  assert.equal(nextWorkdayGroup(undefined, 4, 0), 0);
  assert.equal(nextWorkdayGroup(null, 4, 5 * 2 * 3600e3), 1);
  // Runs 9 hours apart (as from 2026-11-27 to 11-29) still read all four groups in four runs.
  let g;
  const seen = [];
  for (let run = 0, t = Date.UTC(2026, 10, 28, 7, 43); run < 4; run++, t += 9 * 3600e3) seen.push((g = nextWorkdayGroup(g, 4, t)));
  assert.equal(new Set(seen).size, 4, `groups read: ${seen}`);
});
