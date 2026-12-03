import { readFile } from "node:fs/promises";

import type { AstroConfig, AstroIntegration } from "astro";

import { getCanonicalHref, normalizeUrl } from "./version-canonical";

type BuildDoneHook = NonNullable<AstroIntegration["hooks"]["astro:build:done"]>;
type BuildDoneParams = Parameters<BuildDoneHook>[0];

const SITEMAP_INTEGRATION_NAME = "@astrojs/sitemap";
const READ_BATCH_SIZE = 64;
const WRAPPED = Symbol.for("starlight-theme-celestia.sitemap-canonical");

/** Return the built HTML files that may hold a page, depending on the `build.format` option. */
export function getPageHtmlCandidates(dir: URL, pathname: string): URL[] {
  const relative = pathname.replace(/^\/+/, "");
  if (relative === "") return [new URL("index.html", dir)];
  if (relative.endsWith(".html")) return [new URL(relative, dir)];
  const withoutSlash = relative.replace(/\/+$/, "");
  return [new URL(`${withoutSlash}/index.html`, dir), new URL(`${withoutSlash}.html`, dir)];
}

/** Build the public URL of a page the same way `@astrojs/sitemap` does. */
export function getPageUrl(pathname: string, site: string, base: string): URL {
  const siteUrl = new URL(base, site);
  if (!siteUrl.pathname.endsWith("/")) siteUrl.pathname += "/";
  return new URL(pathname.replace(/^\/+/, ""), siteUrl);
}

async function readCanonicalHref(dir: URL, pathname: string): Promise<string | undefined> {
  for (const file of getPageHtmlCandidates(dir, pathname)) {
    try {
      return getCanonicalHref(await readFile(file, "utf8"));
    } catch {
      // Try the next build format.
    }
  }
  return undefined;
}

/**
 * Whether a built page declares a canonical URL that points at another URL.
 * Pages without a readable HTML file or without a canonical tag are kept.
 */
export async function isNonCanonicalPage(dir: URL, pathname: string, site: string, base: string): Promise<boolean> {
  const canonicalHref = await readCanonicalHref(dir, pathname);
  if (!canonicalHref) return false;
  const pageUrl = getPageUrl(pathname, site, base);
  return normalizeUrl(new URL(canonicalHref, pageUrl)) !== normalizeUrl(pageUrl);
}

/** Drop the pages whose canonical URL points at another URL. */
export async function filterCanonicalPages<T extends { pathname: string }>(
  dir: URL,
  pages: T[],
  site: string,
  base: string,
): Promise<{ kept: T[]; removed: T[] }> {
  const flags: boolean[] = [];
  // Read in batches so large sites do not exhaust file descriptors.
  for (let start = 0; start < pages.length; start += READ_BATCH_SIZE) {
    const batch = pages.slice(start, start + READ_BATCH_SIZE);
    flags.push(...(await Promise.all(batch.map((page) => isNonCanonicalPage(dir, page.pathname, site, base)))));
  }
  return {
    kept: pages.filter((_, index) => !flags[index]),
    removed: pages.filter((_, index) => flags[index]),
  };
}

/**
 * Make the `@astrojs/sitemap` integration skip pages whose canonical URL points elsewhere.
 *
 * Works for the sitemap Starlight adds automatically as well as one the user configured, without
 * adding a second sitemap integration: the existing integration's `astro:build:done` hook is
 * wrapped so it receives only the canonical pages.
 * Returns `true` when a sitemap integration was found.
 */
export function wrapSitemapIntegration(config: AstroConfig): boolean {
  const integration = config.integrations.find(({ name }) => name === SITEMAP_INTEGRATION_NAME);
  const buildDone = integration?.hooks["astro:build:done"] as (BuildDoneHook & { [WRAPPED]?: true }) | undefined;
  if (!integration || !buildDone) return false;
  if (buildDone[WRAPPED]) return true;

  const wrapped: BuildDoneHook & { [WRAPPED]?: true } = async (params: BuildDoneParams) => {
    if (!config.site) return buildDone(params);

    const { kept, removed } = await filterCanonicalPages(params.dir, params.pages, config.site, config.base);
    if (removed.length > 0) {
      params.logger.info(
        `starlight-theme-celestia: leaving ${removed.length} page(s) whose canonical URL points elsewhere out of the sitemap.`,
      );
    }
    return buildDone({ ...params, pages: kept });
  };
  wrapped[WRAPPED] = true;
  integration.hooks["astro:build:done"] = wrapped;
  return true;
}
