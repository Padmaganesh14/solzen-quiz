/**
 * Creates the first platform admin on a database (production included).
 *
 *   MONGODB_URI=... [ADMIN_USERNAME=admin] [ADMIN_PASSWORD=...] [ADMIN_EMAIL=...] npx tsx src/scripts/create-admin.ts
 *
 * Without ADMIN_PASSWORD a random temporary password is generated and printed once. Either way the
 * account must change its password at first login. Never commit a password to this file.
 */
import crypto from 'node:crypto';
import { env } from '../config/env';
import { connectDb, disconnectDb } from '../lib/db';
import { User } from '../models/User';
import { hashPassword } from '../services/accounts';

async function createAdmin() {
  if (!env.MONGODB_URI) throw new Error('MONGODB_URI is not set');
  await connectDb(env.MONGODB_URI); // honours DNS_SERVERS for mongodb+srv lookups
  try {
    const username = (process.env.ADMIN_USERNAME || 'admin').trim().toLowerCase();
    if (await User.exists({ username })) {
      console.log(`User "${username}" already exists; nothing to do.`);
      return;
    }
    const generated = !process.env.ADMIN_PASSWORD;
    const password = process.env.ADMIN_PASSWORD || crypto.randomBytes(12).toString('base64url');
    await User.create({
      fullName: 'Platform Administrator',
      username,
      email: process.env.ADMIN_EMAIL || undefined,
      passwordHash: await hashPassword(password),
      role: 'admin',
      status: 'active',
      mustChangePassword: true,
      institutionId: null,
    });
    console.log(`Admin "${username}" created. Change the password at first login.`);
    if (generated) console.log(`Temporary password (shown once): ${password}`);
  } finally {
    await disconnectDb();
  }
}

createAdmin().catch((err) => {
  console.error('Error creating admin:', err);
  process.exit(1);
});
