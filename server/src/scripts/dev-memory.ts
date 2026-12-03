/**
 * Local development without Atlas: starts a throwaway in-memory MongoDB replica set
 * (needed for transactions), seeds demo data and starts the API. Data is lost on exit.
 */
import { MongoMemoryReplSet } from 'mongodb-memory-server';

const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
process.env.MONGODB_URI = replSet.getUri('tuition_portal');
process.env.AI_PROVIDER ??= process.env.GEMINI_API_KEY ? 'gemini' : process.env.OPENAI_API_KEY ? 'openai' : 'mock';

const { connectDb } = await import('../lib/db');
await connectDb(process.env.MONGODB_URI);
const { seedDemo, DEMO_ACCOUNTS } = await import('./seed');
await seedDemo();
console.log('In-memory database ready. Demo accounts:');
console.table(DEMO_ACCOUNTS);

const { createApp } = await import('../app');
const { env } = await import('../config/env');
createApp().listen(env.PORT, () => console.log(`API listening on http://localhost:${env.PORT}`));

process.on('SIGINT', async () => {
  await replSet.stop();
  process.exit(0);
});
