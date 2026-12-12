// Finding text on the page: one index of the visible text, and every match
// as a Range, so the CSS Custom Highlight API can paint them without
// touching the DOM (the same mechanism the annotations use).
//
// The text is the concatenation of the text nodes under a root - the article
// or the editor - so a match spanning bold/plain boundaries still works.

export interface TextIndex {
  text: string;
  // Where each node's text starts in `text`.
  starts: number[];
  nodes: Text[];
}

export function textIndexOf(root: Node): TextIndex {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  const starts: number[] = [];
  let text = '';
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const node = n as Text;
    nodes.push(node);
    starts.push(text.length);
    text += node.data;
  }
  return { text, starts, nodes };
}

// The node and offset for a position in the index's text.
function at(index: TextIndex, offset: number): { node: Text; offset: number } | null {
  if (offset < 0 || offset > index.text.length) return null;
  let lo = 0;
  let hi = index.starts.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (index.starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  const node = index.nodes[lo];
  if (!node) return null;
  const within = offset - index.starts[lo];
  if (within > node.data.length) return null;
  return { node, offset: within };
}

// More matches than this is not useful to step through, and a one-letter
// query in a book should not build a hundred thousand ranges.
export const MAX_MATCHES = 1000;

export function findRanges(root: Node, query: string, caseSensitive = false): Range[] {
  if (!query) return [];
  const index = textIndexOf(root);
  const hay = caseSensitive ? index.text : index.text.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  const out: Range[] = [];
  for (let i = hay.indexOf(needle); i >= 0 && out.length < MAX_MATCHES; i = hay.indexOf(needle, i + needle.length)) {
    const a = at(index, i);
    const b = at(index, i + needle.length);
    if (!a || !b) break;
    const range = document.createRange();
    range.setStart(a.node, a.offset);
    range.setEnd(b.node, b.offset);
    out.push(range);
  }
  return out;
}
