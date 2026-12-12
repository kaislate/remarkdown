// The user's own CSS: every .css file in the snippets folder (Settings →
// About) is loaded over the app's styles, as one <style> per file. Reloaded
// on request; a file that isn't CSS simply does nothing.

import { loadCssSnippets } from '../lib/tauri-api';

export async function loadSnippets(): Promise<void> {
  let list;
  try {
    list = await loadCssSnippets();
  } catch {
    return; // no folder yet, or nothing to read: the app's own styles stay
  }
  for (const old of document.querySelectorAll('style[data-rmd-snippet]')) old.remove();
  for (const snippet of list) {
    const el = document.createElement('style');
    el.dataset.rmdSnippet = snippet.name;
    el.textContent = `/* ${snippet.name} */\n${snippet.css}`;
    document.head.appendChild(el);
  }
}
