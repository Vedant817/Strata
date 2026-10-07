/**
 * Minimal inline markup for block text: `**bold**`, `*italic*`, `` `code` ``,
 * `[text](url)`, and `==highlight==`.
 *
 * Correctness note: the input is HTML-escaped *first*, then our own tags are
 * generated from the escaped text. Code spans and links are lifted into NUL-
 * delimited sentinels so later passes cannot rewrite inside them. NUL can never
 * appear in escaped output, so the stash is unambiguous.
 */

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(input: string): string {
  return input.replace(/[&<>"']/g, (ch) => ESCAPES[ch]!);
}

/** Only http(s), mailto, in-page anchors and same-origin relative paths. */
function safeHref(escaped: string): string | null {
  const url = escaped.trim();
  if (/^(https?:\/\/|mailto:|\/|#)/i.test(url)) return url;
  if (/^[a-z0-9._~-]+(\/[a-z0-9._~/#-]*)?$/i.test(url)) return '/' + url;
  return null;
}

const SENTINEL = '\0';

export function renderInline(input: string): string {
  const stash: string[] = [];
  const hold = (html: string) => {
    stash.push(html);
    return `${SENTINEL}${stash.length - 1}${SENTINEL}`;
  };

  // 1. Escape everything. Nothing after this point can introduce raw user input.
  let out = escapeHtml(input);

  // 2. Code spans — lifted out first so their contents survive later passes intact.
  out = out.replace(/`([^`\n]+)`/g, (_m, code: string) => hold(`<code>${code}</code>`));

  // 3. Links.
  out = out.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (m, label: string, href: string) => {
    const safe = safeHref(href);
    if (!safe) return m;
    const external = /^https?:/i.test(safe);
    const rel = external ? ' target="_blank" rel="noopener noreferrer"' : '';
    return hold(`<a href="${safe}"${rel}>${label}</a>`);
  });

  // 4. Strong, then emphasis. Non-greedy and delimiter-guarded.
  out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
  out = out.replace(/==([^=\n]+)==/g, '<mark>$1</mark>');

  // 5. Restore our own markup.
  out = out.replace(/\0(\d+)\0/g, (_m, i: string) => stash[Number(i)] ?? '');

  return out;
}

/** The actual text rendered by our inline parser, including literal code syntax. */
export function renderedInlineText(input: string): string {
  const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };
  return renderInline(input).replace(/<[^>]*>/g, '')
    .replace(/&(amp|lt|gt|quot|#39);/g, (_match, key: string) => entities[key]!);
}

export function slugify(input: string): string {
  return input
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 72);
}

/** First sentence, for pull quotes and meta descriptions. */
export function firstSentence(input: string, max = 180): string {
  const clean = input.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const lastStop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '));
  return (lastStop > 60 ? cut.slice(0, lastStop + 1) : cut).trim() + '…';
}

/** Strip all markup, for meta descriptions and search. */
export function stripInline(input: string): string {
  return input
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/==([^=\n]+)==/g, '$1');
}
