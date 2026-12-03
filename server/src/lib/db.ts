import dns from 'node:dns';
import mongoose from 'mongoose';
import { env } from '../config/env';
import { logger } from './logger';

mongoose.set('strictQuery', true);

export async function connectDb(uri: string) {
  if (env.DNS_SERVERS) dns.setServers(env.DNS_SERVERS.split(',').map((s) => s.trim()).filter(Boolean));
  try {
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 10_000, autoIndex: true });
  } catch (err) {
    // mongodb+srv needs DNS SRV lookups, which some resolvers (routers, VPNs, ISPs) refuse.
    if ((err as { syscall?: string }).syscall === 'querySrv' && !env.DNS_SERVERS) {
      logger.fatal('MongoDB SRV lookup failed. Set DNS_SERVERS=8.8.8.8,8.8.4.4 (or another resolver) in server/.env, or use a non-SRV mongodb:// URI.');
    }
    throw err;
  }
  // Ensure unique indexes exist before serving traffic; correctness (dedupe, locks) depends on them.
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  logger.info('MongoDB connected');
  // After the first connection the driver reconnects on its own; record outages so they show in the host's logs.
  if (!mongoose.connection.listenerCount('reconnected')) {
    mongoose.connection.on('disconnected', () => logger.warn('MongoDB disconnected; the driver will retry'));
    mongoose.connection.on('reconnected', () => logger.info('MongoDB reconnected'));
    mongoose.connection.on('error', (err) => logger.error({ err }, 'MongoDB connection error'));
  }
}

export async function disconnectDb() {
  await mongoose.disconnect();
}
