/**
 * Replaces Docusaurus' breadcrumb JSON-LD, which dropped every sidebar category without a page and
 * so left a single ListItem (the page itself). This trail starts at the landing page and goes
 * through the sidebar's root page (Tasks, Reference or Concepts) down to the page.
 */
import Head from "@docusaurus/Head";
import useBaseUrl from "@docusaurus/useBaseUrl";
import useDocusaurusContext from "@docusaurus/useDocusaurusContext";
import { useDocsSidebar } from "@docusaurus/plugin-content-docs/client";
import type { Props } from "@theme/DocBreadcrumbs/StructuredData";
import type { ReactNode } from "react";
import {
  breadcrumbList,
  type Crumb,
  SIDEBAR_LABELS,
} from "../../../lib/structured-data.ts";

export default function DocBreadcrumbsStructuredData({
  breadcrumbs,
}: Props): ReactNode {
  const { siteConfig } = useDocusaurusContext();
  const homeHref = useBaseUrl("/");
  const sidebar = useDocsSidebar();

  const crumbs: Crumb[] = [{ label: siteConfig.title, href: homeHref }];
  const root = sidebar?.items.find((item) => item.type === "link");
  if (sidebar && root?.type === "link") {
    crumbs.push({
      label: SIDEBAR_LABELS[sidebar.name] ?? root.label,
      href: root.href,
    });
  }
  for (const item of breadcrumbs) {
    const unlisted = item.type === "category" && item.linkUnlisted;
    crumbs.push({ label: item.label, href: unlisted ? undefined : item.href });
  }

  return (
    <Head>
      <script type="application/ld+json">
        {JSON.stringify(breadcrumbList(crumbs))}
      </script>
    </Head>
  );
}
