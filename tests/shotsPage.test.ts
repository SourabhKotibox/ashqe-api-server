import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'shots-page-test-secret';
process.env.STORAGE_DRIVER = 'local';
delete process.env.AWS_ACCESS_KEY_ID;
delete process.env.AWS_SECRET_ACCESS_KEY;

describe('shorts page banners + categories', { concurrency: 1, timeout: 180000 }, () => {
  let mongod: { stop: () => Promise<void> };
  let mongoose: typeof import('mongoose');
  let app: { inject: (opts: any) => Promise<any>; ready: () => Promise<unknown>; close: () => Promise<void> };
  let token = '';
  let seriesA = '';
  let seriesB = '';
  let regularShow = '';

  const call = (method: string, url: string, t?: string, body?: unknown) =>
    app.inject({
      method,
      url,
      headers: {
        ...(t ? { authorization: `Bearer ${t}` } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      payload: body !== undefined ? JSON.stringify(body) : undefined,
    });
  const bodyOf = async (res: any) => {
    const text = typeof res.body === 'string' ? res.body : res.payload;
    return text ? JSON.parse(text) : {};
  };

  before(async () => {
    const { MongoMemoryServer } = await import('mongodb-memory-server');
    mongoose = await import('mongoose');
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    app = (await import('../src/app.ts')).default;
    await app.ready();
    const { AdminUserModel } = await import('../src/models/AdminUser.ts');
    const { TVShowModel } = await import('../src/models/TVShow.ts');
    await AdminUserModel.create({
      email: 'shots-admin@ashqe.test',
      name: 'Shots Admin',
      passwordHash: await bcrypt.hash('AdminPass123!', 8),
      role: 'superadmin',
      isActive: true,
      mustChangePassword: false,
    });
    token = (await bodyOf(await call('POST', '/api/auth/login', undefined, {
      email: 'shots-admin@ashqe.test',
      password: 'AdminPass123!',
    }))).accessToken;
    assert.ok(token);
    const a = await TVShowModel.create({ title: 'Vert A', contentType: 'webSeries', orientation: 'portrait', status: 'published', posterImage: 'https://example.com/a.jpg' });
    const b = await TVShowModel.create({ title: 'Vert B', contentType: 'webSeries', orientation: 'portrait', status: 'published', thumbnail: 'https://example.com/b.jpg' });
    const r = await TVShowModel.create({ title: 'Regular', contentType: 'tvShow', status: 'published' });
    seriesA = a._id.toString();
    seriesB = b._id.toString();
    regularShow = r._id.toString();
  });

  after(async () => {
    if (app) await app.close();
    if (mongoose) await mongoose.disconnect();
    if (mongod) await mongod.stop();
  });

  let bannerId = '';
  let categoryId = '';

  test('create shots banner defaults image from series art; rejects regular show', async () => {
    const bad = await call('POST', '/api/web-series/shots/banners', token, { seriesId: regularShow });
    assert.equal(bad.statusCode, 404);
    const res = await bodyOf(await call('POST', '/api/web-series/shots/banners', token, { seriesId: seriesA }));
    assert.equal(res.success, true);
    assert.equal(res.data.imageUrl, 'https://example.com/a.jpg');
    assert.equal(res.data.title, 'Vert A');
    bannerId = res.data.id;
  });

  test('shots banners are hidden from the main banner list and home', async () => {
    const list = await bodyOf(await call('GET', '/api/banners?admin=true&limit=50', token));
    assert.ok(!(list.data || []).some((b: any) => b.id === bannerId));
    const mine = await bodyOf(await call('GET', '/api/web-series/shots/banners', token));
    assert.equal(mine.data.length, 1);
  });

  test('create category + assign series; shots categories hidden from general list', async () => {
    const res = await bodyOf(await call('POST', '/api/web-series/shots/categories', token, {
      name: 'Romance',
      seriesIds: [seriesA, seriesB],
    }));
    assert.equal(res.success, true);
    assert.equal(res.data.seriesCount, 2);
    categoryId = res.data.id;
    const general = await bodyOf(await call('GET', '/api/categories?admin=true&limit=100', token));
    assert.ok(!(general.data || []).some((c: any) => c.id === categoryId));
    const shots = await bodyOf(await call('GET', '/api/web-series/shots/categories', token));
    assert.equal(shots.data.length, 1);
  });

  test('app shorts home returns banners and categories with series', async () => {
    const res = await bodyOf(await call('GET', '/api/app/web-series/home'));
    assert.equal(res.success, true);
    assert.equal(res.data.banners.length, 1);
    assert.equal(res.data.banners[0].seriesId, seriesA);
    assert.equal(res.data.categories.length, 1);
    assert.equal(res.data.categories[0].name, 'Romance');
    assert.equal(res.data.categories[0].series.length, 2);
    assert.ok(res.data.latest.length === 2);
  });

  test('reassign and inactive hides, delete cleans up', async () => {
    await call('PUT', `/api/web-series/shots/categories/${categoryId}`, token, { seriesIds: [seriesB] });
    await call('PUT', `/api/web-series/shots/banners/${bannerId}`, token, { isActive: false });
    let res = await bodyOf(await call('GET', '/api/app/web-series/home'));
    assert.equal(res.data.banners.length, 0);
    assert.deepEqual(res.data.categories[0].series.map((s: any) => s.id), [seriesB]);
    assert.equal((await call('DELETE', `/api/web-series/shots/banners/${bannerId}`, token)).statusCode, 200);
    assert.equal((await call('DELETE', `/api/web-series/shots/categories/${categoryId}`, token)).statusCode, 200);
    res = await bodyOf(await call('GET', '/api/app/web-series/home'));
    assert.equal(res.data.categories.length, 0);
  });
});
