import type { Metadata } from "next";

export const SITE_DESCRIPTION =
  "Established TikTok affiliate accounts with 100K+ followers, checked before delivery and covered by a 14-day replacement warranty.";

/** Title, description and one main address for a public page. The share preview takes its words from the same two. */
export const publicPage = (path: string, title: string, description: string): Metadata => ({
  title,
  description,
  alternates: { canonical: path },
});

/** Sign-in, order and account pages are reached by link, never by search. */
export const PRIVATE: Metadata["robots"] = { index: false, follow: false };

/** What a search engine is told about the product. "BackOrder" is the honest word: it is prepared after payment, never from a shelf. */
export function productData(p: { name: string; description: string; url: string; image: string | null; priceCents: number; accepting: boolean }): string {
  const data = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: p.name,
    description: p.description,
    ...(p.image ? { image: p.image } : {}),
    brand: { "@type": "Brand", name: "ACCSHOPP" },
    offers: {
      "@type": "Offer",
      url: p.url,
      priceCurrency: "USD",
      price: (p.priceCents / 100).toFixed(2),
      availability: `https://schema.org/${p.accepting ? "BackOrder" : "OutOfStock"}`,
    },
  };
  // The words come from the admin, so nothing in them may close the script tag.
  return JSON.stringify(data).replace(/</g, "\\u003c");
}
