/**
 * Vertical web series live in the TVShow collection with contentType 'webSeries'.
 * Regular TV-show / landscape web-series lists must exclude them, and the
 * vertical admin + Shorts feed must only include them.
 */
export const WEB_SERIES_CONTENT_TYPE = 'webSeries' as const;

export const onlyWebSeries = { contentType: WEB_SERIES_CONTENT_TYPE } as const;

export const excludeWebSeries = { contentType: { $ne: WEB_SERIES_CONTENT_TYPE } } as const;

export const parentShowContentFilter = (contentType?: string) =>
  contentType === WEB_SERIES_CONTENT_TYPE ? onlyWebSeries : excludeWebSeries;

export const isWebSeriesDoc = (doc: { contentType?: string } | null | undefined) =>
  doc?.contentType === WEB_SERIES_CONTENT_TYPE;
