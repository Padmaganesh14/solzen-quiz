import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useForm } from 'react-hook-form';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, QuizSettingsFields } from '@/features/teacher/QuizSettingsFields';
import type { QuizSettingsValues } from '@/features/teacher/api';

/*
 * The editor's Duration field (QuizSettingsFields). The quiz composer has its own "Time to solve"
 * control (tested in quiz-builder.test.tsx) and hides this one with `hideEssentials`.
 */
let current: QuizSettingsValues = DEFAULT_SETTINGS;
function Harness({ hideEssentials = false }: { hideEssentials?: boolean }) {
  const form = useForm<QuizSettingsValues>({ defaultValues: DEFAULT_SETTINGS });
  current = form.watch();
  return <QuizSettingsFields form={form} lookups={{ classes: [], subjects: [], aiConfigured: true, aiProvider: 'gemini' }} hideEssentials={hideEssentials} />;
}

describe('Examination duration field', () => {
  afterEach(cleanup);

  it('offers presets and stores the chosen duration', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const select = screen.getByLabelText('Duration') as HTMLSelectElement;
    expect(select.value).toBe('none');
    for (const m of [10, 15, 30, 45, 60]) expect(screen.getByRole('option', { name: `${m} minutes` })).toBeTruthy();
    await user.selectOptions(select, '45');
    expect(current.durationMinutes).toBe(45);
  });

  it('accepts a custom duration', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.selectOptions(screen.getByLabelText('Duration'), 'custom');
    const custom = screen.getByLabelText('Custom duration (minutes)');
    await user.clear(custom);
    await user.type(custom, '75');
    expect(current.durationMinutes).toBe(75);
  });

  it('hides title, subject, duration and attempts in the composer’s advanced settings', () => {
    render(<Harness hideEssentials />);
    expect(screen.queryByLabelText('Duration')).toBeNull();
    expect(screen.queryByLabelText(/Quiz title/)).toBeNull();
    expect(screen.queryByLabelText(/Maximum attempts/)).toBeNull();
    expect(screen.getByLabelText(/Marks per question/)).toBeTruthy();
  });
});
