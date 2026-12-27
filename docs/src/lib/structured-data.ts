/**
 * schema.org JSON-LD for the site: one entity graph on the landing page (the software, its source
 * code and this website) and, on every docs page, a TechArticle and a full breadcrumb trail that
 * point back into it by `@id`. Pure functions, so the theme components and the unit tests share them.
 *
 * Author and publisher are the organization node that hellalabs.dev already publishes: the docs join
 * that entity graph instead of minting a second organization.
 */
import {
  BASE_URL,
  HOME_URL,
  NPM_URL,
  PACKAGE_NAME,
  REPOSITORY_URL,
  SITE_URL,
} from "./site.mts";

const CONTEXT = "https://schema.org";
const LICENSE = "https://spdx.org/licenses/MIT.html";
const RUNTIME = "Node.js >= 22";

export const ORGANIZATION_ID = `${SITE_URL}/#organization`;
export const SOFTWARE_ID = `${HOME_URL}#software`;
export const SOURCE_CODE_ID = `${HOME_URL}#sourcecode`;
export const WEBSITE_ID = `${HOME_URL}#website`;

const organization = { "@id": ORGANIZATION_ID };

type JsonLd = Record<string, unknown>;

/**
 * The absolute URL of a site path, as the canonical link spells it: the site is built with
 * `trailingSlash: false`, but a doc's permalink keeps the slash of its slug (the intro is `docs/`).
 */
export function absoluteUrl(sitePath: string): string {
  const trimmed =
    sitePath !== BASE_URL && sitePath.endsWith("/")
      ? sitePath.slice(0, -1)
      : sitePath;
  return `${SITE_URL}${trimmed}`;
}

/** The landing page's graph. `version` comes from the library's package.json at build time. */
export function siteGraph({
  name,
  description,
  version,
}: {
  name: string;
  description: string;
  version?: string;
}): JsonLd {
  return {
    "@context": CONTEXT,
    "@graph": [
      {
        "@type": "SoftwareApplication",
        "@id": SOFTWARE_ID,
        name: `${name} for Node.js`,
        applicationCategory: "DeveloperApplication",
        operatingSystem: RUNTIME,
        description,
        url: HOME_URL,
        downloadUrl: NPM_URL,
        ...(version ? { softwareVersion: version } : {}),
        license: LICENSE,
        author: organization,
        publisher: organization,
        offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
      },
      {
        "@type": "SoftwareSourceCode",
        "@id": SOURCE_CODE_ID,
        name: PACKAGE_NAME,
        codeRepository: REPOSITORY_URL,
        programmingLanguage: "TypeScript",
        runtimePlatform: RUNTIME,
        ...(version ? { version } : {}),
        license: LICENSE,
        author: organization,
        targetProduct: { "@id": SOFTWARE_ID },
      },
      {
        "@type": "WebSite",
        "@id": WEBSITE_ID,
        name,
        url: HOME_URL,
        inLanguage: "en",
        publisher: organization,
        about: { "@id": SOFTWARE_ID },
      },
    ],
  };
}

/** A docs page. `permalink` is the site-relative path Docusaurus gives it (base URL included). */
export function techArticle({
  title,
  description,
  permalink,
}: {
  title: string;
  description?: string;
  permalink: string;
}): JsonLd {
  return {
    "@context": CONTEXT,
    "@type": "TechArticle",
    headline: title,
    ...(description ? { description } : {}),
    url: absoluteUrl(permalink),
    inLanguage: "en",
    author: organization,
    publisher: organization,
    about: { "@id": SOFTWARE_ID },
    isPartOf: { "@id": WEBSITE_ID },
  };
}

export interface Crumb {
  label: string;
  /** Site-relative path (base URL included); crumbs without one are left out of the JSON-LD. */
  href?: string;
}

/**
 * A breadcrumb trail from the landing page down to the current page. Google requires `item` on
 * every ListItem but the last, so sidebar categories without a page of their own are skipped (the
 * visible breadcrumbs still show them), and consecutive crumbs to the same URL collapse into one.
 */
export function breadcrumbList(crumbs: Crumb[]): JsonLd {
  const linked: Required<Crumb>[] = [];
  for (const crumb of crumbs) {
    if (!crumb.href) continue;
    if (linked.at(-1)?.href === crumb.href) {
      linked[linked.length - 1] = crumb as Required<Crumb>;
    } else {
      linked.push(crumb as Required<Crumb>);
    }
  }
  return {
    "@context": CONTEXT,
    "@type": "BreadcrumbList",
    itemListElement: linked.map((crumb, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: crumb.label,
      item: absoluteUrl(crumb.href),
    })),
  };
}

/** The navbar label of each sidebar: the second level of every docs breadcrumb trail. */
export const SIDEBAR_LABELS: Record<string, string> = {
  tasks: "Tasks",
  reference: "Reference",
  concepts: "Concepts",
};
