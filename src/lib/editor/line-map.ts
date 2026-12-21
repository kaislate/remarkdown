// Which line of a markdown file each row of the editor came from.
//
// The editor's document doesn't remember where its parts were in the file,
// so the lines are found again by reading the file alongside it: for each
// row (a paragraph, a heading, a list item, one line of code) take the
// start of its words, and look for the next line of the file that starts
// with the same words, ignoring markdown's punctuation. The search only
// moves forward, so a repeated phrase lands on its own copy, and a row it
// can't find gets no number at all: the rows after it are still found.
//
// Used both for the file as it is on disk (before any edit) and for what the
// serializer would save (afterwards; see serializerLineMap).

import type { Node } from 'prosemirror-model';
import { blockLayout, serializeDocToMarkdown } from './serializer';

export interface LineEntry {
  // 1-based line of the file.
  line: number;
  // The position whose screen row the number sits beside.
  pos: number;
}

// Sorted by pos; line never goes down.
export type LineMap = LineEntry[];

const PROBE_MAX = 40;

// Heading hashes end the lead: "### 3. Steps" keeps its "3".
const LEAD = /^(?:\s*(?:>|[-*+](?=\s)|\d{1,9}[.)](?=\s)|\[[ xX]\](?=\s)|\|))*(?:\s*#{1,6}(?=\s|$))?/;
const LINK = /!?\[([^\]]*)\]\([^)]*\)/g;
const FOOTNOTE_REF = /\[\^[^\]]+\]/g;
const NOT_WORD = /[^\p{L}\p{N}]+/gu;

function words(s: string): string {
  return s.replace(NOT_WORD, ' ').trim();
}

// A line of markdown reduced to its words: no quote or list markers, task
// boxes, heading hashes or table pipes in front, link text without its
// target, no footnote marks, no punctuation.
export function normalizeLine(line: string): string {
  return words(line.toLowerCase().replace(LEAD, '').replace(LINK, '$1').replace(FOOTNOTE_REF, ''));
}

// The first words of a row's text, at most PROBE_MAX characters, cut at a
// word boundary.
export function probeOf(text: string): string {
  const w = words(text.toLowerCase());
  if (w.length <= PROBE_MAX) return w;
  const cut = w.lastIndexOf(' ', PROBE_MAX);
  return cut > 0 ? w.slice(0, cut) : w.slice(0, PROBE_MAX);
}

// `text` begins with the words `start`, ending at a word boundary.
function startsWords(text: string, start: string): boolean {
  return !!start && text.startsWith(start) && (text.length === start.length || text[start.length] === ' ');
}

// One is the start of the other, ending at a word boundary.
function agrees(line: string, probe: string): boolean {
  if (!line || !probe) return false;
  const [short, long] = line.length <= probe.length ? [line, probe] : [probe, line];
  return long.startsWith(short) && (long.length === short.length || long[short.length] === ' ');
}

const FENCE = /^\s*(?:>\s*)*(?:(?:[-*+]|\d{1,9}[.)])\s+)?(`{3,}|~{3,})/;
const CALLOUT = /\[!\w+\]/;
const INDENTED = /^(?: {4}|\t)/;
const ONE_LINE_MATH = /^\s*(?:>\s*)*\$\$.*\S.*\$\$\s*$/;
const FENCE_LOOKAHEAD = 4;
const CALLOUT_LOOKAHEAD = 2;
const FIND_AHEAD = 200;

class Matcher {
  readonly out: LineEntry[] = [];
  private readonly norm: Array<string | undefined>;
  // The next line (0-based) a row may be found on.
  private c = 0;

  constructor(private readonly lines: string[], private readonly base: number) {
    this.norm = new Array(lines.length);
  }

  private normAt(i: number): string {
    return (this.norm[i] ??= normalizeLine(this.lines[i]));
  }

  private emit(i: number, pos: number) {
    const last = this.out[this.out.length - 1];
    if (last && (pos <= last.pos || this.base + i < last.line)) return;
    this.out.push({ line: this.base + i, pos });
  }

  // A row's words are looked for at most FIND_AHEAD lines on: a row that
  // isn't in the file (an edit, words the matcher can't read) costs a
  // bounded search, and can't land on a far-off copy of its words.
  private find(probe: string): number {
    const end = Math.min(this.lines.length, this.c + FIND_AHEAD);
    for (let i = this.c; i < end; i++) if (agrees(this.normAt(i), probe)) return i;
    return -1;
  }

  // A row found on line `i` may go on over the next lines (a paragraph
  // wrapped in the file): the line after the last one that carries on its
  // words. Those lines are its own, never the start of the next row.
  private pastWrapped(i: number, words: string): number {
    const first = this.normAt(i);
    if (!startsWords(words, first)) return i + 1;
    let used = first.length;
    let j = i + 1;
    while (j < this.lines.length) {
      const next = this.normAt(j);
      const rest = words.slice(used).trimStart();
      if (!next || !startsWords(rest, next)) break;
      used = words.length - rest.length + next.length;
      j++;
    }
    return j;
  }

  private nextNonBlank(): number {
    for (let i = this.c; i < this.lines.length; i++) if (this.lines[i].trim()) return i;
    return -1;
  }

  private findNear(re: RegExp, ahead: number): number {
    for (let i = this.c; i < Math.min(this.lines.length, this.c + ahead); i++) if (re.test(this.lines[i])) return i;
    return -1;
  }

  // The code block's opening fence. An indented line of code before it means
  // the block is indented code, and the fence belongs to a later block.
  private findFence(): number {
    for (let i = this.c; i < Math.min(this.lines.length, this.c + FENCE_LOOKAHEAD); i++) {
      if (FENCE.test(this.lines[i])) return i;
      if (INDENTED.test(this.lines[i]) && this.normAt(i)) return -1;
    }
    return -1;
  }

  // An atom block that takes `span` lines from where it starts (or a
  // function of the line it starts on).
  private atom(pos: number, span: number | ((first: string) => number)) {
    const i = this.nextNonBlank();
    if (i < 0) return;
    this.emit(i, pos);
    this.c = i + (typeof span === 'number' ? span : span(this.lines[i]));
  }

  visit(node: Node, pos: number, topLevel: boolean) {
    const name = node.type.name;
    if (name === 'code_block') return this.code(node, pos);
    if (name === 'front_matter') return this.atom(pos, lineCount(String(node.attrs.content)) + 2);
    if (name === 'math_block') {
      // `$$x$$` on one line, or the formula between lines of `$$`.
      return this.atom(pos, (first) => (ONE_LINE_MATH.test(first) ? 1 : lineCount(String(node.attrs.tex)) + 2));
    }
    if (name === 'horizontal_rule') return this.atom(pos, 1);
    if (node.isTextblock) return this.textblock(node, pos, topLevel);
    if (node.isLeaf) return topLevel ? this.atom(pos, 1) : undefined;
    if (name === 'callout') {
      const i = this.findNear(CALLOUT, CALLOUT_LOOKAHEAD);
      if (i >= 0) {
        this.emit(i, pos);
        this.c = i + 1;
      }
    }
    if (name === 'table_row') {
      // One number per row: from the first cell that has words.
      let p = pos + 1;
      for (let k = 0; k < node.childCount; k++) {
        const before = this.out.length;
        this.visit(node.child(k), p, false);
        if (this.out.length > before) return;
        p += node.child(k).nodeSize;
      }
      return;
    }
    node.forEach((child, offset) => this.visit(child, pos + 1 + offset, false));
  }

  private textblock(node: Node, pos: number, topLevel: boolean) {
    // Split at hard breaks: each piece is its own line in the file.
    let segStart = pos + 1;
    let text = '';
    let first = true;
    const flush = () => {
      const probe = probeOf(text);
      if (probe) {
        const i = this.find(probe);
        if (i >= 0) {
          this.emit(i, segStart);
          this.c = this.pastWrapped(i, words(text.toLowerCase()));
        }
      } else if (first && topLevel) {
        // Nothing to read (a picture alone, an empty line): the block's
        // first line is the next one with anything on it.
        this.atom(segStart, 1);
      }
      first = false;
    };
    node.forEach((child, offset) => {
      if (child.type.name === 'hard_break') {
        flush();
        text = '';
        segStart = pos + 1 + offset + child.nodeSize;
      } else if (child.isText) {
        text += child.text;
      } else if (child.type.name === 'math_inline') {
        // The file has the formula's source there ($x$): its words count.
        text += ` ${String(child.attrs.tex ?? '')} `;
      } else if (child.type.name === 'image') {
        // …and a picture's description (![a cat](cat.png)).
        text += ` ${String(child.attrs.alt ?? '')} `;
      }
    });
    flush();
  }

  private code(node: Node, pos: number) {
    const fence = this.findFence();
    const codeLines = node.textContent.split('\n');
    if (fence < 0) {
      // Not fenced here (indented code): find its first line by its words.
      const i = this.find(probeOf(codeLines.find((l) => words(l)) ?? ''));
      if (i < 0) return;
      this.emit(i, pos + 1);
      this.c = i + 1;
      return;
    }
    this.emit(fence, pos);
    // A diagram shows as a picture: no rows of its own to number.
    if (String(node.attrs.language) !== 'mermaid') {
      let at = pos + 1;
      codeLines.forEach((l, k) => {
        if (fence + 1 + k < this.lines.length) this.emit(fence + 1 + k, at);
        at += l.length + 1;
      });
    }
    this.c = fence + 1 + codeLines.length + 1;
  }
}

function lineCount(s: string): number {
  if (!s) return 0;
  const n = s.split('\n').length;
  return s.endsWith('\n') ? n - 1 : n;
}

function splitLines(text: string): string[] {
  return text ? text.replace(/\r\n?/g, '\n').split('\n') : [];
}

// The whole document against a whole markdown text (its line 1 is the
// file's line 1).
export function matchText(doc: Node, text: string): LineMap {
  lineMapWork.textsMatched += 1;
  try {
    const m = new Matcher(splitLines(text), 1);
    doc.forEach((child, offset) => m.visit(child, offset, true));
    return m.out;
  } catch {
    return [];
  }
}

// One top-level block against its own output: lines are 0-based within
// `text`, positions relative to the position just before the block.
export function matchBlock(block: Node, text: string): LineMap {
  try {
    const m = new Matcher(splitLines(text), 0);
    m.visit(block, 0, true);
    return m.out;
  } catch {
    return [];
  }
}

// Counts blocks matched (memo misses) and whole texts matched, so tests can check how much
// work an edit costs.
export const lineMapWork = { blocksMatched: 0, textsMatched: 0 };

// Per block Node: its entries relative to its own output and position. An
// edit makes a new Node only for the block it touched (the serializer keeps
// its output the same way), so the rest come from here.
const blockEntries = new WeakMap<Node, LineMap>();

// The lines of the file the editor would save now. Each block is matched
// against its own output and placed where the serializer puts it; a
// document the per-block serializer can't join is matched as a whole.
export function serializerLineMap(doc: Node): LineMap {
  const layout = blockLayout(doc);
  if (!layout) return matchText(doc, serializeDocToMarkdown(doc));
  const starts: number[] = [];
  doc.forEach((_child, offset) => starts.push(offset));
  const out: LineMap = [];
  for (const place of layout) {
    const block = doc.child(place.index);
    let rel = blockEntries.get(block);
    if (!rel) {
      lineMapWork.blocksMatched += 1;
      rel = matchBlock(block, place.out);
      blockEntries.set(block, rel);
    }
    const start = starts[place.index];
    for (const e of rel) out.push({ line: place.line + e.line, pos: start + e.pos });
  }
  return out;
}
