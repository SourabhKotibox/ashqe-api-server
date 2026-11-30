import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { isInfluencerRequest, requestUserId } from '../lib/creatorAccess';
import { resolveRevenuePeriod } from '../lib/creatorRevenue';
import { creatorContentAnalytics } from '../lib/creatorContentAnalytics';
import {
  RevenueValidationError,
  adminRevenueOverview,
  creatorRevenueSeries,
  creatorRevenueSummary,
  creatorRevenueTitles,
  getCreatorRateHistory,
  getCreatorRatePayload,
  getCreatorSelfRate,
  getRatePayload,
  getRevenueSettings,
  listCreatorRateItems,
  logRevenueFailure,
  putRevenueSettings,
  recordCreatorPlayback,
  setCreatorRatePerHour,
  setCreatorRatesBulk,
  setCreatorWatchHourRate,
  setWatchHourRate,
} from '../lib/creatorRevenueLedger';

const periodQuery = z.object({
  period: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  page: z.coerce.number().optional(),
  limit: z.coerce.number().optional(),
  creatorId: z.string().optional(),
  sort: z.string().optional(),
  order: z.string().optional(),
  type: z.string().optional(),
  status: z.string().optional(),
});

const heartbeatSchema = z.object({
  contentId: z.string().min(1),
  episodeId: z.string().min(1).optional(),
  contentType: z.string().max(40).optional(),
  sessionId: z.string().regex(/^[A-Za-z0-9:_-]{8,80}$/),
  clientEventId: z.string().regex(/^[A-Za-z0-9:_-]{8,80}$/),
  playedSeconds: z.coerce.number().min(0).max(86_400),
  positionSeconds: z.coerce.number().min(0).max(86_400 * 2),
  durationSeconds: z.coerce.number().min(0).max(86_400 * 2).optional(),
  profileId: z.string().max(80).optional(),
});

const rateSchema = z.object({
  rateInrPerHour: z.coerce.number(),
  note: z.string().max(240).optional(),
});

const settingsSchema = z.object({
  defaultRatePerHour: z.number().finite(),
});

const creatorRateSchema = z.object({
  ratePerHour: z.union([z.number().finite(), z.null()]),
});

const bulkCreatorRateSchema = z.object({
  creatorIds: z.array(z.string().min(1)).min(1).max(200),
  ratePerHour: z.union([z.number().finite(), z.null()]),
});

const sendContract = <T extends object>(reply: FastifyReply, shape: T) =>
  reply.send({ success: true, ...shape, data: shape });

const sendRevenueError = (
  reply: FastifyReply,
  error: unknown,
  logMessage: string,
  fallback: string
) => {
  if (error instanceof RevenueValidationError) {
    return reply.status(error.statusCode || 400).send({
      success: false,
      error: error.message,
      ...(error.details ? { errors: error.details } : {}),
    });
  }
  logRevenueFailure(error, logMessage);
  return reply.status(500).send({ success: false, error: fallback });
};

const clampPage = (value: unknown, fallback: number, max: number) => {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(max, n);
};

const readPeriod = (query: { period?: string; from?: string; to?: string }) => {
  const resolved = resolveRevenuePeriod({
    period: query.period,
    from: query.from || null,
    to: query.to || null,
  });
  return resolved;
};

/** Content analytics defaults to all-time. from/to without period means custom. */
const readContentPeriod = (query: { period?: string; from?: string; to?: string }) => {
  const hasRange = Boolean(query.from || query.to);
  return resolveRevenuePeriod({
    period: query.period || (hasRange ? 'custom' : 'all'),
    from: query.from || null,
    to: query.to || null,
  });
};

const creatorGuard = (request: FastifyRequest, reply: FastifyReply) => {
  if (!isInfluencerRequest(request)) {
    reply.status(403).send({ success: false, error: 'Creator revenue is only available to creator accounts' });
    return '';
  }
  const userId = requestUserId(request);
  if (!userId) {
    reply.status(401).send({ success: false, error: 'Unauthorized' });
    return '';
  }
  return userId;
};

/** POST /api/app/watch/heartbeat */
export const recordWatchHeartbeat = async (request: FastifyRequest, reply: FastifyReply) => {
  try {
    const role = String((request as any).user?.role || '');
    if (role && role !== 'user') {
      return reply.status(403).send({ success: false, error: 'Watch time can only be recorded by an app account' });
    }
    const parsed = heartbeatSchema.safeParse(request.body || {});
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: 'Validation failed', errors: parsed.error.flatten().fieldErrors });
    }
    const userId = (request as any).user?.id;
    if (!userId) return reply.status(401).send({ success: false, message: 'Unauthorized.' });
    const body = parsed.data;
    const result = await recordCreatorPlayback({
      source: 'heartbeat',
      viewerUserId: userId,
      contentId: body.contentId,
      episodeId: body.episodeId,
      contentType: body.contentType,
      sessionId: body.sessionId,
      clientEventId: body.clientEventId,
      profileId: body.profileId,
      playedSeconds: body.playedSeconds,
      positionSeconds: body.positionSeconds,
    });
    if (result.reason === 'not_found') {
      return reply.status(404).send({ success: false, message: 'Content not found.' });
    }
    if (result.reason === 'invalid' || result.reason === 'episode_mismatch' || result.reason === 'episode_required') {
      const message = result.reason === 'episode_mismatch'
        ? 'Episode does not belong to this series.'
        : result.reason === 'episode_required'
          ? 'episodeId is required when reporting watch time for a series.'
          : 'Invalid watch report.';
      return reply.status(400).send({ success: false, message });
    }
    return reply.send({ success: true, data: result });
  } catch (error: any) {
    logRevenueFailure(error, 'Error recording watch heartbeat');
    return reply.status(500).send({ success: false, message: 'Failed to record watch time.' });
  }
};

/** GET /api/creator/revenue/summary */
export const getCreatorRevenueSummary = async (request: FastifyRequest, reply: FastifyReply) => {
  try {
    const creatorId = creatorGuard(request, reply);
    if (!creatorId) return;
    const parsed = periodQuery.safeParse(request.query || {});
    if (!parsed.success) return reply.status(400).send({ success: false, error: 'Validation failed' });
    const period = readPeriod(parsed.data);
    if (period.ok === false) return reply.status(400).send({ success: false, error: period.error });
    const data = await creatorRevenueSummary(creatorId, period.period);
    return reply.send({ success: true, data });
  } catch (error: any) {
    if (error instanceof RevenueValidationError) return reply.status(error.statusCode || 400).send({ success: false, error: error.message });
    logRevenueFailure(error, 'Error building creator revenue summary');
    return reply.status(500).send({ success: false, error: 'Failed to load revenue summary' });
  }
};

/** GET /api/creator/revenue/titles */
export const getCreatorRevenueTitles = async (request: FastifyRequest, reply: FastifyReply) => {
  try {
    const creatorId = creatorGuard(request, reply);
    if (!creatorId) return;
    const parsed = periodQuery.safeParse(request.query || {});
    if (!parsed.success) return reply.status(400).send({ success: false, error: 'Validation failed' });
    const period = readPeriod(parsed.data);
    if (period.ok === false) return reply.status(400).send({ success: false, error: period.error });
    const page = clampPage(parsed.data.page, 1, 10_000);
    const limit = clampPage(parsed.data.limit, 20, 100);
    const data = await creatorRevenueTitles(creatorId, period.period, page, limit);
    const { pagination, ...rest } = data;
    return reply.send({ success: true, data: rest, pagination });
  } catch (error: any) {
    if (error instanceof RevenueValidationError) return reply.status(error.statusCode || 400).send({ success: false, error: error.message });
    logRevenueFailure(error, 'Error building creator revenue titles');
    return reply.status(500).send({ success: false, error: 'Failed to load revenue titles' });
  }
};

/** GET /api/creator/revenue/timeseries */
export const getCreatorRevenueSeries = async (request: FastifyRequest, reply: FastifyReply) => {
  try {
    const creatorId = creatorGuard(request, reply);
    if (!creatorId) return;
    const parsed = periodQuery.safeParse(request.query || {});
    if (!parsed.success) return reply.status(400).send({ success: false, error: 'Validation failed' });
    const period = readPeriod(parsed.data);
    if (period.ok === false) return reply.status(400).send({ success: false, error: period.error });
    const data = await creatorRevenueSeries(creatorId, period.period);
    return reply.send({ success: true, data });
  } catch (error: any) {
    if (error instanceof RevenueValidationError) return reply.status(error.statusCode || 400).send({ success: false, error: error.message });
    logRevenueFailure(error, 'Error building creator revenue series');
    return reply.status(500).send({ success: false, error: 'Failed to load revenue series' });
  }
};

/** GET /api/creator/revenue/rate — current rate for the signed-in creator. Read only. */
export const getCreatorOwnWatchHourRate = async (request: FastifyRequest, reply: FastifyReply) => {
  try {
    const creatorId = creatorGuard(request, reply);
    if (!creatorId) return;
    const shape = await getCreatorSelfRate(creatorId);
    return sendContract(reply, shape);
  } catch (error: unknown) {
    return sendRevenueError(reply, error, 'Error reading the signed-in creator rate', 'Failed to load the watch-hour rate');
  }
};

const adminIdOf = (request: FastifyRequest) => {
  const admin = (request as any).adminUser;
  return String(admin?._id || admin?.id || '');
};

/** GET /api/admin/revenue-settings */
export const getAdminRevenueSettings = async (_request: FastifyRequest, reply: FastifyReply) => {
  try {
    return sendContract(reply, await getRevenueSettings());
  } catch (error: unknown) {
    return sendRevenueError(reply, error, 'Error reading revenue settings', 'Failed to load revenue settings');
  }
};

/** PUT /api/admin/revenue-settings */
export const putAdminRevenueSettings = async (request: FastifyRequest, reply: FastifyReply) => {
  try {
    const parsed = settingsSchema.safeParse(request.body || {});
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: 'defaultRatePerHour must be a number >= 0', errors: parsed.error.flatten().fieldErrors });
    }
    const shape = await putRevenueSettings({
      defaultRatePerHour: parsed.data.defaultRatePerHour,
      setBy: adminIdOf(request),
    });
    return sendContract(reply, shape);
  } catch (error: unknown) {
    return sendRevenueError(reply, error, 'Error updating revenue settings', 'Failed to update revenue settings');
  }
};

/** GET /api/admin/creators/rates */
export const getAdminCreatorRates = async (request: FastifyRequest, reply: FastifyReply) => {
  try {
    const query = (request.query || {}) as { search?: string; page?: string; limit?: string };
    const shape = await listCreatorRateItems({
      search: query.search,
      page: clampPage(query.page, 1, 10_000),
      limit: clampPage(query.limit, 20, 100),
    });
    return sendContract(reply, shape);
  } catch (error: unknown) {
    return sendRevenueError(reply, error, 'Error listing creator rates', 'Failed to load creator rates');
  }
};

/** PUT /api/admin/creators/:creatorId/rate */
export const putAdminCreatorRate = async (request: FastifyRequest, reply: FastifyReply) => {
  try {
    const { creatorId } = request.params as { creatorId: string };
    const parsed = creatorRateSchema.safeParse(request.body || {});
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: 'ratePerHour must be a number >= 0, or null to use the default', errors: parsed.error.flatten().fieldErrors });
    }
    const shape = await setCreatorRatePerHour({
      creatorId,
      ratePerHour: parsed.data.ratePerHour,
      setBy: adminIdOf(request),
    });
    return sendContract(reply, shape);
  } catch (error: unknown) {
    return sendRevenueError(reply, error, 'Error updating a creator rate', 'Failed to update the creator rate');
  }
};

/** PUT /api/admin/creators/rates/bulk */
export const putAdminCreatorRatesBulk = async (request: FastifyRequest, reply: FastifyReply) => {
  try {
    const parsed = bulkCreatorRateSchema.safeParse(request.body || {});
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: 'creatorIds and ratePerHour are required', errors: parsed.error.flatten().fieldErrors });
    }
    const shape = await setCreatorRatesBulk({
      creatorIds: parsed.data.creatorIds,
      ratePerHour: parsed.data.ratePerHour,
      setBy: adminIdOf(request),
    });
    return sendContract(reply, shape);
  } catch (error: unknown) {
    return sendRevenueError(reply, error, 'Error bulk-updating creator rates', 'Failed to update creator rates');
  }
};

/** GET /api/admin/creators/:creatorId/rate-history */
export const getAdminCreatorRateHistory = async (request: FastifyRequest, reply: FastifyReply) => {
  try {
    const { creatorId } = request.params as { creatorId: string };
    return sendContract(reply, await getCreatorRateHistory(creatorId));
  } catch (error: unknown) {
    return sendRevenueError(reply, error, 'Error reading creator rate history', 'Failed to load creator rate history');
  }
};

/** GET /api/admin/creator-revenue/creators/:creatorId/rate */
export const getCreatorWatchHourRate = async (request: FastifyRequest, reply: FastifyReply) => {
  try {
    const { creatorId } = request.params as { creatorId: string };
    return reply.send({ success: true, data: await getCreatorRatePayload(creatorId) });
  } catch (error: any) {
    if (error instanceof RevenueValidationError) return reply.status(error.statusCode || 400).send({ success: false, error: error.message });
    logRevenueFailure(error, 'Error reading a creator watch-hour rate');
    return reply.status(500).send({ success: false, error: 'Failed to load the creator watch-hour rate' });
  }
};

/** PUT /api/admin/creator-revenue/creators/:creatorId/rate */
export const putCreatorWatchHourRate = async (request: FastifyRequest, reply: FastifyReply) => {
  try {
    const { creatorId } = request.params as { creatorId: string };
    const parsed = rateSchema.safeParse(request.body || {});
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: 'Validation failed', errors: parsed.error.flatten().fieldErrors });
    }
    const admin = (request as any).adminUser;
    await setCreatorWatchHourRate({
      creatorId,
      rateInrPerHour: parsed.data.rateInrPerHour,
      note: parsed.data.note,
      setBy: String(admin?._id || admin?.id || ''),
    });
    return reply.send({ success: true, data: await getCreatorRatePayload(creatorId) });
  } catch (error: any) {
    if (error instanceof RevenueValidationError) return reply.status(error.statusCode || 400).send({ success: false, error: error.message });
    logRevenueFailure(error, 'Error updating a creator watch-hour rate');
    return reply.status(500).send({ success: false, error: 'Failed to update the creator watch-hour rate' });
  }
};

/** GET /api/admin/creator-revenue/rate — global default */
export const getCreatorRevenueRate = async (_request: FastifyRequest, reply: FastifyReply) => {
  try {
    return reply.send({ success: true, data: await getRatePayload() });
  } catch (error: any) {
    logRevenueFailure(error, 'Error reading creator revenue rate');
    return reply.status(500).send({ success: false, error: 'Failed to load the watch-hour rate' });
  }
};

/** PUT /api/admin/creator-revenue/rate */
export const putCreatorRevenueRate = async (request: FastifyRequest, reply: FastifyReply) => {
  try {
    const parsed = rateSchema.safeParse(request.body || {});
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: 'Validation failed', errors: parsed.error.flatten().fieldErrors });
    }
    const admin = (request as any).adminUser;
    await setWatchHourRate({
      rateInrPerHour: parsed.data.rateInrPerHour,
      note: parsed.data.note,
      setBy: String(admin?._id || admin?.id || ''),
    });
    return reply.send({ success: true, data: await getRatePayload() });
  } catch (error: any) {
    if (error instanceof RevenueValidationError) return reply.status(error.statusCode || 400).send({ success: false, error: error.message });
    logRevenueFailure(error, 'Error updating creator revenue rate');
    return reply.status(500).send({ success: false, error: 'Failed to update the watch-hour rate' });
  }
};

const sendContentAnalytics = async (
  request: FastifyRequest,
  reply: FastifyReply,
  creatorId: string | null
) => {
  const parsed = periodQuery.safeParse(request.query || {});
  if (!parsed.success) return reply.status(400).send({ success: false, error: 'Validation failed' });
  const period = readContentPeriod(parsed.data);
  if (period.ok === false) return reply.status(400).send({ success: false, error: period.error });
  const data = await creatorContentAnalytics({
    creatorId,
    period: period.period,
    page: clampPage(parsed.data.page, 1, 10_000),
    limit: clampPage(parsed.data.limit, 20, 100),
    sort: parsed.data.sort,
    order: parsed.data.order,
    type: parsed.data.type,
    status: parsed.data.status,
  });
  const { pagination, ...rest } = data;
  return reply.send({ success: true, data: rest, pagination });
};

/**
 * GET /api/creator/revenue/content
 * Own catalog only. A creatorId query is ignored.
 * Query: period (today|7d|30d|custom|all, default all), from, to (YYYY-MM-DD),
 * sort (watchHours|revenue, default watchHours), order (asc|desc, default desc),
 * type (movie|series), status (published|draft|processing|moderation|rejected|removed),
 * page, limit (default 20, max 100).
 */
export const getCreatorContentAnalytics = async (request: FastifyRequest, reply: FastifyReply) => {
  try {
    const creatorId = creatorGuard(request, reply);
    if (!creatorId) return;
    return await sendContentAnalytics(request, reply, creatorId);
  } catch (error: any) {
    if (error instanceof RevenueValidationError) return reply.status(error.statusCode || 400).send({ success: false, error: error.message });
    logRevenueFailure(error, 'Error building creator content analytics');
    return reply.status(500).send({ success: false, error: 'Failed to load content analytics' });
  }
};

/**
 * GET /api/admin/creators/:creatorId/content-analytics
 * GET /api/admin/content-analytics (?creatorId= optional)
 * Same query and JSON shape as the creator route. Admin rows also include every
 * creator when creatorId is omitted. Requires creator revenue view access
 * (superadmin, admin, or creatorRevenue.canView). Influencers are rejected.
 */
export const getAdminContentAnalytics = async (request: FastifyRequest, reply: FastifyReply) => {
  try {
    const params = (request.params || {}) as { creatorId?: string };
    const query = (request.query || {}) as { creatorId?: string };
    const creatorId = params.creatorId || query.creatorId || null;
    return await sendContentAnalytics(request, reply, creatorId);
  } catch (error: any) {
    if (error instanceof RevenueValidationError) return reply.status(error.statusCode || 400).send({ success: false, error: error.message });
    logRevenueFailure(error, 'Error building admin content analytics');
    return reply.status(500).send({ success: false, error: 'Failed to load content analytics' });
  }
};

/** GET /api/admin/creator-revenue/overview */
export const getCreatorRevenueOverview = async (request: FastifyRequest, reply: FastifyReply) => {
  try {
    const parsed = periodQuery.safeParse(request.query || {});
    if (!parsed.success) return reply.status(400).send({ success: false, error: 'Validation failed' });
    const period = readPeriod(parsed.data);
    if (period.ok === false) return reply.status(400).send({ success: false, error: period.error });
    const page = clampPage(parsed.data.page, 1, 10_000);
    const limit = clampPage(parsed.data.limit, 20, 100);
    const data = await adminRevenueOverview({
      period: period.period,
      creatorId: parsed.data.creatorId,
      page,
      limit,
    });
    const { pagination, ...rest } = data;
    return reply.send({ success: true, data: rest, pagination });
  } catch (error: any) {
    if (error instanceof RevenueValidationError) return reply.status(error.statusCode || 400).send({ success: false, error: error.message });
    logRevenueFailure(error, 'Error building creator revenue overview');
    return reply.status(500).send({ success: false, error: 'Failed to load revenue overview' });
  }
};
