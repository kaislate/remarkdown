// Markdown the editor should insert at the cursor: a template chosen from
// the command palette. The editor takes it and clears it; with no editor
// open nothing happens.
import { writable } from 'svelte/store';

export const editorInsert = writable<string | null>(null);
