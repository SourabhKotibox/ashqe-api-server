/**
 * Adds the display name of the plan a piece of content requires to API responses.
 *
 * Content stores a single "planRequired" key. Admin derives that key from the
 * plan's display name (see admin movie-form/tv-show-form planNameToKey), e.g.
 * "Silver" -> "silver", "Star Platinum" -> "star-platinum". Names containing
 * premium/vip, standard or basic collapse to those legacy tier keys.
 *
 * Response enrichment is additive: every object that carries planRequired /
 * contentPlan gets
 *   requiredPlanName: string | null          (null for free content)
 *   requiredPlan: { id, name, key, level } | null
 * Existing fields are untouched, so older app builds keep working.
 */

import type { FastifyInstance } from 'fastify';
import { SubscriptionPlanModel } from '../models/SubscriptionPlan';

export interface PlanLite {
  id: string;
  name: string;
  level: number;
  price: number;
  status: boolean;
}

export interface RequiredPlanInfo {
  id: string | null;
  name: string;
  key: string;
  level: number | null;
}

/** Same mapping admin uses when saving "Plan Required" on content. */
export function planNameToKey(name: unknown): string {
  const n = String(name || '').toLowerCase().trim();
  if (!n || n === 'free') return 'free';
  if (n.includes('premium') || n.includes('vip')) return 'premium';
  if (n.includes('standard')) return 'standard';
  if (n.includes('basic')) return 'basic';
  return n.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'standard';
}

const slug = (v: unknown) =>
  String(v || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

const titleFromKey = (key: string) =>
  key
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');

const byLevelThenPrice = (a: PlanLite, b: PlanLite) =>
  (a.level ?? 99) - (b.level ?? 99) || (a.price ?? 0) - (b.price ?? 0);

/**
 * Resolve the plan a content item requires.
 * - free / empty -> null
 * - exact key match (admin key, raw name, or plan id)
 * - legacy tier keys (basic/standard/premium) that no plan is named after ->
 *   lowest active plan at that level (or lowest paid plan when none)
 * - anything else -> prettified key (e.g. "star-platinum" -> "Star Platinum")
 */
export function resolveRequiredPlan(planRequired: unknown, plans: PlanLite[]): RequiredPlanInfo | null {
  const raw = String(planRequired ?? '').trim();
  const key = raw.toLowerCase();
  if (!key || key === 'free') return null;

  const exact = plans
    .filter(
      (p) =>
        planNameToKey(p.name) === key ||
        slug(p.name) === slug(raw) ||
        p.id === raw
    )
    .sort((a, b) => Number(b.status) - Number(a.status) || byLevelThenPrice(a, b));
  if (exact.length) {
    const p = exact[0];
    return { id: p.id, name: p.name, key, level: p.level ?? null };
  }

  const tierLevel: Record<string, number> = { basic: 1, standard: 2, premium: 3 };
  if (tierLevel[key]) {
    const active = plans.filter((p) => p.status !== false).sort(byLevelThenPrice);
    const atLevel = active.filter((p) => p.level === tierLevel[key]);
    const pick = atLevel[0] || active[0];
    if (pick) return { id: pick.id, name: pick.name, key, level: pick.level ?? null };
  }

  return { id: null, name: titleFromKey(key) || 'Paid', key, level: null };
}

let cache: { at: number; plans: PlanLite[] } | null = null;
const CACHE_MS = 60_000;

export async function loadPlansLite(): Promise<PlanLite[]> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.plans;
  const rows = await SubscriptionPlanModel.find({}).select('name level price status').lean();
  const plans: PlanLite[] = rows.map((r: any) => ({
    id: String(r._id),
    name: String(r.name || ''),
    level: typeof r.level === 'number' ? r.level : 1,
    price: typeof r.totalPrice === 'number' ? r.totalPrice : Number(r.price) || 0,
    status: r.status !== false,
  }));
  cache = { at: Date.now(), plans };
  return plans;
}

export function clearPlansCache() {
  cache = null;
}

const planKeyOf = (o: Record<string, unknown>): unknown => {
  if (typeof o.planRequired === 'string') return o.planRequired;
  if (typeof o.contentPlan === 'string') return o.contentPlan;
  return undefined;
};

const isPlainObject = (v: unknown): v is Record<string, unknown> => {
  if (!v || typeof v !== 'object') return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

/** True when any nested plain object carries a plan key. */
export function hasPlanKeys(payload: unknown, seen = new WeakSet<object>()): boolean {
  if (!payload || typeof payload !== 'object') return false;
  if (seen.has(payload as object)) return false;
  seen.add(payload as object);
  if (Array.isArray(payload)) return payload.some((v) => hasPlanKeys(v, seen));
  if (!isPlainObject(payload)) return false;
  if (planKeyOf(payload) !== undefined) return true;
  return Object.values(payload).some((v) => hasPlanKeys(v, seen));
}

/** Mutates payload in place, adding requiredPlan / requiredPlanName. */
export function annotateRequiredPlans(
  payload: unknown,
  plans: PlanLite[],
  seen = new WeakSet<object>()
): void {
  if (!payload || typeof payload !== 'object') return;
  if (seen.has(payload as object)) return;
  seen.add(payload as object);
  if (Array.isArray(payload)) {
    for (const v of payload) annotateRequiredPlans(v, plans, seen);
    return;
  }
  if (!isPlainObject(payload)) return;
  const key = planKeyOf(payload);
  if (key !== undefined && !('requiredPlanName' in payload)) {
    const info = resolveRequiredPlan(key, plans);
    payload.requiredPlan = info;
    payload.requiredPlanName = info ? info.name : null;
  }
  for (const v of Object.values(payload)) annotateRequiredPlans(v, plans, seen);
}

/** Global hook: additive plan labels on every JSON response that has content plan keys. */
export function registerRequiredPlanHook(fastify: FastifyInstance) {
  fastify.addHook('preSerialization', async (request, reply, payload) => {
    try {
      if (!hasPlanKeys(payload)) return payload;
      const plans = await loadPlansLite();
      annotateRequiredPlans(payload, plans);
    } catch (err) {
      request.log?.warn?.({ err }, 'requiredPlan annotation skipped');
    }
    return payload;
  });
}
