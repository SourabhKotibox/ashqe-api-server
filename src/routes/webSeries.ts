import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import {
  getAllTVShows,
  getTVShowById,
  createTVShow,
  updateTVShow,
  deleteTVShow,
  updateTVShowStatus,
  toggleFeatured,
  toggleTrending,
  submitTVShowForReview,
  getTVShowProcessingStatus,
} from '../controllers/tvShowController';
import {
  getAllEpisodes,
  getEpisodeById,
  createEpisode,
  updateEpisode,
  deleteEpisode,
  getSeasons,
  toggleEpisodeLock,
} from '../controllers/episodeController';
import {
  createShotsBanner,
  createShotsCategory,
  deleteShotsBanner,
  deleteShotsCategory,
  listShotsBanners,
  listShotsCategories,
  updateShotsBanner,
  updateShotsCategory,
} from '../controllers/shotsController';
import { requirePermission } from '../middlewares/rbac';
import { denyInfluencerStaffOnly } from '../lib/creatorAccess';

/**
 * Admin routes for vertical web series (Manch24-style short dramas).
 * A web series is a TVShow document with contentType 'webSeries' and
 * orientation 'portrait'; its episodes are regular Episode documents, so
 * uploads, HLS transcoding and status polling reuse the TV show pipeline.
 * RBAC follows the TV show module.
 */
const forceWebSeriesQuery = async (request: FastifyRequest) => {
  const q = (request.query || {}) as Record<string, unknown>;
  request.query = { ...q, contentType: 'webSeries' };
};

const forceWebSeriesBody = async (request: FastifyRequest) => {
  const body = (request.body || {}) as Record<string, unknown>;
  body.contentType = 'webSeries';
  body.orientation = 'portrait';
  request.body = body;
};

const webSeries: FastifyPluginAsync = async (fastify) => {
  const view = { onRequest: [requirePermission('tvShows', 'canView')] };
  const create = { onRequest: [requirePermission('tvShows', 'canCreate')] };
  const edit = { onRequest: [requirePermission('tvShows', 'canEdit')] };
  const del = { onRequest: [requirePermission('tvShows', 'canDelete')] };

  // Episodes (registered before '/:id' so they are not captured as an id).
  // forceWebSeriesQuery scopes list/seasons and create/update parent checks.
  const webSeriesEpisodes = { preHandler: forceWebSeriesQuery };
  fastify.get('/episodes', { ...view, ...webSeriesEpisodes }, getAllEpisodes);
  fastify.get('/episodes/seasons', { ...view, ...webSeriesEpisodes }, getSeasons);
  fastify.post('/episodes', { ...create, ...webSeriesEpisodes }, createEpisode);
  fastify.get('/episodes/:id', { ...view, ...webSeriesEpisodes }, getEpisodeById);
  fastify.put('/episodes/:id', { ...edit, ...webSeriesEpisodes }, updateEpisode);
  fastify.delete('/episodes/:id', { ...del, ...webSeriesEpisodes }, deleteEpisode);
  fastify.patch('/episodes/:id/lock', { ...edit, ...webSeriesEpisodes }, toggleEpisodeLock);

  // Shorts page: banners + categories (tvShows permissions, same module).
  // Staff only: creators share the tvShows module but must not curate the Shorts page.
  const staffOnly = async (request: FastifyRequest, reply: FastifyReply) => {
    denyInfluencerStaffOnly(request, reply);
  };
  const staffView = { onRequest: [requirePermission('tvShows', 'canView'), staffOnly] };
  const staffCreate = { onRequest: [requirePermission('tvShows', 'canCreate'), staffOnly] };
  const staffEdit = { onRequest: [requirePermission('tvShows', 'canEdit'), staffOnly] };
  const staffDel = { onRequest: [requirePermission('tvShows', 'canDelete'), staffOnly] };
  fastify.get('/shots/banners', staffView, listShotsBanners);
  fastify.post('/shots/banners', staffCreate, createShotsBanner);
  fastify.put('/shots/banners/:id', staffEdit, updateShotsBanner);
  fastify.delete('/shots/banners/:id', staffDel, deleteShotsBanner);
  fastify.get('/shots/categories', staffView, listShotsCategories);
  fastify.post('/shots/categories', staffCreate, createShotsCategory);
  fastify.put('/shots/categories/:id', staffEdit, updateShotsCategory);
  fastify.delete('/shots/categories/:id', staffDel, deleteShotsCategory);

  // Series
  fastify.get('/', { ...view, preHandler: forceWebSeriesQuery }, getAllTVShows);
  fastify.post('/', { ...create, preHandler: forceWebSeriesBody }, createTVShow);
  fastify.post('/item/:id/submit-review', edit, submitTVShowForReview);
  fastify.get('/:id', view, getTVShowById);
  fastify.put('/:id', { ...edit, preHandler: forceWebSeriesBody }, updateTVShow);
  fastify.delete('/:id', del, deleteTVShow);
  fastify.patch('/:id/status', edit, updateTVShowStatus);
  fastify.patch('/:id/featured', edit, toggleFeatured);
  fastify.patch('/:id/trending', edit, toggleTrending);
  fastify.get('/:id/processing-status', view, getTVShowProcessingStatus);
};

export default webSeries;
