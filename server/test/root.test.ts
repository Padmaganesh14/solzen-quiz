import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from './helpers';

describe('service root', () => {
  it('answers the bare URL and /health with 200, and unknown paths with 404', async () => {
    const root = await request(app).get('/').expect(200);
    expect(root.body).toEqual({ service: 'Solzen API', status: 'ok', health: '/health', api: '/api' });
    await request(app).get('/health').expect(200, { status: 'ok' });
    const missing = await request(app).get('/api/does-not-exist').expect(404);
    expect(missing.body.error.code).toBe('NOT_FOUND');
  });
});
