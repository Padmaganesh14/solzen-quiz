import fs from 'node:fs/promises';
import path from 'node:path';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import mongoose from 'mongoose';
import { env } from '../config/env';
import { notFound, serviceUnavailable } from '../lib/errors';

const FILE_GONE = 'This file is no longer available on the server. Delete it and upload it again.';

export interface StorageDriver {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  /** Short-lived URL for direct download, or null when the API must stream the file itself. */
  signedUrl(key: string, filename: string): Promise<string | null>;
  read(key: string): Promise<Buffer>;
  remove(key: string): Promise<void>;
}

/**
 * Instance-disk driver for development. Files live outside any static directory and are served only through
 * authorised routes. Not for production on hosts with an ephemeral filesystem (Render, Heroku): files vanish on restart.
 */
class LocalDriver implements StorageDriver {
  private root = path.resolve(env.LOCAL_STORAGE_DIR);
  private file(key: string) {
    const full = path.resolve(this.root, key);
    if (!full.startsWith(this.root + path.sep)) throw new Error('Invalid storage key');
    return full;
  }
  async put(key: string, body: Buffer) {
    const f = this.file(key);
    await fs.mkdir(path.dirname(f), { recursive: true });
    await fs.writeFile(f, body);
  }
  async signedUrl() {
    return null;
  }
  async read(key: string) {
    try {
      return await fs.readFile(this.file(key));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw notFound(FILE_GONE);
      throw err;
    }
  }
  async remove(key: string) {
    await fs.rm(this.file(key), { force: true });
  }
}

/** Any S3-compatible store: AWS S3, Cloudflare R2, MinIO, Backblaze B2. The bucket must be private. */
class S3Driver implements StorageDriver {
  private client: S3Client;
  constructor(private bucket: string) {
    this.client = new S3Client({
      region: env.S3_REGION,
      endpoint: env.S3_ENDPOINT || undefined,
      forcePathStyle: Boolean(env.S3_ENDPOINT),
      credentials: env.S3_ACCESS_KEY_ID ? { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY ?? '' } : undefined,
    });
  }
  async put(key: string, body: Buffer, contentType: string) {
    await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: contentType, ServerSideEncryption: env.S3_ENDPOINT ? undefined : 'AES256' }));
  }
  signedUrl(key: string, filename: string) {
    const safe = filename.replace(/[^\w.\- ]/g, '_');
    return getSignedUrl(this.client, new GetObjectCommand({ Bucket: this.bucket, Key: key, ResponseContentDisposition: `inline; filename="${safe}"` }), { expiresIn: 60 });
  }
  async read(key: string) {
    const out = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    return Buffer.from(await out.Body!.transformToByteArray());
  }
  async remove(key: string) {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
}

/**
 * Stores files in the application's own MongoDB database (GridFS bucket `materials`), so uploads persist
 * across restarts without an external object store. The storage key is the GridFS filename.
 */
export class MongoDriver implements StorageDriver {
  private bucket() {
    const db = mongoose.connection.db;
    if (!db) throw serviceUnavailable('File storage is unavailable: the database is not connected');
    return new mongoose.mongo.GridFSBucket(db, { bucketName: 'materials' });
  }
  async put(key: string, body: Buffer, contentType: string) {
    await this.remove(key); // keys are unique per material; never leave two files under one key
    await new Promise<void>((resolve, reject) => {
      const up = this.bucket().openUploadStream(key, { metadata: { contentType } });
      up.once('error', reject).once('finish', () => resolve());
      up.end(body);
    });
  }
  async signedUrl() {
    return null; // streamed through the authorised API route
  }
  async read(key: string) {
    const bucket = this.bucket();
    const [file] = await bucket.find({ filename: key }).sort({ uploadDate: -1 }).limit(1).toArray();
    if (!file) throw notFound(FILE_GONE);
    const chunks: Buffer[] = [];
    for await (const chunk of bucket.openDownloadStream(file._id)) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks);
  }
  async remove(key: string) {
    const bucket = this.bucket();
    const files = await bucket.find({ filename: key }).toArray();
    await Promise.all(files.map((f) => bucket.delete(f._id)));
  }
}

let driver: StorageDriver | null = null;
export function storage(): StorageDriver {
  if (driver) return driver;
  if (env.STORAGE_DRIVER === 's3') {
    if (!env.S3_BUCKET) throw serviceUnavailable('File storage is not configured (S3_BUCKET missing)');
    driver = new S3Driver(env.S3_BUCKET);
  } else if (env.STORAGE_DRIVER === 'mongodb') driver = new MongoDriver();
  else driver = new LocalDriver();
  return driver;
}
