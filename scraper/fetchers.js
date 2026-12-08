// Copied from hunt/engine/fetchers.js. Pulls postings from company boards and public lists.
// Every fetcher returns postings shaped like:
// { id, source, company, title, location, url, postedAt, description, detail?, listSponsorship? }
// `detail` marks postings whose full description is fetched later (only if they pass the prefilter).
import { getJSON, getText, politeFetch } from './http.js';
import { htmlToText, decodeEntities, log } from './util.js';

const iso = (t) => {
  if (t == null || t === '') return null;
  const d = typeof t === 'number' ? new Date(t < 1e12 ? t * 1000 : t) : new Date(t);
  return isNaN(d) ? null : d.toISOString();
};

/* ---------------- company boards ---------------- */

const lastSeg = (u) => new URL(u).pathname.split('/').filter(Boolean).pop();

async function greenhouse(b) {
  const token = lastSeg(b.url);
  const j = await getJSON(`https://boards-api.greenhouse.io/v1/boards/${token}/jobs?content=true`);
  return (j.jobs || []).map((x) => ({
    id: `greenhouse:${token}:${x.id}`,
    source: 'greenhouse',
    company: b.company,
    title: x.title,
    location: x.location?.name || '',
    url: x.absolute_url,
    postedAt: iso(x.first_published || x.updated_at),
    description: htmlToText(x.content),
  }));
}

// Ashby pay period -> multiplier to a year, in thousands of dollars.
const ASHBY_PERIOD = { HOUR: 2.08, DAY: 0.26, WEEK: 0.052, MONTH: 0.012, YEAR: 0.001 };

/** [minK, maxK] yearly USD from Ashby's compensation, or null. Exported for tests. */
export function ashbySalary(c) {
  const s = (c?.summaryComponents || []).find((x) => x.compensationType === 'Salary' && x.currencyCode === 'USD');
  if (!s || !s.minValue) return null;
  const period = Object.keys(ASHBY_PERIOD).find((p) => new RegExp(p, 'i').test(s.interval || '')) || 'YEAR';
  // Some employers type an hourly rate into a yearly field ("$30 - $35 / 1 YEAR").
  const k = period === 'YEAR' && s.minValue >= 10 && s.minValue < 500 ? ASHBY_PERIOD.HOUR : ASHBY_PERIOD[period];
  const out = [Math.round(s.minValue * k), Math.round((s.maxValue || s.minValue) * k)];
  return out[0] >= 15 && out[1] <= 2000 ? out : null;
}

async function ashby(b) {
  const org = lastSeg(b.url);
  const j = await getJSON(`https://api.ashbyhq.com/posting-api/job-board/${org}?includeCompensation=true`);
  return (j.jobs || [])
    .filter((x) => x.isListed !== false)
    .map((x) => ({
      id: `ashby:${org}:${x.id}`,
      source: 'ashby',
      company: b.company,
      title: x.title,
      location: [x.location, ...(x.secondaryLocations || []).map((s) => s.location)].filter(Boolean).join('; ') +
        (x.isRemote ? ' (Remote)' : ''),
      url: x.jobUrl,
      postedAt: iso(x.publishedAt),
      description: x.descriptionPlain || htmlToText(x.descriptionHtml),
      pay: x.compensation?.scrapeableCompensationSalarySummary || x.compensation?.compensationTierSummary || '',
      salary: ashbySalary(x.compensation),
      workplace: x.workplaceType || (x.isRemote ? 'Remote' : ''),
      employmentType: x.employmentType || '',
    }));
}

async function lever(b) {
  const co = lastSeg(b.url);
  const j = await getJSON(`https://api.lever.co/v0/postings/${co}?mode=json`);
  return (j || []).map((x) => ({
    id: `lever:${co}:${x.id}`,
    source: 'lever',
    company: b.company,
    title: x.text,
    location: [x.categories?.location, ...(x.categories?.allLocations || [])].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join('; '),
    url: x.hostedUrl,
    postedAt: iso(x.createdAt),
    workplace: x.workplaceType === 'remote' ? 'Remote' : x.workplaceType === 'hybrid' ? 'Hybrid' : '',
    employmentType: x.categories?.commitment || '',
    description: [x.descriptionPlain, ...(x.lists || []).map((l) => `${l.text}\n${htmlToText(l.content)}`), x.additionalPlain]
      .filter(Boolean)
      .join('\n'),
  }));
}

function workdayParts(u) {
  const url = new URL(u);
  const tenant = url.host.split('.')[0];
  const segs = url.pathname.split('/').filter(Boolean).filter((s) => !/^[a-z]{2}-[A-Z]{2}$/.test(s));
  return { host: url.host, tenant, site: segs[0] };
}

function workdayPosted(s) {
  // "Posted Today", "Posted Yesterday", "Posted 3 Days Ago", "Posted 30+ Days Ago"
  const now = Date.now();
  if (!s) return null;
  if (/today/i.test(s)) return iso(now);
  if (/yesterday/i.test(s)) return iso(now - 864e5);
  const m = s.match(/(\d+)\+?\s*days?/i);
  return m ? iso(now - +m[1] * 864e5) : null;
}

// Newest first with no search words (Workday's default order), paging until a whole page is older
// than the posting-age limit. Before 2026-11-23 it searched 4 words x 5 pages of relevance order,
// which missed new jobs at big boards (NVIDIA has ~2,000 open) and sent up to 20 requests per board.
async function workday(b, { maxAgeDays = 7, maxPages = 40 } = {}) {
  const { host, tenant, site } = workdayParts(b.url);
  const api = `https://${host}/wday/cxs/${tenant}/${site}/jobs`;
  const cutoff = Date.now() - (maxAgeDays + 1) * 864e5; // a day of slack: "Posted 7 Days Ago" is rounded
  const seen = new Map();
  for (let page = 0, offset = 0; page < maxPages; page++, offset += 20) {
    const j = await getJSON(api, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appliedFacets: {}, limit: 20, offset, searchText: '' }),
    });
    const xs = j.jobPostings || [];
    let fresh = 0;
    for (const x of xs) {
      const postedAt = workdayPosted(x.postedOn);
      if (!postedAt || Date.parse(postedAt) >= cutoff) fresh++;
      if (!x.externalPath || seen.has(x.externalPath)) continue;
      seen.set(x.externalPath, {
        id: `workday:${tenant}:${site}:${x.bulletFields?.[0] || x.externalPath}`,
        source: 'workday',
        company: b.company,
        title: x.title,
        location: x.locationsText || '',
        url: `https://${host}/${site}${x.externalPath}`,
        postedAt,
        description: '',
        detail: { kind: 'workday', api: `https://${host}/wday/cxs/${tenant}/${site}${x.externalPath}` },
      });
    }
    if (xs.length < 20 || !fresh || offset + 20 >= (j.total || 0)) break;
  }
  return [...seen.values()];
}

async function oracle(b) {
  const u = new URL(b.url);
  const site = u.pathname.match(/sites\/([^/]+)/)?.[1];
  if (!site) throw new Error(`can't read Oracle site from ${b.url}`);
  const base = `${u.origin}/hcmRestApi/resources/latest`;
  const seen = new Map();
  for (const kw of ['software', 'engineer', 'data']) {
    const finder = `findReqs;siteNumber=${site},keyword=${encodeURIComponent(kw)},limit=100,sortBy=POSTING_DATES_DESC`;
    const j = await getJSON(`${base}/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations&finder=${finder}`);
    for (const x of j.items?.[0]?.requisitionList || []) {
      if (seen.has(x.Id)) continue;
      seen.set(x.Id, {
        id: `oracle:${u.host.split('.')[0]}:${site}:${x.Id}`,
        source: 'oracle',
        company: b.company,
        title: x.Title,
        location: [x.PrimaryLocation, ...(x.secondaryLocations || []).map((s) => s.Name)].filter(Boolean).join('; '),
        url: `${u.origin}/hcmUI/CandidateExperience/en/sites/${site}/job/${x.Id}`,
        postedAt: iso(x.PostedDate),
        description: '', // ShortDescriptionStr is a teaser; the full text comes from the detail call
        detail: {
          kind: 'oracle',
          api: `${base}/recruitingCEJobRequisitionDetails?expand=all&onlyData=true&finder=ById;Id=%22${x.Id}%22,siteNumber=${site}`,
        },
      });
    }
  }
  return [...seen.values()];
}

export const BOARD_FETCHERS = { greenhouse, ashby, lever, workday, oracle };

/* ---------------- public lists ---------------- */

const SIMPLIFY_LISTS = {
  newgrad: 'https://raw.githubusercontent.com/SimplifyJobs/New-Grad-Positions/dev/.github/scripts/listings.json',
  intern: 'https://raw.githubusercontent.com/SimplifyJobs/Summer2027-Internships/dev/.github/scripts/listings.json',
};

export async function simplify(maxAgeDays) {
  const cutoff = Date.now() / 1000 - maxAgeDays * 86400;
  const out = [];
  for (const [kind, url] of Object.entries(SIMPLIFY_LISTS)) {
    let all;
    try {
      all = await getJSON(url);
    } catch (e) {
      log(`  simplify ${kind} list failed: ${e.message}`);
      continue;
    }
    for (const x of all) {
      if (!x.active || x.is_visible === false || (x.date_posted || 0) < cutoff) continue;
      out.push({
        id: `simplify:${x.id}`,
        source: 'simplify',
        list: kind,
        company: x.company_name,
        title: x.title,
        location: (x.locations || []).join('; '),
        url: x.url,
        postedAt: iso(x.date_posted),
        description: '',
        listSponsorship: x.sponsorship || '',
        listCategory: x.category || '',
        detail: { kind: 'page', url: x.url },
      });
    }
  }
  return out;
}

// speedyapply keeps one list per track; both are new-grad USA. A job on both lists is kept once.
const SPEEDYAPPLY_LISTS = {
  swe: 'https://raw.githubusercontent.com/speedyapply/2027-SWE-College-Jobs/main/NEW_GRAD_USA.md',
  ai: 'https://raw.githubusercontent.com/speedyapply/2027-AI-College-Jobs/main/NEW_GRAD_USA.md',
};

export async function speedyapply() {
  const out = [];
  const seen = new Set();
  for (const [track, url] of Object.entries(SPEEDYAPPLY_LISTS)) {
    let md;
    try {
      md = await getText(url);
    } catch (e) {
      if (track === 'swe') throw e;
      log(`  speedyapply ${track} list failed: ${e.message}`);
      continue;
    }
    for (const p of parseSpeedyapply(md, track)) if (!seen.has(p.id)) seen.add(p.id) && out.push(p);
  }
  return out;
}

function parseSpeedyapply(md, track) {
  const out = [];
  for (const line of md.split('\n')) {
    if (!line.startsWith('|') || !/href=/.test(line)) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length < 4) continue;
    const company = decodeEntities(cells[0].replace(/<[^>]+>/g, '').replace(/\*\*/g, '')).trim();
    const href = [...line.matchAll(/href="([^"]+)"/g)].map((m) => m[1]).pop();
    const age = cells[cells.length - 1].match(/(\d+)d/);
    if (!company || !href) continue;
    out.push({
      id: `speedyapply:${href}`,
      source: 'speedyapply',
      company,
      title: decodeEntities(cells[1].replace(/<[^>]+>/g, '')).trim(),
      location: decodeEntities(cells[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim(),
      url: href,
      postedAt: age ? iso(Date.now() - +age[1] * 864e5) : null,
      description: '',
      pay: cells.length >= 6 ? cells[3] : '',
      list: 'newgrad',
      detail: { kind: 'page', url: href },
    });
  }
  return out;
}

export async function earlyCareerRadar() {
  const j = await getJSON('https://radar.hwendev.com/api/jobs?location=us&track=new_grad&sort=recent&limit=500');
  return (j.jobs || []).flatMap((x) =>
    (x.openings?.length ? x.openings : [{ id: x.id, apply_url: x.apply_url, first_seen_at: x.first_seen_at }]).map((o) => ({
      id: `radar:${o.id}`,
      source: 'early_career_radar',
      list: 'newgrad',
      company: x.company,
      title: x.title,
      location: x.location || '',
      url: o.apply_url,
      postedAt: iso(o.first_seen_at),
      description: '',
      detail: { kind: 'page', url: o.apply_url },
    }))
  );
}

export async function hn() {
  const s = await getJSON('https://hn.algolia.com/api/v1/search_by_date?tags=story,author_whoishiring&hitsPerPage=5');
  const story = (s.hits || []).find((h) => /who is hiring/i.test(h.title));
  if (!story) return [];
  const item = await getJSON(`https://hn.algolia.com/api/v1/items/${story.objectID}`);
  const ENTRY = /new grad|new-grad|entry[- ]level|junior|early[- ]career|university grad|recent grad/i;
  const out = [];
  for (const c of item.children || []) {
    if (!c.text) continue;
    const text = htmlToText(c.text);
    if (!ENTRY.test(text)) continue;
    const head = text.split('\n')[0];
    const parts = head.split('|').map((p) => p.trim());
    out.push({
      id: `hn:${c.id}`,
      source: 'hn',
      list: 'newgrad',
      company: parts[0].replace(/\(.*?\)/g, '').trim().slice(0, 80),
      title: (parts.find((p) => /engineer|developer|scientist|swe/i.test(p)) || parts[1] || 'Software Engineer').slice(0, 140),
      location: parts.filter((p) => /remote|onsite|hybrid|, [A-Z]{2}\b|new york|san francisco|boston|seattle/i.test(p)).join('; '),
      url: `https://news.ycombinator.com/item?id=${c.id}`,
      postedAt: iso(c.created_at),
      description: text,
      thread: story.title,
    });
  }
  return out;
}

/* ---------------- detail fetch (after prefilter) ---------------- */

export async function fetchDetail(p) {
  const d = p.detail;
  if (!d) return p;
  if (d.kind === 'workday') {
    const j = await getJSON(d.api);
    const i = j.jobPostingInfo || {};
    return {
      ...p,
      description: htmlToText(i.jobDescription),
      postedAt: i.startDate ? iso(i.startDate) : p.postedAt,
      location: [i.location, ...(i.additionalLocations || [])].filter(Boolean).join('; ') || p.location,
    };
  }
  if (d.kind === 'oracle') {
    const j = await getJSON(d.api);
    const i = j.items?.[0] || {};
    return {
      ...p,
      description: htmlToText([i.ExternalDescriptionStr, i.ExternalResponsibilitiesStr, i.ExternalQualificationsStr, i.CorporateDescriptionStr].filter(Boolean).join('\n')),
    };
  }
  if (d.kind === 'page') {
    const board = boardApiForUrl(d.url);
    if (board) {
      try {
        return { ...p, ...(await board()) };
      } catch {
        /* fall through to page HTML */
      }
    }
    const res = await politeFetch(d.url, { headers: { Accept: 'text/html' } });
    const html = await res.text();
    // Prefer JSON-LD JobPosting when the page has it.
    for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
      try {
        const arr = [].concat(JSON.parse(m[1]));
        const jp = arr.flatMap((x) => (x['@graph'] ? x['@graph'] : [x])).find((x) => /JobPosting/i.test(x['@type']));
        if (jp?.description)
          return { ...p, description: htmlToText(jp.description), postedAt: p.postedAt || iso(jp.datePosted), validThrough: jp.validThrough || null };
      } catch {
        /* ignore bad JSON-LD */
      }
    }
    const main = html.match(/<main[\s\S]*?<\/main>/i)?.[0] || html.match(/<body[\s\S]*<\/body>/i)?.[0] || html;
    return { ...p, description: htmlToText(main).slice(0, 20000) };
  }
  return p;
}

/** For list links that point at a board we know, read the board's API instead of HTML. */
function boardApiForUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const seg = u.pathname.split('/').filter(Boolean);
  if (/greenhouse\.io$/.test(u.host)) {
    const token = seg[0] === 'embed' ? u.searchParams.get('for') : seg[0];
    const id = seg.includes('jobs') ? seg[seg.indexOf('jobs') + 1] : u.searchParams.get('token') || u.searchParams.get('gh_jid');
    if (token && id)
      return async () => {
        const j = await getJSON(`https://boards-api.greenhouse.io/v1/boards/${token}/jobs/${id}`);
        return { description: htmlToText(j.content), location: j.location?.name || undefined };
      };
  }
  if (u.host === 'jobs.lever.co' && seg.length >= 2)
    return async () => {
      const x = await getJSON(`https://api.lever.co/v0/postings/${seg[0]}/${seg[1]}`);
      return { description: [x.descriptionPlain, ...(x.lists || []).map((l) => `${l.text}\n${htmlToText(l.content)}`), x.additionalPlain].filter(Boolean).join('\n') };
    };
  if (u.host === 'jobs.ashbyhq.com' && seg.length >= 2)
    return async () => {
      const j = await getJSON(`https://api.ashbyhq.com/posting-api/job-board/${seg[0]}`);
      const x = (j.jobs || []).find((y) => y.id === seg[1]);
      if (!x) throw new Error('not on board');
      return { description: x.descriptionPlain || htmlToText(x.descriptionHtml) };
    };
  if (/myworkdayjobs\.com$/.test(u.host)) {
    const tenant = u.host.split('.')[0];
    const s = seg.filter((x) => !/^[a-z]{2}-[A-Z]{2}$/.test(x));
    const site = s[0];
    const rest = '/' + s.slice(1).join('/').replace(/\/apply.*$/, '');
    if (site && s[1] === 'job')
      return async () => {
        const j = await getJSON(`https://${u.host}/wday/cxs/${tenant}/${site}${rest}`);
        return { description: htmlToText(j.jobPostingInfo?.jobDescription) };
      };
  }
  return null;
}

export const LIST_FETCHERS = { simplify, speedyapply, early_career_radar: earlyCareerRadar, hn };
export { log };
