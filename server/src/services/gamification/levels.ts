import type { LevelProgress } from '@portal/shared';
import { GAMIFICATION } from '../../config/gamification';

const { base, exponent, max } = GAMIFICATION.level;

/**
 * Cumulative XP needed to *reach* `level`. Level 1 starts at 0; finishing level n (reaching n+1)
 * takes round(100 * n^1.5) cumulative XP: 100, 283, 520, 800, 1118, ...
 */
export function xpForLevel(level: number): number {
  if (level <= 1) return 0;
  return Math.round(base * (level - 1) ** exponent);
}

export function levelFor(xp: number): number {
  let level = 1;
  while (level < max && xpForLevel(level + 1) <= xp) level++;
  return level;
}

export function levelProgress(xpTotal: number): LevelProgress {
  const xp = Math.max(0, xpTotal);
  const level = levelFor(xp);
  const levelStartXp = xpForLevel(level);
  const nextLevelXp = xpForLevel(level + 1);
  return { level, xpTotal: xp, levelStartXp, nextLevelXp, xpIntoLevel: xp - levelStartXp, xpForNextLevel: nextLevelXp - levelStartXp };
}
