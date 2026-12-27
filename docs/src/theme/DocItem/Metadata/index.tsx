/**
 * Docusaurus' page metadata plus a TechArticle JSON-LD node that ties the page to the software and
 * the website described on the landing page (see src/lib/structured-data.ts).
 */
import Head from "@docusaurus/Head";
import { useDoc } from "@docusaurus/plugin-content-docs/client";
import Metadata from "@theme-original/DocItem/Metadata";
import type { ReactNode } from "react";
import { techArticle } from "../../../lib/structured-data.ts";

export default function DocItemMetadata(): ReactNode {
  const { metadata } = useDoc();
  return (
    <>
      <Metadata />
      <Head>
        <script type="application/ld+json">
          {JSON.stringify(
            techArticle({
              title: metadata.title,
              description: metadata.description,
              permalink: metadata.permalink,
            }),
          )}
        </script>
      </Head>
    </>
  );
}
