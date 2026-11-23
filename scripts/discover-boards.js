// Builds data/boards.json: every company career board we can read through a public ATS API.
// Seeds: hunt's hand-checked board list (if present) + every Greenhouse / Ashby / Lever / Workday
// link that appears in the Simplify new-grad and internship lists (active or not), so the board
// list grows with the companies that hire students. Run it now and then: `npm run discover`.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const OUT = path.join(ROOT, 'data/boards.json');
const SIMPLIFY = [
  'https://raw.githubusercontent.com/SimplifyJobs/New-Grad-Positions/dev/.github/scripts/listings.json',
  'https://raw.githubusercontent.com/SimplifyJobs/Summer2027-Internships/dev/.github/scripts/listings.json',
  'https://raw.githubusercontent.com/SimplifyJobs/Summer2026-Internships/dev/.github/scripts/listings.json',
];

/** Board for a job link, or null. Returns { platform, key, url }. */
export function boardOf(link) {
  let u;
  try {
    u = new URL(link);
  } catch {
    return null;
  }
  const seg = u.pathname.split('/').filter(Boolean);
  const host = u.host.toLowerCase();
  if (/(^|\.)greenhouse\.io$/.test(host)) {
    const token = seg[0] === 'embed' ? u.searchParams.get('for') : host.startsWith('boards-api') ? seg[2] : seg[0];
    if (!token || /^(embed|jobs|v1)$/.test(token)) return null;
    return { platform: 'greenhouse', key: token.toLowerCase(), url: `https://job-boards.greenhouse.io/${token}` };
  }
  if (host === 'jobs.ashbyhq.com' && seg[0]) return { platform: 'ashby', key: seg[0].toLowerCase(), url: `https://jobs.ashbyhq.com/${seg[0]}` };
  if (host === 'jobs.lever.co' && seg[0]) return { platform: 'lever', key: seg[0].toLowerCase(), url: `https://jobs.lever.co/${seg[0]}` };
  if (/\.myworkdayjobs\.com$/.test(host)) {
    const s = seg.filter((x) => !/^[a-z]{2}-[A-Z]{2}$/.test(x));
    if (!s[0] || s[0] === 'wday') return null;
    return { platform: 'workday', key: `${host}/${s[0]}`.toLowerCase(), url: `https://${host}/${s[0]}` };
  }
  return null;
}

async function main() {
  const boards = new Map(); // platform:key -> board
  const add = (company, b, from) => {
    if (!b || !company) return;
    const id = `${b.platform}:${b.key}`;
    if (!boards.has(id)) boards.set(id, { company: company.trim(), platform: b.platform, url: b.url, from });
  };

  const huntBoards = path.join(os.homedir(), 'Developer/hunt/boards.json');
  if (fs.existsSync(huntBoards)) {
    for (const b of JSON.parse(fs.readFileSync(huntBoards, 'utf8')).boards) {
      if (b.fetch && b.url) {
        const parsed = boardOf(b.url);
        if (parsed) add(b.company.replace(/\s*\(.*?\)\s*/g, ' ').trim(), parsed, 'hunt');
        else if (b.platform === 'oracle') boards.set(`oracle:${b.url}`, { company: b.company, platform: 'oracle', url: b.url, from: 'hunt' });
      }
    }
  }
  // Keep boards found by earlier runs, so a company that drops off Simplify stays covered.
  if (fs.existsSync(OUT)) for (const b of JSON.parse(fs.readFileSync(OUT, 'utf8')).boards) {
    const parsed = b.platform === 'oracle' ? null : boardOf(b.url);
    if (parsed) add(b.company, parsed, b.from);
    else if (b.platform === 'oracle') boards.set(`oracle:${b.url}`, b);
  }

  for (const url of SIMPLIFY) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      for (const x of await res.json()) add(x.company_name, boardOf(x.url), 'simplify');
    } catch (e) {
      console.log(`skipped ${url}: ${e.message}`);
    }
  }

  // Drop boards the last scrape found gone (HTTP 404): the company moved ATS or closed the board.
  let gone = 0;
  const failuresFile = path.join(ROOT, 'site/data/failures.json');
  let failures = null;
  try {
    failures = process.env.SITE_URL
      ? await (await fetch(`${process.env.SITE_URL}/data/failures.json`)).json()
      : fs.existsSync(failuresFile) ? JSON.parse(fs.readFileSync(failuresFile, 'utf8')) : null;
  } catch {
    /* no failure list yet */
  }
  for (const f of failures?.failed || []) {
    if (!/HTTP 404/.test(f.error)) continue;
    const [platform, ...rest] = f.board.split(':');
    const parsed = platform === 'oracle' ? null : boardOf(rest.join(':'));
    if (parsed && boards.delete(`${parsed.platform}:${parsed.key}`)) gone++;
  }
  if (gone) console.log(`dropped ${gone} boards that returned 404`);

  const list = [...boards.values()].sort((a, b) => a.platform.localeCompare(b.platform) || a.company.localeCompare(b.company));
  const count = {};
  for (const b of list) count[b.platform] = (count[b.platform] || 0) + 1;
  fs.writeFileSync(OUT, JSON.stringify({ generated: new Date().toISOString(), count, boards: list }, null, 1));
  console.log(`${list.length} boards`, count);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
