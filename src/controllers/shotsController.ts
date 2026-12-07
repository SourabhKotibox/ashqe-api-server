import type { FastifyReply, FastifyRequest } from 'fastify';
import mongoose from 'mongoose';
import { BannerModel } from '../models/Banner';
import { CategoryModel } from '../models/Category';
import { TVShowModel } from '../models/TVShow';
import { onlyWebSeries } from '../lib/webSeriesScope';

/**
 * Admin CRUD for the Shorts (vertical series) page: banners and categories.
 * Banners reuse the Banner collection with placement 'shots'; categories reuse
 * the Category collection with scope 'shots'. Series are assigned to a
 * category through the existing TVShow.categories field.
 */

const isId = (v: unknown): v is string => typeof v === 'string' && mongoose.isValidObjectId(v);
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : undefined);
const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : v === 'true' ? true : v === 'false' ? false : d);

const slugify = (name: string) =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || 'category';

const seriesBrief = (s: any) =>
  s
    ? {
        id: s._id.toString(),
        title: s.title,
        thumbnail: s.thumbnail || null,
        posterImage: s.posterImage || null,
        bannerImage: s.bannerImage || null,
        status: s.status,
      }
    : null;

const mapBanner = (b: any, series: any) => ({
  id: b._id.toString(),
  title: b.title,
  subtitle: b.subtitle || '',
  imageUrl: b.imageUrl,
  ctaText: b.ctaText || 'Watch Now',
  position: b.position ?? 0,
  isActive: !!b.isActive,
  seriesId: b.contentId ? b.contentId.toString() : null,
  series: seriesBrief(series),
  createdAt: b.createdAt,
});

const pickArt = (s: any) => s?.bannerImage || s?.posterImage || s?.thumbnail || '';

const loadSeries = async (ids: any[]) => {
  const clean = ids.filter(Boolean);
  if (!clean.length) return new Map<string, any>();
  const rows = await TVShowModel.find({ _id: { $in: clean }, ...onlyWebSeries })
    .select('title thumbnail posterImage bannerImage status')
    .lean();
  return new Map(rows.map((r: any) => [r._id.toString(), r]));
};

// ---------------------------------------------------------------- banners

export const listShotsBanners = async () => {
  const rows = await BannerModel.find({ placement: 'shots' }).sort({ position: 1, createdAt: -1 }).lean();
  const map = await loadSeries(rows.map((r: any) => r.contentId));
  return { success: true, data: rows.map((r: any) => mapBanner(r, map.get(String(r.contentId)))) };
};

export const createShotsBanner = async (request: FastifyRequest, reply: FastifyReply) => {
  const body = (request.body || {}) as Record<string, unknown>;
  if (!isId(body.seriesId)) {
    return reply.status(400).send({ success: false, message: 'seriesId is required' });
  }
  const series: any = await TVShowModel.findOne({ _id: body.seriesId, ...onlyWebSeries }).lean();
  if (!series) return reply.status(404).send({ success: false, message: 'Vertical series not found' });

  const imageUrl = str(body.imageUrl) || pickArt(series);
  if (!imageUrl) {
    return reply.status(400).send({
      success: false,
      message: 'This series has no artwork. Provide an image URL for the banner.',
    });
  }
  const last: any = await BannerModel.findOne({ placement: 'shots' }).sort({ position: -1 }).lean();
  const banner = await BannerModel.create({
    title: str(body.title) || series.title,
    subtitle: str(body.subtitle) || series.shortDescription || '',
    imageUrl,
    ctaText: str(body.ctaText) || 'Watch Now',
    contentId: series._id,
    contentType: 'webSeries',
    placement: 'shots',
    type: 'hero',
    position: Number.isFinite(Number(body.position)) && body.position !== undefined
      ? Number(body.position)
      : (last?.position ?? 0) + 1,
    isActive: bool(body.isActive, true),
    targetPlatforms: ['mobile', 'web'],
  });
  return reply.status(201).send({ success: true, data: mapBanner(banner.toObject(), series) });
};

export const updateShotsBanner = async (request: FastifyRequest, reply: FastifyReply) => {
  const { id } = request.params as { id: string };
  if (!isId(id)) return reply.status(400).send({ success: false, message: 'Invalid id' });
  const body = (request.body || {}) as Record<string, unknown>;
  const set: Record<string, unknown> = {};
  if (body.title !== undefined) set.title = str(body.title);
  if (body.subtitle !== undefined) set.subtitle = str(body.subtitle);
  if (body.ctaText !== undefined) set.ctaText = str(body.ctaText) || 'Watch Now';
  if (body.imageUrl !== undefined && str(body.imageUrl)) set.imageUrl = str(body.imageUrl);
  if (body.position !== undefined && Number.isFinite(Number(body.position))) set.position = Number(body.position);
  if (body.isActive !== undefined) set.isActive = bool(body.isActive, true);
  if (body.seriesId !== undefined) {
    if (!isId(body.seriesId)) return reply.status(400).send({ success: false, message: 'Invalid seriesId' });
    const s = await TVShowModel.findOne({ _id: body.seriesId, ...onlyWebSeries }).select('_id').lean();
    if (!s) return reply.status(404).send({ success: false, message: 'Vertical series not found' });
    set.contentId = body.seriesId;
  }
  const banner: any = await BannerModel.findOneAndUpdate(
    { _id: id, placement: 'shots' },
    { $set: set },
    { new: true },
  ).lean();
  if (!banner) return reply.status(404).send({ success: false, message: 'Banner not found' });
  const map = await loadSeries([banner.contentId]);
  return { success: true, data: mapBanner(banner, map.get(String(banner.contentId))) };
};

export const deleteShotsBanner = async (request: FastifyRequest, reply: FastifyReply) => {
  const { id } = request.params as { id: string };
  if (!isId(id)) return reply.status(400).send({ success: false, message: 'Invalid id' });
  const r = await BannerModel.deleteOne({ _id: id, placement: 'shots' });
  if (!r.deletedCount) return reply.status(404).send({ success: false, message: 'Banner not found' });
  return { success: true, message: 'Banner deleted' };
};

// -------------------------------------------------------------- categories

const mapCategory = (c: any, seriesIds: string[]) => ({
  id: c._id.toString(),
  name: c.name,
  slug: c.slug,
  description: c.description || '',
  thumbnail: c.thumbnail || null,
  order: c.order ?? 0,
  isActive: !!c.isActive,
  seriesIds,
  seriesCount: seriesIds.length,
});

const seriesByCategory = async (categoryIds: any[]) => {
  const rows: any[] = await TVShowModel.find({ ...onlyWebSeries, categories: { $in: categoryIds } })
    .select('_id categories')
    .lean();
  const map = new Map<string, string[]>();
  for (const r of rows) {
    for (const c of r.categories || []) {
      const k = c.toString();
      if (!map.has(k)) map.set(k, []);
      map.get(k)!.push(r._id.toString());
    }
  }
  return map;
};

export const listShotsCategories = async () => {
  const rows: any[] = await CategoryModel.find({ scope: 'shots' }).sort({ order: 1, createdAt: 1 }).lean();
  const map = await seriesByCategory(rows.map((r) => r._id));
  return { success: true, data: rows.map((r) => mapCategory(r, map.get(r._id.toString()) || [])) };
};

const uniqueSlug = async (base: string, ignoreId?: string) => {
  let slug = base;
  let n = 1;
  // slug has a global unique index across all categories
  while (await CategoryModel.exists({ slug, ...(ignoreId ? { _id: { $ne: ignoreId } } : {}) })) {
    n += 1;
    slug = `${base}-${n}`;
  }
  return slug;
};

const syncSeries = async (categoryId: string, seriesIds: string[]) => {
  const wanted = seriesIds.filter(isId);
  await TVShowModel.updateMany(
    { ...onlyWebSeries, categories: categoryId, _id: { $nin: wanted } },
    { $pull: { categories: categoryId } },
  );
  if (wanted.length) {
    await TVShowModel.updateMany(
      { ...onlyWebSeries, _id: { $in: wanted } },
      { $addToSet: { categories: categoryId } },
    );
  }
  await CategoryModel.updateOne({ _id: categoryId }, { $set: { contentCount: wanted.length } });
};

export const createShotsCategory = async (request: FastifyRequest, reply: FastifyReply) => {
  const body = (request.body || {}) as Record<string, unknown>;
  const name = str(body.name);
  if (!name) return reply.status(400).send({ success: false, message: 'Name is required' });
  const last: any = await CategoryModel.findOne({ scope: 'shots' }).sort({ order: -1 }).lean();
  const cat = await CategoryModel.create({
    name,
    slug: await uniqueSlug(`shots-${slugify(name)}`),
    description: str(body.description),
    thumbnail: str(body.thumbnail),
    scope: 'shots',
    isActive: bool(body.isActive, true),
    order: Number.isFinite(Number(body.order)) && body.order !== undefined ? Number(body.order) : (last?.order ?? 0) + 1,
  });
  if (Array.isArray(body.seriesIds)) await syncSeries(cat._id.toString(), body.seriesIds as string[]);
  const map = await seriesByCategory([cat._id]);
  return reply.status(201).send({ success: true, data: mapCategory(cat.toObject(), map.get(cat._id.toString()) || []) });
};

export const updateShotsCategory = async (request: FastifyRequest, reply: FastifyReply) => {
  const { id } = request.params as { id: string };
  if (!isId(id)) return reply.status(400).send({ success: false, message: 'Invalid id' });
  const body = (request.body || {}) as Record<string, unknown>;
  const existing: any = await CategoryModel.findOne({ _id: id, scope: 'shots' }).lean();
  if (!existing) return reply.status(404).send({ success: false, message: 'Category not found' });
  const set: Record<string, unknown> = {};
  const name = str(body.name);
  if (name) set.name = name;
  if (body.description !== undefined) set.description = str(body.description);
  if (body.thumbnail !== undefined) set.thumbnail = str(body.thumbnail);
  if (body.isActive !== undefined) set.isActive = bool(body.isActive, true);
  if (body.order !== undefined && Number.isFinite(Number(body.order))) set.order = Number(body.order);
  const cat: any = await CategoryModel.findByIdAndUpdate(id, { $set: set }, { new: true }).lean();
  if (Array.isArray(body.seriesIds)) await syncSeries(id, body.seriesIds as string[]);
  const map = await seriesByCategory([cat._id]);
  return { success: true, data: mapCategory(cat, map.get(id) || []) };
};

export const deleteShotsCategory = async (request: FastifyRequest, reply: FastifyReply) => {
  const { id } = request.params as { id: string };
  if (!isId(id)) return reply.status(400).send({ success: false, message: 'Invalid id' });
  const cat = await CategoryModel.findOneAndDelete({ _id: id, scope: 'shots' }).lean();
  if (!cat) return reply.status(404).send({ success: false, message: 'Category not found' });
  await TVShowModel.updateMany({ ...onlyWebSeries, categories: id }, { $pull: { categories: id } });
  return { success: true, message: 'Category deleted' };
};
