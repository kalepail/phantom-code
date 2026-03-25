import { useEffect } from "react";
import {
  DEFAULT_OG_IMAGE,
  DEFAULT_OG_IMAGE_ALT,
  SITE_NAME,
  getSeoForPath,
} from "@/lib/seo";

function ensureMeta(selector: string, create: () => HTMLMetaElement) {
  const existing = document.head.querySelector(selector);
  if (existing instanceof HTMLMetaElement) {
    return existing;
  }

  const meta = create();
  document.head.appendChild(meta);
  return meta;
}

function setMetaByName(name: string, content: string) {
  const meta = ensureMeta(`meta[name="${name}"]`, () => {
    const element = document.createElement("meta");
    element.name = name;
    return element;
  });
  meta.content = content;
}

function setMetaByProperty(property: string, content: string) {
  const meta = ensureMeta(`meta[property="${property}"]`, () => {
    const element = document.createElement("meta");
    element.setAttribute("property", property);
    return element;
  });
  meta.content = content;
}

function setCanonical(href: string) {
  const existing = document.head.querySelector('link[rel="canonical"]');
  const link =
    existing instanceof HTMLLinkElement ? existing : document.createElement("link");

  link.rel = "canonical";
  link.href = href;

  if (!existing) {
    document.head.appendChild(link);
  }
}

export default function SeoHead({ pathname }: { pathname: string }) {
  useEffect(() => {
    const seo = getSeoForPath(pathname);

    document.title = seo.title;

    setCanonical(seo.canonicalUrl);

    setMetaByName("description", seo.description);
    setMetaByName("robots", seo.robots);
    setMetaByName("googlebot", seo.robots);
    setMetaByName("twitter:card", "summary_large_image");
    setMetaByName("twitter:title", seo.title);
    setMetaByName("twitter:description", seo.description);
    setMetaByName("twitter:image", DEFAULT_OG_IMAGE);
    setMetaByName("twitter:image:alt", DEFAULT_OG_IMAGE_ALT);
    setMetaByName("application-name", SITE_NAME);
    setMetaByName("apple-mobile-web-app-title", SITE_NAME);

    setMetaByProperty("og:type", "website");
    setMetaByProperty("og:site_name", SITE_NAME);
    setMetaByProperty("og:locale", "en_US");
    setMetaByProperty("og:title", seo.title);
    setMetaByProperty("og:description", seo.description);
    setMetaByProperty("og:url", seo.canonicalUrl);
    setMetaByProperty("og:image", DEFAULT_OG_IMAGE);
    setMetaByProperty("og:image:width", "1200");
    setMetaByProperty("og:image:height", "630");
    setMetaByProperty("og:image:alt", DEFAULT_OG_IMAGE_ALT);
  }, [pathname]);

  return null;
}
