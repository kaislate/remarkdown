// Front matter as fields you can change one at a time: the lines that are a
// top-level `name: value`, and rewriting just one of them. Everything else
// in the block (comments, nested maps, list items, blank lines) is left
// exactly as it is.
//
// Only a plain single-line scalar is offered as editable (`complex` is set
// for anything else: a value with children under it, a list or map in flow
// style, a block scalar, a comment). Those are shown as they are and changed
// through the raw editor instead - a field would destroy them.

export interface FrontMatterField {
  key: string;
  // The value as a reader would see it (quotes and their escapes undone).
  value: string;
  // What is written after the colon, exactly.
  raw: string;
  // Index into the block's lines (0 is the first line after `---`).
  line: number;
  // Not a plain scalar: shown, not edited in place.
  complex: boolean;
}

const KEY = /^([A-Za-z0-9_.-][A-Za-z0-9 _.-]*):(?:[ \t]+(.*))?$/;

// A flow collection, a block scalar, a tag, an anchor, an alias, a comment.
const COMPLEX_START = /^[[{!&*|>#]/;

function unquote(raw: string): string {
  const v = raw.trim();
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    // YAML double-quoted: the common escapes (enough that showing and
    // writing it back is stable).
    return v.slice(1, -1).replace(/\\(["\\/nrt])/g, (_m, c: string) =>
      c === 'n' ? '\n' : c === 'r' ? '\r' : c === 't' ? '\t' : c,
    );
  }
  if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) {
    return v.slice(1, -1).replace(/''/g, "'");
  }
  return v;
}

export function frontMatterFields(content: string): FrontMatterField[] {
  // The stored content is what was between the --- lines.
  const lines = content.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  const out: FrontMatterField[] = [];
  lines.forEach((line, i) => {
    // Indented lines belong to the key above (a list, a nested map).
    if (/^\s/.test(line)) return;
    const m = KEY.exec(line);
    if (!m) return;
    const raw = (m[2] ?? '').trim();
    const next = lines[i + 1] ?? '';
    const hasChildren = /^\s+\S/.test(next);
    out.push({
      key: m[1].trim(),
      value: unquote(raw),
      raw,
      line: i,
      complex: hasChildren || COMPLEX_START.test(raw),
    });
  });
  return out;
}

// A value safe on one YAML line: plain when it can be, quoted when it would
// otherwise be read as something else. Booleans and numbers are left as typed
// (they are YAML's own then), as a field showing `false` must stay a boolean.
export function yamlValue(value: string): string {
  const v = value.replace(/[\r\n]+/g, ' ').trim();
  if (v === '') return '';
  const plain =
    !/^[\s\-?:,[\]{}#&*!|>'"%@`]/.test(v) &&
    !/:\s|\s#/.test(v) &&
    !/\s$/.test(v);
  return plain ? v : `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

// `content` with the field on `line` set to `value`; every other line as it
// was.
export function setFrontMatterValue(content: string, line: number, value: string): string {
  const newline = content.includes('\r\n') ? '\r\n' : '\n';
  const trailing = content.endsWith('\n');
  const lines = content.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  if (line < 0 || line >= lines.length) return content;
  const m = KEY.exec(lines[line]);
  if (!m) return content;
  lines[line] = `${m[1].trim()}: ${yamlValue(value)}`.trimEnd();
  return lines.join(newline) + (trailing ? newline : '');
}
