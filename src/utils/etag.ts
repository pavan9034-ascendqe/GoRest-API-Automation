/**
 * ETag helpers.
 *
 * GoRest versions every row ("1", "2", ...). The CDN in front of the live API sends the ETag of a
 * compressed 200 answer in weak form (W/"3"), while If-Match only accepts the strong form ("3").
 * The API keeps the same version number, so the strong form is the weak one without "W/".
 */
export const strongEtag = (etag: string | undefined): string => {
  if (!etag) throw new Error('The answer has no ETag header');
  return etag.replace(/^W\//, '');
};

/** The version number inside an item ETag: W/"3" -> 3, "3" -> 3. Throws for a hash ETag. */
export const etagVersion = (etag: string | undefined): number => {
  const m = /^(?:W\/)?"(\d+)"$/.exec(etag ?? '');
  if (!m) throw new Error(`Not a version ETag: ${etag}`);
  return Number(m[1]);
};

export const isWeak = (etag: string | undefined): boolean => (etag ?? '').startsWith('W/');
