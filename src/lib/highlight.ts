import { createHighlighter, type Highlighter } from 'shiki';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';

/**
 * Server-side syntax highlighting for code blocks.
 *
 * Highlighted on the server, once, and cached per language — the alternative is
 * shipping a highlighter to the reader, which is exactly the weight this
 * project refuses to add (see PLAN.md §2.5: the article page ships zero
 * external JS). A highlighter is 200KB+ in the browser and free on a server
 * that renders one page per request.
 *
 * The two themes are the site's own paper and ink, built from the same CSS
 * custom properties the rest of the design uses, so a code block cannot
 * introduce a colour that is not already in the palette. If the requested
 * language is unknown, the code is returned unhighlighted rather than dropped:
 * a wrong guess should never lose a reader the code.
 */

/** Aliases people actually type, mapped to real Shiki ids. */
const ALIASES: Record<string, string> = {
  js: 'javascript',
  jsx: 'jsx',
  ts: 'typescript',
  tsx: 'tsx',
  py: 'python',
  rb: 'ruby',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  console: 'shell',
  yml: 'yaml',
  md: 'markdown',
  rs: 'rust',
  golang: 'go',
  'c++': 'cpp',
  'c#': 'csharp',
  cs: 'csharp',
  kt: 'kotlin',
  objc: 'objective-c',
  postgres: 'sql',
  psql: 'sql',
  htm: 'html',
  dockerfile: 'docker',
  '': 'text',
  text: 'text',
  txt: 'text',
  plain: 'text',
};

export const CODE_LANGUAGES: Array<{ value: string; label: string }> = [
  { value: 'text', label: 'Plain text' },
  { value: 'typescript', label: 'TypeScript' },
  { value: 'javascript', label: 'JavaScript' },
  { value: 'jsx', label: 'JSX' },
  { value: 'tsx', label: 'TSX' },
  { value: 'python', label: 'Python' },
  { value: 'rust', label: 'Rust' },
  { value: 'go', label: 'Go' },
  { value: 'java', label: 'Java' },
  { value: 'kotlin', label: 'Kotlin' },
  { value: 'swift', label: 'Swift' },
  { value: 'csharp', label: 'C#' },
  { value: 'cpp', label: 'C++' },
  { value: 'ruby', label: 'Ruby' },
  { value: 'php', label: 'PHP' },
  { value: 'sql', label: 'SQL' },
  { value: 'bash', label: 'Shell' },
  { value: 'json', label: 'JSON' },
  { value: 'yaml', label: 'YAML' },
  { value: 'toml', label: 'TOML' },
  { value: 'html', label: 'HTML' },
  { value: 'css', label: 'CSS' },
  { value: 'xml', label: 'XML' },
  { value: 'markdown', label: 'Markdown' },
  { value: 'docker', label: 'Dockerfile' },
  { value: 'graphql', label: 'GraphQL' },
  { value: 'diff', label: 'Diff' },
];

export function normaliseLang(raw: string | undefined | null): string {
  const key = (raw ?? '').trim().toLowerCase();
  return ALIASES[key] ?? key;
}

/* The site's own palette, as Shiki themes. Values are the CSS custom properties
   from global.css; the light theme reads on paper, the dark on ink. */
const PAPER = {
  name: 'strata-paper',
  type: 'light' as const,
  colors: {
    'editor.background': '#faf9f5',
    'editor.foreground': '#1a1917',
  },
  settings: [
    { scope: ['comment', 'punctuation.definition.comment'], settings: { foreground: '#6b675e', fontStyle: 'italic' } },
    { scope: ['string', 'string.quoted', 'constant.other.symbol'], settings: { foreground: '#2f6b3d' } },
    { scope: ['constant.numeric', 'constant.language'], settings: { foreground: '#9a4a1f' } },
    { scope: ['keyword', 'storage', 'storage.type', 'keyword.control'], settings: { foreground: '#8a3a2a' } },
    { scope: ['entity.name.function', 'support.function', 'meta.function-call'], settings: { foreground: '#1f5673' } },
    { scope: ['entity.name.type', 'support.type', 'support.class'], settings: { foreground: '#6b4a9c' } },
    { scope: ['variable', 'variable.parameter'], settings: { foreground: '#1a1917' } },
    { scope: ['entity.name.tag', 'meta.tag'], settings: { foreground: '#8a3a2a' } },
    { scope: ['entity.other.attribute-name'], settings: { foreground: '#9a4a1f' } },
    { scope: ['punctuation', 'meta.brace'], settings: { foreground: '#6b675e' } },
    { scope: ['keyword.operator'], settings: { foreground: '#6b4a9c' } },
    { scope: ['markup.heading'], settings: { foreground: '#1f5673', fontStyle: 'bold' } },
  ],
};

const INK = {
  name: 'strata-ink',
  type: 'dark' as const,
  colors: {
    'editor.background': '#100f0d',
    'editor.foreground': '#e8e4dc',
  },
  settings: [
    { scope: ['comment', 'punctuation.definition.comment'], settings: { foreground: '#8b857a', fontStyle: 'italic' } },
    { scope: ['string', 'string.quoted', 'constant.other.symbol'], settings: { foreground: '#8fbf9f' } },
    { scope: ['constant.numeric', 'constant.language'], settings: { foreground: '#e0a06a' } },
    { scope: ['keyword', 'storage', 'storage.type', 'keyword.control'], settings: { foreground: '#e08a75' } },
    { scope: ['entity.name.function', 'support.function', 'meta.function-call'], settings: { foreground: '#7fb8d4' } },
    { scope: ['entity.name.type', 'support.type', 'support.class'], settings: { foreground: '#bda6e0' } },
    { scope: ['variable', 'variable.parameter'], settings: { foreground: '#e8e4dc' } },
    { scope: ['entity.name.tag', 'meta.tag'], settings: { foreground: '#e08a75' } },
    { scope: ['entity.other.attribute-name'], settings: { foreground: '#e0a06a' } },
    { scope: ['punctuation', 'meta.brace'], settings: { foreground: '#8b857a' } },
    { scope: ['keyword.operator'], settings: { foreground: '#bda6e0' } },
    { scope: ['markup.heading'], settings: { foreground: '#7fb8d4', fontStyle: 'bold' } },
  ],
};

/**
 * The highlighter is pinned to globalThis, not to module scope.
 *
 * A highlighter with 26 grammars is tens of megabytes. Held in a module
 * variable, a dev-server hot reload throws the old one away and builds a new
 * one on the next render, and the process eventually runs out of memory and the
 * dev server dies mid-request — which looks exactly like a bug in the renderer.
 * On globalThis it survives reloads and is created once per process.
 */
const HOLDER = globalThis as unknown as {
  __strataHighlighterV2?: Promise<Highlighter>;
  __strataLanguageLoadsV2?: Map<string, Promise<void>>;
  __strataHighlightCacheV1?: Map<string, Highlighted>;
};

const MAX_HIGHLIGHT_CACHE = 256;

function getHighlighter(): Promise<Highlighter> {
  HOLDER.__strataHighlighterV2 ??= createHighlighter({
    themes: [PAPER, INK],
    langs: [],
    engine: createJavaScriptRegexEngine(),
  }).catch((err) => {
    HOLDER.__strataHighlighterV2 = undefined;
    HOLDER.__strataLanguageLoadsV2 = undefined;
    throw err;
  });
  return HOLDER.__strataHighlighterV2;
}

/** Load only the grammars this document uses, deduplicating concurrent renders. */
export async function preloadCodeLanguages(rawLanguages: Array<string | undefined>): Promise<void> {
  const languages = [...new Set(rawLanguages.map(normaliseLang))]
    .filter((lang) => lang !== 'text' && CODE_LANGUAGES.some((item) => item.value === lang));
  if (!languages.length) return;
  const hl = await getHighlighter();
  const loads = HOLDER.__strataLanguageLoadsV2 ??= new Map();
  await Promise.all(languages.map((lang) => {
    if (hl.getLoadedLanguages().includes(lang)) return;
    let loading = loads.get(lang);
    if (!loading) {
      loading = hl.loadLanguage(lang as Parameters<Highlighter['loadLanguage']>[0])
        .catch((err) => { loads.delete(lang); throw err; });
      loads.set(lang, loading);
    }
    return loading;
  }));
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export interface Highlighted {
  /** Both themes' markup, so the page can switch without a second highlight. */
  paper: string;
  ink: string;
  lang: string;
  plain: string;
}

/**
 * Shiki wraps its output in its own `<pre class="shiki"><code>…</code></pre>`.
 * We supply the surrounding `<pre>`/`<code>` ourselves (so one block can carry
 * both themes), so keep only the token markup from inside Shiki's `<code>`.
 * Feeding Shiki's whole output into our own `<code>` would nest a `<pre>`
 * inside a `<pre>` and leave the theme display rules matching the wrong
 * element.
 */
function innerCode(shikiHtml: string): string {
  const open = shikiHtml.indexOf('<code');
  if (open === -1) return shikiHtml;
  const start = shikiHtml.indexOf('>', open) + 1;
  const end = shikiHtml.lastIndexOf('</code>');
  if (start <= 0 || end === -1 || end < start) return shikiHtml;
  return shikiHtml.slice(start, end);
}

/**
 * Highlight a code block. Never throws: an unknown language, a Shiki failure,
 * or a highlighting bug must still render the code.
 */
export async function highlightCode(
  code: string,
  rawLang: string | undefined,
): Promise<Highlighted> {
  const lang = normaliseLang(rawLang);
  if (lang === 'text' || !CODE_LANGUAGES.some((item) => item.value === lang)) {
    const plain = escapeHtml(code);
    return { paper: plain, ink: plain, lang: 'text', plain };
  }
  const cache = (HOLDER.__strataHighlightCacheV1 ??= new Map());
  const cacheKey = `${lang}\0${code}`;
  const cached = cache.get(cacheKey);
  if (cached) {
    // Touch entry for simple LRU ordering.
    cache.delete(cacheKey);
    cache.set(cacheKey, cached);
    return cached;
  }
  const plain = escapeHtml(code);
  try {
    await preloadCodeLanguages([lang]);
    const hl = await getHighlighter();
    if (!hl.getLoadedLanguages().includes(lang)) {
      return { paper: plain, ink: plain, lang: 'text', plain };
    }
    const common = { lang, transformers: [] };
    const result: Highlighted = {
      paper: innerCode(hl.codeToHtml(code, { ...common, theme: 'strata-paper' })),
      ink: innerCode(hl.codeToHtml(code, { ...common, theme: 'strata-ink' })),
      lang,
      plain,
    };
    if (cache.size >= MAX_HIGHLIGHT_CACHE) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(cacheKey, result);
    return result;
  } catch (err) {
    console.error('[strata] highlight failed:', err);
    return { paper: plain, ink: plain, lang: 'text', plain };
  }
}
