import type { FastifyPluginAsync } from 'fastify';
import {
  getAdminContentAnalytics,
  getCreatorContentAnalytics,
  getAdminCreatorRateHistory,
  getAdminCreatorRates,
  getAdminRevenueSettings,
  getCreatorOwnWatchHourRate,
  getCreatorRevenueOverview,
  getCreatorRevenueRate,
  getCreatorRevenueSeries,
  getCreatorRevenueSummary,
  getCreatorRevenueTitles,
  getCreatorWatchHourRate,
  putAdminCreatorRate,
  putAdminCreatorRatesBulk,
  putAdminRevenueSettings,
  putCreatorRevenueRate,
  putCreatorWatchHourRate,
} from '../controllers/creatorRevenueController';
import { authenticateAndAttach, requireCreatorRevenueAccess, requirePlatformAdmin } from '../middlewares/rbac';

/**
 * Creator revenue.
 * Influencer routes always scope to the signed-in creator.
 * Admin view routes are for superadmin, admin, or a staff user granted creatorRevenue.
 * Rate changes are for superadmin, admin, or creatorRevenue.canEdit.
 */
const creatorRevenueRoutes: FastifyPluginAsync = async (fastify) => {
  const creator = { onRequest: [authenticateAndAttach] };
  fastify.get('/creator/revenue/summary', creator, getCreatorRevenueSummary);
  fastify.get('/creator/revenue/titles', creator, getCreatorRevenueTitles);
  fastify.get('/creator/revenue/timeseries', creator, getCreatorRevenueSeries);
  fastify.get('/creator/revenue/content', creator, getCreatorContentAnalytics);
  fastify.get('/creator/revenue/rate', creator, getCreatorOwnWatchHourRate);

  const view = { onRequest: [requireCreatorRevenueAccess('canView')] };
  const edit = { onRequest: [requireCreatorRevenueAccess('canEdit')] };
  const platformAdmin = { onRequest: [requirePlatformAdmin] };
  fastify.get('/admin/revenue-settings', platformAdmin, getAdminRevenueSettings);
  fastify.put('/admin/revenue-settings', platformAdmin, putAdminRevenueSettings);
  fastify.get('/admin/creators/rates', platformAdmin, getAdminCreatorRates);
  fastify.put('/admin/creators/rates/bulk', platformAdmin, putAdminCreatorRatesBulk);
  fastify.put('/admin/creators/:creatorId/rate', platformAdmin, putAdminCreatorRate);
  fastify.get('/admin/creators/:creatorId/rate-history', platformAdmin, getAdminCreatorRateHistory);
  fastify.get('/admin/creator-revenue/rate', view, getCreatorRevenueRate);
  fastify.put('/admin/creator-revenue/rate', edit, putCreatorRevenueRate);
  fastify.get('/admin/creator-revenue/creators/:creatorId/rate', view, getCreatorWatchHourRate);
  fastify.put('/admin/creator-revenue/creators/:creatorId/rate', edit, putCreatorWatchHourRate);
  fastify.get('/admin/creator-revenue/overview', view, getCreatorRevenueOverview);
  fastify.get('/admin/content-analytics', view, getAdminContentAnalytics);
  fastify.get('/admin/creators/:creatorId/content-analytics', view, getAdminContentAnalytics);
};

export default creatorRevenueRoutes;
