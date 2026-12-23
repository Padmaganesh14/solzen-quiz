import { describe, expect, it } from 'vitest';
import { deadlineProblem, defaultDeadline, detectLanguage, kindOf, suggestSubject, suggestTitle } from '@/features/teacher/create/helpers';
import { formatPages, parsePages } from '@/features/teacher/create/Pages';

describe('quiz composer helpers', () => {
  it('suggests a title only from real sources', () => {
    expect(suggestTitle([{ title: 'Chapter 3: Motion' }], '')).toBe('Chapter 3: Motion');
    expect(suggestTitle([], 'newton’s laws')).toBe('Newton’s laws');
    expect(suggestTitle([], 'Forces\nMotion')).toBe('Forces, Motion');
    expect(suggestTitle([], '')).toBe('');
    expect(suggestTitle([], 'x'.repeat(200))).toBe('');
    expect(suggestTitle([{ title: 'A' }, { title: 'B' }], '')).toBe('');
  });

  it('suggests a subject from the material or the teacher’s only subject, never a guess', () => {
    const lookups = { subjects: [{ id: 's1', name: 'Physics', mine: true }, { id: 's2', name: 'Biology' }] };
    expect(suggestSubject([{ subjectName: 'biology' }], lookups)).toEqual({ subjectId: 's2', subjectName: 'Biology', reason: 'From the material' });
    expect(suggestSubject([{ subjectName: 'Astronomy' }], lookups)).toEqual({ subjectId: undefined, subjectName: 'Astronomy', reason: 'From the material' });
    expect(suggestSubject([{}], lookups)).toEqual({ subjectId: 's1', subjectName: 'Physics', reason: 'Your subject' });
    expect(suggestSubject([], { subjects: [{ id: 'a', name: 'A', mine: true }, { id: 'b', name: 'B', mine: true }] })).toBeNull();
    expect(suggestSubject([{ subjectName: 'Biology' }, { subjectName: 'Physics' }], { subjects: [] })).toBeNull();
  });

  it('checks the deadline', () => {
    const now = new Date('2026-12-23T10:00:00');
    expect(deadlineProblem('2026-12-23', '09:00', now)).toBe('The deadline must be in the future');
    expect(deadlineProblem('', '09:00', now)).toBe('Choose a date and time');
    expect(deadlineProblem('2026-12-24', '09:00', now)).toBeNull();
    expect(defaultDeadline(now)).toEqual({ date: '2026-12-30', time: '23:59' });
  });

  it('detects Tamil text and labels file kinds', () => {
    expect(detectLanguage('ஒளிச்சேர்க்கை என்றால் என்ன')).toBe('Tamil');
    expect(detectLanguage('Photosynthesis')).toBeNull();
    expect(kindOf({ originalName: 'a.docx' })).toBe('DOCX');
    expect(kindOf({ originalName: 'p1.jpg' })).toBe('Photos');
    expect(kindOf({ originalName: undefined, kind: 'text' })).toBe('Text');
    expect(kindOf({ originalName: 'n.pdf', kind: 'pdf' })).toBe('PDF');
  });

  it('round-trips page lists', () => {
    expect(formatPages([12, 13, 14, 45])).toBe('12-14, 45');
    expect(parsePages('12-14, 45', 50)).toEqual([12, 13, 14, 45]);
  });
});
