/**
 * Reads a customer's reply into facts with keyword and date rules (English, Hinglish, Hindi).
 * A port of ml/relay_ml/keywords.py and dates.py; fixtures/reply-parity.json is checked by both
 * test suites, so the two cannot drift apart. It never chooses an action: see replies.ts.
 */
export const REPLY_LABELS = [
  'promise_to_pay',
  'opt_out',
  'already_paid',
  'dispute',
  'new_method',
] as const;
export type ReplyLabel = (typeof REPLY_LABELS)[number];
export type ReplyFacts = { labels: ReplyLabel[]; promisedOn?: string };
/** `today` is a calendar date (YYYY-MM-DD) in the merchant's time zone. */
export type ReplyReader = { version: string; read: (text: string, today: string) => ReplyFacts };
/** Asked only when the rules find nothing. Its answer is untrusted until ReplyDesk checks it. */
export type BackupReader = {
  version: string;
  read: (text: string, today: string) => Promise<unknown>;
};

// JavaScript's \b only knows Latin letters, so word edges are spelled out.
const L = '(?<![\\p{L}\\p{N}_])';
const R = '(?![\\p{L}\\p{N}_])';
const words = (latin: string, other = '') =>
  new RegExp(`${L}(?:${latin})${R}${other ? `|${other}` : ''}`, 'iu');

const PATTERNS: Record<ReplyLabel, RegExp> = {
  opt_out: words(
    "stop|unsubscribe|don'?t (?:message|contact|call|text)|do not (?:message|contact|call)" +
      '|(?:message|msg|call|contact) mat|mat (?:karo|bhejo|bhejna)|band kar(?:o|do|dijiye)?|pareshan',
    'मत (?:करो|भेजो)|बंद कर',
  ),
  already_paid: words(
    'already (?:paid|done)|have paid|(?:payment|paise|paisa|bill) (?:is )?(?:done|ho gaya|ho gaye|kar diya|bhar diya|de diya)' +
      '|pay kar diya|kar diya hai|cut ho gaya|debited|deducted',
    'कर दिया|कट गए|कट गया',
  ),
  dispute: words(
    "wrong|incorrect|refund|fraud|scam|cancel+ed|never (?:signed|subscribed)|not (?:mine|my)|did(?:n'?t| not) (?:order|subscribe|sign)" +
      '|galat|nahi liya|nahi li|kyun? kata|do baar|twice',
    'गलत|नहीं लिया',
  ),
  new_method: words(
    '(?:new|different|another|other|change|update|naya|dusra|doosra) (?:my |the )?(?:card|account|upi|method|bank)' +
      '|(?:card|upi|account) (?:change|update|badal)|link bhej|send (?:me )?(?:the |a )?link',
    'नया कार्ड',
  ),
  promise_to_pay: words(
    "will pay|i'?ll pay|pay (?:by|on|tomorrow|tonight|next)|paying|can pay|kar (?:dunga|dungi|doonga|doongi|denge|deta hu|deti hu)" +
      '|de (?:dunga|dungi|denge)|bhar (?:dunga|dungi)|salary|after|ke baad|tak',
    'कर दूंगा|कर दूंगी|दे दूंगा',
  ),
};

const WEEKDAYS = [
  'mon(?:day)?|somvaa?r|सोमवार',
  'tue(?:s|sday)?|mangalvaa?r|मंगलवार',
  'wed(?:nesday)?|budhvaa?r|बुधवार',
  'thu(?:rs|rsday)?|guruvaa?r|गुरुवार',
  'fri(?:day)?|shukravaa?r|शुक्रवार',
  'sat(?:urday)?|shanivaa?r|शनिवार',
  'sun(?:day)?|ravivaa?r|itvaa?r|रविवार',
].map((names) => words(names));
const NUMBERS: Record<string, number> = {
  ek: 1,
  one: 1,
  do: 2,
  two: 2,
  teen: 3,
  three: 3,
  char: 4,
  four: 4,
  paanch: 5,
  panch: 5,
  five: 5,
};
const DAY_COUNT = new RegExp(
  `${L}(\\d{1,2}|${Object.keys(NUMBERS).join('|')}) (?:din|days?)${R}`,
  'gu',
);
const DAY_OF_MONTH = new RegExp(
  `${L}(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:tareekh|tarikh|ko|tak)${R}|${L}(?:by|on) (?:the )?(\\d{1,2})(?:st|nd|rd|th)${R}`,
  'gu',
);
const DAY_MS = 86_400_000;
const plusDays = (today: string, days: number) =>
  new Date(Date.parse(today) + days * DAY_MS).toISOString().slice(0, 10);

function nextDayOfMonth(today: string, day: number): string | undefined {
  const [year, month] = today.split('-').map(Number) as [number, number];
  for (let ahead = 0; ahead < 3; ahead++) {
    const date = new Date(Date.UTC(year, month - 1 + ahead, day));
    if (day < 1 || date.getUTCDate() !== day) continue; // 31 February does not exist
    const candidate = date.toISOString().slice(0, 10);
    if (candidate >= today) return candidate;
  }
  return undefined;
}

/** The one future date in a promise. Two different dates, or none, give undefined. */
export function promisedDate(text: string, today: string): string | undefined {
  const t = text.toLowerCase();
  const found = new Set<string>();
  if (words('day after tomorrow|parso|parson', 'परसों').test(t)) found.add(plusDays(today, 2));
  else if (words('tomorrow|tmrw|tmr|kal|कल').test(t)) found.add(plusDays(today, 1));
  if (words('today|tonight|aaj', 'आज').test(t)) found.add(today);
  const weekday = (new Date(today).getUTCDay() + 6) % 7; // Monday is 0
  WEEKDAYS.forEach((pattern, i) => {
    if (pattern.test(t)) found.add(plusDays(today, ((i - weekday - 1 + 7) % 7) + 1));
  });
  for (const m of t.matchAll(DAY_COUNT)) found.add(plusDays(today, NUMBERS[m[1]!] ?? Number(m[1])));
  for (const m of t.matchAll(DAY_OF_MONTH)) {
    const date = nextDayOfMonth(today, Number(m[1] ?? m[2]));
    if (date) found.add(date);
  }
  return found.size === 1 ? [...found][0] : undefined;
}

export const keywordReader: ReplyReader = {
  version: 'keyword-rules-v1',
  read(text, today) {
    const labels = REPLY_LABELS.filter(
      (label) =>
        PATTERNS[label].test(text) &&
        // "kar diya" and "tak" often appear together
        !(label === 'promise_to_pay' && PATTERNS.already_paid.test(text)),
    );
    const promisedOn = labels.includes('promise_to_pay') ? promisedDate(text, today) : undefined;
    return { labels, ...(promisedOn ? { promisedOn } : {}) };
  },
};
