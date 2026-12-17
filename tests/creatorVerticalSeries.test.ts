import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'creator-vertical-test-secret';
process.env.STORAGE_DRIVER = 'local';
delete process.env.AWS_ACCESS_KEY_ID;
delete process.env.AWS_SECRET_ACCESS_KEY;
delete process.env.EMAIL_USER;
delete process.env.EMAIL_PASS;

describe('creator vertical web series', { concurrency: 1, timeout: 180000 }, () => {
  let mongod: { stop: () => Promise<void> };
  let mongoose: typeof import('mongoose');
  let app: { inject: (opts: any) => Promise<any>; ready: () => Promise<unknown>; close: () => Promise<void> };
  let adminToken = '';
  let creatorA = '';
  let creatorB = '';
  let creatorAId = '';
  let adminVerticalId = '';
  let verticalId = '';
  let verticalEpisodeId = '';
  let regularId = '';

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

  const ids = (res: any) => (res.data || []).map((row: any) => String(row.id || row._id));

  const login = async (email: string, password: string) => {
    const body = await bodyOf(await call('POST', '/api/auth/login', undefined, { email, password }));
    assert.ok(body.accessToken, `login failed for ${email}`);
    return body.accessToken as string;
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
    const { CREATOR_MODULE_PERMISSIONS } = await import('../src/lib/creatorAccess.ts');
    const passwordHash = await bcrypt.hash('Passw0rd!123', 8);
    await AdminUserModel.create({
      email: 'vertical-admin@ashqe.test', name: 'Vertical Admin', passwordHash,
      role: 'superadmin', isActive: true, mustChangePassword: false,
    });
    const a = await AdminUserModel.create({
      email: 'vertical-a@ashqe.test', name: 'Creator A', passwordHash,
      role: 'influencer', isActive: true, mustChangePassword: false,
      modulePermissions: CREATOR_MODULE_PERMISSIONS,
    });
    await AdminUserModel.create({
      email: 'vertical-b@ashqe.test', name: 'Creator B', passwordHash,
      role: 'influencer', isActive: true, mustChangePassword: false,
      modulePermissions: CREATOR_MODULE_PERMISSIONS,
    });
    creatorAId = a._id.toString();
    adminToken = await login('vertical-admin@ashqe.test', 'Passw0rd!123');
    creatorA = await login('vertical-a@ashqe.test', 'Passw0rd!123');
    creatorB = await login('vertical-b@ashqe.test', 'Passw0rd!123');

    const adminVertical = await TVShowModel.create({
      title: 'Admin Vertical', contentType: 'webSeries', orientation: 'portrait', status: 'published',
    });
    adminVerticalId = adminVertical._id.toString();
  });

  after(async () => {
    if (app) await app.close();
    if (mongoose) await mongoose.disconnect();
    if (mongod) await mongod.stop();
  });

  test('creator sections include vertical series', async () => {
    const me = await bodyOf(await call('GET', '/api/auth/me', creatorA));
    assert.ok(me.user.sections.includes('verticalSeries'));
    assert.ok(me.user.sections.includes('tvShows'));
  });

  test('creator creates a vertical series as an owned draft', async () => {
    const res = await call('POST', '/api/tv-shows', creatorA, {
      title: 'Creator Vertical', contentType: 'webSeries', orientation: 'portrait',
      trailerUrl: 'https://cdn.example.com/vertical-trailer.mp4',
    });
    assert.equal(res.statusCode, 201);
    const body = await bodyOf(res);
    verticalId = body.data.id;
    assert.equal(body.data.status, 'draft');
    assert.equal(body.data.contentType, 'webSeries');
    assert.equal(body.data.orientation, 'portrait');
    assert.equal(String(body.data.createdBy), creatorAId);

    const regular = await call('POST', '/api/tv-shows', creatorA, { title: 'Creator Regular' });
    assert.equal(regular.statusCode, 201);
    regularId = (await bodyOf(regular)).data.id;
  });

  test('creator cannot publish a vertical series directly', async () => {
    const res = await call('PATCH', `/api/tv-shows/${verticalId}/status`, creatorA, { status: 'published' });
    assert.equal(res.statusCode, 403);
  });

  test('vertical list shows only the creator own vertical series; regular list excludes vertical', async () => {
    const vertical = ids(await bodyOf(await call('GET', '/api/tv-shows?contentType=webSeries&limit=100', creatorA)));
    assert.ok(vertical.includes(verticalId));
    assert.ok(!vertical.includes(adminVerticalId));
    assert.ok(!vertical.includes(regularId));

    const regular = ids(await bodyOf(await call('GET', '/api/tv-shows?limit=100', creatorA)));
    assert.ok(regular.includes(regularId));
    assert.ok(!regular.includes(verticalId));

    const other = ids(await bodyOf(await call('GET', '/api/tv-shows?contentType=webSeries&limit=100', creatorB)));
    assert.ok(!other.includes(verticalId));
  });

  test('another creator cannot read or edit the vertical series', async () => {
    assert.equal((await call('GET', `/api/tv-shows/${verticalId}`, creatorB)).statusCode, 404);
    assert.equal((await call('PUT', `/api/tv-shows/${verticalId}`, creatorB, { title: 'Hijack' })).statusCode, 404);
    assert.equal(
      (await call('POST', `/api/tv-shows/item/${verticalId}/submit-review`, creatorB, { copyrightAttested: true })).statusCode,
      404
    );
  });

  test('creator adds vertical episodes under the vertical scope only, and only to own series', async () => {
    const wrongScope = await call('POST', '/api/episodes', creatorA, {
      tvShowId: verticalId, season: 1, episode: 1, title: 'Wrong scope',
      sourceVideoUrl: 'https://cdn.example.com/v1.mp4',
    });
    assert.equal(wrongScope.statusCode, 400);

    const foreign = await call('POST', '/api/web-series/episodes', creatorB, {
      tvShowId: verticalId, season: 1, episode: 1, title: 'Foreign',
      sourceVideoUrl: 'https://cdn.example.com/v1.mp4',
    });
    assert.equal(foreign.statusCode, 404);

    const adminOwned = await call('POST', '/api/web-series/episodes', creatorA, {
      tvShowId: adminVerticalId, season: 1, episode: 1, title: 'Admin owned',
      sourceVideoUrl: 'https://cdn.example.com/v1.mp4',
    });
    assert.equal(adminOwned.statusCode, 404);

    const created = await call('POST', '/api/web-series/episodes', creatorA, {
      tvShowId: verticalId, season: 1, episode: 1, title: 'Vertical Ep 1',
      sourceVideoUrl: 'https://cdn.example.com/v1.mp4',
    });
    assert.equal(created.statusCode, 201);
    const createdBody = await bodyOf(created);
    verticalEpisodeId = createdBody.data.id;
    assert.equal(String(createdBody.data.createdBy), creatorAId);

    const list = ids(await bodyOf(await call('GET', `/api/web-series/episodes?tvShowId=${verticalId}`, creatorA)));
    assert.deepEqual(list, [verticalEpisodeId]);
    assert.equal((await call('GET', `/api/web-series/episodes?tvShowId=${verticalId}`, creatorB)).statusCode, 404);
    const otherList = ids(await bodyOf(await call('GET', '/api/web-series/episodes?limit=100', creatorB)));
    assert.ok(!otherList.includes(verticalEpisodeId));
  });

  test('creator cannot move a series between regular and vertical catalogs', async () => {
    const res = await call('PUT', `/api/tv-shows/${verticalId}`, creatorA, {
      description: 'Edited', contentType: 'tvShow', orientation: 'landscape',
    });
    assert.equal(res.statusCode, 200);
    const { TVShowModel } = await import('../src/models/TVShow.ts');
    const doc: any = await TVShowModel.findById(verticalId).lean();
    assert.equal(doc.contentType, 'webSeries');
    assert.equal(doc.orientation, 'portrait');
    assert.equal(doc.description, 'Edited');
  });

  test('submit for review, pending list, reject with reason, resubmit, approve', async () => {
    const submitted = await call('POST', `/api/tv-shows/item/${verticalId}/submit-review`, creatorA, { copyrightAttested: true });
    assert.equal(submitted.statusCode, 200);
    assert.equal((await bodyOf(submitted)).data.status, 'moderation');

    const pending = await bodyOf(await call('GET', '/api/tv-shows/pending-approvals?limit=100', adminToken));
    const row = pending.data.find((r: any) => String(r._id) === verticalId);
    assert.ok(row, 'vertical series appears in pending approvals');
    assert.equal(row.contentType, 'webSeries');

    // Not visible in the app while waiting for review.
    const beforeApproval = await call('GET', '/api/app/web-series?limit=100');
    assert.ok(!(beforeApproval.body as string).includes(verticalId), 'pending vertical series must not be in the app');

    const rejected = await call('POST', `/api/tv-shows/item/${verticalId}/reject`, adminToken, { rejectionReason: 'Episode 1 is blurry.' });
    assert.equal(rejected.statusCode, 200);
    const mine = await bodyOf(await call('GET', `/api/tv-shows/${verticalId}`, creatorA));
    assert.equal(mine.data.status, 'rejected');
    assert.equal(mine.data.rejectionReason, 'Episode 1 is blurry.');

    const resubmitted = await call('POST', `/api/tv-shows/item/${verticalId}/submit-review`, creatorA, { copyrightAttested: true });
    assert.equal(resubmitted.statusCode, 200);

    const approved = await call('POST', `/api/tv-shows/item/${verticalId}/approve`, adminToken, {});
    assert.equal(approved.statusCode, 200);
    assert.equal((await bodyOf(approved)).data.status, 'published');
  });

  test('approved creator vertical series is visible in the app like admin ones', async () => {
    const list = await call('GET', '/api/app/web-series?limit=100');
    assert.equal(list.statusCode, 200);
    const text = list.body as string;
    assert.ok(text.includes(verticalId), 'approved creator vertical series listed in app');
    assert.ok(text.includes(adminVerticalId), 'admin vertical series still listed');

    const detail = await call('GET', `/api/app/web-series/${verticalId}`);
    assert.equal(detail.statusCode, 200);
  });

  test('creators cannot delete vertical series or episodes', async () => {
    assert.equal((await call('DELETE', `/api/tv-shows/${verticalId}`, creatorA)).statusCode, 403);
    assert.equal((await call('DELETE', `/api/web-series/episodes/${verticalEpisodeId}`, creatorA)).statusCode, 403);
  });

  test('Shorts page management stays staff-only', async () => {
    assert.equal((await call('GET', '/api/web-series/shots/banners', creatorA)).statusCode, 403);
    assert.equal((await call('GET', '/api/web-series/shots/categories', creatorA)).statusCode, 403);
    assert.equal((await call('POST', '/api/web-series/shots/categories', creatorA, { name: 'Nope' })).statusCode, 403);
    assert.equal((await call('GET', '/api/web-series/shots/banners', adminToken)).statusCode, 200);
    assert.equal((await call('GET', '/api/web-series/shots/categories', adminToken)).statusCode, 200);
  });

  test('creator dashboard marks vertical series in recent submissions', async () => {
    const dash = await bodyOf(await call('GET', '/api/creator/dashboard', creatorA));
    const recent = dash.data.recentSubmissions as any[];
    const vertical = recent.find((r) => r.id === verticalId);
    const regular = recent.find((r) => r.id === regularId);
    assert.equal(vertical?.type, 'verticalSeries');
    assert.equal(regular?.type, 'tvShow');
  });
});
