import MarkdownIt from 'markdown-it';
import footnote from 'markdown-it-footnote';
import taskLists from 'markdown-it-task-lists';
import katex from '@vscode/markdown-it-katex';
import subPlugin from 'markdown-it-sub';
import supPlugin from 'markdown-it-sup';
import { calloutsPlugin } from './markdown-it-callouts';
import { frontMatterPlugin } from './markdown-it-frontmatter';
import { resolveLanguage } from './editor/code-block-languages';
import { ensureLanguages } from './shiki-highlighter';
import { isMermaidFence } from './mermaid-fence';
import { resolveImageSrc } from './image-paths';
import { startupMark } from './startup-trace';

export interface RenderResult {
  html: string;
  plaintext: string;
  blocks: string[]; // e.g., ["h:1", "p:2", "ul:3"]
}

const md = new MarkdownIt({
  // No HTML, and so no frame: a frame showing an asset url could call the
  // app's commands (see asset_protocol.rs).
  html: false,
  linkify: true,
  typographer: true,
  breaks: false,
})
  .use(footnote)
  .use(taskLists, { enabled: true, label: false })
  .use(katex.default ?? katex)
  .use(subPlugin)
  .use(supPlugin)
  .use(calloutsPlugin)
  .use(frontMatterPlugin);

// Mermaid fences become diagram placeholders at markdown-it's fence
// renderer, BEFORE Shiki sees the html. Deciding here (from the token's
// info string) rather than by regex over the html means ```Mermaid,
// ```mermaid title="…" and fences nested in lists/quotes all count —
// the same rule the editor uses (isMermaidFence). The source is
// entity-encoded into data-mermaid; MermaidRenderer reads it from there
// and keeps it for re-renders (theme switches).
const defaultFence = md.renderer.rules.fence!;
md.renderer.rules.fence = (tokens, idx, options, env, self) => {
  const token = tokens[idx];
  if (isMermaidFence(token.info)) {
    const encoded = token.content
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    return `<div class="mermaid-block" data-mermaid="${encoded}"></div>\n`;
  }
  return defaultFence(tokens, idx, options, env, self);
};

// Where each block came from in the file, for "open at a line", Go to…
// and the rest of lib/source-lines.ts: `data-src="start-end"`, 1-based and
// inclusive. Tokens the default renderer draws carry it as an attribute;
// the ones with renderers of their own (code, diagrams, maths, callouts,
// front matter) have it added to the end of the first tag they write.
const STAMPED_TOKENS = new Set([
  'paragraph_open', 'heading_open', 'bullet_list_open', 'ordered_list_open', 'list_item_open',
  'blockquote_open', 'table_open', 'tr_open', 'hr',
]);
// Tokens drawn by renderers of their own; their lines are kept aside, as
// an attribute on a fence would land on its <code> and in front of the
// class the highlighter looks for.
const OWN_RENDERERS = ['fence', 'blockquote_open', 'front_matter', 'math_block', 'math_block_eqno'];
const ownSrc = new WeakMap<object, string>();

md.core.ruler.push('source_lines', (state) => {
  let lines: string[] | null = null;
  for (const t of state.tokens) {
    if (!t.map) continue;
    const stamped = STAMPED_TOKENS.has(t.type);
    if (!stamped && !OWN_RENDERERS.includes(t.type)) continue;
    // markdown-it's range runs to the next block, so a list's takes in the
    // blank line after it: end on the last line with something on it.
    lines ??= state.src.split('\n');
    const start = t.map[0] + 1;
    let end = Math.max(start, t.map[1]);
    while (end > start && !lines[end - 1]?.trim()) end -= 1;
    const src = `${start}-${end}`;
    if (stamped) t.attrSet('data-src', src);
    else ownSrc.set(t, src);
  }
});

for (const name of OWN_RENDERERS) {
  const rule = md.renderer.rules[name];
  if (!rule) continue;
  md.renderer.rules[name] = (tokens, idx, options, env, self) => {
    const out = rule(tokens, idx, options, env, self);
    const src = tokens[idx].attrGet('data-src') ?? ownSrc.get(tokens[idx]);
    const first = /^<([a-z][a-z0-9-]*)([^>]*)>/i.exec(out);
    if (!src || !first || first[2].includes('data-src=')) return out;
    const tagEnd = first[0].length - 1;
    return `${out.slice(0, tagEnd)} data-src="${src}"${out.slice(tagEnd)}`;
  };
}

// A code block's <pre> may carry its source lines (above); they're kept on
// the highlighted <pre> that replaces it.
const fenceRe = /<pre( data-src="\d+-\d+")?><code class="language-([^"]+)">([\s\S]*?)<\/code><\/pre>/g;

async function highlightFences(html: string): Promise<string> {
  if (!/<pre(?: data-src="\d+-\d+")?><code class="language-/.test(html)) return html;
  // resolveLanguage handles case-folding, alias lookup, and unknown-lang
  // fallback to 'text' so the same matrix the editor uses applies here.
  // Only the grammars this document uses are loaded (see shiki-highlighter).
  const langs = new Set<string>();
  for (const m of html.matchAll(fenceRe)) langs.add(resolveLanguage(m[2]));
  const first = !shikiStarted;
  if (first) {
    shikiStarted = true;
    startupMark('shiki-start');
  }
  let highlighter: Awaited<ReturnType<typeof ensureLanguages>>;
  try {
    highlighter = await ensureLanguages(langs);
  } catch {
    // No highlighter could start (or a grammar couldn't load): the code
    // reads fine plain.
    return html;
  }
  if (first) startupMark('shiki-ready');
  // Use the callback form so every match is replaced, even if two fences share identical text.
  return html.replace(fenceRe, (_m, src: string | undefined, lang: string, body: string) => {
    const raw = decodeEntities(body);
    // Both colourings, dark by default; on light pages article.css swaps
    // in the light one (--shiki-light).
    const out = highlighter.codeToHtml(raw, {
      lang: resolveLanguage(lang),
      themes: { dark: 'github-dark', light: 'github-light' },
      defaultColor: 'dark',
    });
    return src ? out.replace(/^<pre([^>]*)>/, (_t, attrs: string) => `<pre${attrs}${src}>`) : out;
  });
}

let shikiStarted = false;

function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

const BLOCK_TAG_TO_KIND: Record<string, string> = {
  H1: 'h', H2: 'h', H3: 'h', H4: 'h', H5: 'h', H6: 'h',
  P: 'p',
  UL: 'ul', OL: 'ol',
  BLOCKQUOTE: 'bq',
  PRE: 'pre',
  HR: 'hr',
  TABLE: 'table',
  DIV: 'div',
  FIGURE: 'fig',
};

function tagTopLevelBlocks(html: string): { html: string; blocks: string[] } {
  // Use a DOMParser in environments that have one (jsdom in tests, webview at runtime).
  const doc = new DOMParser().parseFromString(`<div id="root">${html}</div>`, 'text/html');
  const root = doc.getElementById('root');
  if (!root) return { html, blocks: [] };

  const blocks: string[] = [];
  let idx = 0;
  for (const child of Array.from(root.children)) {
    idx += 1;
    const kind = BLOCK_TAG_TO_KIND[child.tagName] ?? child.tagName.toLowerCase();
    const id = `${kind}:${idx}`;
    child.setAttribute('data-block-id', id);
    blocks.push(id);
  }
  return { html: root.innerHTML, blocks };
}

function extractPlaintext(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return (doc.body.textContent ?? '').replace(/\s+/g, ' ').trim();
}

export interface RenderOptions {
  baseDir?: string;
  toAssetUrl?: (absolutePath: string) => string;
}

function rewriteImageSrcs(html: string, opts: RenderOptions): string {
  // Without a folder, files stay as written, but an unsafe src (an asset
  // URL or a network share) is still emptied: every src goes through.
  const { baseDir, toAssetUrl } = opts;
  const toAsset = baseDir ? toAssetUrl : undefined;
  // markdown-it encodes a backslash as %5C; resolveImageSrc decodes it.
  return html.replace(/<img([^>]*?)src="([^"]+)"([^>]*)>/g, (_m, pre, src, post) =>
    `<img${pre}src="${resolveImageSrc(src, baseDir, toAsset)}"${post}>`,
  );
}

export async function render(markdown: string, options: RenderOptions = {}): Promise<RenderResult> {
  const rawHtml = md.render(markdown);
  const highlightedHtml = await highlightFences(rawHtml);
  const withImages = rewriteImageSrcs(highlightedHtml, options);
  const { html, blocks } = tagTopLevelBlocks(withImages);
  const plaintext = extractPlaintext(html);
  return { html, plaintext, blocks };
}
