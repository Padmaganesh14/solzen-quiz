import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The SDK is mocked: these tests never reach Google and need no real key.
const generateContent = vi.fn();
vi.mock('@google/genai', () => {
  class ApiError extends Error {
    status: number;
    constructor(opts: { message: string; status: number }) {
      super(opts.message);
      this.status = opts.status;
    }
  }
  class GoogleGenAI {
    models = { generateContent };
    constructor(public opts: unknown) {}
  }
  return { ApiError, GoogleGenAI };
});

const { ApiError } = await import('@google/genai');
const { env } = await import('../src/config/env');
const { GeminiGenerator } = await import('../src/services/ai/generator');

const params = {
  subject: 'Mathematics',
  language: 'English',
  difficulty: 'Medium' as const,
  optionCount: 4,
  topics: [{ name: 'Fractions', count: 1 }],
  count: 1,
};

const question = {
  question: 'What is 1/2 + 1/4?',
  options: [
    { id: 'A', text: '3/4', misconceptionTag: '' },
    { id: 'B', text: '2/6', misconceptionTag: 'adds numerators and denominators' },
    { id: 'C', text: '1/8', misconceptionTag: 'multiplies instead of adding' },
    { id: 'D', text: '1/6', misconceptionTag: 'adds denominators only' },
  ],
  correctOptionId: 'A',
  explanation: 'Convert 1/2 to 2/4, then add quarters: 2/4 + 1/4 = 3/4.',
  topic: 'Fractions',
};

describe('Gemini generator', () => {
  const originalKey = env.GEMINI_API_KEY;
  beforeEach(() => {
    generateContent.mockReset();
    env.GEMINI_API_KEY = 'test-gemini-key';
  });
  afterEach(() => {
    env.GEMINI_API_KEY = originalKey;
  });

  it('requests JSON matching the quiz schema and returns parsed questions with token usage', async () => {
    generateContent.mockResolvedValue({
      text: JSON.stringify({ questions: [question] }),
      modelVersion: 'gemini-2.5-flash',
      usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 80, thoughtsTokenCount: 20 },
    });
    const gen = new GeminiGenerator();
    expect(gen.provider).toBe('gemini');
    expect(gen.configured).toBe(true);

    const out = await gen.generate(params);
    expect(out.questions).toEqual([question]);
    expect(out).toMatchObject({ model: 'gemini-2.5-flash', inputTokens: 120, outputTokens: 100 });

    const req = generateContent.mock.calls[0][0];
    expect(req.model).toBe(env.GEMINI_MODEL);
    expect(req.config.responseMimeType).toBe('application/json');
    expect(req.config.responseJsonSchema.required).toEqual(['questions']);
    expect(req.config.responseJsonSchema).not.toHaveProperty('$schema');
    expect(req.config.systemInstruction).toContain('exactly 4 options');
    expect(req.contents).toContain('Fractions: 1 question');
    // The key is only used to build the client, never sent in the request body.
    expect(JSON.stringify(req)).not.toContain('test-gemini-key');
  });

  it('treats malformed or mis-shaped output as retryable', async () => {
    const gen = new GeminiGenerator();
    generateContent.mockResolvedValueOnce({ text: '{"questions": [', usageMetadata: {} });
    await expect(gen.generate(params)).rejects.toMatchObject({ code: 'AI_RETRYABLE' });
    generateContent.mockResolvedValueOnce({ text: '{"questions": [{"question": 1}]}', usageMetadata: {} });
    await expect(gen.generate(params)).rejects.toMatchObject({ code: 'AI_RETRYABLE' });
  });

  it('maps provider errors: 429/5xx retryable, 4xx not', async () => {
    const gen = new GeminiGenerator();
    generateContent.mockRejectedValueOnce(new ApiError({ message: 'quota', status: 429 }));
    await expect(gen.generate(params)).rejects.toMatchObject({ code: 'AI_RETRYABLE', message: expect.stringMatching(/rate limit or usage quota/) });
    generateContent.mockRejectedValueOnce(new ApiError({ message: 'bad key', status: 400 }));
    await expect(gen.generate(params)).rejects.toMatchObject({ code: 'AI_FAILED' });
  });

  it('reports not configured without a key and makes no request', async () => {
    env.GEMINI_API_KEY = undefined;
    const gen = new GeminiGenerator();
    expect(gen.configured).toBe(false);
    await expect(gen.generate(params)).rejects.toMatchObject({ message: expect.stringContaining('GEMINI_API_KEY') });
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('returns advice text', async () => {
    generateContent.mockResolvedValue({ text: '{"text":" Revise fractions. "}', usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } });
    const out = await new GeminiGenerator().advise({ system: 's', user: 'u' });
    expect(out).toMatchObject({ text: 'Revise fractions.', inputTokens: 10, outputTokens: 5 });
  });
});
