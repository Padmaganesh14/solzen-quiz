import { env } from '../config/env';
import { connectDb, disconnectDb } from '../lib/db';
import { DEMO_ACCOUNTS, seedDemo } from './seed';

if (!env.MONGODB_URI) {
  console.error('MONGODB_URI is not set');
  process.exit(1);
}
await connectDb(env.MONGODB_URI);
const created = await seedDemo();
console.log(created ? 'Demo data created. Demo accounts:' : 'Demo data already present. Demo accounts:');
console.table(DEMO_ACCOUNTS);
await disconnectDb();
