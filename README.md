# FreshRoles (working name)

A tech job board with no sign-up. Every 2 hours it reads public company career boards, keeps
software, data, AI/ML and DevOps/infra roles in the US and Canada, tags them, and publishes a
static site where people filter by field, level, workplace, location, years asked, pay, visa
sponsorship and clearance. Apply links go straight to the company.

## How it works

```
GitHub Actions, every 2 hours (.github/workflows/scrape.yml)
  scraper/run.js
    data/boards.json      ~3,600 boards: Greenhouse, Ashby, Lever, Workday (1 of 4 groups per run, in turn), Oracle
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
npm test                      # classifier, Workday backoff and group-rotation tests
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

GitHub's own schedule is best effort: in the first week it ran every 7-12 hours, not every 2
(about 1 in 4.5 of the 2-hourly slots, 20 minutes to 2 hours late). So an outside timer
(cron-job.org, free) calls GitHub's "run workflow" API every 2 hours. GitHub's schedule stays as a
backup and asks every 30 minutes, to get more chances. Any run within 90 minutes of the last update
stops after a 10-second check, so the clocks never double up and the site still updates about every
2 hours.

A run that finds the live data more than 150 minutes old shows a **Missed refresh** warning on its
page under Actions. A few of these mean GitHub's schedule filled a gap; one on most runs means the
outside timer has stopped (see "When runs stop coming every 2 hours" below).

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

When the token expires, make a new one and paste it into the same cron job. Put the expiry date in
the cron job's title so it's easy to see, and in the job's settings turn on the failure emails
(cron-job.org can also switch a job off by itself after many failures, and emails when it does).

### When runs stop coming every 2 hours

Check whether the timer's calls arrive at all. Every call it makes shows up as a `workflow_dispatch`
run, even one that skips because the site is fresh:

```bash
gh run list --workflow scrape.yml --event workflow_dispatch --limit 5
```

No recent runs there means GitHub is refusing the calls, or they aren't being sent. Open the job on
cron-job.org -> **History** and look at the status of the latest attempts:

| Status | Cause | Fix |
| --- | --- | --- |
| no attempts | the job is switched off, or was never saved after the test run | switch it on / create it as above |
| 401 | token wrong, expired or deleted, or the header lacks `Bearer ` | new token (step 1), paste into the header |
| 403 | token lacks Actions: Read and write | edit the token's permissions |
| 404 | token doesn't include the `jobboard` repo, or the URL has a typo | edit the token's repository access; copy the URL above |
| 422 | body or headers wrong | body exactly `{"ref":"main"}`, method `POST`, `Content-Type: application/json` |
| 204 | working | the run is under Actions -> Scrape and deploy |

To test a token from your own terminal (this starts a real run, which skips if the site is fresh):

```bash
printf 'Token: '; read -rs TOKEN; echo; curl -i -X POST -H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json" -H "X-GitHub-Api-Version: 2022-11-28" https://api.github.com/repos/byteKumar/jobboard/actions/workflows/scrape.yml/dispatches -d '{"ref":"main"}'; unset TOKEN
```

`HTTP/2 204` means the token works.

## Workday from GitHub's runners

Workday's servers sit behind Cloudflare, which answers most of the scraper's requests with HTTP 429,
often from a run's very first request. From the first run (2026-11-23) to 2026-11-29 each run read
0 to about 45 of its ~416 Workday boards. It isn't the pace or the network: on 2026-11-29, from a
home connection, the scraper's exact request from Node got 429 and the same request from `curl`
10 seconds later got 200. Cloudflare is turning away the scraper's HTTP client itself. Getting around
that would mean disguising the client, which this project doesn't do.

So the scraper keeps its Workday traffic small: requests 1.2 s apart across all tenants, backoff of
15 s, 30 s, 60 s, 120 s on a 429 (5 minutes in all per run), and no more Workday requests for the rest
of the run once Workday refuses every request or the 5 minutes are spent. Before 2026-11-29 every
remaining board still sent one request after that, which picked up a few more boards for about 400
more refused requests a run. Workday jobs still come in through the public lists (Simplify and
others) when those link them.

## Files

| Path | What |
| --- | --- |
| `scraper/fetchers.js` | one fetcher per ATS and per list (from hunt) |
| `scraper/http.js` | polite fetch: robots.txt, per-host pacing, Workday backoff (from hunt); pinned by `test/workday.test.js` |
| `scraper/classify.js` | rule-based tags; pinned by `test/classify.test.js` |
| `scraper/run.js` | one scrape, writes `site/data/jobs.json` |
| `scripts/discover-boards.js` | grows `data/boards.json` from job links in the Simplify lists |
| `data/h1b.json` | software H-1B LCA filings per employer (DOL FY2025 Q4 + FY2026 Q3) |
| `site/` | static front end, no build step |
