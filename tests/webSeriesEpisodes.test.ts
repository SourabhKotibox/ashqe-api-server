import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'web-series-episodes-test-secret';
process.env.STORAGE_DRIVER = 'local';
delete process.env.AWS_ACCESS_KEY_ID;
delete process.env.AWS_SECRET_ACCESS_KEY;

describe('vertical vs regular episode lists', { concurrency: 1, timeout: 180000 }, () => {
  let mongod: { stop: () => Promise<void> };
  let mongoose: typeof import('mongoose');
  let app: { inject: (opts: any) => Promise<any>; ready: () => Promise<unknown>; close: () => Promise<void> };
  let adminToken = '';
  let tvShowId = '';
  let webSeriesId = '';
  let tvEpisodeId = '';
  let webEpisodeId = '';

  const call = (method: string, url: string, token?: string, body?: unknown) =>
    app.inject({
      method,
      url,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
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
    const { EpisodeModel } = await import('../src/models/Episode.ts');

    await AdminUserModel.create({
      email: 'episodes-admin@ashqe.test',
      name: 'Episodes Admin',
      passwordHash: await bcrypt.hash('AdminPass123!', 8),
      role: 'superadmin',
      isActive: true,
      mustChangePassword: false,
    });
    adminToken = (await bodyOf(await call('POST', '/api/auth/login', undefined, {
      email: 'episodes-admin@ashqe.test',
      password: 'AdminPass123!',
    }))).accessToken;
    assert.ok(adminToken);

    const tv = await TVShowModel.create({
      title: 'Regular Show',
      contentType: 'tvShow',
      status: 'published',
    });
    const web = await TVShowModel.create({
      title: 'Vertical Show',
      contentType: 'webSeries',
      orientation: 'portrait',
      status: 'published',
      trailerUrl: 'https://example.com/trailer.mp4',
    });
    tvShowId = tv._id.toString();
    webSeriesId = web._id.toString();

    const tvEp = await EpisodeModel.create({
      tvShowId: tv._id,
      season: 1,
      episode: 1,
      title: 'Regular Episode',
      processingStatus: 'ready',
      hlsUrl: 'https://example.com/regular/index.m3u8',
      isFree: true,
      isLocked: false,
    });
    const webEp = await EpisodeModel.create({
      tvShowId: web._id,
      season: 1,
      episode: 1,
      title: 'Vertical Episode',
      processingStatus: 'ready',
      hlsUrl: 'https://example.com/vertical/index.m3u8',
      isFree: true,
      isLocked: false,
    });
    tvEpisodeId = tvEp._id.toString();
    webEpisodeId = webEp._id.toString();
  });

  after(async () => {
    if (app) await app.close();
    if (mongoose) await mongoose.disconnect();
    if (mongod) await mongod.stop();
  });

  const ids = (res: any) => (res.data || []).map((e: any) => e.id || e._id?.toString?.());

  test('GET /api/episodes excludes vertical series episodes', async () => {
    const res = await bodyOf(await call('GET', '/api/episodes?limit=50', adminToken));
    assert.equal(res.success, true);
    const got = ids(res);
    assert.ok(got.includes(tvEpisodeId));
    assert.ok(!got.includes(webEpisodeId));
  });

  test('GET /api/episodes?contentType=webSeries returns only vertical episodes', async () => {
    const res = await bodyOf(await call('GET', '/api/episodes?contentType=webSeries&limit=50', adminToken));
    const got = ids(res);
    assert.ok(got.includes(webEpisodeId));
    assert.ok(!got.includes(tvEpisodeId));
  });

  test('GET /api/web-series/episodes returns only vertical episodes', async () => {
    const res = await bodyOf(await call('GET', '/api/web-series/episodes?limit=50', adminToken));
    const got = ids(res);
    assert.ok(got.includes(webEpisodeId));
    assert.ok(!got.includes(tvEpisodeId));
  });

  test('filtering a vertical show id on the regular episodes API returns nothing', async () => {
    const res = await bodyOf(await call('GET', `/api/episodes?tvShowId=${webSeriesId}`, adminToken));
    assert.equal((res.data || []).length, 0);
  });

  test('app series detail hides vertical series; web-series detail returns them', async () => {
    const hidden = await call('GET', `/api/app/series/${webSeriesId}`);
    assert.equal(hidden.statusCode, 404);
    const shown = await bodyOf(await call('GET', `/api/app/web-series/${webSeriesId}`));
    assert.equal(shown.success, true);
    assert.equal(shown.data.episodes.length, 1);
    assert.equal(shown.data.episodes[0].id, webEpisodeId);
  });

  test('explore and shorts feed only include vertical series', async () => {
    const feed = await bodyOf(await call('GET', '/api/app/web-series/feed'));
    assert.equal(feed.success, true);
    assert.equal(feed.data.length, 1);
    assert.equal(feed.data[0].id, webSeriesId);
    const explore = await bodyOf(await call('GET', '/api/app/explore'));
    assert.equal(explore.success, true);
    const items = explore.data.items || [];
    assert.equal(items.length, 1);
    assert.equal(items[0].id, webSeriesId);
    assert.equal(items[0].type, 'webSeries');
    assert.ok(items[0].trailerUrl || items[0].videoUrl);
  });
});
