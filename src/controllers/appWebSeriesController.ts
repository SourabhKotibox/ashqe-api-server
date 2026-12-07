import type { FastifyReply, FastifyRequest } from 'fastify';
import mongoose from 'mongoose';
import { TVShowModel } from '../models/TVShow';
import { EpisodeModel } from '../models/Episode';
import { BannerModel } from '../models/Banner';
import { UserLikeModel } from '../models/UserLike';
import { UserWishlistModel } from '../models/UserWishlist';
import { CategoryModel } from '../models/Category';
import { logger } from '../lib/logger';
import { buildShareUrl } from '../lib/config';
import { isS3Configured, getS3PublicUrl } from '../lib/s3';
import { extractOptionalUser } from '../lib/jwtHelper';
import { canAccessContent, resolveEffectiveUserPlan } from '../lib/subscriptionAccess';

/**
 * Public app endpoints for vertical web series (ported from Manch24 short dramas).
 *   GET /app/web-series              list of published web series
 *   GET /app/web-series/feed         reel feed: one card per series with its first playable episode
 *   GET /app/web-series/:id          series detail + every episode (video URL only when unlocked)
 */

const WEB_SERIES_FILTER = { contentType: 'webSeries', status: 'published' } as const;

type UrlResolver = (url?: string | null) => string | null;

const buildResolver = async (request: FastifyRequest): Promise<UrlResolver> => {
  const s3Active = await isS3Configured();
  let s3BaseUrl = '';
  if (s3Active) {
    const s3Url = await getS3PublicUrl('');
    s3BaseUrl = s3Url.endsWith('/') ? s3Url.slice(0, -1) : s3Url;
  }
  return (url) => {
    if (!url) return null;
    if (url.startsWith('http://') || url.startsWith('https://')) return url;
    const isLocalHls = url.startsWith('hls/') || url.startsWith('/uploads/hls/') || url.includes('/hls/');
    if (s3Active && !isLocalHls) {
      const key = url.replace(/^\/+/, '').replace(/^uploads\//, '');
      return `${s3BaseUrl}/${key}`;
    }
    let rel = url;
    if (!rel.startsWith('/uploads/')) {
      rel = rel.startsWith('uploads/') ? `/${rel}` : `/uploads/${rel.replace(/^\/+/, '')}`;
    }
    return `${request.protocol}://${request.hostname}${rel}`;
  };
};

const viewerPlan = async (request: FastifyRequest): Promise<string> => {
  const user = extractOptionalUser(request);
  if (!user?.userId) return 'free';
  try {
    return await resolveEffectiveUserPlan(user.userId);
  } catch {
    return 'free';
  }
};

const formatDuration = (seconds?: number | null) => {
  if (!seconds) return null;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}h ${m}m`;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
};

const QUALITY_RANK = ['2160p', '1440p', '1080p', '720p', '480p', '360p', '240p', '144p'];

const playableUrl = (ep: any) => {
  const qualities = Array.isArray(ep?.videoQualities) ? ep.videoQualities : [];
  const ranked = [...qualities]
    .filter((q: any) => typeof q?.url === 'string' && q.url.length > 0)
    .sort((a: any, b: any) => {
    const ia = QUALITY_RANK.indexOf(a.quality);
    const ib = QUALITY_RANK.indexOf(b.quality);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
  // Prefer a concrete rendition playlist: some mobile players fail on a
  // master m3u8 whose variant paths are relative.
  return ranked[0]?.url || ep?.hlsUrl || ep?.sourceVideoUrl || null;
};

const mapSeries = (s: any, resolve: UrlResolver, userPlan: string, episodeCount = 0) => {
  const plan = s.planRequired || 'free';
  return {
    id: s._id.toString(),
    title: s.title,
    description: s.description || null,
    shortDescription: s.shortDescription || null,
    thumbnail: resolve(s.thumbnail),
    posterImage: resolve(s.posterImage || s.thumbnail),
    bannerImage: resolve(s.bannerImage),
    genres: (s.genres || []).map((g: any) => g?.name || g),
    languages: (s.languages || []).map((l: any) => l?.name || l),
    year: s.year || null,
    rating: s.rating || null,
    views: s.views || 0,
    likes: s.likes || 0,
    featured: !!s.featured,
    trending: !!s.trending,
    contentType: 'webSeries',
    orientation: s.orientation || 'portrait',
    planRequired: plan,
    isLocked: !canAccessContent(plan, userPlan),
    episodeCount,
    trailerUrl: resolve(s.trailerUrl),
    shareUrl: buildShareUrl(s._id.toString(), 'show'),
  };
};

type ViewerFlags = { liked: Set<string>; saved: Set<string> };

/** Which of these episodes the (optional) logged-in viewer liked / saved. */
export const viewerEpisodeFlags = async (request: FastifyRequest, episodeIds: any[]): Promise<ViewerFlags> => {
  const empty: ViewerFlags = { liked: new Set(), saved: new Set() };
  const userId = extractOptionalUser(request)?.userId;
  if (!userId || !mongoose.Types.ObjectId.isValid(userId) || !episodeIds.length) return empty;
  const uid = new mongoose.Types.ObjectId(userId);
  const [likes, saves] = await Promise.all([
    UserLikeModel.find({ userId: uid, contentId: { $in: episodeIds }, contentModelType: 'Episode' }).select('contentId').lean(),
    UserWishlistModel.find({ userId: uid, contentId: { $in: episodeIds }, contentModelType: 'Episode' }).select('contentId').lean(),
  ]);
  return {
    liked: new Set(likes.map((l: any) => l.contentId.toString())),
    saved: new Set(saves.map((l: any) => l.contentId.toString())),
  };
};

const mapEpisode = (ep: any, series: any, resolve: UrlResolver, userPlan: string, flags?: ViewerFlags) => {
  const unlocked = !!ep.isFree || canAccessContent(series.planRequired || 'free', userPlan);
  const url = resolve(playableUrl(ep));
  return {
    id: ep._id.toString(),
    seriesId: series._id.toString(),
    season: ep.season,
    episode: ep.episode,
    title: ep.title,
    description: ep.description || null,
    thumbnail: resolve(ep.thumbnail || series.posterImage || series.thumbnail),
    duration: ep.duration || null,
    durationFormatted: formatDuration(ep.duration),
    isFree: !!ep.isFree,
    isLocked: !unlocked,
    processingStatus: ep.processingStatus || 'ready',
    videoUrl: unlocked ? url : null,
    hlsUrl: unlocked ? url : null,
    likeCount: Math.max(0, ep.likes || 0),
    isLiked: flags?.liked.has(ep._id.toString()) ?? false,
    isSaved: flags?.saved.has(ep._id.toString()) ?? false,
  };
};

const episodeCounts = async (ids: mongoose.Types.ObjectId[]) => {
  if (!ids.length) return new Map<string, number>();
  const rows = await EpisodeModel.aggregate([
    { $match: { tvShowId: { $in: ids }, processingStatus: 'ready' } },
    { $group: { _id: '$tvShowId', count: { $sum: 1 } } },
  ]);
  return new Map(rows.map((r: any) => [r._id.toString(), r.count as number]));
};

export const listWebSeries = async (request: FastifyRequest, reply: FastifyReply) => {
  try {
    const q = request.query as { page?: string; limit?: string; search?: string };
    const page = Math.max(1, Number(q.page || 1));
    const limit = Math.min(50, Math.max(1, Number(q.limit || 20)));
    const filter: any = { ...WEB_SERIES_FILTER };
    if (q.search) filter.title = new RegExp(String(q.search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');

    const [rows, total, resolve, userPlan] = await Promise.all([
      TVShowModel.find(filter)
        .populate('genres', 'name')
        .populate('languages', 'name')
        .sort({ featured: -1, createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      TVShowModel.countDocuments(filter),
      buildResolver(request),
      viewerPlan(request),
    ]);
    const counts = await episodeCounts(rows.map((r: any) => r._id));
    return reply.send({
      success: true,
      data: rows.map((s: any) => mapSeries(s, resolve, userPlan, counts.get(s._id.toString()) || 0)),
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error: any) {
    logger.error({ error }, 'Error listing web series');
    return reply.status(500).send({ success: false, message: 'Failed to fetch web series.' });
  }
};

export const getWebSeriesFeed = async (request: FastifyRequest, reply: FastifyReply) => {
  try {
    const q = request.query as { offset?: string; limit?: string };
    const offset = Math.max(0, Number(q.offset || 0));
    const limit = Math.min(20, Math.max(1, Number(q.limit || 10)));

    const [rows, resolve, userPlan] = await Promise.all([
      TVShowModel.find(WEB_SERIES_FILTER)
        .populate('genres', 'name')
        .sort({ featured: -1, trending: -1, createdAt: -1 })
        .skip(offset)
        .limit(limit)
        .lean(),
      buildResolver(request),
      viewerPlan(request),
    ]);
    const ids = rows.map((r: any) => r._id);
    const [counts, firstEpisodes] = await Promise.all([
      episodeCounts(ids),
      EpisodeModel.aggregate([
        { $match: { tvShowId: { $in: ids }, processingStatus: 'ready' } },
        { $sort: { season: 1, episode: 1 } },
        { $group: { _id: '$tvShowId', ep: { $first: '$$ROOT' } } },
      ]),
    ]);
    const firstBySeries = new Map(firstEpisodes.map((r: any) => [r._id.toString(), r.ep]));
    const flags = await viewerEpisodeFlags(request, firstEpisodes.map((r: any) => r.ep._id));

    const data = rows
      .map((s: any) => {
        const first = firstBySeries.get(s._id.toString());
        if (!first) return null; // nothing playable yet
        return {
          ...mapSeries(s, resolve, userPlan, counts.get(s._id.toString()) || 0),
          firstEpisode: mapEpisode(first, s, resolve, userPlan, flags),
        };
      })
      .filter(Boolean);

    return reply.send({
      success: true,
      data,
      pagination: { offset, limit, nextOffset: offset + rows.length, hasMore: rows.length === limit },
    });
  } catch (error: any) {
    logger.error({ error }, 'Error building web series feed');
    return reply.status(500).send({ success: false, message: 'Failed to fetch web series feed.' });
  }
};

export const getWebSeriesDetail = async (request: FastifyRequest, reply: FastifyReply) => {
  try {
    const { id } = request.params as { id: string };
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return reply.status(400).send({ success: false, message: 'Invalid web series ID.' });
    }
    const [series, resolve, userPlan] = await Promise.all([
      TVShowModel.findOne({ _id: id, ...WEB_SERIES_FILTER })
        .populate('genres', 'name')
        .populate('languages', 'name')
        .lean(),
      buildResolver(request),
      viewerPlan(request),
    ]);
    if (!series) return reply.status(404).send({ success: false, message: 'Web series not found.' });

    const episodes = await EpisodeModel.find({ tvShowId: series._id, processingStatus: 'ready' })
      .sort({ season: 1, episode: 1 })
      .lean();

    const flags = await viewerEpisodeFlags(request, episodes.map((e: any) => e._id));
    return reply.send({
      success: true,
      data: {
        ...mapSeries(series, resolve, userPlan, episodes.length),
        episodes: episodes.map((ep: any) => mapEpisode(ep, series, resolve, userPlan, flags)),
      },
    });
  } catch (error: any) {
    logger.error({ error }, 'Error getting web series detail');
    return reply.status(500).send({ success: false, message: 'Failed to fetch web series.' });
  }
};


/** Reels-style Explore feed of vertical series trailers. */
export const getVerticalExplore = async (request: FastifyRequest, reply: FastifyReply) => {
  try {
    const q = request.query as { offset?: string; limit?: string };
    const offset = Math.max(0, Number(q.offset || 0));
    const limit = Math.min(20, Math.max(1, Number(q.limit || 8)));

    const [rows, resolve, userPlan, total] = await Promise.all([
      TVShowModel.find(WEB_SERIES_FILTER)
        .populate('genres', 'name')
        .sort({ featured: -1, trending: -1, createdAt: -1 })
        .skip(offset)
        .limit(limit)
        .lean(),
      buildResolver(request),
      viewerPlan(request),
      TVShowModel.countDocuments(WEB_SERIES_FILTER),
    ]);
    const ids = rows.map((r: any) => r._id);
    const [counts, firstEpisodes] = await Promise.all([
      episodeCounts(ids),
      EpisodeModel.aggregate([
        { $match: { tvShowId: { $in: ids }, processingStatus: 'ready' } },
        { $sort: { season: 1, episode: 1 } },
        { $group: { _id: '$tvShowId', ep: { $first: '$$ROOT' } } },
      ]),
    ]);
    const firstBySeries = new Map(firstEpisodes.map((r: any) => [r._id.toString(), r.ep]));
    const flags = await viewerEpisodeFlags(request, firstEpisodes.map((r: any) => r.ep._id));

    const items = rows.map((s: any) => {
      const first = firstBySeries.get(s._id.toString());
      const mapped = first ? mapEpisode(first, s, resolve, userPlan, flags) : null;
      const trailer = resolve(s.trailerUrl) || mapped?.videoUrl || null;
      const locked = mapped ? mapped.isLocked : !canAccessContent(s.planRequired || 'free', userPlan);
      return {
        ...mapSeries(s, resolve, userPlan, counts.get(s._id.toString()) || 0),
        type: 'webSeries',
        trailerUrl: resolve(s.trailerUrl),
        videoUrl: locked ? null : trailer,
        firstEpisodeId: mapped?.id || '',
        firstEpisodeTitle: mapped?.title || '',
        firstEpisodeThumbnail: mapped?.thumbnail || resolve(s.thumbnail),
        firstEpisodeDuration: mapped?.duration || 0,
        firstEpisodeIsFree: mapped?.isFree ?? false,
        firstEpisode: mapped,
      };
    });

    return reply.send({
      success: true,
      data: {
        items,
        offset,
        limit,
        nextOffset: offset + rows.length,
        hasMore: offset + rows.length < total,
        total,
      },
    });
  } catch (error: any) {
    logger.error({ error }, 'Error building vertical explore feed');
    return reply.status(500).send({ success: false, message: 'Failed to fetch explore feed.' });
  }
};

/**
 * GET /app/web-series/home
 * Shorts page payload: admin-managed banners, admin-managed categories (each
 * with its published vertical series), plus trending / latest rails.
 */
export const getShotsHome = async (request: FastifyRequest, reply: FastifyReply) => {
  try {
    const now = new Date();
    const [resolve, userPlan] = await Promise.all([buildResolver(request), viewerPlan(request)]);

    const [bannerRows, categoryRows, allSeries] = await Promise.all([
      BannerModel.find({
        placement: 'shots',
        isActive: true,
        $and: [
          { $or: [{ startDate: { $exists: false } }, { startDate: null }, { startDate: { $lte: now } }] },
          { $or: [{ endDate: { $exists: false } }, { endDate: null }, { endDate: { $gte: now } }] },
        ],
      })
        .sort({ position: 1, createdAt: -1 })
        .limit(12)
        .lean(),
      CategoryModel.find({ scope: 'shots', isActive: true }).sort({ order: 1, createdAt: 1 }).lean(),
      TVShowModel.find(WEB_SERIES_FILTER)
        .populate('genres', 'name')
        .sort({ featured: -1, trending: -1, createdAt: -1 })
        .limit(200)
        .lean(),
    ]);

    const counts = await episodeCounts(allSeries.map((s: any) => s._id));
    const mapped = new Map<string, any>();
    for (const s of allSeries as any[]) {
      mapped.set(s._id.toString(), {
        ...mapSeries(s, resolve, userPlan, counts.get(s._id.toString()) || 0),
        type: 'webSeries',
        categoryIds: (s.categories || []).map((c: any) => c.toString()),
      });
    }

    const banners = (bannerRows as any[])
      .map((b) => {
        const series = b.contentId ? mapped.get(b.contentId.toString()) : null;
        if (!series) return null; // series unpublished/deleted -> hide banner
        return {
          id: b._id.toString(),
          title: b.title || series.title,
          subtitle: b.subtitle || series.shortDescription || '',
          imageUrl: resolve(b.imageUrl) || series.bannerImage || series.posterImage,
          ctaText: b.ctaText || 'Watch Now',
          seriesId: series.id,
          series,
        };
      })
      .filter(Boolean);

    const categories = (categoryRows as any[])
      .map((c) => ({
        id: c._id.toString(),
        name: c.name,
        slug: c.slug,
        thumbnail: resolve(c.thumbnail),
        series: [...mapped.values()].filter((s) => s.categoryIds.includes(c._id.toString())),
      }))
      .filter((c) => c.series.length > 0);

    const all = [...mapped.values()];
    return reply.send({
      success: true,
      data: {
        banners,
        categories,
        trending: all.filter((s) => s.trending || s.featured).slice(0, 20),
        latest: [...all].slice(0, 20),
        total: all.length,
      },
    });
  } catch (error: any) {
    logger.error({ error }, 'Error building shots home');
    return reply.status(500).send({ success: false, message: 'Failed to fetch shorts home.' });
  }
};
