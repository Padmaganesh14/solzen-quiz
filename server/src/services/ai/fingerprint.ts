import { sha256 } from '../../lib/crypto';

/*
 * Question fingerprint (requirements v1.0, Section 8): the key under which feedback for a
 * question is stored and reused. Unlike `questionHash` (bank de-duplication, which ignores the
 * answer), the fingerprint includes the correct answer, so a corrected answer key gets new
 * feedback instead of an explanation written for the wrong answer.
 */

const SUPERSCRIPTS = /[⁰¹²³⁴-⁹⁺⁻]+/g;
const VULGAR_FRACTION = /(\d)(?=[¼-¾⅐-⅞])/g;
/** Short everyday words whose capitals carry no meaning. "a" is left out: A and a can be different variables. */
const SHORT_WORDS = new Set(['am', 'an', 'as', 'at', 'be', 'by', 'do', 'he', 'if', 'in', 'is', 'it', 'me', 'my', 'of', 'on', 'or', 'so', 'to', 'up', 'us', 'we', 'all', 'and', 'are', 'can', 'for', 'how', 'its', 'not', 'one', 'the', 'two', 'was', 'who', 'why', 'you']);

/**
 * Ignores case in ordinary words only. In symbols, capitals change the meaning (CO / Co, mW / MW,
 * NaOH), so one- and two-letter words, three-letter capitals and mixed-case words are kept. The cost
 * of keeping too much is one extra AI call; ignoring too much shows a child the wrong explanation.
 */
function foldCase(word: string): string {
  const lower = word.toLowerCase();
  if (SHORT_WORDS.has(lower)) return lower;
  const capitals = word === word.toUpperCase();
  const ordinary = word.slice(1) === lower.slice(1);
  return (ordinary && word.length >= 3) || (capitals && word.length >= 4) ? lower : word;
}

/**
 * Normalises text for the fingerprint: Unicode NFKC, case (see foldCase), spaces, numbers ("0.50" →
 * "0.5", "2.0" → "2") and the space between a number and its unit ("5 cm" → "5cm"). Powers and
 * fractions are marked before NFKC, which would otherwise turn 10² into 102 and 2½ into 21⁄2.
 */
export function fingerprintText(s: string): string {
  return s
    .replace(SUPERSCRIPTS, (p) => `^${p.normalize('NFKC').replace(/\u2212/g, '-')}`)
    .replace(VULGAR_FRACTION, '$1 ')
    .normalize('NFKC')
    .replace(/[A-Za-z]+/g, foldCase)
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(\d+)\.(\d*?)0+(?![\d])/g, (_m, int: string, frac: string) => (frac ? `${int}.${frac}` : int))
    .replace(/(\d)\s+(?=[A-Za-z%°µμ])/g, '$1');
}

/** SHA-256 of the normalised stem, the option texts sorted alphabetically, and the correct answer's text. */
export function questionFingerprint(q: { question: string; options: Array<{ id: string; text: string }>; correctOptionId: string }): string {
  const correct = q.options.find((o) => o.id === q.correctOptionId);
  const options = q.options.map((o) => fingerprintText(o.text)).sort();
  return sha256(JSON.stringify({ stem: fingerprintText(q.question), options, answer: correct ? fingerprintText(correct.text) : '' }));
}
