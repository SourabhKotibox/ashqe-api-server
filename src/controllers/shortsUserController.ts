import type { FastifyReply, FastifyRequest } from 'fastify';
import mongoose from 'mongoose';
import { EpisodeModel } from '../models/Episode';
import { TVShowModel } from '../models/TVShow';
import { UserLikeModel } from '../models/UserLike';
import { UserWishlistModel } from '../models/UserWishlist';
import { onlyWebSeries } from '../lib/webSeriesScope';
import { logger } from '../lib/logger';

/**
 * Per-user Like / Save for Shorts (vertical series) episodes.
 * Reuses UserLike / UserWishlist with contentModelType 'Episode'.
 *   POST /app/web-series/episodes/:episodeId/like   toggle like
 *   POST /app/web-series/episodes/:episodeId/save   toggle save
 *   GET  /app/web-series/saved                      saved Shorts episodes
 */

const authUser = (request: FastifyRequest): mongoose.Types.ObjectId | null => {
  const id = (request.user as any)?.id;
  return id && mongoose.Types.ObjectId.isValid(id) ? new mongoose.Types.ObjectId(id) : null;
};

/** Episode must belong to a vertical (webSeries) show. */
const loadShortsEpisode = async (episodeId: string) => {
  if (!mongoose.Types.ObjectId.isValid(episodeId)) return null;
  const ep: any = await EpisodeModel.findById(episodeId).select('_id tvShowId likes title').lean();
  if (!ep) return null;
  const show = await TVShowModel.exists({ _id: ep.tvShowId, ...onlyWebSeries });
  return show ? ep : null;
};

export const toggleEpisodeLike = async (request: FastifyRequest, reply: FastifyReply) => {
  try {
    const userId = authUser(request);
    if (!userId) return reply.status(401).send({ success: false, message: 'Login required' });
    const { episodeId } = request.params as { episodeId: string };
    const ep = await loadShortsEpisode(episodeId);
    if (!ep) return reply.status(404).send({ success: false, message: 'Episode not found' });

    const existing = await UserLikeModel.findOne({ userId, contentId: ep._id });
    let isLiked: boolean;
    if (existing) {
      await UserLikeModel.deleteOne({ _id: existing._id });
      await EpisodeModel.updateOne({ _id: ep._id, likes: { $gt: 0 } }, { $inc: { likes: -1 } });
      isLiked = false;
    } else {
      await UserLikeModel.create({ userId, contentId: ep._id, contentModelType: 'Episode' });
      await EpisodeModel.updateOne({ _id: ep._id }, { $inc: { likes: 1 } });
      isLiked = true;
    }
    const fresh: any = await EpisodeModel.findById(ep._id).select('likes').lean();
    return { success: true, data: { episodeId, isLiked, likeCount: Math.max(0, fresh?.likes || 0) } };
  } catch (error: any) {
    logger.error({ error }, 'Error toggling shorts like');
    return reply.status(500).send({ success: false, message: 'Failed to update like' });
  }
};

export const toggleEpisodeSave = async (request: FastifyRequest, reply: FastifyReply) => {
  try {
    const userId = authUser(request);
    if (!userId) return reply.status(401).send({ success: false, message: 'Login required' });
    const { episodeId } = request.params as { episodeId: string };
    const ep = await loadShortsEpisode(episodeId);
    if (!ep) return reply.status(404).send({ success: false, message: 'Episode not found' });

    const filter = { userId, contentId: ep._id, profileId: null };
    const existing = await UserWishlistModel.findOne(filter);
    let isSaved: boolean;
    if (existing) {
      await UserWishlistModel.deleteOne({ _id: existing._id });
      isSaved = false;
    } else {
      await UserWishlistModel.create({ ...filter, contentModelType: 'Episode' });
      isSaved = true;
    }
    return { success: true, data: { episodeId, isSaved } };
  } catch (error: any) {
    logger.error({ error }, 'Error toggling shorts save');
    return reply.status(500).send({ success: false, message: 'Failed to update saved' });
  }
};

export const listSavedShorts = async (request: FastifyRequest, reply: FastifyReply) => {
  try {
    const userId = authUser(request);
    if (!userId) return reply.status(401).send({ success: false, message: 'Login required' });
    const q = request.query as { page?: string; limit?: string };
    const page = Math.max(1, Number(q.page || 1));
    const limit = Math.min(50, Math.max(1, Number(q.limit || 20)));

    const filter = { userId, profileId: null, contentModelType: 'Episode' as const };
    const [saved, total] = await Promise.all([
      UserWishlistModel.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      UserWishlistModel.countDocuments(filter),
    ]);
    const episodes: any[] = await EpisodeModel.find({ _id: { $in: saved.map((s: any) => s.contentId) } })
      .select('title season episode thumbnail tvShowId likes')
      .lean();
    const shows: any[] = await TVShowModel.find({ _id: { $in: episodes.map((e) => e.tvShowId) }, ...onlyWebSeries })
      .select('title thumbnail posterImage bannerImage')
      .lean();
    const epMap = new Map(episodes.map((e) => [e._id.toString(), e]));
    const showMap = new Map(shows.map((s) => [s._id.toString(), s]));

    const items = saved
      .map((s: any) => {
        const ep = epMap.get(s.contentId.toString());
        const show = ep ? showMap.get(ep.tvShowId.toString()) : null;
        if (!ep || !show) return null;
        return {
          episodeId: ep._id.toString(),
          seriesId: show._id.toString(),
          seriesTitle: show.title,
          episodeTitle: ep.title,
          season: ep.season,
          episode: ep.episode,
          thumbnail: ep.thumbnail || show.posterImage || show.thumbnail || null,
          posterImage: show.posterImage || show.thumbnail || null,
          likeCount: Math.max(0, ep.likes || 0),
          savedAt: s.createdAt,
        };
      })
      .filter(Boolean);
    return { success: true, data: { items, pagination: { page, limit, total, pages: Math.ceil(total / limit) } } };
  } catch (error: any) {
    logger.error({ error }, 'Error listing saved shorts');
    return reply.status(500).send({ success: false, message: 'Failed to load saved shorts' });
  }
};
