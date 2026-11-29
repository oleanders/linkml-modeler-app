// Apply editor changes to the source document, including fields that the model does not expose.
import { isMap, isNode, isScalar, isSeq, parseDocument, stringify } from 'yaml';

type Path = (string | number)[];
type Change = { path: Path; old: unknown; value: unknown };
type Edit = { start: number; end: number; text: string };

function mapping(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// A rename changes a mapping key in place, including when its value contains unmodelled fields.
export function renameYamlKey(source: string | undefined, parents: string[][], from: string, to: string): string | undefined {
  if (source === undefined) return;
  const doc = parseDocument(source);
  const edits: Edit[] = [];
  for (const path of parents) {
    const map = doc.getIn(path, true);
    if (!isMap(map) || map.has(to)) continue;
    const pair = map.items.find(p => isScalar(p.key) && p.key.value === from);
    if (!pair || !isScalar(pair.key) || !pair.key.range) continue;
    // Render as a flow mapping key, where commas and brackets must also be quoted.
    const token = stringify(new Map([[to, null]]), {
      collectionStyle: 'flow', defaultKeyType: pair.key.type,
    });
    const keyDoc = parseDocument(token);
    const key = isMap(keyDoc.contents) && keyDoc.contents.items[0].key;
    if (!isScalar(key) || !key.range) continue;
    edits.push({ start: pair.key.range[0], end: pair.key.range[1], text: token.slice(key.range[0], key.range[1]) });
  }
  return spliceEdits(source, edits);
}

function spliceEdits(source: string, edits: Edit[]): string {
  for (const edit of edits.reverse().sort((a, b) => b.start - a.start)) {
    source = source.slice(0, edit.start) + edit.text + source.slice(edit.end);
  }
  return source;
}

export function editYaml(source: string, before: Record<string, unknown>, after: Record<string, unknown>): string {
  const doc = parseDocument(source);
  if (doc.errors.length) throw doc.errors[0];
  const changes: Change[] = [];

  function compare(path: Path, old: unknown, next: unknown): void {
    if (old === next) return;
    const node = doc.getIn(path, true);
    if (mapping(old) && mapping(next) && isMap(node)) {
      for (const key of new Set([...Object.keys(old), ...Object.keys(next)])) {
        compare([...path, key], Object.hasOwn(old, key) ? old[key] : undefined, Object.hasOwn(next, key) ? next[key] : undefined);
      }
    } else if (Array.isArray(old) && Array.isArray(next) && old.length === next.length && isSeq(node)) {
      old.forEach((value, i) => compare([...path, i], value, next[i]));
    } else if (JSON.stringify(old) !== JSON.stringify(next)) {
      changes.push({ path, old, value: next });
    }
  }

  compare([], before, after);
  if (!changes.length) return source;

  const original = doc.clone();
  for (const { path, old, value } of changes) {
    const node = doc.getIn(path, true);
    if (isSeq(node) && Array.isArray(old) && Array.isArray(value)) {
      // Keep the original item nodes (including comments) when a list grows or shrinks.
      const previous = old.map((item, i) => ({ item, node: node.items[i] }));
      node.items = value.map(item => {
        const i = previous.findIndex(entry => JSON.stringify(entry.item) === JSON.stringify(item));
        return i < 0 ? doc.createNode(item) : previous.splice(i, 1)[0].node;
      });
    } else if (value === undefined) doc.deleteIn(path);
    else doc.setIn(path, value);
  }

  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const rendered = doc.toString({ lineWidth: 0 }).replace(/\n/g, newline);
  const updated = parseDocument(rendered);
  const edits: Edit[] = [];
  for (const { path, value } of changes) {
    const old = original.getIn(path, true);
    const next = updated.getIn(path, true);
    if (isNode(old) && old.range && isNode(next) && next.range) {
      edits.push({ start: old.range[0], end: old.range[1], text: rendered.slice(next.range[0], next.range[1]) });
      continue;
    }

    // Insert or remove a whole entry without reprinting its siblings in a block mapping.
    const parentPath = path.slice(0, -1);
    const parent = original.getIn(parentPath, true);
    const key = path[path.length - 1];
    if (!isMap(parent) || parent.flow || !parent.range) return rendered;
    const pair = parent.items.find(p => isScalar(p.key) && p.key.value === key);
    if (value === undefined && pair && isNode(pair.key) && pair.key.range && isNode(pair.value) && pair.value.range && parent.items.length > 1) {
      const start = source.lastIndexOf('\n', pair.key.range[0] - 1) + 1;
      if (source.slice(start, pair.key.range[0]).trim()) return rendered;
      edits.push({ start, end: pair.value.range[2], text: '' });
    } else if (!pair && value !== undefined) {
      const newParent = updated.getIn(parentPath, true);
      const added = isMap(newParent) && newParent.items.find(p => isScalar(p.key) && p.key.value === key);
      if (!added || !isNode(added.key) || !added.key.range || !isNode(added.value) || !added.value.range) return rendered;
      const end = parent.range[1];
      const indent = parent.range[0] - source.lastIndexOf('\n', parent.range[0] - 1) - 1;
      const newIndent = added.key.range[0] - rendered.lastIndexOf('\n', added.key.range[0] - 1) - 1;
      const entry = rendered.slice(added.key.range[0], added.value.range[2]).trimEnd();
      const lines = entry.split(newline).map((line, i) => ' '.repeat(indent) + (i ? line.slice(newIndent) : line));
      const text = (source[end - 1] === '\n' ? '' : newline) + lines.join(newline) + newline;
      edits.push({ start: end, end, text });
    } else return rendered;
  }

  // Confirm the spliced text has exactly the meaning of the edited document.
  const result = spliceEdits(source, edits);
  const check = parseDocument(result);
  return !check.errors.length && JSON.stringify(check.toJS()) === JSON.stringify(updated.toJS()) ? result : rendered;
}
