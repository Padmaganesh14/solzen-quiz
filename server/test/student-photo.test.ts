import { createCanvas, loadImage } from '@napi-rs/canvas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MongoDriver, storage } from '../src/services/storage';
import { client, loginAs, seedWorld, type TestClient } from './helpers';

const URL = '/api/student/profile/photo';
type World = Awaited<ReturnType<typeof seedWorld>>;

function photo(color: string, type: 'image/jpeg' | 'image/png' | 'image/webp' = 'image/jpeg', width = 800, height = 600) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, width, height);
  return type === 'image/png' ? canvas.toBuffer(type) : canvas.toBuffer(type, 90);
}
/** Adds camera data: a "turn me 90 degrees" flag and a text marker standing in for a location. */
function withExif(jpeg: Buffer) {
  const tiff = Buffer.from('49492a0008000000010012010300010000000600000000000000', 'hex');
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff, Buffer.from('SECRET-LOCATION')]);
  const head = Buffer.from([0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), head, body, jpeg.subarray(2)]);
}
async function put(c: TestClient, buf: Buffer, name = 'me.jpg', field = 'photo') {
  const token = (await c.get('/api/auth/csrf')).body.data.csrfToken as string;
  return c.agent.put(URL).set('X-CSRF-Token', token).attach(field, buf, name);
}
async function colorOf(buf: Buffer) {
  const image = await loadImage(buf);
  const canvas = createCanvas(image.width, image.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0);
  const [r, g, b] = ctx.getImageData(image.width / 2, image.height / 2, 1, 1).data;
  return { size: [image.width, image.height], color: r > 200 && g < 80 ? 'red' : b > 200 && r < 80 ? 'blue' : `${r},${g},${b}` };
}

// The suite uses the disk driver; production uses MongoDB, so the same rules are checked on both.
const disk = storage();
const original = { put: disk.put, read: disk.read, remove: disk.remove };
describe.each(['disk', 'MongoDB'])('student profile photo (%s storage)', (kind) => {
  let world: World;
  beforeEach(async () => {
    world = await seedWorld();
    if (kind === 'MongoDB') {
      const mongo = new MongoDriver();
      Object.assign(disk, { put: mongo.put.bind(mongo), read: mongo.read.bind(mongo), remove: mongo.remove.bind(mongo) });
    }
  });
  afterEach(() => {
    vi.restoreAllMocks();
    Object.assign(disk, original);
  });

  it('is empty at first, then saves JPG, PNG and WEBP as a square JPG', async () => {
    const c = await loginAs('alpha.s1', 'student');
    await c.get(URL).expect(204);
    for (const type of ['image/jpeg', 'image/png', 'image/webp'] as const) {
      const res = await put(c, photo('#ff0000', type));
      expect(res.status).toBe(200);
      // No link, key or path to the stored file is given out.
      expect(res.body).toEqual({ data: { success: true } });
      const got = await c.get(URL).expect(200);
      expect(got.headers['content-type']).toBe('image/jpeg');
      expect(got.headers['cache-control']).toBe('private, no-store');
      expect(await colorOf(got.body)).toEqual({ size: [512, 512], color: 'red' });
    }
  });

  it('is still there after a fresh sign-in, and can be replaced and removed', async () => {
    await put(await loginAs('alpha.s1', 'student'), photo('#ff0000'));
    const c = await loginAs('alpha.s1', 'student');
    expect((await colorOf((await c.get(URL).expect(200)).body)).color).toBe('red');
    await put(c, photo('#0000ff'));
    expect((await colorOf((await c.get(URL)).body)).color).toBe('blue');
    await c.del(URL).expect(200);
    await c.get(URL).expect(204);
    await c.del(URL).expect(200); // removing again is harmless
  });

  it('is private to the student who uploaded it', async () => {
    const owner = await loginAs('alpha.s1', 'student');
    await put(owner, photo('#ff0000'));
    const victim = world.a.students[0]._id.toString();
    for (const name of ['alpha.s2', 'beta.s1']) {
      const other = await loginAs(name, 'student');
      await other.get(URL).expect(204);
      // Ids in the address are ignored or lead nowhere.
      await other.get(`${URL}?userId=${victim}&studentId=${victim}`).expect(204);
      await other.get(`${URL}/${victim}`).expect(404);
      await put(other, photo('#0000ff'));
      await other.del(`${URL}?userId=${victim}`).expect(200);
    }
    expect((await colorOf((await owner.get(URL).expect(200)).body)).color).toBe('red');
  });

  it('refuses visitors and every other role', async () => {
    const visitor = await client();
    await visitor.get(URL).expect(401);
    await visitor.del(URL).expect(401);
    for (const [name, role] of [['alpha.teacher', 'teacher'], ['alpha.office', 'institution'], ['admin', 'admin']] as const) {
      const c = await loginAs(name, role);
      await c.get(URL).expect(403);
      expect((await put(c, photo('#ff0000'))).status).toBe(403);
      await c.del(URL).expect(403);
    }
    const student = await loginAs('alpha.s1', 'student');
    expect((await student.agent.put(URL).attach('photo', photo('#ff0000'), 'me.jpg')).body.error.code).toBe('CSRF');
  });

  it('refuses unsuitable files and keeps the existing photo', async () => {
    const c = await loginAs('alpha.s1', 'student');
    await put(c, photo('#ff0000'));
    const huge = Buffer.from(photo('#0000ff', 'image/png', 10, 10));
    huge.writeUInt32BE(30_000, 16);
    huge.writeUInt32BE(30_000, 20);
    const cases: Array<[string, number, Buffer, string?]> = [
      ['a script renamed to .jpg', 400, Buffer.from('<script>alert(1)</script>'.repeat(9))],
      ['an SVG', 400, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'.repeat(9))],
      ['a GIF', 400, Buffer.from('GIF89a' + 'x'.repeat(99))],
      ['a damaged PNG', 400, photo('#0000ff', 'image/png').subarray(0, 40)],
      ['too many pixels', 400, huge],
      ['just over 5 MB', 413, Buffer.concat([photo('#0000ff'), Buffer.alloc(5 * 1024 * 1024)])],
      ['an empty file', 400, Buffer.alloc(0)],
      ['the wrong field', 400, photo('#0000ff'), 'file'],
    ];
    for (const [what, status, buf, field] of cases) {
      const res = await put(c, buf, 'me.jpg', field);
      expect([what, res.status]).toEqual([what, status]);
      expect(JSON.stringify(res.body)).not.toMatch(/institutions|avatars|uploads/);
    }
    expect((await colorOf((await c.get(URL).expect(200)).body)).color).toBe('red');
  });

  it('turns a phone photo upright and drops its camera and location data', async () => {
    const c = await loginAs('alpha.s1', 'student');
    const source = withExif(photo('#ff0000', 'image/jpeg', 300, 200));
    expect(source.includes('SECRET-LOCATION')).toBe(true);
    expect((await put(c, source)).status).toBe(200);
    const saved = (await c.get(URL)).body as Buffer;
    expect(saved.includes('SECRET-LOCATION') || saved.includes('Exif')).toBe(false);
    expect((await colorOf(saved)).size).toEqual([200, 200]);
  });

  it('keeps the existing photo when storing the new one fails', async () => {
    const c = await loginAs('alpha.s1', 'student');
    await put(c, photo('#ff0000'));
    const real = disk.put.bind(disk);
    const isCurrent = (key: string) => !key.includes('.previous');

    // Storage deletes the old file and then fails, once.
    let failures = 1;
    const spy = vi.spyOn(disk, 'put').mockImplementation(async (key, body, type) => {
      if (isCurrent(key) && failures-- > 0) {
        await disk.remove(key);
        throw new Error('storage is down at institutions/secret/path');
      }
      return real(key, body, type);
    });
    let res = await put(c, photo('#0000ff'));
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('secret');
    expect((await colorOf((await c.get(URL).expect(200)).body)).color).toBe('red');

    // Storage keeps failing, so the old photo can't be put back either.
    failures = Infinity;
    res = await put(c, photo('#0000ff'));
    expect(res.status).toBe(500);
    expect((await colorOf((await c.get(URL).expect(200)).body)).color).toBe('red');

    // Once storage recovers, replacing works, and removing leaves nothing behind.
    spy.mockRestore();
    expect((await put(c, photo('#0000ff'))).status).toBe(200);
    expect((await colorOf((await c.get(URL)).body)).color).toBe('blue');
    await c.del(URL).expect(200);
    await c.get(URL).expect(204);
  });
});
