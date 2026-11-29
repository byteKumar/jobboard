// Copied from hunt/engine/util.js (log, company/HTML helpers, US location check, pool).
export const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

export function localDate(d = new Date()) {
  const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return z.toISOString().slice(0, 10);
}

const SUFFIX = /\b(inc|llc|llp|lp|ltd|corp|corporation|co|company|incorporated|technologies|technology|holdings|group|the|plc|labs?)\b/g;

/** Normalize a company name for matching across sources. */
export function normCompany(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/[.,'’]/g, '')
    .replace(SUFFIX, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function htmlToText(html) {
  if (!html) return '';
  let s = String(html);
  // Greenhouse double-escapes its content.
  if (/&lt;\w/.test(s)) s = decodeEntities(s);
  s = s
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h\d|tr|ul|ol)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, ' ');
  return decodeEntities(s)
    .replace(/[ \t ]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

export function decodeEntities(s) {
  return String(s)
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

export const US_STATES = 'AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC';
// Place names are case-insensitive; state codes must be upper case after a comma or start ("Austin, TX", "US-CA").
const US_NAME_RE = /\b(united states|usa|u\.s\.a?\.?|america|remote[- ]?us|us[- ]remote|new york|nyc|san francisco|seattle|boston|austin|chicago|los angeles|bay area|silicon valley|mountain view|palo alto|sunnyvale|san jose|santa clara|menlo park|redmond|bellevue|cambridge, ?ma|washington,? d\.?c\.?|atlanta|denver|pittsburgh|philadelphia|miami|dallas|houston|san diego|portland|raleigh|salt lake|minneapolis|detroit|nashville|phoenix|irvine|jersey city)\b/i;
// Full state names after a comma ("Fort Worth, Texas"). Only after a comma, so "Georgia" the country isn't caught.
const US_STATE_NAME_RE = /,\s*(alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|florida|georgia|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new hampshire|new jersey|new mexico|new york|north carolina|north dakota|ohio|oklahoma|oregon|pennsylvania|rhode island|south carolina|south dakota|tennessee|texas|utah|vermont|virginia|washington|west virginia|wisconsin|wyoming)\b/i;
const US_CODE_RE = new RegExp(`(?:^|[,(/;|]\\s*|\\bUS-)(?:${US_STATES})\\b|\\bUS\\b`);
const NON_US_RE = /\b(canada|toronto|vancouver|montreal|ontario|british columbia|alberta|quebec|calgary|ottawa|waterloo, ?on|london|uk|united kingdom|england|ireland|dublin|germany|berlin|munich|france|paris|india|bangalore|bengaluru|hyderabad|pune|chennai|gurgaon|gurugram|noida|karnataka|mumbai|delhi|kolkata|ahmedabad|serbia|belgrade|croatia|saudi|riyadh|egypt|kenya|nigeria|south africa|pakistan|bangladesh|sri lanka|new zealand|chile|costa rica|ukraine|lithuania|estonia|hungary|budapest|greece|turkey|istanbul|frankfurt|hamburg|edinburgh|manchester|ho chi minh|hanoi|manila|jakarta|bangkok|kuala lumpur|singapore|japan|tokyo|china|shanghai|beijing|shenzhen|hong kong|australia|sydney|melbourne|israel|tel aviv|netherlands|amsterdam|poland|warsaw|krakow|spain|madrid|barcelona|mexico|brazil|são paulo|sao paulo|argentina|colombia|korea|seoul|taiwan|taipei|switzerland|zurich|zürich|geneva|sweden|stockholm|denmark|copenhagen|norway|finland|italy|milan|portugal|lisbon|romania|czech|prague|austria|vienna|belgium|philippines|vietnam|malaysia|indonesia|thailand|uae|dubai|emea|apac|latam|morocco|maroc|casablanca|kfar saba|herzliya|haifa|buenos aires|bulgaria|sofia|bucharest|guadalajara|monterrey|doha|qatar|lagos|nairobi|cape town|johannesburg|bogot[aá]|medell[ií]n|uruguay|montevideo|cluj|iasi|wroclaw|gdansk|kyiv|kiev|tallinn|riga|vilnius|zagreb|ljubljana|bratislava|porto|seville|toulouse|munich|cologne|stuttgart|rotterdam|eindhoven|antwerp|brussels|luxembourg|oslo|helsinki|reykjavik|global)\b|,\s*(CH|FR|GB|IE|SG|JP|CN|AU|NL|PL|ES|MX|BR|KR|TW|SE|ON|BC|QC|AB)\s*$/i;
// No trailing CA / DE / IN above: "Cupertino, CA", "Wilmington, DE" and "Indianapolis, IN" are US
// states, not Canada / Germany / India (those are caught by name; Canadian provinces by code).

/** true / false / null (unknown). Any US location in a multi-location string counts as US. */
export function isUS(location) {
  const parts = String(location || '').split(/\s*[;|]\s*|\n/).filter((s) => s.trim());
  if (!parts.length) return null;
  const one = (l) => (US_NAME_RE.test(l) || US_STATE_NAME_RE.test(l) ? true : NON_US_RE.test(l) ? false : US_CODE_RE.test(l) ? true : null);
  const v = parts.map(one);
  // Any US place wins; otherwise any non-US place decides it ("Serbia; Croatia; Munich" is not US).
  return v.includes(true) ? true : v.includes(false) ? false : null;
}

/**
 * Which Workday group a run reads: the one after the last run's, so every group gets its turn
 * however far apart the runs are. Picking it from the clock (one group per 2-hour slot) read only
 * groups 1 and 4 from 2026-11-27 to 11-29, when runs came about 9 hours apart.
 */
export function nextWorkdayGroup(prevGroup, slices, now = Date.now()) {
  if (Number.isInteger(prevGroup) && prevGroup >= 0) return (prevGroup + 1) % slices;
  return Math.floor(now / (2 * 3600e3)) % slices; // no earlier run on record: fall back to the clock
}

export async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k], k);
      }
    })
  );
  return out;
}

