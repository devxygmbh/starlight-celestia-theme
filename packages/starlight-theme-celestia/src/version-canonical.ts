/**
 * Pure helpers that point the canonical URL of an older or prerelease `starlight-versions` page at
 * the same page in the latest stable version.
 *
 * Kept free of Astro and virtual module imports so they can be unit tested.
 */

/** Value of the `latestVersion` option that marks the unversioned (root) docs as the latest version. */
export const CURRENT_VERSION = "current";

/**
 * The latest stable version of the docs.
 * `slug` is `undefined` when the unversioned (root) docs are the latest version.
 */
export interface LatestVersion {
  slug: string | undefined;
}

/** A docs page id split into its optional locale, optional version and the remaining slug. */
export interface VersionedId {
  locale: string | undefined;
  version: string | undefined;
  rest: string;
}

const VERSION_NUMBER_PATTERN = /^v?(\d+(?:[.\-_]\d+)*)$/i;
const VERSION_NUMBER_SEPARATOR = /[.\-_]/;

/**
 * Parse a semver-like version slug such as `v7-3`, `7.3.1` or `v2` into its numeric parts.
 * Returns `undefined` for slugs that are not version numbers, such as `dev`, `next` or `main`.
 */
export function parseVersionSlug(slug: string): number[] | undefined {
  const match = VERSION_NUMBER_PATTERN.exec(slug);
  if (!match?.[1]) return undefined;
  return match[1].split(VERSION_NUMBER_SEPARATOR).map(Number);
}

/** Compare two parsed version numbers, missing trailing parts count as `0`. */
export function compareVersionNumbers(a: number[], b: number[]): number {
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** Return the highest semver-like slug, ignoring non-numeric slugs such as `dev`. */
export function getHighestVersionSlug(slugs: readonly string[]): string | undefined {
  let highest: { slug: string; parts: number[] } | undefined;
  for (const slug of slugs) {
    const parts = parseVersionSlug(slug);
    if (!parts) continue;
    if (!highest || compareVersionNumbers(parts, highest.parts) > 0) {
      highest = { slug, parts };
    }
  }
  return highest?.slug;
}

/**
 * Split a docs page id (or a URL path without the base) into locale, version and remaining slug.
 * Mirrors `starlight-versions`: the version is either the first segment or, for a non-root
 * locale, the second one (`fr/v1/guide`).
 */
export function splitVersionedId(id: string, versionSlugs: readonly string[], locales: readonly string[]): VersionedId {
  const segments = id.split("/").filter(Boolean);
  const [first, second] = segments;

  if (first !== undefined && versionSlugs.includes(first)) {
    return { locale: undefined, version: first, rest: segments.slice(1).join("/") };
  }

  if (first !== undefined && first !== "root" && locales.includes(first)) {
    if (second !== undefined && versionSlugs.includes(second)) {
      return { locale: first, version: second, rest: segments.slice(2).join("/") };
    }
    return { locale: first, version: undefined, rest: segments.slice(1).join("/") };
  }

  return { locale: undefined, version: undefined, rest: segments.join("/") };
}

function isIndexSlug(rest: string): boolean {
  return rest === "" || rest === "index" || rest === "404";
}

/**
 * Whether the unversioned (root) docs hold content of their own.
 * Index and 404 pages do not count, so a root `index` that only redirects to a versioned directory
 * leaves the decision to the version slugs.
 */
export function hasCurrentVersionContent(
  ids: Iterable<string>,
  versionSlugs: readonly string[],
  locales: readonly string[],
): boolean {
  for (const id of ids) {
    const { version, rest } = splitVersionedId(id, versionSlugs, locales);
    if (version === undefined && !isIndexSlug(rest)) return true;
  }
  return false;
}

export interface ResolveLatestVersionOptions {
  /** Slugs of the archived versions configured in `starlight-versions`. */
  versionSlugs: readonly string[];
  /** Whether the unversioned (root) docs hold content of their own. */
  currentHasContent: boolean;
  /** Explicit `latestVersion` theme option, a version slug or `"current"`. */
  override?: string | undefined;
}

/**
 * Resolve the latest stable version of the docs.
 *
 * 1. An explicit `override` wins: `"current"` selects the root docs, any other value must be a
 *    configured version slug.
 * 2. Otherwise the root docs are the latest version when they hold content of their own, which is
 *    the default `starlight-versions` layout.
 * 3. Otherwise the highest semver-like version slug is the latest version, so a layout that keeps
 *    every version in its own directory (`v7-3`, `v7-2`, `dev`) resolves to `v7-3`.
 *
 * Returns `undefined` when no latest version can be determined, for example when every version
 * slug is non-numeric.
 */
export function resolveLatestVersion({
  versionSlugs,
  currentHasContent,
  override,
}: ResolveLatestVersionOptions): LatestVersion | undefined {
  if (override !== undefined) {
    if (override === CURRENT_VERSION) return { slug: undefined };
    if (versionSlugs.includes(override)) return { slug: override };
    throw new Error(
      `[starlight-theme-celestia] The \`latestVersion\` option is set to "${override}", which is neither "${CURRENT_VERSION}" nor one of the configured starlight-versions slugs (${versionSlugs.join(", ") || "none"}).`,
    );
  }

  if (currentHasContent) return { slug: undefined };

  const slug = getHighestVersionSlug(versionSlugs);
  return slug === undefined ? undefined : { slug };
}

/**
 * Return the candidate ids of the same page in the latest version.
 * Index pages have several possible ids depending on how the loader generated them.
 */
export function getLatestIdCandidates(page: VersionedId, latest: LatestVersion): string[] {
  const prefix = [page.locale, latest.slug].filter(Boolean).join("/");
  const rest = page.rest === "index" ? "" : page.rest;

  if (rest !== "") return [prefix ? `${prefix}/${rest}` : rest];
  return prefix ? [prefix, `${prefix}/index`] : ["index", ""];
}

function stripTrailingSlash(path: string): string {
  return path.endsWith("/") ? path.slice(0, -1) : path;
}

/**
 * Rewrite a page pathname so it points at the same page in the latest version.
 * Handles a base path, a locale prefix and both the `directory` and `file` build formats.
 * Returns `undefined` when the pathname does not have the expected shape.
 */
export function getLatestPathname(
  pathname: string,
  base: string,
  page: VersionedId,
  latest: LatestVersion,
): string | undefined {
  if (page.version === undefined) return undefined;

  const basePath = stripTrailingSlash(base);
  if (basePath && pathname !== basePath && !pathname.startsWith(`${basePath}/`)) return undefined;

  const segments = pathname.slice(basePath.length).split("/");
  const versionIndex = page.locale ? 2 : 1;

  if (page.locale && segments[1] !== page.locale) return undefined;

  const segment = segments[versionIndex];

  if (segment === page.version) {
    if (latest.slug) {
      segments[versionIndex] = latest.slug;
    } else {
      segments.splice(versionIndex, 1);
    }
  } else if (segment === `${page.version}.html`) {
    if (latest.slug) {
      segments[versionIndex] = `${latest.slug}.html`;
    } else if (page.locale) {
      segments.splice(versionIndex - 1, 2, `${page.locale}.html`);
    } else {
      segments[versionIndex] = "index.html";
    }
  } else {
    return undefined;
  }

  const rewritten = `${basePath}${segments.join("/")}`;
  return rewritten === "" ? "/" : rewritten;
}

/** Normalize a URL for comparison: drop `index.html`, `.html`, the trailing slash, query and hash. */
export function normalizeUrl(url: string | URL): string {
  const parsed = new URL(url);
  let pathname = decodeURI(parsed.pathname);
  if (pathname.endsWith("/index.html")) pathname = pathname.slice(0, -"index.html".length);
  else if (pathname.endsWith(".html")) pathname = pathname.slice(0, -".html".length);
  pathname = stripTrailingSlash(pathname);
  return `${parsed.origin}${pathname}`;
}

const LINK_TAG_PATTERN = /<link\b[^>]*>/gi;
const REL_CANONICAL_PATTERN = /\brel\s*=\s*["']?canonical["'\s/>]/i;
const HREF_PATTERN = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;

/** Extract the `href` of the first `<link rel="canonical">` tag of an HTML document. */
export function getCanonicalHref(html: string): string | undefined {
  for (const [tag] of html.matchAll(LINK_TAG_PATTERN)) {
    if (!REL_CANONICAL_PATTERN.test(tag)) continue;
    const match = HREF_PATTERN.exec(tag);
    const href = match?.[1] ?? match?.[2] ?? match?.[3];
    if (href) return href.replaceAll("&amp;", "&");
  }
  return undefined;
}
