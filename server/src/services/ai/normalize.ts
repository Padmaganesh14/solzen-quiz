import type { Types } from 'mongoose';
import { DIFFICULTIES, type Difficulty, type DifficultyMix, type GenerationRequest } from '@portal/shared';
import { canonicalJson, sha256 } from '../../lib/crypto';

/** Bump when the prompt or output post-processing changes in a way that affects questions. */
/** mcq-v2: adds a misconceptionTag per wrong option. mcq-v3: concept, Bloom level, class band and source page. */
export const PROMPT_VERSION = 'mcq-v3';

/** Upper bound on source characters sent to the model (~6k tokens). */
export const SOURCE_CHAR_BUDGET = 24_000;

export const normText = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

/** Question identity: normalized stem + the set of normalized option texts (order-insensitive). */
export function questionHash(q: { question: string; options: Array<{ text: string }> }) {
  const opts = q.options.map((o) => normText(o.text)).sort();
  return sha256(`${normText(q.question)}␟${opts.join('␞')}`);
}

export interface TopicPlan {
  name: string;
  count: number;
}

/** Splits `total` across topics. Even: topics sorted so the plan is order-independent. Weighted: request order and weights preserved. */
export function planTopics(source: GenerationRequest['source'], total: number): TopicPlan[] {
  if (source.method === 'topic') return [{ name: source.topic.trim(), count: total }];
  if (source.method === 'pdf') return [];
  const seen = new Set<string>();
  const topics = source.topics.filter((t) => {
    const k = normText(t.name);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  if (source.distribution === 'even') {
    const sorted = [...topics].sort((a, b) => normText(a.name).localeCompare(normText(b.name)));
    const base = Math.floor(total / sorted.length);
    const extra = total % sorted.length;
    return sorted.map((t, i) => ({ name: t.name.trim(), count: base + (i < extra ? 1 : 0) })).filter((t) => t.count > 0);
  }
  // Weighted: largest-remainder apportionment, deterministic for a given request.
  const weightSum = topics.reduce((s, t) => s + t.weight, 0);
  const raw = topics.map((t) => (t.weight / weightSum) * total);
  const counts = raw.map(Math.floor);
  let left = total - counts.reduce((s, c) => s + c, 0);
  const order = raw.map((r, i) => ({ i, frac: r - Math.floor(r) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (left-- <= 0) break;
    counts[i]++;
  }
  return topics.map((t, i) => ({ name: t.name.trim(), count: counts[i] })).filter((t) => t.count > 0);
}

/** The plan per topic and difficulty. A mix is dealt out over the topics, so that no topic gets all the hard questions. */
export function planCells(topics: TopicPlan[], difficulty: GenerationRequest['difficulty'], mix?: DifficultyMix): Array<TopicPlan & { difficulty: Difficulty }> {
  if (difficulty !== 'Mixed') return topics.map((t) => ({ ...t, difficulty }));
  const left = { Easy: 0, Medium: 0, Hard: 0, ...mix };
  const cells = new Map<string, TopicPlan & { difficulty: Difficulty }>();
  const rounds = Math.max(0, ...topics.map((t) => t.count));
  for (let round = 0; round < rounds; round++) {
    for (const t of topics) {
      if (round >= t.count) continue;
      const d = [...DIFFICULTIES].sort((a, b) => left[b] - left[a])[0];
      left[d]--;
      const key = `${t.name}|${d}`;
      const cell = cells.get(key) ?? { name: t.name, count: 0, difficulty: d };
      cell.count++;
      cells.set(key, cell);
    }
  }
  return [...cells.values()];
}

/**
 * Picks source text within the budget. Large selections are sampled in evenly spaced
 * windows across the document rather than truncated, so later chapters are represented.
 */
export function selectSourceText(pages: Array<{ n: number; text: string }>, selected?: number[]) {
  const chosen = (selected?.length ? pages.filter((p) => selected.includes(p.n)) : pages).map((p) => ({ n: p.n, text: p.text.replace(/\s+/g, ' ').trim() }));
  const used = chosen.map((p) => p.n);
  const chars = chosen.reduce((n, p) => n + p.text.length, 0);
  // Page markers let the AI say which page a question comes from.
  let joined = '';
  const starts: Array<{ at: number; n: number }> = [];
  for (const p of chosen) {
    if (!p.text) continue;
    if (joined) joined += '\n\n';
    starts.push({ at: joined.length, n: p.n });
    joined += `[Page ${p.n}]\n${p.text}`;
  }
  if (joined.length <= SOURCE_CHAR_BUDGET) return { text: joined, truncated: false, pages: used, chars };
  const windows = 8;
  const size = Math.floor(SOURCE_CHAR_BUDGET / windows);
  const step = (joined.length - size) / (windows - 1);
  const parts = Array.from({ length: windows }, (_, i) => {
    const at = Math.round(i * step);
    const page = starts.filter((s) => s.at <= at).at(-1)!;
    // A window usually starts in the middle of a page, so it needs that page's marker.
    return `${page.at === at ? '' : `[Page ${page.n}]\n`}${joined.slice(at, at + size)}`;
  });
  return { text: parts.join('\n[…]\n'), truncated: true, pages: used, chars };
}

export interface PreparedRequest {
  scope: 'global' | 'institution';
  institutionId: Types.ObjectId | null;
  cacheKey: string;
  topics: TopicPlan[];
  sourceText?: string;
  sourceHash?: string;
  summary: string;
  truncated: boolean;
}

export function buildCacheKey(input: {
  request: GenerationRequest;
  topics: TopicPlan[];
  sourceHash?: string;
  model: string;
  temperature: number | null;
  cacheVersion: number;
  /** Questions wanted per difficulty, for a mixed request. */
  mix?: DifficultyMix;
  /** Hashes of questions the set must not contain, because the request already has them. */
  exclude?: string[];
}) {
  const r = input.request;
  // Every input that changes the generated questions is part of the key. Marks per question
  // are applied when the quiz is built, so they do not change the question set.
  return sha256(
    canonicalJson({
      cacheVersion: input.cacheVersion,
      promptVersion: PROMPT_VERSION,
      model: input.model,
      temperature: input.temperature,
      subject: normText(r.subject),
      language: normText(r.language),
      difficulty: r.difficulty,
      mix: input.mix,
      questionType: r.questionType,
      optionCount: r.optionCount,
      questionCount: r.questionCount,
      instructions: r.instructions ? normText(r.instructions) : null,
      classBand: r.classBand ?? null,
      method: r.source.method,
      distribution: r.source.method === 'topics' ? r.source.distribution : null,
      topics: input.topics.map((t) => ({ name: normText(t.name), count: t.count })),
      sourceHash: input.sourceHash ?? null,
      exclude: input.exclude?.length ? [...input.exclude].sort() : undefined,
    }),
  );
}
