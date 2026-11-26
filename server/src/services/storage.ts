import fs from 'node:fs/promises';
import path from 'node:path';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { env } from '../config/env';
import { serviceUnavailable } from '../lib/errors';

export interface StorageDriver {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  /** Short-lived URL for direct download, or null when the API must stream the file itself. */
  signedUrl(key: string, filename: string): Promise<string | null>;
  read(key: string): Promise<Buffer>;
  remove(key: string): Promise<void>;
}

/** Development-only driver. Files live outside any static directory and are served only through authorised routes. */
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
  read(key: string) {
    return fs.readFile(this.file(key));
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

let driver: StorageDriver | null = null;
export function storage(): StorageDriver {
  if (driver) return driver;
  if (env.STORAGE_DRIVER === 's3') {
    if (!env.S3_BUCKET) throw serviceUnavailable('File storage is not configured (S3_BUCKET missing)');
    driver = new S3Driver(env.S3_BUCKET);
  } else driver = new LocalDriver();
  return driver;
}
