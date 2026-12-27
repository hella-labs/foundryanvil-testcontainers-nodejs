import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  absoluteUrl,
  breadcrumbList,
  ORGANIZATION_ID,
  siteGraph,
  SOFTWARE_ID,
  techArticle,
  WEBSITE_ID,
} from "../../src/lib/structured-data.ts";

const BASE = "/foundryanvil-testcontainers-nodejs/";
const HOME = `https://hellalabs.dev${BASE}`;

describe("structured data", () => {
  it("describes the software, its source and the website as one graph", () => {
    const graph = siteGraph({
      name: "Foundry Anvil Testcontainers",
      description: "Real anvil nodes.",
      version: "1.2.3",
    })["@graph"] as Record<string, unknown>[];
    assert.deepEqual(
      graph.map((node) => node["@type"]),
      ["SoftwareApplication", "SoftwareSourceCode", "WebSite"],
    );
    const [software, source, site] = graph;
    assert.equal(software["@id"], SOFTWARE_ID);
    assert.equal(software.softwareVersion, "1.2.3");
    assert.deepEqual(software.author, { "@id": ORGANIZATION_ID });
    assert.equal(ORGANIZATION_ID, "https://hellalabs.dev/#organization");
    assert.equal(source.version, "1.2.3");
    assert.deepEqual(source.targetProduct, { "@id": SOFTWARE_ID });
    assert.equal(site["@id"], WEBSITE_ID);
    assert.equal(site.url, HOME);
  });

  it("leaves the version out rather than guessing it", () => {
    const [software, source] = siteGraph({ name: "n", description: "d" })[
      "@graph"
    ] as Record<string, unknown>[];
    assert.ok(!("softwareVersion" in software));
    assert.ok(!("version" in source));
  });

  it("makes every docs page a TechArticle about the software", () => {
    const article = techArticle({
      title: "Quick start",
      description: "Start a node.",
      permalink: `${BASE}docs/get-started/quick-start`,
    });
    assert.equal(article["@type"], "TechArticle");
    assert.equal(article.url, `${HOME}docs/get-started/quick-start`);
    assert.deepEqual(article.about, { "@id": SOFTWARE_ID });
    assert.deepEqual(article.isPartOf, { "@id": WEBSITE_ID });
    assert.ok(!("dateModified" in article));
    assert.ok(!("description" in techArticle({ title: "t", permalink: "/" })));
  });

  it("builds the trail from the landing page, skipping categories without a page", () => {
    const list = breadcrumbList([
      { label: "Foundry Anvil Testcontainers", href: BASE },
      { label: "Tasks", href: `${BASE}docs` },
      { label: "Get started" },
      { label: "Quick start", href: `${BASE}docs/get-started/quick-start` },
    ]);
    assert.deepEqual(list.itemListElement, [
      {
        "@type": "ListItem",
        position: 1,
        name: "Foundry Anvil Testcontainers",
        item: HOME,
      },
      { "@type": "ListItem", position: 2, name: "Tasks", item: `${HOME}docs` },
      {
        "@type": "ListItem",
        position: 3,
        name: "Quick start",
        item: `${HOME}docs/get-started/quick-start`,
      },
    ]);
  });

  it("collapses a sidebar root and its own page into one crumb", () => {
    const list = breadcrumbList([
      { label: "Home", href: BASE },
      { label: "Reference", href: `${BASE}docs/reference` },
      { label: "API reference", href: `${BASE}docs/reference` },
    ]);
    assert.deepEqual(
      (list.itemListElement as { name: string }[]).map((item) => item.name),
      ["Home", "API reference"],
    );
  });

  it("spells URLs like the canonical links: no trailing slash but on the landing page", () => {
    assert.equal(absoluteUrl(BASE), HOME);
    assert.equal(absoluteUrl(`${BASE}docs/`), `${HOME}docs`);
    assert.equal(absoluteUrl(`${BASE}docs/reference`), `${HOME}docs/reference`);
  });
});
