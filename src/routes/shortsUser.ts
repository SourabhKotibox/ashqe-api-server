import type { FastifyPluginAsync } from 'fastify';
import { listSavedShorts, toggleEpisodeLike, toggleEpisodeSave } from '../controllers/shortsUserController';

/** Auth-required Shorts like/save routes, mounted at /app/web-series. */
const shortsUserRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook('onRequest', async (request, reply) => {
    try {
      await request.jwtVerify();
    } catch (err) {
      reply.send(err);
    }
  });
  fastify.post('/episodes/:episodeId/like', toggleEpisodeLike);
  fastify.post('/episodes/:episodeId/save', toggleEpisodeSave);
  fastify.get('/saved', listSavedShorts);
};

export default shortsUserRoutes;
