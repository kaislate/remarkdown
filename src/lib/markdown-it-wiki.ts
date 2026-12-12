// [[Other note]] and [[Other note|what it says]] become ordinary links to
// Other note.md, so a click opens it through the same relative-document path
// as any other link (lib/link-action.ts) - a #section included
// ([[Note#Setup]]).
//
// A wiki link inside inline code or a fence is left as written: the
// backticks rule runs first and takes the whole span.

import type MarkdownIt from 'markdown-it';

// [[target]] or [[target|label]]; no brackets or line breaks inside.
const WIKI = /^\[\[([^[\]|\n]+?)(?:\|([^[\]\n]+?))?\]\]/;

const escapeAttr = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const DOC_EXT = /\.(md|markdown|mkd|mdown|mkdn|mdwn)$/i;

// The href for a wiki target: a document path (adding .md when none is
// given), keeping a #section after it.
export function wikiHref(target: string): string {
  const trimmed = target.trim();
  const hash = trimmed.indexOf('#');
  const path = (hash < 0 ? trimmed : trimmed.slice(0, hash)).trim();
  const section = hash < 0 ? '' : trimmed.slice(hash);
  return (DOC_EXT.test(path) ? path : `${path}.md`) + section;
}

export function wikiLinksPlugin(md: MarkdownIt): void {
  md.inline.ruler.after('backticks', 'wiki_link', (state, silent) => {
    const start = state.pos;
    // ![[…]] embeds (a picture, or another note's content).
    const bang = state.src.charCodeAt(start) === 0x21; /* ! */
    const at = bang ? start + 1 : start;
    if (state.src.charCodeAt(at) !== 0x5b /* [ */ || state.src.charCodeAt(at + 1) !== 0x5b) {
      return false;
    }
    const m = WIKI.exec(state.src.slice(at));
    if (!m || !m[1].trim()) return false;
    if (!silent) {
      if (bang) {
        // A placeholder: the page fills it once the html is in place (it
        // needs the document's folder, and another file may have to be
        // read - Viewer.svelte).
        const token = state.push('html_inline', '', 0);
        token.content = `<span class="embed" data-embed="${escapeAttr(m[1].trim())}"></span>`;
      } else {
        const open = state.push('link_open', 'a', 1);
        open.attrSet('href', wikiHref(m[1]));
        open.attrSet('class', 'wiki-link');
        const text = state.push('text', '', 0);
        text.content = (m[2] ?? m[1]).trim();
        state.push('link_close', 'a', -1);
      }
    }
    state.pos = at + m[0].length;
    return true;
  });
}
