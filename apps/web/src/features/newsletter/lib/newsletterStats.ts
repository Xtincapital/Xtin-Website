// Story count and read time for a stored newsletter.
//
// Newsletters are stored flat: `heading_N` sections, each with up to five
// `heading_N_subheading_M` stories and their `..._content`. Older rows used a
// `news_items` array instead, so both shapes are counted.

type NewsletterRow = Record<string, unknown> & { news_items?: unknown[] };

const STORY_KEY = /^heading_\d+_subheading_\d+$/;
const WORDS_PER_MINUTE = 230;

export function countStories(n: NewsletterRow | null | undefined): number {
  if (!n) return 0;
  if (Array.isArray(n.news_items) && n.news_items.length > 0) return n.news_items.length;
  return Object.entries(n).filter(([k, v]) => STORY_KEY.test(k) && typeof v === "string" && v.trim() !== "").length;
}

export function readMinutes(n: NewsletterRow | null | undefined): number {
  if (!n) return 1;
  const text = Object.entries(n)
    .filter(([k, v]) => /^heading_\d+(_subheading_\d+(_content)?)?$/.test(k) && typeof v === "string")
    .map(([, v]) => v as string)
    .join(" ");
  const words = text.split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / WORDS_PER_MINUTE));
}

// Older stored newsletters kept RSS text HTML-encoded (&apos;, &amp;, &#x2019;).
// Decode for display — React renders it as plain text, so this is safe.
const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“",
  ndash: "–", mdash: "—", hellip: "…",
};
const ENTITY = /&(#\d+|#x[0-9a-f]+|[a-z]+);/gi;

export function decodeEntities(input: string): string {
  let out = input;
  for (let pass = 0; pass < 2 && /&(#\d+|#x[0-9a-f]+|[a-z]+);/i.test(out); pass++) {
    out = out.replace(ENTITY, (m, code: string) => {
      if (code[0] === "#") {
        const cp = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
      }
      return NAMED[code.toLowerCase()] ?? m;
    });
  }
  return out;
}

/** A copy of a newsletter row with every string field entity-decoded. */
export function decodeNewsletter<T extends Record<string, unknown> | null>(n: T): T {
  if (!n) return n;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(n)) out[k] = typeof v === "string" ? decodeEntities(v) : v;
  return out as T;
}
