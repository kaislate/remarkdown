// Whether the Go to… box (GoToBox.svelte) is showing. Opened with Ctrl+G
// or from the page's right-click menu, while reading (not editing).
import { writable } from 'svelte/store';

export const goToOpen = writable(false);
