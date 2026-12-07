import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'shorts-layout-test-secret';
process.env.STORAGE_DRIVER = 'local';
delete process.env.AWS_ACCESS_KEY_ID;
delete process.env.AWS_SECRET_ACCESS_KEY;

describe('shorts layout (app + web)', { concurrency: 1, timeout: 180000 }, () => {
  let mongod: { stop: () => Promise<void> };
  let mongoose: typeof import('mongoose');
  let app: { inject: (opts: any) => Promise<any>; ready: () => Promise<unknown>; close: () => Promise<void> };
  let seriesId = '';
  let categoryId = '';

  const get = async (url: string) => {
    const res = await app.inject({ method: 'GET', url });
    const text = typeof res.body === 'string' ? res.body : res.payload;
    return JSON.parse(text);
  };

  before(async () => {
    const { MongoMemoryServer } = await import('mongodb-memory-server');
    mongoose = await import('mongoose');
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    app = (await import('../src/app.ts')).default;
    await app.ready();
    const { TVShowModel } = await import('../src/models/TVShow.ts');
    const { MovieModel } = await import('../src/models/Movie.ts');
    const { SectionModel } = await import('../src/models/Section.ts');
    const { BannerModel } = await import('../src/models/Banner.ts');
    const { CategoryModel } = await import('../src/models/Category.ts');
    const cat = await CategoryModel.create({ name: 'Layout Romance', slug: 'layout-romance', scope: 'shots', isActive: true } as any);
    categoryId = cat._id.toString();
    const series = await TVShowModel.create({ title: 'Layout Short', contentType: 'webSeries', orientation: 'portrait', status: 'published', views: 10, categories: [cat._id] } as any);
    seriesId = series._id.toString();
    await MovieModel.create({ title: 'Layout Movie', status: 'published', views: 50 });
    await SectionModel.create({ key: 'lt-shorts', title: 'Layout Shorts', category: 'Trending', contentType: 'verticalseries', platform: 'app', layout: 'horizontal', itemType: 'portrait', position: 1, isActive: true });
    await SectionModel.create({ key: 'lt-shorts-cat', title: 'Layout Romance Shorts', category: 'Romance', contentType: 'verticalseries', platform: 'app', filter: { categories: categoryId }, itemType: 'portrait', position: 2, isActive: true });
    await SectionModel.create({ key: 'lt-movies', title: 'Layout Movies', category: 'Movies', contentType: 'movie', platform: 'app', position: 3, isActive: true });
    await BannerModel.create({ title: 'Shots banner', imageUrl: 'https://example.com/b.jpg', placement: 'shots', contentType: 'webSeries', contentId: series._id, targetPlatforms: ['web', 'mobile'], isActive: true });
    await BannerModel.create({ title: 'Home banner', imageUrl: 'https://example.com/h.jpg', placement: 'home', contentType: 'movie', targetPlatforms: ['web', 'mobile'], isActive: true });
  });

  after(async () => {
    if (app) await app.close();
    if (mongoose) await mongoose.disconnect();
    if (mongod) await mongod.stop();
  });

  for (const tab of ['verticalseries', 'shorts']) {
    test(`/home?tab=${tab} returns shorts sections only, tagged as web series`, async () => {
      const r = await get(`/home?tab=${tab}`);
      assert.equal(r.data.tab, 'verticalseries');
      assert.equal(r.data.tabName, 'Shorts');
      const keys = r.data.sections.map((s: any) => s.key);
      assert.ok(keys.includes('lt-shorts'));
      assert.ok(!keys.includes('lt-movies'));
      const items = r.data.sections.flatMap((s: any) => s.shows);
      assert.ok(items.length > 0);
      assert.ok(items.every((i: any) => i.isShort === true && i.contentType === 'webSeries'));
      assert.ok(!items.some((i: any) => i.title === 'Layout Movie'));
    });

    test(`/app/banners?tab=${tab} includes shots banners; main tabs do not`, async () => {
      const r = await get(`/app/banners?tab=${tab}`);
      const titles = JSON.stringify(r.data);
      assert.ok(titles.includes('Shots banner'));
      const main = await get('/app/banners?tab=all');
      assert.ok(!JSON.stringify(main.data).includes('Shots banner'));
    });
  }

  test('category-filtered shorts section only has that category series', async () => {
    const r = await get('/home?tab=verticalseries');
    const sec = r.data.sections.find((s: any) => s.key === 'lt-shorts-cat');
    assert.ok(sec);
    assert.deepEqual(sec.shows.map((s: any) => s.id), [seriesId]);
  });

  test('web home carries a shorts block with banners and category rails', async () => {
    const r = await get('/web-home');
    const shorts = r.data?.shorts ?? r.shorts;
    assert.ok(shorts, 'shorts block present');
    assert.ok(JSON.stringify(shorts).includes('Shots banner'));
    assert.ok(JSON.stringify(shorts).includes('Layout Short'));
  });
});
