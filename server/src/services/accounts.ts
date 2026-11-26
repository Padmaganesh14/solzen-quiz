import argon2 from 'argon2';
import type { ClientSession, Types } from 'mongoose';
import type { Role } from '@portal/shared';
import { env } from '../config/env';
import { hashSecret, randomToken } from '../lib/crypto';
import { AuthToken } from '../models/AuthToken';
import { User } from '../models/User';
import { sendMail } from './mailer';

const ARGON_OPTS = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

export const hashPassword = (password: string) => argon2.hash(password, ARGON_OPTS);
export const verifyPassword = (hash: string, password: string) => argon2.verify(hash, password).catch(() => false);

/** Precomputed hash used to keep login timing similar for unknown usernames. */
let dummyHash: string | null = null;
export async function dummyVerify(password: string) {
  dummyHash ??= await hashPassword('timing-equaliser-not-a-real-password-1');
  await verifyPassword(dummyHash, password);
}

const TOKEN_TTL = { invite: 7 * 24 * 3600 * 1000, reset: 60 * 60 * 1000 } as const;

/** Creates a single-use token and returns the frontend link carrying it. Only the hash is stored. */
export async function issueAuthToken(
  userId: Types.ObjectId,
  type: 'invite' | 'reset',
  createdBy?: Types.ObjectId,
  session?: ClientSession,
) {
  await AuthToken.updateMany({ userId, type, usedAt: null }, { usedAt: new Date() }, { session });
  const token = randomToken(32);
  await AuthToken.create(
    [{ userId, type, tokenHash: hashSecret(token), expiresAt: new Date(Date.now() + TOKEN_TTL[type]), createdBy }],
    { session },
  );
  const path = type === 'invite' ? 'accept-invite' : 'reset-password';
  return `${env.APP_URL.replace(/\/$/, '')}/${path}?token=${token}`;
}

export interface ProvisionInput {
  role: Role;
  institutionId: Types.ObjectId | null;
  fullName: string;
  username: string;
  email?: string;
  subjectIds?: string[];
  status?: 'active' | 'suspended';
  credentialMode: 'password' | 'invite';
  initialPassword?: string;
  createdBy: Types.ObjectId;
}

/**
 * Creates an account. With an initial password the user must change it on first sign-in;
 * otherwise the account stays "invited" until the invitation link is used.
 * Returns the invitation link so the provisioning admin can share it if email is unavailable.
 */
export async function provisionUser(input: ProvisionInput, session?: ClientSession) {
  const usePassword = input.credentialMode === 'password' && input.initialPassword;
  const [user] = await User.create(
    [
      {
        role: input.role,
        institutionId: input.institutionId,
        fullName: input.fullName,
        username: input.username,
        email: input.email || undefined,
        subjectIds: input.subjectIds ?? [],
        passwordHash: usePassword ? await hashPassword(input.initialPassword!) : undefined,
        mustChangePassword: Boolean(usePassword),
        status: usePassword ? (input.status ?? 'active') : 'invited',
        createdBy: input.createdBy,
      },
    ],
    { session },
  );
  let inviteUrl: string | undefined;
  let emailed = false;
  if (!usePassword) {
    inviteUrl = await issueAuthToken(user._id, 'invite', input.createdBy, session);
    if (user.email) {
      emailed = await sendMail(
        user.email,
        'Your learning portal account',
        `Hello ${user.fullName},\n\nAn account has been created for you (username: ${user.username}).\nSet your password using this link within 7 days:\n${inviteUrl}\n`,
      );
    }
  }
  return { user, inviteUrl, emailed };
}

export function publicUser(u: {
  _id: Types.ObjectId;
  fullName: string;
  username: string;
  email?: string | null;
  role: string;
  status: string;
  institutionId?: Types.ObjectId | null;
  subjectIds?: Types.ObjectId[];
  lastLoginAt?: Date | null;
  createdAt?: Date;
}) {
  return {
    id: u._id.toString(),
    fullName: u.fullName,
    username: u.username,
    email: u.email ?? undefined,
    role: u.role,
    status: u.status,
    institutionId: u.institutionId?.toString(),
    subjectIds: u.subjectIds?.map(String) ?? [],
    lastLoginAt: u.lastLoginAt ?? undefined,
    createdAt: u.createdAt,
  };
}
