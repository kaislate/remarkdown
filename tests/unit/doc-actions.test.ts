import { describe, it, expect, vi, beforeEach } from 'vitest';
import { get } from 'svelte/store';

vi.mock('../../src/lib/tauri-api', () => ({
  writeDocument: vi.fn(async () => 'sha-new'),
  checkPathsExist: vi.fn(async (ps: string[]) => ps.map(() => false)),
}));

let draftCount = 0;
vi.mock('../../src/lib/remd-api', () => ({
  newDraftPath: vi.fn(async () => `/appdata/drafts/Untitled-${++draftCount}.md`),
  recordVersion: vi.fn(async () => ({})),
  saveFileDialog: vi.fn(async () => null),
  listDrafts: vi.fn(async () => []),
  discardDraft: vi.fn(async () => {}),
}));

vi.mock('../../src/lib/edit-save', () => ({
  askAboutConflict: vi.fn(),
  saveEditedMarkdown: vi.fn(async () => {}),
  savesSettled: vi.fn(async () => {}),
}));

vi.mock('../../src/lib/editor-loader', () => ({
  loadEditor: vi.fn(async () => {}),
}));

vi.mock('../../src/stores/doc', async () => {
  const { writable } = await import('svelte/store');
  return {
    loadIntoSession: vi.fn(async (session: import('../../src/stores/sessions').DocSession, path: string) => {
      session.doc.set({
        path,
        dir: path.slice(0, path.lastIndexOf('/')),
        sha256: `sha:${path}`,
        bytes: 1,
        markdown: session.editedMarkdown ?? '',
        html: '',
        plaintext: '',
        blocks: [],
        sidecarRaw: null,
      });
      return true;
    }),
    doc: writable(null),
  };
});

vi.mock('../../src/stores/toasts', () => ({ addToast: vi.fn() }));
vi.mock('../../src/lib/save', () => ({ copyAnnotationsTo: vi.fn(async () => {}) }));
vi.mock('../../src/lib/package', () => ({
  isPackagePath: (p: string) => /\.remd$/i.test(p),
  exportDocumentTo: vi.fn(async () => ({ packagePath: '/x.remd' })),
}));
vi.mock('../../src/stores/recent', () => ({ recordRecent: vi.fn(async () => {}) }));

import { writeDocument } from '../../src/lib/tauri-api';
import { discardDraft, listDrafts, recordVersion, saveFileDialog } from '../../src/lib/remd-api';
import { saveEditedMarkdown, savesSettled } from '../../src/lib/edit-save';
import { loadIntoSession } from '../../src/stores/doc';
import { addToast } from '../../src/stores/toasts';
import { recordRecent } from '../../src/stores/recent';
import { activeSession, resetSessionsForTests, sessions } from '../../src/stores/sessions';
import { exportMarkdownCopy, newDocument, recoverDrafts, saveDocument, saveDocumentAs } from '../../src/lib/doc-actions';
import { copyAnnotationsTo } from '../../src/lib/save';
import { exportDocumentTo } from '../../src/lib/package';

function docState(path: string, markdown = '') {
  return {
    path,
    dir: path.slice(0, Math.max(0, path.lastIndexOf('/'))),
    sha256: `sha:${path}`,
    bytes: markdown.length,
    markdown,
    html: '',
    plaintext: '',
    blocks: [],
    sidecarRaw: null,
  };
}

beforeEach(() => {
  resetSessionsForTests();
  draftCount = 0;
  vi.clearAllMocks();
  vi.mocked(saveFileDialog).mockResolvedValue(null);
  vi.mocked(listDrafts).mockResolvedValue([]);
});

describe('newDocument', () => {
  it('opens an unnamed draft in the app drafts folder, ready to edit, without touching history', async () => {
    const session = await newDocument();
    expect(session).not.toBeNull();
    expect(session!.isDraft).toBe(true);
    expect(get(session!.editMode)).toBe(true);
    expect(get(session!.doc)?.path).toBe('/appdata/drafts/Untitled-1.md');
    expect(recordVersion).not.toHaveBeenCalled();
  });

  it('opens a new tab rather than reusing a tab that already has a document', async () => {
    const first = await newDocument();
    const second = await newDocument();
    expect(second).not.toBeNull();
    expect(second).not.toBe(first);
    expect(get(sessions)).toHaveLength(2);
    expect(get(first!.doc)?.path).toBe('/appdata/drafts/Untitled-1.md');
    expect(get(second!.doc)?.path).toBe('/appdata/drafts/Untitled-2.md');
    expect(get(activeSession)).toBe(second);
  });
});

describe('saveDocumentAs', () => {
  it('writes the draft to the chosen path, records it, and adopts the new path', async () => {
    const session = await newDocument();
    session!.editedMarkdown = '# Hello\n\nFirst draft.';
    vi.mocked(saveFileDialog).mockResolvedValue('/notes/Plan.md');

    const ok = await saveDocumentAs(session!);
    expect(ok).toBe(true);
    // A draft's dialog starts where the system would, not in the app's folder,
    // and offers a package as the other type.
    expect(saveFileDialog).toHaveBeenCalledWith('Untitled-1.md', 'md', 'Markdown document', null, {
      moreTypes: [expect.objectContaining({ extension: 'remd' })],
      title: 'Save as',
    });
    expect(copyAnnotationsTo).toHaveBeenCalledWith(session, '/notes/Plan.md', 'sha-new', 21);
    expect(writeDocument).toHaveBeenCalledWith('/notes/Plan.md', '# Hello\n\nFirst draft.', null);
    expect(recordVersion).toHaveBeenCalledWith('/notes/Plan.md', '# Hello\n\nFirst draft.', 'manual', 'saved as');
    expect(recordRecent).toHaveBeenCalledWith('/notes/Plan.md');
    expect(session!.isDraft).toBe(false);
    expect(get(session!.doc)?.path).toBe('/notes/Plan.md');
    expect(get(activeSession)).toBe(session);
    // The work is in Plan.md now: the draft file goes.
    expect(discardDraft).toHaveBeenCalledWith('/appdata/drafts/Untitled-1.md');
  });

  it('never discards a named document it was saved from', async () => {
    const session = get(activeSession);
    session.doc.set(docState('/notes/a.md', 'text'));
    vi.mocked(saveFileDialog).mockResolvedValue('/notes/b.md');
    expect(await saveDocumentAs(session)).toBe(true);
    expect(discardDraft).not.toHaveBeenCalled();
  });

  it('leaves the draft alone when the save dialog is cancelled', async () => {
    const session = await newDocument();
    vi.mocked(saveFileDialog).mockResolvedValue(null);
    expect(await saveDocumentAs(session!)).toBe(false);
    expect(writeDocument).not.toHaveBeenCalled();
    expect(session!.isDraft).toBe(true);
    expect(get(session!.doc)?.path).toBe('/appdata/drafts/Untitled-1.md');
    expect(discardDraft).not.toHaveBeenCalled();
  });

  it('appends .md when the chosen path has no markdown extension', async () => {
    const session = await newDocument();
    vi.mocked(saveFileDialog).mockResolvedValue('/notes/Plan');
    await saveDocumentAs(session!);
    expect(writeDocument).toHaveBeenCalledWith('/notes/Plan.md', '', null);
  });
});

describe('saveDocument', () => {
  it('a draft is saved through Save As (it has no chosen file yet)', async () => {
    const session = await newDocument();
    vi.mocked(saveFileDialog).mockResolvedValue('/notes/Draft.md');
    expect(await saveDocument(session!)).toBe(true);
    expect(saveFileDialog).toHaveBeenCalledTimes(1);
    expect(session!.isDraft).toBe(false);
  });

  it('saves a named document immediately as a manual version', async () => {
    const session = get(activeSession);
    session.doc.set(docState('/notes/a.md', 'old'));
    session.editMode.set(true);
    session.editedMarkdown = 'new text';

    expect(await saveDocument(session)).toBe(true);
    expect(saveEditedMarkdown).toHaveBeenCalledWith(session, '/notes/a.md', 'new text', 'manual');
    expect(savesSettled).toHaveBeenCalledWith(session);
    expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ message: 'Saved.' }));
  });

  it('asks about a pending conflict instead of writing over it', async () => {
    const session = get(activeSession);
    session.doc.set(docState('/notes/a.md', 'old'));
    session.editMode.set(true);
    session.editConflict = { path: '/notes/a.md', markdown: 'mine' };
    expect(await saveDocument(session)).toBe(false);
    expect(saveEditedMarkdown).not.toHaveBeenCalled();
  });
});

describe('recoverDrafts', () => {
  it('reopens drafts left from last time as draft tabs, without switching away', async () => {
    const shown = get(activeSession);
    shown.doc.set(docState('/notes/a.md', 'text'));
    vi.mocked(listDrafts).mockResolvedValue(['/appdata/drafts/Untitled.md', '/appdata/drafts/Untitled 2.md']);

    expect(await recoverDrafts()).toBe(2);
    const list = get(sessions);
    expect(list).toHaveLength(3);
    expect(get(activeSession)).toBe(shown);
    const drafts = list.filter((s) => s.isDraft);
    expect(drafts.map((s) => get(s.doc)?.path).sort()).toEqual([
      '/appdata/drafts/Untitled 2.md',
      '/appdata/drafts/Untitled.md',
    ]);
    expect(recordVersion).not.toHaveBeenCalled();
    expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ persistent: true }));
  });

  it('uses the empty start tab, and skips a draft already open', async () => {
    vi.mocked(listDrafts).mockResolvedValue(['/appdata/drafts/Untitled.md']);
    expect(await recoverDrafts()).toBe(1);
    expect(get(sessions)).toHaveLength(1);
    expect(get(activeSession).isDraft).toBe(true);
    expect(await recoverDrafts()).toBe(0);
    expect(get(sessions)).toHaveLength(1);
  });

  it('says nothing when there is nothing to recover, or the list fails', async () => {
    expect(await recoverDrafts()).toBe(0);
    vi.mocked(listDrafts).mockRejectedValueOnce(new Error('no app data'));
    expect(await recoverDrafts()).toBe(0);
    expect(addToast).not.toHaveBeenCalled();
  });
});

describe('Save As, choosing the type', () => {
  it('a .remd name makes a package and leaves the tab where it is', async () => {
    const session = get(activeSession);
    session.doc.set(docState('/notes/a.md', 'text'));
    vi.mocked(saveFileDialog).mockResolvedValue('/share/a.remd');
    expect(await saveDocumentAs(session)).toBe(true);
    expect(exportDocumentTo).toHaveBeenCalledWith(session, '/share/a.remd');
    expect(writeDocument).not.toHaveBeenCalled();
    expect(get(session.doc)?.path).toBe('/notes/a.md');
  });

  it('keeps the draft when its annotations could not go with it', async () => {
    const session = await newDocument();
    vi.mocked(copyAnnotationsTo).mockRejectedValueOnce({ Conflict: 'x' });
    vi.mocked(saveFileDialog).mockResolvedValue('/notes/Plan.md');
    expect(await saveDocumentAs(session!)).toBe(true);
    expect(discardDraft).not.toHaveBeenCalled();
    expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ kind: 'warning' }));
  });
});

describe('exportMarkdownCopy', () => {
  it('writes the text to another file and stays on the document', async () => {
    const session = get(activeSession);
    session.doc.set(docState('/notes/a.md', 'text'));
    session.editedMarkdown = 'edited text';
    vi.mocked(saveFileDialog).mockResolvedValue('/out/a copy');
    expect(await exportMarkdownCopy(session)).toBe(true);
    expect(saveFileDialog).toHaveBeenCalledWith('a (copy).md', 'md', 'Markdown document', '/notes', { title: 'Export as Markdown' });
    expect(writeDocument).toHaveBeenCalledWith('/out/a copy.md', 'edited text', null);
    expect(copyAnnotationsTo).not.toHaveBeenCalled();
    expect(get(session.doc)?.path).toBe('/notes/a.md');
  });

  it('refuses to export over the document itself, and needs a document', async () => {
    const session = get(activeSession);
    expect(await exportMarkdownCopy(session)).toBe(false);
    session.doc.set(docState('/notes/a.md', 'text'));
    vi.mocked(saveFileDialog).mockResolvedValue('/notes/a.md');
    expect(await exportMarkdownCopy(session)).toBe(false);
    expect(writeDocument).not.toHaveBeenCalled();
  });
});
