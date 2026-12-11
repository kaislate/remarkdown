// A review of a document, as a Markdown file beside it: every annotation, in
// order, readable, and one JSON block at the end that Import reads back.
//
// The JSON block is the round trip (anchors, ids, status, tags, whatever else
// a tool put on an annotation); the prose above it is for people and for an
// assistant reading the file. Editing the prose changes nothing on import.

import { z } from 'zod';
import { AnnotationSchema, type Annotation } from './schema';
import { MAX_ANNOTATIONS, withinLoadLimits } from './sidecar';

export const REVIEW_SCHEMA = 'remarkdown/review/v1';

const ReviewSchema = z.object({
  $schema: z.string(),
  document: z.string(),
  annotations: z.array(AnnotationSchema),
});

// `notes.md` -> `notes.review.md`, next to it (`a.markdown` -> `a.review.md`).
export function reviewPathFor(docPath: string): string {
  return /\.([A-Za-z0-9]+)$/.test(docPath) ? docPath.replace(/\.([A-Za-z0-9]+)$/, '.review.md') : `${docPath}.review.md`;
}

const at = (a: Annotation): string => {
  if (!a.lines) return '';
  return a.lines[0] === a.lines[1] ? ` · line ${a.lines[0]}` : ` · lines ${a.lines[0]}-${a.lines[1]}`;
};

const quote = (text: string): string[] =>
  text.split('\n').map((line) => `> ${line}`);

export function buildReviewMarkdown(docPath: string, annotations: Annotation[]): string {
  const name = docPath.split(/[\\/]/).pop() ?? docPath;
  const out: string[] = [
    `# Review: ${name}`,
    '',
    'Exported from remarkdown. Edit anything above the JSON block if you like;',
    'what Import reads is the JSON block at the end, so leave it in place.',
    '',
  ];
  annotations.forEach((a, i) => {
    out.push(`## ${i + 1}. ${a.type}${at(a)}${a.status ? ` · ${a.status}` : ''}`, '');
    if (a.type === 'drawing') {
      out.push(`> drawing (${a.shape.kind})`, '');
      return;
    }
    out.push(...quote(a.anchor.text || '(no text)'), '');
    if (a.type === 'note') out.push(a.body || '_(empty re.mark)_', '');
  });
  out.push(
    '```json',
    JSON.stringify({ $schema: REVIEW_SCHEMA, document: name, annotations }, null, 2),
    '```',
    '',
  );
  return out.join('\n');
}

export type ReviewParse =
  | { ok: true; annotations: Annotation[]; document: string }
  | { ok: false; reason: string };

export function parseReviewMarkdown(markdown: string): ReviewParse {
  // The last JSON fence: the export puts it at the end, and a quoted one
  // above it (a document about review files, say) is not the data.
  const text = markdown.trimEnd();
  // Only a fence at the start of a line: a note's words can hold "```json"
  // inside the JSON block's strings, but never after a real line break.
  const nl = text.lastIndexOf('\n```json');
  const start = nl >= 0 ? nl + 1 : text.startsWith('```json') ? 0 : -1;
  if (start < 0) return { ok: false, reason: 'no JSON block at the end (was this made by Export review?)' };
  const m = /^```json\s*\n([\s\S]*?)\n```$/.exec(text.slice(start));
  if (!m) return { ok: false, reason: 'the JSON block is not the last thing in the file' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(m[1]);
  } catch (e) {
    return { ok: false, reason: `the JSON block is not valid JSON: ${(e as Error).message}` };
  }
  const result = ReviewSchema.safeParse(parsed);
  if (!result.success) return { ok: false, reason: 'the JSON block is not a review export' };
  const annotations = result.data.annotations;
  if (annotations.length > MAX_ANNOTATIONS) {
    return { ok: false, reason: `too many annotations (${annotations.length}, the limit is ${MAX_ANNOTATIONS})` };
  }
  // The same limits a sidecar must meet: what is imported has to be savable,
  // or the next launch would refuse the whole file.
  if (!withinLoadLimits(annotations)) {
    return { ok: false, reason: 'too much drawing to show in one document' };
  }
  return { ok: true, annotations, document: result.data.document };
}

// What Import changes: for an annotation we already have, the words and
// status the review carries (its anchor stays ours, matched to the page as
// it is now); one we don't have is added whole.
export function mergeReview(current: Annotation[], incoming: Annotation[]): Annotation[] {
  const merged: Annotation[] = current.map((a) => ({ ...a } as Annotation));
  for (const inc of incoming) {
    const i = merged.findIndex((a) => a.id === inc.id);
    if (i < 0) {
      merged.push(inc);
      continue;
    }
    const cur = merged[i];
    merged[i] = {
      ...cur,
      ...(inc.status ? { status: inc.status } : {}),
      ...(inc.tags ? { tags: inc.tags } : {}),
      ...(inc.author ? { author: inc.author } : {}),
      ...(inc.type === 'note' && cur.type === 'note' ? { body: inc.body } : {}),
      updatedAt: new Date().toISOString(),
    } as Annotation;
  }
  return merged;
}
