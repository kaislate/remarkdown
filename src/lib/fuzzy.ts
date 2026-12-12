// A quick, forgiving match for the quick switcher and the command palette:
// every character of the query, in order, anywhere in the text ("qs"
// matches "Quick Switcher.svelte"). Ranked by where they land: a character
// at a word start counts most, then one right after the previous match.

export interface FuzzyMatch {
  score: number;
  // Where each query character matched (for showing it, if ever wanted).
  positions: number[];
}

const WORD_START = /[\s/\\_.\-:]/;

export function fuzzy(query: string, text: string): FuzzyMatch | null {
  const q = query.trim().toLowerCase();
  if (!q) return { score: 0, positions: [] };
  const t = text.toLowerCase();
  const positions: number[] = [];
  let score = 0;
  let from = 0;
  for (const ch of q) {
    const at = t.indexOf(ch, from);
    if (at < 0) return null;
    positions.push(at);
    score += 1;
    if (at === 0 || WORD_START.test(t[at - 1])) score += 4;
    if (positions.length > 1 && at === positions[positions.length - 2] + 1) score += 2;
    from = at + 1;
  }
  // A short name for the same match reads better than a long one.
  return { score: score - text.length / 100, positions };
}
