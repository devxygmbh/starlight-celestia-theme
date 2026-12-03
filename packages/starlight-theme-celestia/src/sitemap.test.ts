import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import type { AstroConfig, AstroIntegration } from "astro";
import { afterAll, beforeAll, expect, test } from "bun:test";

import { filterCanonicalPages, getPageUrl, wrapSitemapIntegration } from "./sitemap";

const site = "https://docs.example.com";
let root: string;
let dir: URL;

function page(canonical: string | undefined): string {
  const link = canonical ? `<link rel="canonical" href="${canonical}"/>` : "";
  return `<!doctype html><html><head>${link}</head><body></body></html>`;
}

async function writePage(path: string, canonical: string | undefined): Promise<void> {
  const file = join(root, path);
  await mkdir(join(file, ".."), { recursive: true });
  await writeFile(file, page(canonical));
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "celestia-sitemap-"));
  dir = pathToFileURL(`${root}/`);
  await writePage("index.html", `${site}/`);
  await writePage("v7-3/usage/caching/index.html", `${site}/v7-3/usage/caching/`);
  await writePage("v7-2/usage/caching/index.html", `${site}/v7-3/usage/caching/`);
  await writePage("v5-13/legacy/index.html", `${site}/v5-13/legacy/`);
  await writePage("no-canonical/index.html", undefined);
  await writePage("file-format.html", `${site}/file-format.html`);
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

test("page URLs are built like @astrojs/sitemap builds them", () => {
  expect(getPageUrl("v7-3/usage/", site, "/").href).toBe(`${site}/v7-3/usage/`);
  expect(getPageUrl("", site, "/docs").href).toBe(`${site}/docs/`);
  expect(getPageUrl("guide/", site, "/docs").href).toBe(`${site}/docs/guide/`);
});

test("only pages whose canonical points elsewhere are removed", async () => {
  const pages = [
    { pathname: "" },
    { pathname: "v7-3/usage/caching/" },
    { pathname: "v7-2/usage/caching/" },
    { pathname: "v5-13/legacy/" },
    { pathname: "no-canonical/" },
    { pathname: "missing/" },
    { pathname: "file-format" },
  ];
  const { kept, removed } = await filterCanonicalPages(dir, pages, site, "/");

  expect(removed.map(({ pathname }) => pathname)).toEqual(["v7-2/usage/caching/"]);
  expect(kept).toHaveLength(pages.length - 1);
});

test("the sitemap integration receives only canonical pages", async () => {
  let received: string[] = [];
  const sitemap: AstroIntegration = {
    name: "@astrojs/sitemap",
    hooks: {
      "astro:build:done": ({ pages }) => {
        received = pages.map(({ pathname }) => pathname);
      },
    },
  };
  const config = { site, base: "/", integrations: [sitemap] } as unknown as AstroConfig;

  expect(wrapSitemapIntegration(config)).toBe(true);
  // Wrapping twice must not filter twice or nest the hook.
  const wrapped = sitemap.hooks["astro:build:done"];
  expect(wrapSitemapIntegration(config)).toBe(true);
  expect(sitemap.hooks["astro:build:done"]).toBe(wrapped);

  const hook = sitemap.hooks["astro:build:done"]!;
  await hook({
    dir,
    pages: [{ pathname: "v7-3/usage/caching/" }, { pathname: "v7-2/usage/caching/" }],
    logger: { info: () => {} },
  } as unknown as Parameters<typeof hook>[0]);

  expect(received).toEqual(["v7-3/usage/caching/"]);
});

test("nothing is wrapped without a sitemap integration", () => {
  const config = { site, base: "/", integrations: [] } as unknown as AstroConfig;
  expect(wrapSitemapIntegration(config)).toBe(false);
});
