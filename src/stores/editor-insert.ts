// Markdown the editor should insert at the cursor: a template chosen from
// the command palette. The editor takes it and clears it; with no editor
// open nothing happens.
import { writable } from 'svelte/store';

export interface EditorInsert {
  text: string;
  // The tab it was asked for: if the user switched meanwhile, the editor that
  // gets it is not the one it was meant for, and drops it.
  session: string;
}

export const editorInsert = writable<EditorInsert | null>(null);
