import { createApp } from './app';
import { env } from './config/env';
import { connectDb, disconnectDb } from './lib/db';
import { logger } from './lib/logger';
import './models';
import { sweepStaleJobs } from './services/ai/generation';
import { resumeMaterialProcessing } from './services/materials';

async function main() {
  if (!env.MONGODB_URI) {
    logger.fatal('MONGODB_URI is not set. Use `npm run dev:memory` for a throwaway local database.');
    process.exit(1);
  }
  await connectDb(env.MONGODB_URI);
  await sweepStaleJobs();
  // Not awaited: OCR work resumes in the background so startup is not delayed.
  void resumeMaterialProcessing().catch((err) => logger.error({ err }, 'material resume failed'));
  const server = createApp().listen(env.PORT, () => logger.info(`API listening on :${env.PORT}`));
  const shutdown = async () => {
    server.close();
    await disconnectDb();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err) => {
  logger.fatal({ err }, 'Failed to start');
  process.exit(1);
});
