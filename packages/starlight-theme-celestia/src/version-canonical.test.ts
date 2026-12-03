import { describe, expect, test } from "bun:test";

import {
  getCanonicalHref,
  getHighestVersionSlug,
  getLatestIdCandidates,
  getLatestPathname,
  hasCurrentVersionContent,
  normalizeUrl,
  parseVersionSlug,
  resolveLatestVersion,
  splitVersionedId,
} from "./version-canonical";

const crowSlugs = ["v7-3", "v7-2", "v7-1", "v7-0", "v6-12", "v5-13", "dev"];

describe("parseVersionSlug", () => {
  test("semver-like slugs are parsed with any separator", () => {
    expect(parseVersionSlug("v7-3")).toEqual([7, 3]);
    expect(parseVersionSlug("7.3.1")).toEqual([7, 3, 1]);
    expect(parseVersionSlug("V2")).toEqual([2]);
    expect(parseVersionSlug("v1_0")).toEqual([1, 0]);
  });

  test("non-numeric slugs are not versions", () => {
    expect(parseVersionSlug("dev")).toBeUndefined();
    expect(parseVersionSlug("next")).toBeUndefined();
    expect(parseVersionSlug("v7-3-beta")).toBeUndefined();
  });
});

describe("getHighestVersionSlug", () => {
  test("numbers are compared numerically, not lexically", () => {
    expect(getHighestVersionSlug(["v6-12", "v7-3", "v7-10", "dev"])).toBe("v7-10");
    expect(getHighestVersionSlug(crowSlugs)).toBe("v7-3");
  });

  test("a shorter version equals one padded with zeros", () => {
    expect(getHighestVersionSlug(["v2", "v1-9"])).toBe("v2");
  });

  test("returns undefined without numeric slugs", () => {
    expect(getHighestVersionSlug(["dev", "next"])).toBeUndefined();
  });
});

describe("splitVersionedId", () => {
  test("a versioned id", () => {
    expect(splitVersionedId("v7-2/usage/caching", crowSlugs, [])).toEqual({
      locale: undefined,
      version: "v7-2",
      rest: "usage/caching",
    });
  });

  test("a version index", () => {
    expect(splitVersionedId("v7-2", crowSlugs, [])).toEqual({ locale: undefined, version: "v7-2", rest: "" });
  });

  test("a localized versioned id", () => {
    expect(splitVersionedId("fr/v1/guide", ["v1"], ["root", "fr"])).toEqual({
      locale: "fr",
      version: "v1",
      rest: "guide",
    });
  });

  test("an unversioned id", () => {
    expect(splitVersionedId("guide/start", ["v1"], ["root", "fr"])).toEqual({
      locale: undefined,
      version: undefined,
      rest: "guide/start",
    });
    expect(splitVersionedId("fr/guide", ["v1"], ["root", "fr"])).toEqual({
      locale: "fr",
      version: undefined,
      rest: "guide",
    });
  });
});

describe("hasCurrentVersionContent", () => {
  test("a root index that only redirects does not count", () => {
    expect(hasCurrentVersionContent(["index", "v7-3", "v7-3/usage/caching", "dev/usage/caching"], crowSlugs, [])).toBe(
      false,
    );
  });

  test("an unversioned page counts", () => {
    expect(hasCurrentVersionContent(["index", "guide/start", "v1/guide/start"], ["v1"], [])).toBe(true);
  });

  test("localized index pages do not count", () => {
    expect(hasCurrentVersionContent(["index", "fr", "fr/index", "404", "fr/v1/guide"], ["v1"], ["root", "fr"])).toBe(
      false,
    );
  });
});

describe("resolveLatestVersion", () => {
  test("the root docs are latest when they hold content (default starlight-versions layout)", () => {
    expect(resolveLatestVersion({ versionSlugs: ["v1", "v2"], currentHasContent: true })).toEqual({
      slug: undefined,
    });
  });

  test("the highest numeric slug is latest when every version has its own directory", () => {
    expect(resolveLatestVersion({ versionSlugs: crowSlugs, currentHasContent: false })).toEqual({ slug: "v7-3" });
  });

  test("prerelease slugs are never latest", () => {
    expect(resolveLatestVersion({ versionSlugs: ["dev", "next"], currentHasContent: false })).toBeUndefined();
  });

  test("an explicit version slug wins", () => {
    expect(resolveLatestVersion({ versionSlugs: crowSlugs, currentHasContent: true, override: "v7-2" })).toEqual({
      slug: "v7-2",
    });
  });

  test('"current" selects the root docs', () => {
    expect(resolveLatestVersion({ versionSlugs: crowSlugs, currentHasContent: false, override: "current" })).toEqual({
      slug: undefined,
    });
  });

  test("an unknown override is reported", () => {
    expect(() => resolveLatestVersion({ versionSlugs: crowSlugs, currentHasContent: false, override: "v9" })).toThrow(
      /latestVersion/,
    );
  });
});

describe("getLatestIdCandidates", () => {
  test("a page maps to the same page in a versioned latest version", () => {
    const page = splitVersionedId("dev/usage/caching", crowSlugs, []);
    expect(getLatestIdCandidates(page, { slug: "v7-3" })).toEqual(["v7-3/usage/caching"]);
  });

  test("a page maps to the root docs", () => {
    const page = splitVersionedId("fr/v1/guide", ["v1"], ["fr"]);
    expect(getLatestIdCandidates(page, { slug: undefined })).toEqual(["fr/guide"]);
  });

  test("a version index maps to every possible index id", () => {
    expect(getLatestIdCandidates(splitVersionedId("v7-2", crowSlugs, []), { slug: "v7-3" })).toEqual([
      "v7-3",
      "v7-3/index",
    ]);
    expect(getLatestIdCandidates(splitVersionedId("v1", ["v1"], []), { slug: undefined })).toEqual(["index", ""]);
  });
});

describe("getLatestPathname", () => {
  const page = (id: string, slugs = crowSlugs, locales: string[] = []) => splitVersionedId(id, slugs, locales);

  test("the version segment is swapped for the latest slug", () => {
    expect(getLatestPathname("/v7-2/usage/caching/", "/", page("v7-2/usage/caching"), { slug: "v7-3" })).toBe(
      "/v7-3/usage/caching/",
    );
    expect(getLatestPathname("/dev/", "/", page("dev"), { slug: "v7-3" })).toBe("/v7-3/");
  });

  test("the version segment is removed when the root docs are latest", () => {
    expect(getLatestPathname("/v1/guide/", "/", page("v1/guide", ["v1"]), { slug: undefined })).toBe("/guide/");
    expect(getLatestPathname("/v1/", "/", page("v1", ["v1"]), { slug: undefined })).toBe("/");
    expect(getLatestPathname("/v1", "/", page("v1", ["v1"]), { slug: undefined })).toBe("/");
  });

  test("a base path and a locale are preserved", () => {
    expect(
      getLatestPathname("/docs/fr/v1/guide/", "/docs/", page("fr/v1/guide", ["v1"], ["fr"]), { slug: undefined }),
    ).toBe("/docs/fr/guide/");
    expect(getLatestPathname("/docs/v1", "/docs", page("v1", ["v1"]), { slug: undefined })).toBe("/docs");
  });

  test("the file build format is supported", () => {
    expect(getLatestPathname("/v1/guide.html", "/", page("v1/guide", ["v1"]), { slug: "v2" })).toBe("/v2/guide.html");
    expect(getLatestPathname("/v1.html", "/", page("v1", ["v1"]), { slug: undefined })).toBe("/index.html");
    expect(getLatestPathname("/fr/v1.html", "/", page("fr/v1", ["v1"], ["fr"]), { slug: undefined })).toBe("/fr.html");
  });

  test("an unexpected pathname is left alone", () => {
    expect(getLatestPathname("/other/guide/", "/", page("v1/guide", ["v1"]), { slug: "v2" })).toBeUndefined();
    expect(getLatestPathname("/v1/guide/", "/docs/", page("v1/guide", ["v1"]), { slug: "v2" })).toBeUndefined();
  });
});

describe("normalizeUrl", () => {
  test("trailing slashes, .html and index.html are ignored", () => {
    const expected = "https://example.com/v7-3/usage";
    expect(normalizeUrl("https://example.com/v7-3/usage/")).toBe(expected);
    expect(normalizeUrl("https://example.com/v7-3/usage")).toBe(expected);
    expect(normalizeUrl("https://example.com/v7-3/usage.html")).toBe(expected);
    expect(normalizeUrl("https://example.com/v7-3/usage/index.html")).toBe(expected);
  });
});

describe("getCanonicalHref", () => {
  test("the canonical link is found regardless of attribute order", () => {
    expect(getCanonicalHref('<link rel="icon" href="/a.svg"><link rel="canonical" href="https://x.dev/a/">')).toBe(
      "https://x.dev/a/",
    );
    expect(getCanonicalHref("<link href='https://x.dev/b/' rel='canonical'/>")).toBe("https://x.dev/b/");
  });

  test("returns undefined without a canonical link", () => {
    expect(getCanonicalHref('<link rel="stylesheet" href="/a.css">')).toBeUndefined();
  });
});
