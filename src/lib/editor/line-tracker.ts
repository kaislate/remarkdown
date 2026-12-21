// Keeps the line numbers for one editor.
//
// Until the document is first changed its numbers are the lines of the file
// on disk, the same ones reading mode stamps on the page. From the first
// change on, saving writes remarkdown's own tidier markdown, so the numbers
// become the lines of what would be saved — and stay that way, even after
// an undo back to the start, as the file has been rewritten by then.
//
// Between rebuilds each number follows its text through the edits, so
// typing never waits on a recount. Rebuilds run on the next frame; when the
// last one was slow (one huge block), only once typing pauses.

import type { Node } from 'prosemirror-model';
import type { Mappable } from 'prosemirror-transform';
import { matchText, serializerLineMap, type LineMap } from './line-map';

export interface LineTracker {
  map(): LineMap;
  usingDisk(): boolean;
  // Once per transaction that changed the document.
  docChanged(doc: Node, mapping: Mappable): void;
  destroy(): void;
}

export interface LineTrackerOptions {
  // The document the editor starts with.
  doc: Node;
  // The file as it is on disk, or null when not known.
  diskText: string | null;
  onChange: (map: LineMap) => void;
  schedule?: (run: () => void, slow: boolean) => () => void;
  now?: () => number;
}

// A rebuild slower than this waits for a pause in typing next time.
const SLOW_MS = 8;
const PAUSE_MS = 150;

// The disk map per opened document, so a tab that comes back to the same
// unedited document (its editor remounted) doesn't read the file again.
// Kept with the text it was read from: the same document may come with a
// changed file (reloaded from disk with only blank lines moved).
const diskMaps = new WeakMap<Node, { text: string; map: LineMap }>();

function defaultSchedule(run: () => void, slow: boolean): () => void {
  if (!slow && typeof requestAnimationFrame === 'function') {
    const id = requestAnimationFrame(run);
    return () => cancelAnimationFrame(id);
  }
  const id = setTimeout(run, slow ? PAUSE_MS : 0);
  return () => clearTimeout(id);
}

export function createLineTracker(opts: LineTrackerOptions): LineTracker {
  const schedule = opts.schedule ?? defaultSchedule;
  const now = opts.now ?? (() => performance.now());
  let onDisk = opts.diskText !== null;
  let current: LineMap;
  // The first build's cost decides the first rebuild's timing: a huge
  // document shouldn't recount on the very first keystroke.
  const t0 = now();
  if (opts.diskText !== null) {
    const cached = diskMaps.get(opts.doc);
    current = cached && cached.text === opts.diskText ? cached.map : matchText(opts.doc, opts.diskText);
    diskMaps.set(opts.doc, { text: opts.diskText, map: current });
  } else {
    current = serializerLineMap(opts.doc);
  }
  let lastCost = now() - t0;
  let latest: Node = opts.doc;
  let cancel: (() => void) | null = null;
  let destroyed = false;

  function rebuild() {
    cancel = null;
    if (destroyed) return;
    const t = now();
    current = serializerLineMap(latest);
    lastCost = now() - t;
    opts.onChange(current);
  }

  return {
    map: () => current,
    usingDisk: () => onDisk,
    docChanged(doc, mapping) {
      if (destroyed) return;
      onDisk = false;
      latest = doc;
      const moved: LineMap = [];
      for (const e of current) {
        const r = mapping.mapResult(e.pos, 1);
        if (r.deleted) continue;
        if (moved.length && r.pos <= moved[moved.length - 1].pos) continue;
        moved.push({ line: e.line, pos: r.pos });
      }
      current = moved;
      opts.onChange(current);
      cancel?.();
      cancel = schedule(rebuild, lastCost > SLOW_MS);
    },
    destroy() {
      destroyed = true;
      cancel?.();
      cancel = null;
    },
  };
}
