// Document sessions — one per open tab.
//
// Each session owns the per-document state that used to live in module-level
// stores (doc, annotations, edit mode, reader mode) plus the bits needed to put
// the user back exactly where they were when they return to the tab: the
// scroll offset and the ProseMirror EditorState (which carries undo history
// and selection).
//
// The rest of the app keeps importing `doc`, `annots`, `editMode` and
// `readerMode` as before; those are now `activeProxy` stores that always show
// the active session. Background sessions are only ever written by their own
// loader / file watcher, so nothing the user does in one tab can touch
// another.

import { writable, get, type Writable } from 'svelte/store';
import type { EditorState } from 'prosemirror-state';
import type { Annotation } from '../lib/schema';
import type { DocState } from './doc-types';
import type { ModalState } from './modals';
import type { Place } from '../lib/place';
import type { SidecarExpect } from '../lib/tauri-api';

export interface EditConflict {
  path: string;
  markdown: string;
}

export interface DocSession {
  id: string;
  doc: Writable<DocState | null>;
  annots: Writable<Annotation[]>;
  editMode: Writable<boolean>;
  readerMode: Writable<boolean>;
  // Exact scroll offset captured when the user switched away. Null until the
  // first switch-away (or after a reload) — then reading progress is used.
  scrollTop: number | null;
  // Editor state captured on switch-away while in edit mode. Only valid while
  // the session stays in edit mode; cleared on leaving edit mode or reload.
  editorState: EditorState | null;
  // The editor's latest markdown while (or just after) editing. The doc
  // store is frozen during edit mode, so this is what a re-mounted editor
  // must start from if the post-edit reload from disk hasn't landed yet.
  editedMarkdown: string | null;
  // Records an edit without serializing it: `editedMarkdown` calls `read`
  // the first time it is read. Setting `editedMarkdown` drops a reader not
  // yet called, exactly as it would have replaced the text.
  deferEditedMarkdown(read: () => string): void;
  // The file changed on disk while this tab was in the background; reload
  // when it's activated.
  pendingDiskReload: boolean;
  watcherPaused: boolean;
  disposeWatcher: (() => Promise<void>) | null;
  // Set when the tab is closed, so an in-flight load doesn't install a
  // watcher (or anything else) on a tab that no longer exists.
  closed: boolean;
  // sha256 of the file as this tab last read or wrote it. Edit-mode saves
  // only write if the disk still matches (see lib/edit-save.ts).
  diskSha: string | null;
  // Another program changed the file while editing: the file and the text
  // the refused save was about. Saving is paused until the user decides
  // (lib/edit-save.ts); later keystrokes update `markdown`.
  editConflict: EditConflict | null;
  // Saves for this tab run one after another (each needs the sha the
  // previous one returned). Resolves when all queued saves are done.
  saveChain: Promise<void>;
  // Leaving edit mode normally reloads the tab from disk; skip that once
  // when the tab is about to load a different file anyway.
  skipExitReload: boolean;
  discardPendingEdits: boolean;
  // The sidecar on disk wasn't loaded (malformed, too large, unreadable), so
  // the tab shows no annotations. It is never saved over as it stands: the
  // first real annotation backs it up first (lib/save.ts).
  sidecarRefused: boolean;
  // What the annotations file is believed to hold: the sha this tab last
  // read or wrote, 'absent' (it saw none), or 'any' (nothing to check). A
  // save only writes if the disk still matches (lib/save.ts).
  sidecarExpect: SidecarExpect;
  // Another program changed the annotations file: the sha it has on disk now.
  // Saving is paused for this tab until the user reloads or decides.
  sidecarConflict: string | null;
  // A tab reopened from the last session that hasn't been read yet: the file
  // it will show. Its tab is in the tab bar, but `doc` is still null until it
  // loads (in the background after startup, or when switched to first —
  // see tabs.ts ensureSessionLoaded). Null for every other tab.
  lazyPath: string | null;
  // A reopened tab read in the background couldn't load its annotations
  // file (malformed, too large, unreadable): the notice, shown when the tab first is (see tabs.ts
  // setActive) rather than over whatever the user has open.
  pendingSidecarNotice: Extract<ModalState, { kind: 'corrupt-sidecar' }> | null;
  // Where to land once this tab's page is on screen (lib/place.ts): the
  // lines it was opened at, or a link's section. Taken by the Viewer.
  pendingPlace: Place | null;
  // The tab's colour, picked from its right-click menu. Kept in the session
  // file, by path, so it is there next launch. Null: no colour.
  color: string | null;
  // A New Document that has no user-chosen path yet: its file lives in the
  // app's drafts folder, so autosave can never touch a file of the user's.
  // Cleared by Save As, which moves the tab to the chosen path.
  isDraft: boolean;
  // The Viewer registers these while it owns this tab's editor: cancel a
  // debounced autosave (before an explicit Save / Save As), and flush any
  // pending edit (autosave timer, or the manual-mode buffer) right now.
  cancelPendingEdit: (() => void) | null;
  flushPendingEdit: (() => void) | null;
}

let counter = 0;

export function createSession(): DocSession {
  counter += 1;
  let edited: string | null = null;
  let readEdited: (() => string) | null = null;
  return {
    id: `s${counter}`,
    doc: writable<DocState | null>(null),
    annots: writable<Annotation[]>([]),
    editMode: writable(false),
    readerMode: writable(false),
    scrollTop: null,
    editorState: null,
    get editedMarkdown() {
      if (readEdited) {
        edited = readEdited();
        readEdited = null;
      }
      return edited;
    },
    set editedMarkdown(value: string | null) {
      readEdited = null;
      edited = value;
    },
    deferEditedMarkdown(read: () => string) {
      readEdited = read;
    },
    pendingDiskReload: false,
    watcherPaused: false,
    disposeWatcher: null,
    closed: false,
    diskSha: null,
    editConflict: null,
    saveChain: Promise.resolve(),
    skipExitReload: false,
    discardPendingEdits: false,
    sidecarRefused: false,
    sidecarExpect: 'any',
    sidecarConflict: null,
    lazyPath: null,
    pendingSidecarNotice: null,
    pendingPlace: null,
    color: null,
    isDraft: false,
    cancelPendingEdit: null,
    flushPendingEdit: null,
  };
}

// The file a tab shows (or will show, once a reopened tab has loaded); null
// for the empty "Open a markdown file" tab.
export function sessionPath(s: DocSession): string | null {
  return get(s.doc)?.path ?? s.lazyPath;
}

// A window always has at least one session; an empty one (doc === null) is
// the "Open a markdown file" state.
const first = createSession();
export const sessions = writable<DocSession[]>([first]);
export const activeSession = writable<DocSession>(first);

// A Writable that always points at the active session's inner store.
// Subscribers follow tab switches (and get the new tab's value immediately);
// set/update write to whichever session is active at call time.
export function activeProxy<T>(pick: (s: DocSession) => Writable<T>): Writable<T> {
  return {
    subscribe(run, invalidate) {
      let inner: (() => void) | null = null;
      const outer = activeSession.subscribe((s) => {
        inner?.();
        inner = pick(s).subscribe(run, invalidate);
      });
      return () => {
        outer();
        inner?.();
      };
    },
    set(value) {
      pick(get(activeSession)).set(value);
    },
    update(fn) {
      pick(get(activeSession)).update(fn);
    },
  };
}

export function resetSessionsForTests(): void {
  const s = createSession();
  sessions.set([s]);
  activeSession.set(s);
}
