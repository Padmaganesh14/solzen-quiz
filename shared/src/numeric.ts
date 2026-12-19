/**
 * Numeric answers: reading what a student typed and comparing it with the answer.
 *
 * Values are compared as exact fractions, never as floating point, so 20 = 20.0 = 40/2 and
 * 0.1 + 0.2 style rounding can neither pass nor fail an answer. There is no built-in tolerance: an
 * answer must be equal unless the teacher set a tolerance for that question.
 */
import { z } from 'zod';

interface Fraction {
  n: bigint;
  d: bigint;
}

export interface NumericSpec {
  /** The right answer as the teacher wrote it, without the unit: "20", "0.75", "3/4", "1.5 × 10^3". */
  answer: string;
  /** Largest accepted difference, in the same unit. Missing: the value must be exactly equal. */
  tolerance?: string | null;
  unit?: string | null;
  /** The student has to write the unit too, and it has to be right. */
  unitRequired?: boolean | null;
}

export const MAX_NUMERIC_ANSWER = 40;
const CURRENCY = '₹$£€';
const SUPERSCRIPT = /[⁺⁻]?[⁰¹²³⁴-⁹]+/g;

/** One spelling for characters that mean the same: 10⁵ → 10^5, 2½ → 2 1/2, − → -. */
function clean(s: string) {
  return s
    .replace(SUPERSCRIPT, (p) => `^${p.normalize('NFKC')}`)
    .replace(/(\d)\s*(?=[¼-¾⅐-⅞])/g, '$1 ')
    .normalize('NFKC')
    .replace(/[\u2212\u2013]/g, '-')
    .replace(/\u2044/g, '/')
    .replace(/\s+/g, ' ')
    .trim();
}

// Commas only as digit grouping (1,000 or 1,00,000). "1,5" is not read, because it could mean 1.5 or 15.
const INT = String.raw`(?:\d{1,3}(?:,\d{2,3})*,\d{3}|\d+)`;
const NUMBER = new RegExp(String.raw`^([+-]?)\s*(?:(?:(\d+) )?(\d+) ?/ ?(\d+)|(${INT}(?:\.\d*)?|\.\d+)(?:e([+-]?\d{1,2})| ?[x×*] ?10 ?\^ ?([+-]?\d{1,2}))?)(?![\d.,/^])`, 'i');

function readNumber(s: string): { value: Fraction; length: number } | null {
  const m = NUMBER.exec(s);
  if (!m) return null;
  const sign = m[1] === '-' ? -1n : 1n;
  if (m[3] !== undefined) {
    const d = BigInt(m[4]);
    if (d === 0n) return null;
    return { value: { n: sign * (BigInt(m[2] ?? 0) * d + BigInt(m[3])), d }, length: m[0].length };
  }
  const [int, frac = ''] = m[5].replace(/,/g, '').split('.');
  let n = sign * BigInt(`${int}${frac}` || 0);
  let d = 10n ** BigInt(frac.length);
  const exp = Number(m[6] ?? m[7] ?? 0);
  if (exp > 0) n *= 10n ** BigInt(exp);
  else d *= 10n ** BigInt(-exp);
  return { value: { n, d }, length: m[0].length };
}

/** A unit, such as km/h, m s^-2, cm3 or ₹: digits only as a power, so "20 cm + 5" is not read as 20 cm. */
const UNIT_TEXT = /^(?:[₹$£€]|[\p{L}%°'"](?:[\p{L}%°'"/^.·*() -]|(?<=\p{L}-?|\^-?)\d)*)$/u;

/** Reads "20", "20.0 cm", "₹500" or "3/4 kg". Null when there is no single number to read. */
export function readNumericAnswer(text: string): { value: Fraction; unit: string } | null {
  if (text.length > MAX_NUMERIC_ANSWER * 2) return null;
  let s = clean(text).replace(/ ?\/-$/, ''); // "₹500/-"
  let prefix = '';
  const money = /^([₹$£€]|rs\.?(?= ?\d))\s*/i.exec(s);
  if (money) {
    prefix = money[1];
    s = s.slice(money[0].length);
  }
  const num = readNumber(s);
  if (!num) return null;
  const rest = s.slice(num.length).trim();
  // What follows must look like a unit, not like more of a sum or a second number ("20 + 5", "20 30").
  if (rest && (prefix || !UNIT_TEXT.test(rest))) return null;
  return { value: num.value, unit: prefix || rest };
}

/** A number on its own, as a teacher enters it for the answer or the tolerance. */
const readValue = (text: string) => {
  const r = readNumericAnswer(text);
  return r && !r.unit ? r.value : null;
};

/** Common ways students write a unit. Symbols are otherwise compared exactly, because mW and MW differ. */
const UNIT_WORDS: Record<string, string> = Object.fromEntries(
  Object.entries({
    cm: 'centimetre centimeter centimetres centimeters cms',
    mm: 'millimetre millimeter millimetres millimeters mms',
    m: 'metre meter metres meters mtr',
    km: 'kilometre kilometer kilometres kilometers kms',
    kg: 'kilogram kilograms kgs kilo kilos',
    g: 'gram grams gm gms',
    mg: 'milligram milligrams',
    L: 'l litre liter litres liters ltr',
    mL: 'ml millilitre milliliter millilitres milliliters',
    s: 'sec secs second seconds',
    min: 'mins minute minutes',
    h: 'hr hrs hour hours',
    day: 'days',
    '%': 'percent per cent',
    '°': 'deg degree degrees',
    '°C': 'degree celsius degrees celsius celsius',
    '₹': 'rs rs. inr rupee rupees',
    'km/h': 'kmph km/hr kmh',
    'm/s': 'mps m/sec',
    N: 'newton newtons',
    J: 'joule joules',
    W: 'watt watts',
    V: 'volt volts',
    A: 'ampere amperes amp amps',
    'Ω': 'ohm ohms',
    Hz: 'hertz',
    Pa: 'pascal pascals',
    mol: 'mole moles',
  }).flatMap(([symbol, words]) => {
    // "per cent" and "degree(s) celsius" are phrases; every other entry is a single word.
    const phrases = words.match(/per cent|degrees? celsius|\S+/g) ?? [];
    return phrases.map((w) => [w, symbol] as const);
  }),
);
/** Units whose capitals carry no meaning in school use: "Kg" and "KM" are accepted. */
const ANY_CASE = ['cm', 'mm', 'km', 'kg', 'mg', 'min', 'day', 'km/h', 'hz', 'mol'];

export function normalizeUnit(unit: string | null | undefined): string {
  let u = clean(unit ?? '').replace(/\.$/, '');
  if (!u) return '';
  // Areas and volumes: cm², cm^2, cm2, sq cm and square centimetres are the same.
  let power = '';
  const before = /^(square(?= )|sq(?!u)|cubic(?= )|cu(?=[. ]))\.? ?(?=\p{L})/iu.exec(u);
  const after = /(?<=\p{L}) ?\^? ?([23])$/u.exec(u);
  if (before) {
    power = /^s/i.test(before[1]) ? '^2' : '^3';
    u = u.slice(before[0].length);
  } else if (after) {
    power = `^${after[1]}`;
    u = u.slice(0, after.index);
  }
  u = u.replace(/ ?\/ ?| per (?!cent)/gi, '/').trim();
  const lower = u.toLowerCase();
  if (lower === 'cc') return 'cm^3';
  const symbol = UNIT_WORDS[lower] ?? (ANY_CASE.includes(lower) ? (lower === 'hz' ? 'Hz' : lower) : u.length > 4 ? lower : u);
  return symbol + power;
}

/** Whether two written answers are the same number, and the same unit when both have one. */
export function sameNumericText(a: string, b: string): boolean {
  const [x, y] = [readNumericAnswer(a), readNumericAnswer(b)];
  if (!x || !y || x.value.n * y.value.d !== y.value.n * x.value.d) return false;
  return !x.unit || !y.unit || normalizeUnit(x.unit) === normalizeUnit(y.unit);
}

const abs = (x: bigint) => (x < 0n ? -x : x);
/** |a - b| <= t, without division or rounding. */
const within = (a: Fraction, b: Fraction, t: Fraction) => abs(a.n * b.d - b.n * a.d) * t.d <= t.n * a.d * b.d;

export interface NumericResult {
  isCorrect: boolean;
  /** The number is right, whatever the unit. */
  valueCorrect: boolean;
  /** What is wrong with the unit, if anything. */
  unitProblem: 'missing' | 'wrong' | null;
}

export function checkNumeric(spec: NumericSpec, text: string): NumericResult {
  const given = readNumericAnswer(text);
  const answer = readValue(spec.answer);
  if (!given || !answer) return { isCorrect: false, valueCorrect: false, unitProblem: null };
  const tolerance = (spec.tolerance && readValue(spec.tolerance)) || { n: 0n, d: 1n };
  const valueCorrect = within(given.value, answer, tolerance);
  const unit = normalizeUnit(spec.unit);
  // A question without a unit ignores one the student adds ("5 apples").
  const unitProblem = !unit ? null : !given.unit ? (spec.unitRequired ? 'missing' : null) : normalizeUnit(given.unit) === unit ? null : 'wrong';
  return { isCorrect: valueCorrect && !unitProblem, valueCorrect, unitProblem };
}

/** The answer as shown to people: "20 cm", "₹500", "75%". */
export function numericText(spec: Pick<NumericSpec, 'answer' | 'unit'>): string {
  const unit = spec.unit?.trim();
  if (!unit) return spec.answer.trim();
  if (CURRENCY.includes(unit)) return `${unit}${spec.answer.trim()}`;
  return `${spec.answer.trim()}${/^[%°]/.test(unit) ? '' : ' '}${unit}`;
}

/** "Answer in cm", or that the unit has to be written as well. */
export const unitHint = (spec: Pick<NumericSpec, 'unit' | 'unitRequired'>) => (!spec.unit ? '' : spec.unitRequired ? `Write the unit (${spec.unit}) with your answer.` : `Answer in ${spec.unit}.`);

const emptyToUndefined = (s: string | null | undefined) => s?.trim() || undefined;

export const numericSpecSchema = z
  .object({
    answer: z.string().trim().min(1, 'Enter the correct number').max(MAX_NUMERIC_ANSWER),
    tolerance: z.string().trim().max(MAX_NUMERIC_ANSWER).nullish().transform(emptyToUndefined),
    unit: z.string().trim().max(20, 'Keep the unit to 20 characters').nullish().transform(emptyToUndefined),
    unitRequired: z.boolean().nullish().transform((v) => v || undefined),
  })
  .superRefine((v, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (!readValue(v.answer)) return issue('answer', 'The correct answer must be a number, such as 12.5 or 3/4. Put the unit in its own box.');
    const t = v.tolerance ? readValue(v.tolerance) : null;
    if (v.tolerance && (!t || t.n < 0n)) issue('tolerance', 'The tolerance must be a number of 0 or more');
    if (v.unitRequired && !v.unit) issue('unitRequired', 'Enter the unit students have to write');
    // The unit has to be readable after a number, or no student could ever enter it.
    if (v.unit && !checkNumeric({ ...v, unitRequired: true }, numericText(v)).isCorrect) issue('unit', 'This unit can’t be read. Use a unit such as cm, kg or m/s.');
  });
