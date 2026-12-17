// Tauri commands added for document version history, .remd packages,
// Save As and New Document. Kept apart from tauri-api.ts so modules that
// are shared with the existing test suite (which mocks tauri-api with a
// short hand-written list) can import these without breaking those mocks.
// tauri-api.ts re-exports everything here for callers that ask there.

import { invoke } from '@tauri-apps/api/core';

export type VersionSource =
  | 'baseline'
  | 'autosave'
  | 'manual'
  | 'external'
  | 'restore'
  | 'restore-pre';

export interface Version {
  id: string;
  sha256: string;
  bytes: number;
  savedAt: string;
  savedAtMs: number;
  source: VersionSource | string;
  label?: string;
  pinned: boolean;
}

export interface VersionContent {
  version: Version;
  markdown: string;
}

export interface ExportResult {
  packagePath: string;
  title: string;
  main: string;
  fileCount: number;
  notes: number;
  assets: number;
  bytes: number;
  sidecarIncluded: boolean;
  skipped: string[];
}

export interface ImportResult {
  mainPath: string;
  folder: string;
  title: string;
  fileCount: number;
  packagePath: string;
  fromCache: boolean;
}

export async function listVersions(path: string): Promise<Version[]> {
  return await invoke<Version[]>('list_versions', { path });
}

export async function readVersion(path: string, id: string): Promise<VersionContent> {
  return await invoke<VersionContent>('read_version', { path, id });
}

export async function recordVersion(
  path: string,
  markdown: string,
  source: VersionSource | string,
  label?: string | null,
): Promise<Version> {
  return await invoke<Version>('record_version', {
    path,
    markdown,
    source,
    label: label ?? null,
  });
}

export async function setVersionPinned(path: string, id: string, pinned: boolean): Promise<Version> {
  return await invoke<Version>('set_version_pinned', { path, id, pinned });
}

export async function diffVersions(path: string, from: string, to: string): Promise<string> {
  return await invoke<string>('diff_versions', { path, from, to });
}

export async function restoreVersion(path: string, id: string): Promise<Version> {
  return await invoke<Version>('restore_version', { path, id });
}

export async function exportPackage(docPath: string, destPath: string): Promise<ExportResult> {
  return await invoke<ExportResult>('export_package', { docPath, destPath });
}

export async function unpackPackage(
  packagePath: string,
  mode: string,
  folder: string | null = null,
): Promise<ImportResult> {
  return await invoke<ImportResult>('unpack_package', { packagePath, mode, folder });
}

export async function openPackageDialog(): Promise<string | null> {
  return await invoke<string | null>('open_package_dialog');
}

export interface SaveFileType {
  extension: string;
  description: string;
}

// `moreTypes`: further file types offered in the dialog after the first
// (`extension`); the chosen one shows in the returned path's extension.
export async function saveFileDialog(
  defaultName?: string | null,
  extension?: string | null,
  description?: string | null,
  startDir?: string | null,
  opts: { moreTypes?: SaveFileType[]; title?: string } = {},
): Promise<string | null> {
  return await invoke<string | null>('save_file_dialog', {
    defaultName: defaultName ?? null,
    extension: extension ?? null,
    description: description ?? null,
    startDir: startDir ?? null,
    moreTypes: opts.moreTypes ?? null,
    title: opts.title ?? null,
  });
}

// Creates an empty draft file in the app's drafts folder and returns its path.
export async function newDraftPath(): Promise<string> {
  return await invoke<string>('new_draft_path');
}

// Drafts left with something in them (after a crash, or closed unsaved),
// newest first. Blank ones are removed by the call.
export async function listDrafts(): Promise<string[]> {
  return await invoke<string[]>('list_drafts');
}

// Removes a draft and its annotations. Refused for anything outside the
// app's drafts folder.
export async function discardDraft(path: string): Promise<void> {
  await invoke('discard_draft', { path });
}

// Kept here as well as in tauri-api.ts so the new modules (Save As, .remd
// packages) never break the hand-written tauri-api mocks in older tests.
export async function chooseFolder(): Promise<string | null> {
  return await invoke<string | null>('open_folder_dialog');
}
