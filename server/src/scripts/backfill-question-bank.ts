/**
 * Marks questions that teachers published before approvals were recorded as approved in the
 * question bank. Optional: without it, the bank fills up as quizzes are published. It only adds
 * the approval to bank questions and can be run again safely.
 *
 *   npm run backfill:bank -w server          (development)
 *   node dist/scripts/backfill-question-bank.js   (built server)
 */
import { env } from '../config/env';
import { connectDb, disconnectDb } from '../lib/db';
import { backfillApprovals } from '../services/ai/bank';

async function main() {
  if (!env.MONGODB_URI) throw new Error('MONGODB_URI is not set');
  await connectDb(env.MONGODB_URI);
  try {
    console.log(`${await backfillApprovals()} question(s) marked as approved.`);
  } finally {
    await disconnectDb();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
