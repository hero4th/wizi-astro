import { SITE } from "@/data/site";
import type { Program } from "@/data/programs";

const ORG_ID = `${SITE.url}/#organization`;

export function organizationSchema() {
  return {
    "@type": ["Organization", "EducationalOrganization"],
    "@id": ORG_ID,
    name: SITE.name,
    legalName: SITE.legalName,
    url: SITE.url,
    logo: `${SITE.url}/logo.svg`,
    description: SITE.description,
    telephone: SITE.phone,
    address: postalAddress(),
    sameAs: Object.values(SITE.social),
  };
}

/** Email only where the page shows it (contacto). */
export function localBusinessSchema(opts: { email?: boolean } = {}) {
  return {
    "@type": "LocalBusiness",
    "@id": `${SITE.url}/#localbusiness`,
    name: SITE.name,
    image: `${SITE.url}/og-default.png`,
    url: SITE.url,
    telephone: SITE.phone,
    ...(opts.email && { email: SITE.email }),
    address: postalAddress(),
    parentOrganization: { "@id": ORG_ID },
  };
}

/** Only the address fields shown in the footer. */
function postalAddress() {
  return {
    "@type": "PostalAddress",
    streetAddress: SITE.address.street,
    addressLocality: SITE.address.city,
    addressRegion: SITE.address.state,
    addressCountry: SITE.address.country,
  };
}

export function websiteSchema() {
  return {
    "@type": "WebSite",
    "@id": `${SITE.url}/#website`,
    url: SITE.url,
    name: SITE.name,
    inLanguage: "es-MX",
    publisher: { "@id": ORG_ID },
  };
}

/** `withPrice` only when the page shows `program.priceMXN` (default comparison table). */
export function courseSchema(program: Program, opts: { withPrice?: boolean } = {}) {
  const url = normalizeUrl(`/cursos/${program.slug}`);
  return {
    "@type": "Course",
    "@id": `${url}#course`,
    name: `Curso ${program.exam}`,
    description: program.description,
    url,
    provider: { "@id": ORG_ID },
    inLanguage: "es-MX",
    ...(opts.withPrice && {
      offers: {
        "@type": "Offer",
        price: program.priceMXN,
        priceCurrency: "MXN",
        availability: "https://schema.org/InStock",
        url,
        category: "Paid",
      },
    }),
  };
}

export function faqSchema(faqs: { q: string; a: string }[]) {
  return {
    "@type": "FAQPage",
    mainEntity: faqs.map(({ q, a }) => ({
      "@type": "Question",
      name: q,
      acceptedAnswer: { "@type": "Answer", text: a },
    })),
  };
}

export function breadcrumbSchema(items: { name: string; url: string }[]) {
  return {
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: item.name,
      item: normalizeUrl(item.url),
    })),
  };
}

export function articleSchema(opts: {
  title: string;
  description?: string;
  url: string;
  datePublished: string;
  dateModified?: string;
  image?: string;
  author?: string;
}) {
  const url = normalizeUrl(opts.url);
  const image = opts.image
    ? new URL(opts.image, SITE.url).href
    : `${SITE.url}/og-default.png`;

  return {
    "@type": "Article",
    headline: opts.title,
    ...(opts.description && { description: opts.description }),
    url,
    inLanguage: "es-MX",
    datePublished: opts.datePublished,
    dateModified: opts.dateModified ?? opts.datePublished,
    image,
    author: opts.author && opts.author !== SITE.name
      ? { "@type": "Person", name: opts.author }
      : { "@id": ORG_ID },
    publisher: { "@id": ORG_ID },
    mainEntityOfPage: { "@type": "WebPage", "@id": url },
  };
}

/** Absolute URL with a trailing slash, same as the canonical (Netlify 301s `/ruta` to `/ruta/`). */
function normalizeUrl(value: string): string {
  const url = new URL(value, SITE.url);
  if (url.pathname !== "/") url.pathname = `${url.pathname.replace(/\/+$/, "")}/`;
  return url.href;
}

/** Wrap one or more schema nodes in a @graph JSON-LD document. */
export function jsonLd(...nodes: object[]) {
  return JSON.stringify({ "@context": "https://schema.org", "@graph": nodes });
}
