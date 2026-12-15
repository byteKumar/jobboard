// Rule-based tagging, no AI: field, level, years of experience, workplace, country, salary,
// sponsorship and clearance flags. Every function here is pure so test/classify.test.js can pin it.
import { isUS } from './util.js';

/* ---------------- field (from the title) ---------------- */

const T = (s) => new RegExp(s, 'i');
const FIELD_RULES = {
  ai: T(String.raw`\b(machine learning|ml|ai|a\.i\.|artificial intelligence|deep learning|llms?|nlp|natural language|computer vision|genai|generative|applied scientist|research (scientist|engineer)|mlops|perception|reinforcement learning|inference|model (training|evaluation)|ai\/ml|ml\/ai)\b`),
  data: T(String.raw`\b(data (engineer|engineering|scientist|science|analyst|analytics|platform|infrastructure|architect|developer|specialist)|analytics engineer|business intelligence|bi (developer|engineer|analyst)|database (engineer|developer|administrator)|dba|etl|data warehouse|quantitative (analyst|researcher|developer)|quant (researcher|developer|analyst)|decision scien|analytics)\b`),
  infra: T(String.raw`\b(devops|dev ops|site reliability|sre|platform engineer|infrastructure|cloud (engineer|architect|developer|operations)|network engineer|security engineer|cyber ?security|appsec|application security|production engineer|release engineer|build engineer|reliability engineer|systems administrator|sysadmin|kubernetes|observability|devsecops|detection engineer)\b`),
  swe: T(String.raw`\b(software|developer|programmer|swe|sde|full[- ]?stack|front[- ]?end|back[- ]?end|mobile|ios|android|web (engineer|developer)|forward deployed|founding engineer|member of technical staff|mts|product engineer|platform engineer|firmware|embedded|qa engineer|quality assurance engineer|test engineer|sdet|automation engineer|game (developer|programmer|engineer)|engineer, (backend|frontend|product|platform|growth|payments|api)|solutions engineer|implementation engineer|integration engineer|tools engineer|graphics engineer|compiler|kernel)\b`),
};
// "Engineer" alone counts as software unless the title names another kind of engineering.
const PLAIN_ENGINEER = /\bengineer(ing)?\b/i;
const NOT_SOFTWARE = /\b(mechanical|electrical|civil|chemical|hardware|manufacturing|process|structural|facilit(y|ies)|hvac|field service|rf|analog|asic|fpga|optical|photonics|materials|environmental|petroleum|biomedical|industrial|maintenance|construction|technician|mechatronics|thermal|silicon|chip|circuit|fluids?|certification engineer|mission reliability|cmm|cnc|plc|product design engineer|design engineer|\bcad\b|field applications? engineer|physical design|design verification|soc design|loads|stress|airframe|flight test|vehicle dynamics|launch|test pilot|propulsion|avionics|power|substation|geotechnical|aerospace|packaging|validation engineer|quality engineer|supplier|reliability engineer,? (mechanical|electrical)|sales|pre-?sales|customer success|support engineer|recruit)/i;
const NOT_TECH = /\b(recruit(er|ing)|talent acquisition|sourcer|account executive|sales (manager|representative|development)|marketing|legal|counsel|paralegal|attorney|accountant|accounting|payroll|nurse|physician|pharmac|teacher|driver|warehouse|cashier|barista|cook|chef|server|retail|store manager|office manager|executive assistant|administrative assistant|receptionist|hr (generalist|business partner)|people partner|copywriter|content writer|social media|graphic designer|customer service|call center)\b|\bearn \$|recording videos|research participants?|\b(pathologist|radiologist|dermatologist|physician|tutor|annotator|ai trainer|rater|transcriptionist)s?\b|freelance (writer|expert|editor)|(writing|domain|subject[- ]matter) expert\b/i;

const HARDWARE_ROLE = /\b(mechanical|electrical|civil|chemical|structural|hvac|thermal|optical|analog|manufacturing|process|facilities|power|hardware|mechatronics)\s+(design\s+)?engineer/i; // not "test" or "controls": often software roles

export function fieldsOf(title) {
  const t = String(title || '');
  if (!t || NOT_TECH.test(t)) return [];
  const out = Object.keys(FIELD_RULES).filter((k) => FIELD_RULES[k].test(t));
  // "Engineering Manager", "Engineer II, Payments": software unless it names another engineering.
  if (!out.length && PLAIN_ENGINEER.test(t) && !NOT_SOFTWARE.test(t)) out.push('swe');
  // A software title that also names hardware ("Embedded Software Engineer, Power") stays software.
  if (out.length === 1 && out[0] === 'swe' && NOT_SOFTWARE.test(t) && !/\b(software|developer|firmware)\b/i.test(t)) return [];
  // A hardware discipline named as the job ("Electrical Engineer, Data Center Infrastructure", "Mechanical Engineer - AI
  // Rack Scale Systems") isn't a software role even when the team name says infrastructure or AI.
  if (HARDWARE_ROLE.test(t) && !/\b(software|firmware|developer|programmer|machine learning|ml engineer|data (engineer|scientist)|sre|devops)\b/i.test(t)) return [];
  // "Data Analyst Intern" at a non-tech place is still a data role; "analytics" alone needs a tech-ish noun.
  if (out.includes('data') && /^\s*analytics\s*$/i.test(t)) return [];
  return out;
}

/* ---------------- level ---------------- */

const INTERN = /\b(intern|interns|internship|co-?op|summer (20\d\d|associate|analyst)|apprentice(ship)?|externship|placement student|working student)\b/i;
// Phrases that only a new-grad posting uses. They win over any seniority word in the title.
// "Campus" counts only as "campus hire" or "campus recruiting", not "Campus Security".
const NEW_GRAD = /\b(new ?grad(uate)?|(university|campus|college) (grad(uate)?s?|hires?|hiring|recruit(ing|ment)?)\b|recent grad(uate)?|graduate (engineer|developer|program|software)|early[- ]career|entry[- ]level|20(2[6-8]) (start|grad)|class of 20\d\d)/i;
// Weaker entry hints: a rank word beats them, so "Senior Software Engineer I" is senior.
const ENTRY_HINT = /\b(junior|jr\.?|associate (software|data|engineer|developer|machine|ml|ai|security|cloud)|(engineer|developer|scientist|analyst) (i|1)\b|level (i|1)\b|rotational|residency|fellowship)/i;
// Rank words that outrank an entry hint. "Member of Technical Staff" is a generic title, not a rank.
const SENIOR_RANK = /\b(senior|sr|(?<!technical )staff|principal|lead|distinguished)\b/i;
const SENIOR = /\b(senior|sr\.?|staff|principal|lead|leader|manager|director|head of|vp|vice president|architect|distinguished|fellow|chief|expert|(engineer|developer|scientist) (iii|iv|v|3|4|5)\b|tech lead)/i;
const MID = /\b((engineer|developer|scientist|analyst) (ii|2)\b|mid[- ]level|intermediate)/i;
// A ladder that starts at the entry rung: "Software Engineer 1/2/3", "Engineer (I-III)", "Developer 1 or 2",
// "Levels 1–2", "Junior to Senior". The posting spans levels, so the rung numbers say nothing on their own.
const RUNG_SEP = String.raw`\s*(?:\/|-|–|—|&|,|\bor\b|\bto\b)\s*`;
const ENTRY_LADDER = new RegExp(
  String.raw`(?<=\b(?:engineer|developer|programmer|scientist|analyst|levels?)\s*\(?\s*)(?:i|1)(?:${RUNG_SEP}(?:ii|iii|iv|v|2|3|4|5)\b)+` +
    String.raw`|\bjunior(?:${RUNG_SEP}(?:mid(?:[- ]level)?|intermediate|senior)\b)+`,
  'gi',
);

const byYears = (years) => (years <= 2 ? 'entry' : years <= 5 ? 'mid' : 'senior');

/**
 * Minimum years of experience the posting asks for, or null.
 * Reads the first "N+ years" that is about experience, preferring text after a requirements heading.
 */
export function yearsOf(text) {
  if (!text) return null;
  const s = String(text).replace(/\s+/g, ' ');
  const head = s.search(/(minimum|basic|required|key)? ?qualifications|requirements|what you('ll)? (need|bring)|you (have|bring|will need)|about you|who you are/i);
  const scan = (str) => {
    const re = /(?:(?:at least|minimum(?: of)?|min\.?)\s+)?(\d{1,2})(?:\.\d)?\s*(?:\+|plus)?\s*(?:(?:-|–|to)\s*(\d{1,2})\s*)?(?:\+\s*)?(?:years?|yrs?)(?:['’]s?)?\b(?![- ]old)([^.;\n]{0,80})/gi;
    for (const m of str.matchAll(re)) {
      const n = +m[1];
      const ctx = m[3] || '';
      const before = str.slice(Math.max(0, m.index - 60), m.index);
      if (n > 20) continue;
      if (/(company|founded|history|anniversary|old|age|in business|warranty|retention|vesting|years? ago|track record of \d+|over the (next|past))/i.test(ctx + before)) continue;
      if (/experience|professional|industry|working|developing|building|engineering|software|related|relevant|hands[- ]on|in (a|an|the)? ?\w+ (role|position|environment)|with /i.test(ctx) || /experience (of|with)?\s*$/i.test(before)) return n;
    }
    return null;
  };
  return (head >= 0 ? scan(s.slice(head)) : null) ?? scan(s);
}

/** intern | entry | mid | senior */
export function levelOf(title, years, list) {
  const raw = String(title || '');
  if (INTERN.test(raw) || list === 'intern') return 'intern';
  // Read a ladder's rungs out of the title, then judge the rest of it.
  const t = raw.replace(ENTRY_LADDER, ' ');
  const ladder = t !== raw;
  if (NEW_GRAD.test(t)) return 'entry';
  if (SENIOR_RANK.test(t)) return 'senior';
  // A ladder that starts at the entry rung: the years asked decide, else it is open at the entry rung.
  if (ladder) return years != null ? byYears(years) : 'entry';
  if (ENTRY_HINT.test(t)) return 'entry';
  if (SENIOR.test(t)) return 'senior';
  if (MID.test(t)) return years != null && years >= 6 ? 'senior' : 'mid';
  if (years != null) return byYears(years);
  if (list === 'newgrad') return 'entry';
  return 'mid'; // plain "Software Engineer" with no years stated: shown under mid and as "years not stated"
}

/* ---------------- workplace and country ---------------- */

export function workplaceOf(p) {
  const w = String(p.workplace || '').toLowerCase();
  const loc = `${p.location || ''} ${p.title || ''}`;
  if (/remote/.test(w) || /\bremote\b/i.test(loc)) return 'remote';
  if (/hybrid/.test(w) || /\bhybrid\b/i.test(loc)) return 'hybrid';
  return 'onsite';
}

const CANADA = /\b(canada|toronto|vancouver|montr[eé]al|ontario|british columbia|alberta|quebec|calgary|ottawa|waterloo|edmonton|winnipeg|halifax)\b|,\s*(ON|BC|QC|AB|MB|NS)\b/i;
/** 'us' | 'ca' | 'other' | null (unknown). A posting open in several countries can be US. */
export function countryOf(location) {
  const us = isUS(location);
  if (us === true) return 'us';
  if (CANADA.test(location || '')) return 'ca';
  if (us === false) return 'other';
  if (/^\s*remote\s*$/i.test(location || '')) return null;
  return null;
}

/* ---------------- salary ---------------- */

const num = (s) => {
  const t = String(s).replace(/[$,\s]/g, '');
  return /k$/i.test(t) ? parseFloat(t) : parseFloat(t) / 1000;
};
/** [minK, maxK] yearly USD in thousands, or null. Hourly pay is turned into yearly (x 2080). */
export function salaryOf(text) {
  if (!text) return null;
  const s = String(text);
  const hourly = s.match(/\$\s?(\d{2,3}(?:\.\d{1,2})?)\s*(?:-|–|—|to)\s*\$?\s?(\d{2,3}(?:\.\d{1,2})?)\s*(?:\/|per|an|a)\s*(?:hr|hour)/i);
  if (hourly) {
    const a = +hourly[1] * 2.08, b = +hourly[2] * 2.08;
    if (a >= 25 && b >= a) return [Math.round(a), Math.round(b)];
  }
  const re = /\$\s?(\d{2,3}(?:,\d{3})+(?:\.\d\d)?|\d{2,3}(?:\.\d+)?\s?[kK])\s*(?:USD|\/\s?(?:yr|year))?\s*(?:-|–|—|to)\s*(?:USD\s*)?\$?\s?(\d{2,3}(?:,\d{3})+(?:\.\d\d)?|\d{2,3}(?:\.\d+)?\s?[kK])/g;
  for (const m of s.matchAll(re)) {
    const a = num(m[1]), b = num(m[2]);
    if (a >= 30 && a <= 1000 && b >= a && b <= 1500) return [Math.round(a), Math.round(b)];
  }
  return null;
}

/* ---------------- sponsorship and clearance ---------------- */

// Refusal phrases come from hunt's screen.js, which was tuned on real postings.
const REFUSALS = [
  /\b(?:not|n['’]t)\s+(?:be\s+)?able\s+to\s+(?:offer|provide|support|sponsor)\b/i, // "We are not able to sponsor visas" (Roku)
  /(?:not|unable to|cannot|can ?not|won['’]?t|will not|do(?:es)? not|are not able to)\s+(?:be\s+able\s+to\s+)?(?:offer|provide|support|sponsor)\s+(?:any\s+)?(?:employment\s+|work\s+|immigration\s+|h-?1b\s+)?(?:visa\s+)?(?:sponsorship|sponsor)/i,
  /(?:not|unable to|cannot|won['’]?t|will not|do(?:es)? not)\s+sponsor/i,
  /not\s+(?:be\s+)?eligible\s+for\s+(?:\w+\s+){0,3}(?:visa|immigration|h-?1b)?\s*sponsorship/i,
  /(?:visa|immigration|h-?1b|employment)\s+sponsorship\s+(?:is\s+)?(?:not|unavailable|isn['’]t)\b(?!\s+(?:required|needed))/i,
  /\bno\s+(?:visa\s+|h-?1b\s+|immigration\s+)?sponsorship\b/i,
  /without\s+(?:the\s+need\s+for\s+|requiring\s+|need\s+of\s+)?(?:current\s+or\s+future\s+|now\s+or\s+in\s+the\s+future\s+)?(?:employer\s+|visa\s+|immigration\s+)?sponsorship/i,
  /(?:now\s+or\s+in\s+the\s+future|currently\s+or\s+in\s+the\s+future)[^.]{0,40}(?:require|need)[^.]{0,30}sponsorship/i,
  /\b(?:opt|cpt|stem opt)\b[^.]{0,40}\bnot\s+(?:be\s+)?(?:accepted|eligible|supported|considered)/i,
  // "may not be able to employ candidates with certain visa categories, or support future F-1 or H-1B sponsorship" (Roblox)
  /\bmay\s+not\s+be\s+able\s+to\s+(?:employ|hire|support|sponsor|offer|provide)[^\n]{0,200}?(?:sponsorship|h-?1b|visa)/i, // spans "U.S." periods
];
const OFFERS = /(?:visa|h-?1b|immigration)\s+sponsorship\s+(?:is\s+)?(?:available|provided|offered|supported)|(?:we|will|can|able to|happy to|open to)\s+(?:provide\s+|offer\s+)?sponsor(?:ship)?\s+(?:visas?|h-?1b|work)|sponsorship\s+(?:is\s+)?available|offers?\s+(?:visa\s+|h-?1b\s+)?sponsorship/i;
// Export control that needs U.S.-person status (SpaceX, Planet, Relativity, Kairos Power). Not generic
// "comply with export control laws" boilerplate.
const EXPORT_CONTROL = /\bITAR\b|\bU\.?\s?S\.?\s+persons?\b|export[- ]controlled\s+(?:information|data|technology|items)|10\s+CFR\s+(?:Part\s+)?810|export\s+regulations,?\s+(?:the\s+)?applicant\s+must/i;
const CLEARANCE = /\b(security clearance|secret clearance|top secret|ts\/sci|ts\/ sci|clearance (is )?required|active clearance|dod clearance|public trust clearance|(?:ci|full[- ]scope|lifestyle) polygraph|polygraph (?:exam|examination|is required|required)|u\.?\s?s\.?\s+citizen(ship)?\s+(is\s+)?(required|is a requirement)|must\s+(be\s+)?(a\s+)?u\.?\s?s\.?\s+citizens?|requires?\s+u\.?\s?s\.?\s+citizenship|only u\.?s\.? citizens)/i;

/** 'yes' | 'no' | null from the posting text and any list flag. */
export function sponsorshipOf(text, listFlag = '') {
  if (/does not offer|citizenship/i.test(listFlag)) return 'no';
  const t = String(text || '');
  if (REFUSALS.some((r) => r.test(t))) return 'no';
  if (/offers sponsorship/i.test(listFlag)) return 'yes';
  if (OFFERS.test(t)) return 'yes';
  return null;
}

export function clearanceOf(text, listFlag = '') {
  const t = String(text || '');
  return /citizenship/i.test(listFlag) || CLEARANCE.test(t) || EXPORT_CONTROL.test(t);
}

/* ---------------- skills (for search only) ---------------- */

const SKILLS = {
  python: /\bpython\b/i, java: /\bjava\b(?!script)/i, javascript: /\bjavascript\b/i, typescript: /\btypescript\b/i,
  go: /\b(golang|go \(golang\)|in go\b|go,|, go\b)/i, rust: /\brust\b/i, 'c++': /\bc\+\+/i, 'c#': /\bc#|\.net\b/i, kotlin: /\bkotlin\b/i,
  swift: /\bswift\b/i, scala: /\bscala\b/i, ruby: /\bruby\b/i, php: /\bphp\b/i, sql: /\bsql\b/i, react: /\breact\b/i,
  node: /\bnode(\.js)?\b/i, aws: /\baws\b|amazon web services/i, gcp: /\bgcp\b|google cloud/i, azure: /\bazure\b/i,
  kubernetes: /\bkubernetes\b|\bk8s\b/i, docker: /\bdocker\b/i, terraform: /\bterraform\b/i, spark: /\bspark\b/i,
  kafka: /\bkafka\b/i, airflow: /\bairflow\b/i, snowflake: /\bsnowflake\b/i, dbt: /\bdbt\b/i, pytorch: /\bpytorch\b/i,
  tensorflow: /\btensorflow\b/i, llm: /\bllms?\b|large language model/i, postgres: /\bpostgres(ql)?\b/i,
  tableau: /\btableau\b/i, 'power bi': /\bpower ?bi\b/i, linux: /\blinux\b/i, graphql: /\bgraphql\b/i, ios: /\bios\b/i, android: /\bandroid\b/i,
};
export function skillsOf(text) {
  const t = String(text || '');
  return Object.keys(SKILLS).filter((k) => SKILLS[k].test(t));
}
