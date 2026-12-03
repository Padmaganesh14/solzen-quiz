import { z } from 'zod';
import type { Types } from 'mongoose';
import { PlatformSetting } from '../models/PlatformSetting';

export const platformSettingsSchema = z.object({
  /** USD per one million tokens, keyed by model name. Used for cost estimates only. */
  modelPrices: z
    .record(z.string().min(1).max(80), z.object({ input: z.number().min(0).max(1000), output: z.number().min(0).max(1000) }))
    .default({}),
  defaultDailyGenerationQuota: z.number().int().min(0).max(10000).default(50),
  /** Per-teacher generation requests per hour. */
  teacherHourlyGenerationLimit: z.number().int().min(1).max(1000).default(20),
  /** Allow reuse of non-sensitive topic-only question sets across institutions. */
  globalCacheEnabled: z.boolean().default(true),
  /** Days before cached sets expire; 0 keeps them indefinitely. */
  cacheTtlDays: z.number().int().min(0).max(3650).default(0),
  /** Bumping this invalidates every existing cache key. */
  cacheVersion: z.number().int().min(1).max(100000).default(1),
});
export type PlatformSettings = z.infer<typeof platformSettingsSchema>;

const DEFAULTS: PlatformSettings = platformSettingsSchema.parse({
  // Illustrative defaults; admins should confirm current list prices for their models.
  modelPrices: { 'gpt-4o-mini': { input: 0.15, output: 0.6 }, 'gpt-4o': { input: 2.5, output: 10 }, 'gemini-2.5-flash': { input: 0.3, output: 2.5 } },
});

const KEY = 'platform';
let cached: { at: number; value: PlatformSettings } | null = null;

export async function getSettings(): Promise<PlatformSettings> {
  if (cached && Date.now() - cached.at < 30_000) return cached.value;
  const doc = await PlatformSetting.findOne({ key: KEY }).lean();
  const value = platformSettingsSchema.parse({ ...DEFAULTS, ...((doc?.value as object) ?? {}) });
  cached = { at: Date.now(), value };
  return value;
}

export async function updateSettings(patch: Partial<PlatformSettings>, userId: Types.ObjectId) {
  const current = await getSettings();
  const value = platformSettingsSchema.parse({ ...current, ...patch });
  await PlatformSetting.updateOne({ key: KEY }, { value, updatedBy: userId }, { upsert: true });
  cached = null;
  return value;
}

export function estimateCost(settings: PlatformSettings, model: string, inputTokens: number, outputTokens: number) {
  const price = settings.modelPrices[model] ?? Object.entries(settings.modelPrices).find(([k]) => model.startsWith(k))?.[1];
  if (!price) return 0;
  return (inputTokens * price.input + outputTokens * price.output) / 1_000_000;
}

export const resetSettingsCache = () => {
  cached = null;
};
