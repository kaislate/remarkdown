// A prompt for an assistant, built from what the user pointed at: the file
// and lines, the words, a little context around them, and the notes already
// on the page. Copied from the right-click menu ("Copy for AI"), so whatever
// assistant the user pastes into has the same picture the page does.

import { formatSpot, type Lines } from './source-lines';

export interface AiNote {
  // 'highlight', 'note' or 'drawing', as the sidecar names them.
  kind: string;
  body: string;
  lines: Lines | null;
}

export interface AiPromptInput {
  path: string;
  lines: Lines | null;
  selected: string;
  context: string;
  notes: AiNote[];
}

const CONTEXT_CAP = 2000;

const cap = (s: string, n: number): string => (s.length <= n ? s : `${s.slice(0, n).trimEnd()}…`);

const atLines = ([a, b]: Lines): string => (a === b ? `line ${a}` : `lines ${a}-${b}`);

export function buildAiPrompt(input: AiPromptInput): string {
  const out: string[] = [
    '# Context for an assistant',
    '',
    `File: ${input.lines ? formatSpot(input.path, input.lines) : input.path}`,
  ];
  const selected = input.selected.trim();
  if (selected) {
    out.push('', 'Selected text:', '');
    for (const line of selected.split('\n')) out.push(`> ${line}`);
  }
  const context = cap(input.context.trim(), CONTEXT_CAP);
  if (context && context !== selected) out.push('', 'Surrounding text:', '', context);
  if (input.notes.length > 0) {
    out.push('', 'Notes already on this passage:');
    for (const n of input.notes) {
      out.push(`- ${n.kind}${n.lines ? ` (${atLines(n.lines)})` : ''}: ${n.body || '(no text)'}`);
    }
  }
  return `${out.join('\n')}\n`;
}
