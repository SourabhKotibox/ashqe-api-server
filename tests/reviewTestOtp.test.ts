import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'review-test-secret';
process.env.STORAGE_DRIVER = 'local';

const REVIEW_PHONE = '7888359071';
const REVIEW_OTP = '1234';
const OTHER_PHONE = '9000000123';

const providerCalls: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init?: any) => {
  const url = String(input);
  if (/messagecentral/i.test(url)) {
    providerCalls.push(url.split('?')[0]);
    return new Response(
      JSON.stringify({ responseCode: 400, message: 'WRONG_OTP_PROVIDED (stubbed provider)' }),
      { status: 400, headers: { 'content-type': 'application/json' } }
    );
  }
  return realFetch(input, init);
}) as typeof fetch;

describe('reviewer test login (REVIEW_TEST_PHONE / REVIEW_TEST_OTP)', { concurrency: 1, timeout: 180000 }, () => {
  let mongod: { stop: () => Promise<void> };
  let mongoose: typeof import('mongoose');
  let app: any;

  const post = async (url: string, body: unknown) => {
    const res = await app.inject({
      method: 'POST',
      url,
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify(body),
    });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : {} };
  };

  before(async () => {
    process.env.REVIEW_TEST_PHONE = REVIEW_PHONE;
    process.env.REVIEW_TEST_OTP = REVIEW_OTP;
    const { MongoMemoryServer } = await import('mongodb-memory-server');
    mongoose = await import('mongoose');
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    // Message Gateway "configured" so non-review numbers go through the (stubbed) provider path.
    const { SettingsModel } = await import('../src/models/Settings.ts');
    await SettingsModel.create({
      messageCentralEnabled: true,
      messageCentralCustomerId: 'C-TEST',
      messageCentralAuthToken: 'stub-token',
    } as any);
    app = (await import('../src/app.ts')).default;
    await app.ready();
  });

  after(async () => {
    await app?.close();
    await mongoose?.disconnect();
    await mongod?.stop();
    globalThis.fetch = realFetch;
  });

  test('send-otp for reviewer number succeeds without calling the SMS provider', async () => {
    providerCalls.length = 0;
    const r = await post('/api/app/auth/send-otp', { mobileNumber: REVIEW_PHONE });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.success, true);
    assert.equal(r.body.verificationId, 'review-test-otp');
    assert.equal(providerCalls.length, 0);
  });

  test('send-otp accepts +91 prefix for reviewer number', async () => {
    providerCalls.length = 0;
    const r = await post('/api/app/auth/send-otp', { mobileNumber: `+91${REVIEW_PHONE}` });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.verificationId, 'review-test-otp');
    assert.equal(providerCalls.length, 0);
  });

  test('verify-otp reviewer number + 1234 logs in and creates a normal user', async () => {
    providerCalls.length = 0;
    const r = await post('/api/app/auth/verify-otp', {
      mobileNumber: REVIEW_PHONE,
      otp: REVIEW_OTP,
      verificationId: 'review-test-otp',
      deviceId: 'reviewer-device-1',
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.success, true);
    assert.ok(r.body.accessToken);
    assert.ok(r.body.userId);
    assert.equal(providerCalls.length, 0);
    const { UserModel } = await import('../src/models/User.ts');
    const u = await UserModel.findOne({ phone: REVIEW_PHONE }).lean();
    assert.ok(u, 'user created');
  });

  test('verify-otp reviewer number + wrong OTP is rejected', async () => {
    const r = await post('/api/app/auth/verify-otp', {
      mobileNumber: REVIEW_PHONE,
      otp: '4321',
      verificationId: 'review-test-otp',
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.success, false);
  });

  test('other numbers still go to the SMS provider; 1234 does not log them in', async () => {
    providerCalls.length = 0;
    const s = await post('/api/app/auth/send-otp', { mobileNumber: OTHER_PHONE });
    assert.notEqual(s.body.verificationId, 'review-test-otp');
    assert.ok(providerCalls.length > 0, 'provider called for other number');

    providerCalls.length = 0;
    const v = await post('/api/app/auth/verify-otp', {
      mobileNumber: OTHER_PHONE,
      otp: REVIEW_OTP,
      verificationId: '12345',
    });
    assert.equal(v.status, 400);
    assert.ok(providerCalls.length > 0, 'provider called for other number verify');
  });

  test('bypass is off when env vars are unset', async () => {
    const savedPhone = process.env.REVIEW_TEST_PHONE;
    const savedOtp = process.env.REVIEW_TEST_OTP;
    delete process.env.REVIEW_TEST_PHONE;
    delete process.env.REVIEW_TEST_OTP;
    try {
      providerCalls.length = 0;
      const s = await post('/api/app/auth/send-otp', { mobileNumber: REVIEW_PHONE });
      assert.notEqual(s.body.verificationId, 'review-test-otp');
      assert.ok(providerCalls.length > 0);
      const v = await post('/api/app/auth/verify-otp', {
        mobileNumber: REVIEW_PHONE,
        otp: REVIEW_OTP,
        verificationId: '12345',
      });
      assert.equal(v.status, 400);
    } finally {
      process.env.REVIEW_TEST_PHONE = savedPhone;
      process.env.REVIEW_TEST_OTP = savedOtp;
    }
  });
});
