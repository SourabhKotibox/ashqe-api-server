import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  planNameToKey,
  resolveRequiredPlan,
  annotateRequiredPlans,
  hasPlanKeys,
  type PlanLite,
} from '../src/lib/requiredPlan';

const plans: PlanLite[] = [
  { id: 'p1', name: 'Silver', level: 1, price: 49, status: true },
  { id: 'p2', name: 'Gold', level: 2, price: 132, status: true },
  { id: 'p3', name: 'Platinum', level: 3, price: 240, status: true },
  { id: 'p4', name: 'Star Platinum', level: 4, price: 449, status: true },
];

test('admin key mapping matches plan names', () => {
  assert.equal(planNameToKey('Silver'), 'silver');
  assert.equal(planNameToKey('Star Platinum'), 'star-platinum');
  assert.equal(planNameToKey('VIP Pass'), 'premium');
});

test('resolves named plans from stored keys', () => {
  assert.equal(resolveRequiredPlan('silver', plans)?.name, 'Silver');
  assert.equal(resolveRequiredPlan('gold', plans)?.id, 'p2');
  assert.equal(resolveRequiredPlan('star-platinum', plans)?.name, 'Star Platinum');
  assert.equal(resolveRequiredPlan('p3', plans)?.name, 'Platinum');
});

test('free content has no required plan', () => {
  assert.equal(resolveRequiredPlan('free', plans), null);
  assert.equal(resolveRequiredPlan('', plans), null);
  assert.equal(resolveRequiredPlan(undefined, plans), null);
});

test('legacy tier keys fall back to lowest plan at that level', () => {
  assert.equal(resolveRequiredPlan('basic', plans)?.name, 'Silver');
  assert.equal(resolveRequiredPlan('standard', plans)?.name, 'Gold');
  assert.equal(resolveRequiredPlan('premium', plans)?.name, 'Platinum');
});

test('unknown keys are prettified', () => {
  assert.equal(resolveRequiredPlan('star-platinum', [])?.name, 'Star Platinum');
});

test('duplicate keys pick the lowest level plan', () => {
  const dup = [...plans, { id: 'p5', name: 'Gold', level: 5, price: 10, status: true }];
  assert.equal(resolveRequiredPlan('gold', dup)?.id, 'p2');
});

test('annotates nested responses additively', () => {
  const payload: any = {
    success: true,
    data: {
      sections: [{ shows: [{ id: 'a', planRequired: 'silver', contentPlan: 'silver', isLocked: true }] }],
      banners: [{ content: { id: 'b', contentPlan: 'free' } }],
      series: { id: 'c', planRequired: 'gold' },
    },
  };
  assert.equal(hasPlanKeys(payload), true);
  annotateRequiredPlans(payload, plans);
  const show = payload.data.sections[0].shows[0];
  assert.equal(show.requiredPlanName, 'Silver');
  assert.equal(show.planRequired, 'silver');
  assert.equal(show.isLocked, true);
  assert.equal(payload.data.banners[0].content.requiredPlanName, null);
  assert.equal(payload.data.banners[0].content.requiredPlan, null);
  assert.equal(payload.data.series.requiredPlan.name, 'Gold');
  assert.equal(hasPlanKeys({ success: true, data: [] }), false);
});
