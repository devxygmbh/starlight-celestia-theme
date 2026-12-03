import { defineRouteMiddleware, type StarlightRouteData } from "@astrojs/starlight/route-data";
import { getCollection } from "astro:content";
import celestiaConfig from "virtual:starlight-theme-celestia/user-config";
import starlightVersionsConfig from "virtual:starlight-versions-config";
import starlightConfig from "virtual:starlight/user-config";

import {
  getLatestIdCandidates,
  getLatestPathname,
  hasCurrentVersionContent,
  normalizeUrl,
  resolveLatestVersion,
  splitVersionedId,
  type LatestVersion,
} from "./version-canonical";

interface VersionCanonicalState {
  ids: Set<string>;
  latest: LatestVersion | undefined;
  locales: string[];
  versionSlugs: string[];
}

let statePromise: Promise<VersionCanonicalState> | undefined;

/** The fields of a docs entry this middleware reads; the library has no generated collection types. */
interface DocsEntry {
  id: string;
  data: { draft?: boolean };
}

/** Collect the docs page ids and resolve the latest version, once per build. */
function getState(): Promise<VersionCanonicalState> {
  // Recompute in dev so added or removed pages are picked up without a restart.
  if (import.meta.env.DEV) statePromise = undefined;
  statePromise ??= (async (): Promise<VersionCanonicalState> => {
    const entries: DocsEntry[] = await getCollection(
      "docs",
      (entry: DocsEntry) => !(import.meta.env.PROD && entry.data.draft),
    );
    const ids = new Set(entries.map((entry) => entry.id));
    const versionSlugs = starlightVersionsConfig.versions.map((version) => version.slug);
    const locales = Object.keys(starlightConfig.locales ?? {});
    const latest = resolveLatestVersion({
      versionSlugs,
      currentHasContent: hasCurrentVersionContent(ids, versionSlugs, locales),
      override: celestiaConfig.latestVersion,
    });
    return { ids, latest, locales, versionSlugs };
  })();
  return statePromise;
}

type HeadEntry = StarlightRouteData["head"][number];

function isCanonicalLink(entry: HeadEntry): boolean {
  return entry.tag === "link" && entry.attrs?.rel === "canonical";
}

function isOpenGraphUrl(entry: HeadEntry): boolean {
  return entry.tag === "meta" && entry.attrs?.property === "og:url";
}

/**
 * Point the canonical URL of pages in an older or prerelease version at the same page in the
 * latest stable version, when that page exists.
 * Pages unique to an older version and canonicals set in frontmatter are left untouched.
 */
export const onRequest = defineRouteMiddleware(async (context) => {
  if (starlightVersionsConfig.versions.length === 0) return;

  const route = context.locals.starlightRoute;
  const canonical = route.head.find(isCanonicalLink);
  const canonicalHref = canonical?.attrs?.href;
  if (!canonical || typeof canonicalHref !== "string") return;

  // Respect canonicals set in frontmatter or by another plugin, only rewrite Starlight's own.
  const selfUrl = new URL(context.url.pathname, canonicalHref);
  if (normalizeUrl(canonicalHref) !== normalizeUrl(selfUrl)) return;

  const { ids, latest, locales, versionSlugs } = await getState();
  if (!latest) return;

  const page = splitVersionedId(route.entry.id, versionSlugs, locales);
  if (page.version === undefined || page.version === latest.slug) return;

  const exists = getLatestIdCandidates(page, latest).some((id) => ids.has(id));
  if (!exists) return;

  const href = new URL(canonicalHref);
  const pathname = getLatestPathname(href.pathname, import.meta.env.BASE_URL, page, latest);
  if (!pathname) return;
  href.pathname = pathname;

  canonical.attrs = { ...canonical.attrs, href: href.href };

  const openGraphUrl = route.head.find(isOpenGraphUrl);
  if (openGraphUrl?.attrs?.content === canonicalHref) {
    openGraphUrl.attrs = { ...openGraphUrl.attrs, content: href.href };
  }
});
