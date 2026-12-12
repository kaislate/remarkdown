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
    if (state.src.charCodeAt(start) !== 0x5b /* [ */ || state.src.charCodeAt(start + 1) !== 0x5b) {
      return false;
    }
    const m = WIKI.exec(state.src.slice(start));
    if (!m || !m[1].trim()) return false;
    if (!silent) {
      const open = state.push('link_open', 'a', 1);
      open.attrSet('href', wikiHref(m[1]));
      open.attrSet('class', 'wiki-link');
      const text = state.push('text', '', 0);
      text.content = (m[2] ?? m[1]).trim();
      state.push('link_close', 'a', -1);
    }
    state.pos += m[0].length;
    return true;
  });
}
