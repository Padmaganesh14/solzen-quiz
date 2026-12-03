/**
 * Creates the first platform admin on a database (production included), or resets a platform
 * admin's forgotten password when no email/SMTP recovery is available.
 *
 *   MONGODB_URI=... [ADMIN_USERNAME=admin] [ADMIN_PASSWORD=...] [ADMIN_EMAIL=...] npx tsx src/scripts/create-admin.ts
 *   RESET_ADMIN_PASSWORD=1 [ADMIN_USERNAME=admin] [ADMIN_PASSWORD=...] npx tsx src/scripts/create-admin.ts
 *
 * Without ADMIN_PASSWORD a random temporary password is generated and printed once. Either way the
 * account must change its password at first login. A reset also clears any login lockout and signs
 * out existing sessions. Only platform admin accounts can be reset here; institution administrators,
 * teachers and students are reset from the portal by an admin. Never commit a password to this file.
 */
import crypto from 'node:crypto';
import { env } from '../config/env';
import { connectDb, disconnectDb } from '../lib/db';
import { Session } from '../models/Session';
import { User } from '../models/User';
import { hashPassword } from '../services/accounts';

async function createAdmin() {
  if (!env.MONGODB_URI) throw new Error('MONGODB_URI is not set');
  await connectDb(env.MONGODB_URI); // honours DNS_SERVERS for mongodb+srv lookups
  try {
    const username = (process.env.ADMIN_USERNAME || 'admin').trim().toLowerCase();
    const generated = !process.env.ADMIN_PASSWORD;
    const password = process.env.ADMIN_PASSWORD || crypto.randomBytes(12).toString('base64url');
    const existing = await User.findOne({ username });

    if (process.env.RESET_ADMIN_PASSWORD === '1') {
      if (!existing) throw new Error(`No user "${username}" exists; run without RESET_ADMIN_PASSWORD to create it.`);
      if (existing.role !== 'admin') throw new Error(`"${username}" is not a platform admin; reset other accounts from the portal.`);
      existing.passwordHash = await hashPassword(password);
      existing.mustChangePassword = true;
      existing.status = 'active';
      existing.set({ failedLoginCount: 0, lockedUntil: null });
      await existing.save();
      const { modifiedCount } = await Session.updateMany({ userId: existing._id, revokedAt: null }, { revokedAt: new Date() });
      console.log(`Password for admin "${username}" reset. ${modifiedCount} existing session(s) signed out. Change the password at first login.`);
      if (generated) console.log(`Temporary password (shown once): ${password}`);
      return;
    }

    if (existing) {
      console.log(`User "${username}" already exists; nothing to do. (Forgotten password? Re-run with RESET_ADMIN_PASSWORD=1.)`);
      return;
    }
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
  console.error('Error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
