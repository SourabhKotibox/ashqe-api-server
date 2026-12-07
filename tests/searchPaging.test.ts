import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'search-paging-test-secret';
process.env.STORAGE_DRIVER = 'local';
delete process.env.AWS_ACCESS_KEY_ID;
delete process.env.AWS_SECRET_ACCESS_KEY;

describe('search pagination', { concurrency: 1, timeout: 180000 }, () => {
  let mongod: { stop: () => Promise<void> };
  let mongoose: typeof import('mongoose');
  let app: { inject: (opts: any) => Promise<any>; ready: () => Promise<unknown>; close: () => Promise<void> };

  const get = async (url: string) => {
    const res = await app.inject({ method: 'GET', url });
    const text = typeof res.body === 'string' ? res.body : res.payload;
    return JSON.parse(text).data;
  };

  before(async () => {
    const { MongoMemoryServer } = await import('mongodb-memory-server');
    mongoose = await import('mongoose');
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    app = (await import('../src/app.ts')).default;
    await app.ready();
    const { MovieModel } = await import('../src/models/Movie.ts');
    const { TVShowModel } = await import('../src/models/TVShow.ts');
    // 30 movies + 10 shows matching "pagetest", some with equal views to exercise the tiebreak
    for (let i = 0; i < 30; i++) {
      await MovieModel.create({ title: `Pagetest Movie ${i}`, status: 'published', views: 1000 - Math.floor(i / 2) * 10 });
    }
    for (let i = 0; i < 10; i++) {
      await TVShowModel.create({ title: `Pagetest Show ${i}`, contentType: 'tvShow', status: 'published', views: 995 - i * 10 });
    }
    await MovieModel.create({ title: 'Pagetest Draft', status: 'draft', views: 99999 });
    await TVShowModel.create({ title: 'Pagetest Short', contentType: 'webSeries', orientation: 'portrait', status: 'published', views: 5 });
  });

  after(async () => {
    if (app) await app.close();
    if (mongoose) await mongoose.disconnect();
    if (mongod) await mongod.stop();
  });

  test('first page is 15, next pages are 10, no gaps or duplicates, stable order', async () => {
    const seen: string[] = [];
    let offset = 0;
    let pages = 0;
    let total = 0;
    const sizes: number[] = [];
    for (;;) {
      const d = await get(`/search?q=pagetest&offset=${offset}`);
      assert.equal(d.isQueryEmpty, false);
      sizes.push(d.results.length);
      seen.push(...d.results.map((r: any) => r.id));
      total = d.total;
      pages++;
      if (!d.hasMore) break;
      offset = d.pagination.nextOffset;
      assert.ok(pages < 10);
    }
    assert.deepEqual(sizes, [15, 10, 10, 5]);
    assert.equal(total, 40);
    assert.equal(seen.length, 40);
    assert.equal(new Set(seen).size, 40);
    // same walk again gives identical order
    const again = await get('/search?q=pagetest&offset=0');
    assert.deepEqual(again.results.map((r: any) => r.id), seen.slice(0, 15));
    // sorted by views desc
    const first = await get('/search?q=pagetest&offset=0');
    const views = first.results.map((r: any) => r.views);
    assert.deepEqual(views, [...views].sort((a, b) => b - a));
  });

  test('page param maps to 15 then 10', async () => {
    const p1 = await get('/search?q=pagetest&page=1');
    const p2 = await get('/search?q=pagetest&page=2');
    const viaOffset = await get('/search?q=pagetest&offset=15');
    assert.equal(p1.results.length, 15);
    assert.equal(p2.results.length, 10);
    assert.deepEqual(p2.results.map((r: any) => r.id), viaOffset.results.map((r: any) => r.id));
  });

  test('shorts only on first page; drafts and shorts excluded from grid', async () => {
    const first = await get('/search?q=pagetest');
    assert.equal(first.shorts.length, 1);
    assert.ok(first.results.every((r: any) => r.title !== 'Pagetest Draft' && r.title !== 'Pagetest Short'));
    const next = await get('/search?q=pagetest&offset=15');
    assert.equal(next.shorts.length, 0);
  });

  test('offset beyond the end returns empty, hasMore false, no recommendations fallback', async () => {
    const d = await get('/search?q=pagetest&offset=500');
    assert.deepEqual(d.results, []);
    assert.equal(d.hasMore, false);
    assert.equal(d.recommendations, undefined);
  });

  test('empty query (browse list) is paginated too', async () => {
    const first = await get('/search');
    assert.equal(first.isQueryEmpty, true);
    assert.equal(first.recommendations.length, 15);
    assert.equal(first.hasMore, true);
    assert.ok(Array.isArray(first.trendingSearches));
    const second = await get(`/search?offset=${first.pagination.nextOffset}`);
    assert.equal(second.recommendations.length, 10);
    assert.deepEqual(second.trendingSearches, []);
    const ids = new Set([...first.recommendations, ...second.recommendations].map((r: any) => r.id));
    assert.equal(ids.size, 25);
  });
});
