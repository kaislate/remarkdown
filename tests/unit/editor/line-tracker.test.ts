// The tracker: lines on disk until the first edit, the saved file's lines
// after; numbers follow their text between rebuilds.
import { describe, it, expect } from 'vitest';
import { EditorState } from 'prosemirror-state';
import { parseMarkdownToDoc } from '../../../src/lib/editor/parser';
import { serializerLineMap, lineMapWork, type LineMap } from '../../../src/lib/editor/line-map';
import { createLineTracker } from '../../../src/lib/editor/line-tracker';

const DISK = 'Title\n=====\n\nA wrapped\nparagraph here.\n\n* a\n* b\n';

function setup(diskText: string | null = DISK, md = DISK) {
  const jobs: Array<{ run: () => void; slow: boolean; cancelled: boolean }> = [];
  let clock = 0;
  let rebuildCost = 0;
  const emitted: LineMap[] = [];
  const state = EditorState.create({ doc: parseMarkdownToDoc(md) });
  const tracker = createLineTracker({
    doc: state.doc,
    diskText,
    onChange: (m) => emitted.push(m),
    schedule: (run, slow) => {
      const job = { run, slow, cancelled: false };
      jobs.push(job);
      return () => { job.cancelled = true; };
    },
    now: () => {
      clock += rebuildCost / 2; // called before and after a rebuild
      return clock;
    },
  });
  const runPending = () => jobs.filter((j) => !j.cancelled).forEach((j) => { j.cancelled = true; j.run(); });
  return { state, tracker, jobs, emitted, runPending, setCost: (ms: number) => { rebuildCost = ms; } };
}

describe('createLineTracker', () => {
  it('starts on disk lines', () => {
    const { tracker } = setup();
    expect(tracker.usingDisk()).toBe(true);
    expect(tracker.map().map((e) => e.line)).toEqual([1, 4, 7, 8]);
  });

  it('first edit switches to the saved lines', () => {
    const { state, tracker, runPending } = setup();
    const tr = state.tr.insertText('x', 2);
    tracker.docChanged(tr.doc, tr.mapping);
    runPending();
    expect(tracker.usingDisk()).toBe(false);
    expect(tracker.map()).toEqual(serializerLineMap(tr.doc));
  });

  it('undo back to the opened doc stays on the saved lines', () => {
    const { state, tracker, runPending } = setup();
    const tr = state.tr.insertText('x', 2);
    tracker.docChanged(tr.doc, tr.mapping);
    tracker.docChanged(state.doc, tr.mapping.invert());
    runPending();
    expect(tracker.usingDisk()).toBe(false);
    expect(tracker.map()).toEqual(serializerLineMap(state.doc));
  });

  it('maps positions before the rebuild', () => {
    const { state, tracker, emitted } = setup();
    const p2 = tracker.map()[1].pos;
    const tr = state.tr.insertText('hello', 2);
    tracker.docChanged(tr.doc, tr.mapping);
    expect(tracker.map()[1].pos).toBe(p2 + 5);
    expect(emitted.at(-1)![1].pos).toBe(p2 + 5);
  });

  it('coalesces bursts into one rebuild', () => {
    const { state, tracker, jobs } = setup();
    let s = state;
    for (let i = 0; i < 3; i++) {
      const tr = s.tr.insertText('x', 2);
      tracker.docChanged(tr.doc, tr.mapping);
      s = s.apply(tr);
    }
    expect(jobs.filter((j) => !j.cancelled)).toHaveLength(1);
  });

  it('slow rebuild defers the next one to a pause', () => {
    const { state, tracker, jobs, runPending, setCost } = setup();
    setCost(20);
    let tr = state.tr.insertText('x', 2);
    tracker.docChanged(tr.doc, tr.mapping);
    expect(jobs.at(-1)!.slow).toBe(false);
    runPending();
    tr = state.apply(tr).tr.insertText('y', 2);
    tracker.docChanged(tr.doc, tr.mapping);
    expect(jobs.at(-1)!.slow).toBe(true);
  });

  it('a remount on the same unedited doc reuses the disk map', () => {
    const { state } = setup();
    const before = lineMapWork.textsMatched;
    createLineTracker({ doc: state.doc, diskText: DISK, onChange: () => {} });
    expect(lineMapWork.textsMatched).toBe(before);
  });

  it('the disk map is reused only for the same file text', () => {
    const { state } = setup();
    const other = 'Title\n=====\n\n\n\nA wrapped\nparagraph here.\n\n* a\n* b\n';
    const t = createLineTracker({ doc: state.doc, diskText: other, onChange: () => {} });
    expect(t.map().map((e) => e.line)).toEqual([1, 6, 9, 10]);
  });

  it('a slow first build defers the first rebuild to a pause', () => {
    const state = EditorState.create({ doc: parseMarkdownToDoc(DISK) });
    let clock = 0;
    const slow: boolean[] = [];
    const tracker = createLineTracker({
      doc: state.doc,
      diskText: DISK,
      onChange: () => {},
      schedule: (_run, s) => { slow.push(s); return () => {}; },
      now: () => (clock += 10),
    });
    const tr = state.tr.insertText('x', 2);
    tracker.docChanged(tr.doc, tr.mapping);
    expect(slow).toEqual([true]);
  });

  it('without disk text uses the saved lines from the start', () => {
    const { tracker, state } = setup(null);
    expect(tracker.usingDisk()).toBe(false);
    expect(tracker.map()).toEqual(serializerLineMap(state.doc));
  });
});
