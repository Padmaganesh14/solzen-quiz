import { afterAll, beforeAll, beforeEach } from 'vitest';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = 'test-access-secret-that-is-long-enough-1234567890';
process.env.REFRESH_TOKEN_PEPPER = 'test-refresh-pepper-that-is-long-enough-1234567890';
process.env.AI_PROVIDER = 'mock';
process.env.STORAGE_DRIVER = 'local';
process.env.LOCAL_STORAGE_DIR = 'uploads-test';
// OCR is slow (WASM Tesseract); the OCR test enables it by mutating `env.OCR_ENABLED`.
process.env.OCR_ENABLED = 'false';
process.env.CORS_ORIGINS = 'http://localhost:5173';

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  // A replica set is required for multi-document transactions.
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  const { connectDb } = await import('../src/lib/db');
  await import('../src/models');
  await connectDb(replSet.getUri('test'));
});

beforeEach(async () => {
  const collections = await mongoose.connection.db!.collections();
  await Promise.all(collections.map((c) => c.deleteMany({})));
});

afterAll(async () => {
  await mongoose.disconnect();
  await replSet?.stop();
});
