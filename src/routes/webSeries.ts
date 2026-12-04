import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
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
import { requirePermission } from '../middlewares/rbac';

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

  // Episodes (registered before '/:id' so they are not captured as an id)
  fastify.get('/episodes', view, getAllEpisodes);
  fastify.get('/episodes/seasons', view, getSeasons);
  fastify.post('/episodes', create, createEpisode);
  fastify.get('/episodes/:id', view, getEpisodeById);
  fastify.put('/episodes/:id', edit, updateEpisode);
  fastify.delete('/episodes/:id', del, deleteEpisode);
  fastify.patch('/episodes/:id/lock', edit, toggleEpisodeLock);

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
