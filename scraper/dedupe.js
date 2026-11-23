// Copied from hunt/engine/screen.js and db.js: keys that spot the same job across sources.
export const normTitle = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const ROMAN = { i: '1', ii: '2', iii: '3', iv: '4' };
const FILLER = new Set(['the', 'and', 'of', 'for', 'a', 'an', 'in', 'to', 'team', 'role']);
/** Order-free title key so "Software Engineer I (Backend, Growth)" == "Software Engineer 1 - Backend - Growth". */
export function titleKey(title) {
  return [...new Set(normTitle(title).split(' ').map((w) => ROMAN[w] || w).filter((w) => w && !FILLER.has(w)))].sort().join(' ');
}

export function canonUrl(u) {
  try {
    const x = new URL(u);
    for (const k of [...x.searchParams.keys()]) if (/^(utm_|ref|source|src|gh_src|lever-)/i.test(k)) x.searchParams.delete(k);
    // "/en-US/" locale segments (Workday, Oracle) don't change the job.
    const p = x.pathname.replace(/\/[a-z]{2}-[a-z]{2}(?=\/)/gi, '');
    return (x.host.replace(/^www\./, '') + p.replace(/\/(apply|application)\/?$/, '').replace(/\/$/, '') + x.search).toLowerCase();
  } catch {
    return String(u).toLowerCase();
  }
}
