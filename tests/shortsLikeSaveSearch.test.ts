import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'shorts-like-save-test-secret';
process.env.STORAGE_DRIVER = 'local';
delete process.env.AWS_ACCESS_KEY_ID;
delete process.env.AWS_SECRET_ACCESS_KEY;

describe('shorts like / save / search', { concurrency: 1, timeout: 180000 }, () => {
  let mongod: { stop: () => Promise<void> };
  let mongoose: typeof import('mongoose');
  let app: { inject: (opts: any) => Promise<any>; ready: () => Promise<unknown>; close: () => Promise<void> };
  let seriesId = '';
  let episodeId = '';
  let regularEpisodeId = '';
  let tokenA = '';
  let tokenB = '';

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
  const tokenFor = (id: string) => jwt.sign({ id, name: 'U', role: 'user' }, process.env.JWT_SECRET!);

  before(async () => {
    const { MongoMemoryServer } = await import('mongodb-memory-server');
    mongoose = await import('mongoose');
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    app = (await import('../src/app.ts')).default;
    await app.ready();
    const { TVShowModel } = await import('../src/models/TVShow.ts');
    const { EpisodeModel } = await import('../src/models/Episode.ts');
    const web = await TVShowModel.create({ title: 'Midnight Mirchi', contentType: 'webSeries', orientation: 'portrait', status: 'published' });
    const draft = await TVShowModel.create({ title: 'Midnight Draft', contentType: 'webSeries', orientation: 'portrait', status: 'draft' });
    const tv = await TVShowModel.create({ title: 'Midnight Regular', contentType: 'tvShow', status: 'published' });
    seriesId = web._id.toString();
    const ep = await EpisodeModel.create({ tvShowId: web._id, season: 1, episode: 1, title: 'Chai Break', processingStatus: 'ready', hlsUrl: 'https://example.com/a/index.m3u8', isFree: true });
    await EpisodeModel.create({ tvShowId: draft._id, season: 1, episode: 1, title: 'Chai Draft', processingStatus: 'ready', hlsUrl: 'https://example.com/d/index.m3u8', isFree: true });
    const tvEp = await EpisodeModel.create({ tvShowId: tv._id, season: 1, episode: 1, title: 'Regular Ep', processingStatus: 'ready', hlsUrl: 'https://example.com/r/index.m3u8', isFree: true });
    episodeId = ep._id.toString();
    regularEpisodeId = tvEp._id.toString();
    tokenA = tokenFor(new mongoose.Types.ObjectId().toString());
    tokenB = tokenFor(new mongoose.Types.ObjectId().toString());
  });

  after(async () => {
    if (app) await app.close();
    if (mongoose) await mongoose.disconnect();
    if (mongod) await mongod.stop();
  });

  test('like/save require login', async () => {
    assert.equal((await call('POST', `/api/app/web-series/episodes/${episodeId}/like`)).statusCode, 401);
    assert.equal((await call('POST', `/api/app/web-series/episodes/${episodeId}/save`)).statusCode, 401);
    assert.equal((await call('GET', '/api/app/web-series/saved')).statusCode, 401);
  });

  test('regular show episodes cannot be liked via shorts endpoints', async () => {
    const res = await call('POST', `/api/app/web-series/episodes/${regularEpisodeId}/like`, tokenA);
    assert.equal(res.statusCode, 404);
  });

  test('like toggles, counts across users, and is reflected in detail payload', async () => {
    let r = await bodyOf(await call('POST', `/api/app/web-series/episodes/${episodeId}/like`, tokenA));
    assert.deepEqual([r.data.isLiked, r.data.likeCount], [true, 1]);
    r = await bodyOf(await call('POST', `/api/app/web-series/episodes/${episodeId}/like`, tokenB));
    assert.equal(r.data.likeCount, 2);

    const asA = await bodyOf(await call('GET', `/api/app/web-series/${seriesId}`, tokenA));
    assert.equal(asA.data.episodes[0].likeCount, 2);
    assert.equal(asA.data.episodes[0].isLiked, true);
    const anon = await bodyOf(await call('GET', `/api/app/web-series/${seriesId}`));
    assert.equal(anon.data.episodes[0].isLiked, false);
    assert.equal(anon.data.episodes[0].likeCount, 2);

    r = await bodyOf(await call('POST', `/api/app/web-series/episodes/${episodeId}/like`, tokenA));
    assert.deepEqual([r.data.isLiked, r.data.likeCount], [false, 1]);
  });

  test('save toggles, lists in Saved Shorts, and stays out of the regular watchlist', async () => {
    let r = await bodyOf(await call('POST', `/api/app/web-series/episodes/${episodeId}/save`, tokenA));
    assert.equal(r.data.isSaved, true);
    const detail = await bodyOf(await call('GET', `/api/app/web-series/${seriesId}`, tokenA));
    assert.equal(detail.data.episodes[0].isSaved, true);
    const saved = await bodyOf(await call('GET', '/api/app/web-series/saved', tokenA));
    assert.equal(saved.data.items.length, 1);
    assert.equal(saved.data.items[0].episodeId, episodeId);
    assert.equal(saved.data.items[0].seriesId, seriesId);
    const watchlist = await bodyOf(await call('GET', '/api/app/wishlist', tokenA));
    assert.equal(watchlist.data.pagination.total, 0);
    r = await bodyOf(await call('POST', `/api/app/web-series/episodes/${episodeId}/save`, tokenA));
    assert.equal(r.data.isSaved, false);
    const after = await bodyOf(await call('GET', '/api/app/web-series/saved', tokenA));
    assert.equal(after.data.items.length, 0);
  });

  test('search returns shorts separately (series match and episode-title match), published only', async () => {
    const bySeries = await bodyOf(await call('GET', '/api/search?q=Midnight'));
    assert.equal(bySeries.success, true);
    const shorts = bySeries.data.shorts || [];
    assert.deepEqual(shorts.map((s: any) => s.title), ['Midnight Mirchi']);
    assert.equal(shorts[0].isShort, true);
    assert.equal(shorts[0].type, 'webSeries');
    // regular results never contain the vertical series
    const regular = (bySeries.data.results || []).map((r: any) => r.title);
    assert.ok(!regular.includes('Midnight Mirchi'));
    assert.ok(regular.includes('Midnight Regular'));

    const byEpisode = await bodyOf(await call('GET', '/api/search?q=Chai'));
    assert.equal(byEpisode.data.shorts.length, 1);
    assert.equal(byEpisode.data.shorts[0].matchedEpisodeTitle, 'Chai Break');
    assert.deepEqual(byEpisode.data.results || [], []);
  });
});
