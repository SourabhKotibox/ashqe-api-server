import test from 'node:test';
import assert from 'node:assert/strict';
import { planHlsRenditions } from '../src/services/videoProcessor';

test('landscape sources keep the original 16:9 ladder', () => {
  const plan = planHlsRenditions({ width: 1920, height: 1080 });
  assert.deepEqual(plan.map((q) => q.name), ['144p', '240p', '360p', '480p', '720p', '1080p']);
  const top = plan[plan.length - 1];
  assert.equal(top.scale, '1920:1080');
  assert.equal(top.resolution, '1920x1080');
});

test('vertical 9:16 sources are laddered on width and keep their aspect ratio', () => {
  const plan = planHlsRenditions({ width: 1080, height: 1920 });
  assert.deepEqual(plan.map((q) => q.name), ['144p', '240p', '360p', '480p', '720p', '1080p']);
  const byName = Object.fromEntries(plan.map((q) => [q.name, q]));
  assert.equal(byName['1080p'].scale, '1080:1920');
  assert.equal(byName['720p'].resolution, '720x1280');
  assert.equal(byName['480p'].resolution, '480x854');
  for (const q of plan) {
    const [w, h] = q.resolution.split('x').map(Number);
    assert.ok(h > w, `${q.name} should stay portrait`);
    assert.equal(w % 2, 0);
    assert.equal(h % 2, 0);
  }
});

test('small vertical clips still get at least one rendition', () => {
  const plan = planHlsRenditions({ width: 100, height: 178 });
  assert.equal(plan.length, 1);
  assert.equal(plan[0].name, '144p');
});

test('unknown resolution falls back to the full landscape ladder', () => {
  const plan = planHlsRenditions(null);
  assert.equal(plan.length, 8);
});
