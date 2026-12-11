import { z } from 'zod';

// The app runs under its own Content Security Policy, which forbids eval:
// zod 4's JIT-compiled object validators would be blocked (and log a CSP
// violation). Its plain path validates the same, only a little slower.
z.config({ jitless: true });

// Where an annotation is in the file, 1-based and inclusive (source-lines.ts).
export const LineRangeSchema = z
  .tuple([z.number().int().positive(), z.number().int().positive()])
  .refine(([a, b]) => a <= b);

// Things a person or a tool may attach to any annotation. remarkdown writes
// all of them back, and the annotation objects are loose, so a field this
// version doesn't know (an assistant's own metadata) survives a round trip
// too instead of being dropped on the next save.
//
// Each is read leniently: a value we don't expect (`status: "addressed"`,
// `author: "assistant"`) is kept as it is rather than refusing the whole
// file (which would hide every annotation behind the corrupt-sidecar
// dialog) or being deleted (which would lose what a tool meant). The app
// narrows a value where it uses it; `lines` is validated when the app writes
// it itself.
const AnnotationMeta = {
  author: z.any().optional(),
  status: z.any().optional(),
  tags: z.any().optional(),
  // The annotation this one answers (a thread).
  replyTo: z.any().optional(),
  // Refreshed from the page on save, when it can be worked out.
  lines: z.any().optional(),
};

export const AnchorSchema = z.object({
  text: z.string(),
  prefix: z.string(),
  suffix: z.string(),
  blockHint: z.string(),
  // Set when the anchored text runs across several blocks (a highlight over
  // two paragraphs). Then text/prefix/suffix are taken from the article's
  // full text, and resolution searches that instead of a single block.
  endBlockHint: z.string().optional(),
});

export const HighlightSchema = z.looseObject({
  id: z.string(),
  type: z.literal('highlight'),
  color: z.string(),
  anchor: AnchorSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
  ...AnnotationMeta,
});

export const NoteSchema = z.looseObject({
  id: z.string(),
  type: z.literal('note'),
  anchor: AnchorSchema,
  body: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  ...AnnotationMeta,
});

export const StrokeSchema = z.object({
  color: z.string(),
  width: z.number(),
  points: z.array(z.tuple([z.number(), z.number()]).rest(z.number())),
});

const TextAnchorSchema = AnchorSchema; // Same shape as highlight/note anchors.

const BlockAnchorSchema = z.object({ blockId: z.string() });

const BlockEmAnchorSchema = z.object({
  blockId: z.string(),
  xEm: z.number(),
  yEm: z.number(),
});

export const DrawingShapeSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('circle'),
    anchor: TextAnchorSchema,
    color: z.string(),
    width: z.number(),
  }),
  z.object({
    kind: z.literal('circle-empty'),
    anchor: BlockEmAnchorSchema,
    radiusXEm: z.number(),
    radiusYEm: z.number(),
    color: z.string(),
    width: z.number(),
  }),
  z.object({
    kind: z.literal('rectangle'),
    anchor: TextAnchorSchema,
    color: z.string(),
    width: z.number(),
  }),
  z.object({
    kind: z.literal('underline'),
    anchor: TextAnchorSchema,
    color: z.string(),
    width: z.number(),
  }),
  z.object({
    kind: z.literal('strikethrough'),
    anchor: TextAnchorSchema,
    color: z.string(),
    width: z.number(),
  }),
  z.object({
    kind: z.literal('margin-bar'),
    anchor: BlockAnchorSchema,
    color: z.string(),
    width: z.number(),
  }),
  z.object({
    kind: z.literal('freehand'),
    anchor: BlockAnchorSchema,
    points: z.array(z.tuple([z.number(), z.number()])),
    color: z.string(),
    width: z.number(),
    // What the stroke was tidied into (drawing-recognize.ts): an arrow
    // (points: tail, tip) or a bracket (hook, spine top, spine bottom,
    // hook). Optional, so a version that doesn't know it still reads the
    // drawing as a line through its points.
    drawn: z.enum(['arrow', 'bracket']).optional(),
  }),
  z.object({
    kind: z.literal('freehand-legacy'),
    anchorBlock: z.string(),
    captureZoom: z.number().default(1.0),
    strokes: z.array(StrokeSchema),
  }),
]);

export const DrawingSchema = z.looseObject({
  id: z.string(),
  type: z.literal('drawing'),
  shape: DrawingShapeSchema,
  recognitionConfidence: z.number().min(0).max(1).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  ...AnnotationMeta,
});

export const AnnotationSchema = z.discriminatedUnion('type', [
  HighlightSchema,
  NoteSchema,
  DrawingSchema,
]);

export const DocumentMetaSchema = z.object({
  path: z.string(),
  sha256: z.string(),
  lastSeenBytes: z.number().int().nonnegative(),
});

// passthrough() preserves unknown fields for forward compatibility.
export const SidecarSchema = z
  .object({
    _comment: z.string().optional(),
    $schema: z.string(),
    document: DocumentMetaSchema,
    annotations: z.array(AnnotationSchema),
  })
  .passthrough();

export type Anchor = z.infer<typeof AnchorSchema>;
export type Highlight = z.infer<typeof HighlightSchema>;
export type Note = z.infer<typeof NoteSchema>;
export type Stroke = z.infer<typeof StrokeSchema>;
export type DrawingShape = z.infer<typeof DrawingShapeSchema>;
export type Drawing = z.infer<typeof DrawingSchema>;
export type Annotation = z.infer<typeof AnnotationSchema>;
export type DocumentMeta = z.infer<typeof DocumentMetaSchema>;
export type Sidecar = z.infer<typeof SidecarSchema>;

export type Tool = 'cursor' | 'highlight' | 'note' | 'draw' | 'eraser';
