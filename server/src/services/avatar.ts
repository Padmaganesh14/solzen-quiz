import type { Types } from 'mongoose';
import { badRequest } from '../lib/errors';
import { photoSize } from './photos';
import { storage } from './storage';

export const MAX_AVATAR_MB = 5;
export const MAX_AVATAR_BYTES = MAX_AVATAR_MB * 1024 * 1024;
/** Saved photos are square, this many pixels a side at most. */
const SIDE = 512;
/** A decoded photo needs 4 bytes per pixel, so very large ones are refused before they are opened. */
const MAX_PIXELS = 50_000_000;
const TYPE = 'image/jpeg';

interface Owner { institutionId: Types.ObjectId; userId: Types.ObjectId }

/** Built only from the signed-in account, never from anything the client sends. */
function keysOf({ institutionId, userId }: Owner) {
  const base = `institutions/${institutionId}/avatars/${userId}`;
  return { current: `${base}.jpg`, previous: `${base}.previous.jpg` };
}

function webpSize(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 30 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WEBP') return null;
  const chunk = buf.toString('latin1', 12, 16);
  if (chunk === 'VP8X') return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
  if (chunk === 'VP8L') {
    const bits = buf.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
  return null;
}

async function toSquareJpeg(photo: Buffer): Promise<Buffer> {
  // Judged by content, not by the client-supplied name or MIME type.
  const size = photoSize(photo) ?? webpSize(photo);
  if (!size) throw badRequest('Choose a JPG, PNG or WEBP photo');
  if (size.width * size.height > MAX_PIXELS) throw badRequest('This photo has too many pixels. Choose a smaller one.');
  const { createCanvas, loadImage } = await import('@napi-rs/canvas');
  const image = await loadImage(photo).catch(() => null);
  if (!image?.width || !image.height) throw badRequest('This photo could not be opened. Choose another one.');
  const crop = Math.min(image.width, image.height);
  const side = Math.min(SIDE, crop);
  const canvas = createCanvas(side, side);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, side, side);
  ctx.drawImage(image, (image.width - crop) / 2, (image.height - crop) / 2, crop, crop, 0, 0, side, side);
  // Drawing it again leaves out everything but the pixels, including the location a phone may add.
  return canvas.toBuffer(TYPE, 88);
}

let queue: Promise<unknown> = Promise.resolve();
/** One photo is opened at a time: several large ones together could exhaust the server's memory. */
function prepare(photo: Buffer): Promise<Buffer> {
  const run = queue.then(() => toSquareJpeg(photo));
  queue = run.catch(() => undefined);
  return run;
}

/** The file, or null when there is none. Any other storage problem is thrown. */
async function readIfAny(key: string): Promise<Buffer | null> {
  try {
    return await storage().read(key);
  } catch (err) {
    const e = err as { status?: number; name?: string };
    if (e.status === 404 || e.name === 'NoSuchKey') return null;
    throw err;
  }
}

export async function readAvatar(owner: Owner): Promise<Buffer | null> {
  const { current, previous } = keysOf(owner);
  // `previous` exists on its own only if the server stopped while a photo was being replaced.
  return (await readIfAny(current)) ?? (await readIfAny(previous));
}

/**
 * Saves a photo in place of the old one. Some storage drivers delete the old file before writing the
 * new one, so a copy is kept until the new photo is stored and is put back if that fails.
 */
export async function saveAvatar(owner: Owner, photo: Buffer): Promise<void> {
  const next = await prepare(photo);
  const { current, previous } = keysOf(owner);
  const old = await readIfAny(current);
  if (old) await storage().put(previous, old, TYPE);
  try {
    await storage().put(current, next, TYPE);
  } catch (err) {
    // If the old photo can't be put back either, clear the way for `readAvatar` to find the copy.
    if (old) await storage().put(current, old, TYPE).catch(() => storage().remove(current).catch(() => undefined));
    throw err;
  }
  await storage().remove(previous).catch(() => undefined);
}

/** Removes the copy first, so an old photo can never reappear after the current one is gone. */
export async function removeAvatar(owner: Owner): Promise<void> {
  const { current, previous } = keysOf(owner);
  await storage().remove(previous);
  await storage().remove(current);
}
