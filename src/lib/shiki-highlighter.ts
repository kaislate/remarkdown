// The one Shiki highlighter, shared by the reader and the editor. It starts
// with just the two themes; each code grammar is loaded the first time a
// document (or the editor) needs it, instead of all twenty supported ones —
// cpp alone is 700 KB — before the first code block can be shown.
//
// The colouring is exactly what loading every grammar up front gave. One
// thing makes that more than "load the fence's language": a few grammars
// colour code nested inside them with whichever other grammars happen to be
// loaded (markdown's fenced code, svelte's <style lang="…"> / markdown
// blocks, F#'s doc comments, which are markdown). For those, every
// supported grammar is loaded first, as before.
//
// Shiki's default regex engine (Oniguruma) is WebAssembly, which the CSP
// allows through 'wasm-unsafe-eval'. WebKit before Safari 16 (macOS 12's)
// doesn't know that keyword and refuses WebAssembly outright, so there the
// highlighter starts on Shiki's JavaScript regex engine instead. It is
// loaded only then, and is forgiving: a grammar pattern it can't express
// is skipped rather than failing the language.

import type { HighlighterCore, LanguageInput } from 'shiki/core';
import { SUPPORTED_LANGUAGES } from './editor/code-block-languages';

type Supported = (typeof SUPPORTED_LANGUAGES)[number];

// Explicit, so the build only ships these grammars (and what they import).
const GRAMMARS: Record<Supported, LanguageInput> = {
  typescript: () => import('shiki/langs/typescript.mjs'),
  javascript: () => import('shiki/langs/javascript.mjs'),
  tsx: () => import('shiki/langs/tsx.mjs'),
  jsx: () => import('shiki/langs/jsx.mjs'),
  rust: () => import('shiki/langs/rust.mjs'),
  python: () => import('shiki/langs/python.mjs'),
  go: () => import('shiki/langs/go.mjs'),
  bash: () => import('shiki/langs/bash.mjs'),
  shell: () => import('shiki/langs/shell.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  yaml: () => import('shiki/langs/yaml.mjs'),
  toml: () => import('shiki/langs/toml.mjs'),
  sql: () => import('shiki/langs/sql.mjs'),
  html: () => import('shiki/langs/html.mjs'),
  css: () => import('shiki/langs/css.mjs'),
  markdown: () => import('shiki/langs/markdown.mjs'),
  svelte: () => import('shiki/langs/svelte.mjs'),
  cpp: () => import('shiki/langs/cpp.mjs'),
  objc: () => import('shiki/langs/objc.mjs'),
  fsharp: () => import('shiki/langs/fsharp.mjs'),
};

// Grammars that colour nested code with any other loaded grammar.
const NEEDS_ALL = new Set<string>(['markdown', 'svelte', 'fsharp']);
// Of those, the ones whose nested code is itself a fence, which the text
// can be scanned for (MarkdownRenderer). A svelte file's embedded languages
// come from <script lang> / <style lang> and an F# doc comment is markdown
// without fences, so those keep loading everything.
const NESTED_BY_FENCE = new Set<string>(['markdown']);

let highlighterPromise: Promise<HighlighterCore> | null = null;
const loaded = new Map<string, Promise<void>>();

const themes = () => [import('shiki/themes/github-dark.mjs'), import('shiki/themes/github-light.mjs')];

// Shiki itself is fetched here too: a document with no code never needs it,
// and it is a fair part of the entry chunk otherwise.
async function startHighlighter(): Promise<HighlighterCore> {
  const [{ createHighlighterCore }, { createOnigurumaEngine }] = await Promise.all([
    import('shiki/core'),
    import('shiki/engine/oniguruma'),
  ]);
  try {
    return await createHighlighterCore({
      themes: themes(),
      langs: [],
      engine: createOnigurumaEngine(import('shiki/wasm')),
    });
  } catch {
    const { createJavaScriptRegexEngine } = await import('shiki/engine/javascript');
    return createHighlighterCore({
      themes: themes(),
      langs: [],
      engine: createJavaScriptRegexEngine({ forgiving: true }),
    });
  }
}

export function getHighlighter(): Promise<HighlighterCore> {
  if (!highlighterPromise) {
    const starting = startHighlighter();
    highlighterPromise = starting;
    // A highlighter that couldn't start isn't kept: the next caller tries
    // again, from scratch (no grammar is registered on a new one yet).
    starting.catch(() => {
      if (highlighterPromise !== starting) return;
      highlighterPromise = null;
      loaded.clear();
    });
  }
  return highlighterPromise;
}

function isSupported(lang: string): lang is Supported {
  return Object.prototype.hasOwnProperty.call(GRAMMARS, lang);
}

// Loads what highlighting these languages (supported names, or 'text')
// needs. Each grammar loads once, even when asked for again meanwhile.
//
// `loadAllFor`: of the languages that colour nested code with whichever other
// grammars are loaded (NEEDS_ALL), the ones whose text really holds nested
// code. For the others only their own grammar loads; without this option
// every NEEDS_ALL language brings all twenty, as before.
export async function ensureLanguages(
  langs: Iterable<string>,
  opts: { loadAllFor?: ReadonlySet<string> } = {},
): Promise<HighlighterCore> {
  const hl = await getHighlighter();
  const wanted = new Set<Supported>();
  for (const lang of langs) {
    if (!isSupported(lang)) continue;
    const nestedKnown = NESTED_BY_FENCE.has(lang);
    if (NEEDS_ALL.has(lang) && (!nestedKnown || (opts.loadAllFor?.has(lang) ?? true))) {
      SUPPORTED_LANGUAGES.forEach((l) => wanted.add(l));
    } else wanted.add(lang);
  }
  // In list order, as the old highlighter registered them.
  // The modules download in parallel; they're registered one by one.
  const order = SUPPORTED_LANGUAGES.filter((l) => wanted.has(l));
  const modules = new Map(order.filter((l) => !loaded.has(l)).map((l) => {
    const grammar = (GRAMMARS[l] as () => Promise<unknown>)();
    // Reported where it's registered; not unhandled if an earlier one fails.
    grammar.catch(() => {});
    return [l, grammar] as const;
  }));
  for (const lang of order) {
    let load = loaded.get(lang);
    if (!load) {
      const loading = hl.loadLanguage(modules.get(lang) as LanguageInput);
      // A grammar that failed to load isn't kept either: asked again, it
      // loads again.
      loading.catch(() => {
        if (loaded.get(lang) === loading) loaded.delete(lang);
      });
      loaded.set(lang, loading);
      load = loading;
    }
    await load;
  }
  return hl;
}

// For tests: how many grammars are registered (dependencies included).
export function loadedLanguageCount(): number {
  return loaded.size;
}
