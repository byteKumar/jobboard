# FreshRoles (working name)

A tech job board with no sign-up. Every 2 hours it reads public company career boards, keeps
software, data, AI/ML and DevOps/infra roles in the US and Canada, tags them, and publishes a
static site where people filter by field, level, workplace, location, years asked, pay, visa
sponsorship and clearance. Apply links go straight to the company.

## How it works

```
GitHub Actions, every 2 hours (.github/workflows/scrape.yml)
  scraper/run.js
    data/boards.json      ~3,600 boards: Greenhouse, Ashby, Lever, Workday (1/4 per run), Oracle
    + public lists        Simplify new-grad + internships, speedyapply, Early Career Radar, HN
    -> keep tech titles, US / Canada / unknown location, posted in the last 30 days
    -> dedupe (company's own board beats a list's copy)
    -> tag by rules (scraper/classify.js): field, level, years, pay, workplace, sponsorship, clearance
    -> company H-1B filings from data/h1b.json (US DOL LCA data)
    -> site/data/jobs.json
  deploy site/ to GitHub Pages
```

No database: the live site's `jobs.json` is the state. Each run reads it back (`PREV_URL`) to keep
first-seen dates, tags of jobs whose description was already read, and jobs on boards that weren't
read this run (the other Workday groups, or a board that failed).

Most of the scraping code comes from the `hunt` project (`~/Developer/hunt/engine`).

## Commands

```bash
npm test                      # classifier tests
npm run scrape                # full scrape into site/data/jobs.json (10-20 min)
SOURCES=greenhouse,simplify LIMIT_BOARDS=20 npm run scrape   # quick test
npm run serve                 # http://localhost:8080
npm run discover              # refresh data/boards.json from the Simplify lists
```

## Deploy (GitHub Pages)

1. Push this repo to GitHub (public repo, or a paid plan for Pages on a private one).
2. Settings -> Pages -> Source: GitHub Actions.
3. Actions -> Scrape and deploy -> Run workflow.
4. Settings -> Secrets and variables -> Actions -> Variables: add `SITE_URL` = the Pages URL
   (e.g. `https://<user>.github.io/jobboard`), so later runs keep state.

## The 2-hour timer

GitHub's own schedule is best effort: in the first week it ran every 7-12 hours, not every 2.
So an outside timer (cron-job.org, free) calls GitHub's "run workflow" API every 2 hours.
GitHub's schedule stays as a backup, and any run within 80 minutes of the last update is
skipped, so the two never double up.

1. **Token** (GitHub -> Settings -> Developer settings -> Fine-grained tokens -> Generate new):
   name `jobboard timer`, Repository access: Only select repositories -> `jobboard`,
   Permissions -> Repository -> Actions: Read and write. Nothing else.
2. **cron-job.org** -> Create cronjob:
   - URL: `https://api.github.com/repos/byteKumar/jobboard/actions/workflows/scrape.yml/dispatches`
   - Schedule: every 2 hours (Custom: minute `0`, every 2nd hour)
   - Advanced -> Request method: `POST`
   - Headers: `Authorization: Bearer <token>`, `Accept: application/vnd.github+json`,
     `X-GitHub-Api-Version: 2022-11-28`, `Content-Type: application/json`
   - Request body: `{"ref":"main"}`
   - Test run: GitHub answers `204 No Content` and a run appears under Actions.

When the token expires, make a new one and paste it into the same cron job.

## Files

| Path | What |
| --- | --- |
| `scraper/fetchers.js` | one fetcher per ATS and per list (from hunt) |
| `scraper/http.js` | polite fetch: robots.txt, per-host pacing, Workday backoff (from hunt) |
| `scraper/classify.js` | rule-based tags; pinned by `test/classify.test.js` |
| `scraper/run.js` | one scrape, writes `site/data/jobs.json` |
| `scripts/discover-boards.js` | grows `data/boards.json` from job links in the Simplify lists |
| `data/h1b.json` | software H-1B LCA filings per employer (DOL FY2025 Q4 + FY2026 Q3) |
| `site/` | static front end, no build step |
