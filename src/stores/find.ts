// Whether the find bar is open (components/FindBar.svelte owns the rest), so
// the command palette can open it too.
import { writable } from 'svelte/store';

export const findOpen = writable(false);
