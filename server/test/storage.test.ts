import { describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { MongoDriver, storage } from '../src/services/storage';

const pdf = (text: string) => Buffer.from(`%PDF-1.4\n${text}\n%%EOF`);

describe('MongoDriver (GridFS)', () => {
  const driver = new MongoDriver();
  const key = 'institutions/abc/materials/123.pdf';

  it('stores, reads back and removes a file in the app database', async () => {
    await driver.put(key, pdf('first'), 'application/pdf');
    expect((await driver.read(key)).toString()).toContain('first');
    expect(await driver.signedUrl()).toBeNull();

    const files = await mongoose.connection.db!.collection('materials.files').find({ filename: key }).toArray();
    expect(files).toHaveLength(1);
    expect(files[0].metadata).toEqual({ contentType: 'application/pdf' });

    await driver.remove(key);
    expect(await mongoose.connection.db!.collection('materials.files').countDocuments({ filename: key })).toBe(0);
    expect(await mongoose.connection.db!.collection('materials.chunks').countDocuments()).toBe(0);
  });

  it('replaces the file when the same key is written twice', async () => {
    await driver.put(key, pdf('old'), 'application/pdf');
    await driver.put(key, pdf('new'), 'application/pdf');
    expect((await driver.read(key)).toString()).toContain('new');
    expect(await mongoose.connection.db!.collection('materials.files').countDocuments({ filename: key })).toBe(1);
  });

  it('round-trips a file larger than one GridFS chunk byte for byte', async () => {
    const big = Buffer.alloc(600 * 1024, 7); // default chunk size is 255 KiB
    big.write('%PDF-1.4', 0);
    await driver.put(key, big, 'application/pdf');
    expect((await driver.read(key)).equals(big)).toBe(true);
  });

  it('reports a missing file as 404, and removing one is a no-op', async () => {
    await expect(driver.read('missing.pdf')).rejects.toMatchObject({ status: 404 });
    await expect(driver.remove('missing.pdf')).resolves.toBeUndefined();
  });
});

describe('LocalDriver', () => {
  it('reports a missing file as 404 instead of a raw filesystem error', async () => {
    await expect(storage().read('institutions/none/materials/missing.pdf')).rejects.toMatchObject({ status: 404 });
  });
});
