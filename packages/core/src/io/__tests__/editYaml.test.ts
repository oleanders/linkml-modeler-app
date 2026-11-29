import { describe, expect, it } from 'vitest';
import { renameYamlKey } from '../editYaml.js';
import { parseYaml, serializeYaml } from '../yaml.js';

const source = [
  '# Hand-authored schema', 'name: model', 'id: https://example.org/model',
  'imports:', '- linkml:types', '', 'classes:', '', '  Person:',
  '    class_uri: test:Person', "    description: 'Original' # keep this",
  '    attributes:', '', '      name:', '        aliases: [navn, namn]',
  '        range: string', '', '  Child: {is_a: Person}', '',
].join('\n');

describe('saving an edited source document', () => {
  it.each(['\n', '\r\n'])('changes just the edited value, including with %j line endings', newline => {
    const text = source.replace(/\n/g, newline);
    const schema = parseYaml(text);
    expect(serializeYaml(schema, text)).toBe(text);
    schema.classes.Person.description = 'Changed';
    expect(serializeYaml(schema, text)).toBe(text.replace("'Original'", "'Changed'"));
  });

  it('preserves the original layout when adding and removing a field', () => {
    const schema = parseYaml(source);
    schema.classes.Person.attributes.name.description = 'New';
    expect(serializeYaml(schema, source)).toBe(source.replace('        range: string', '        range: string\n        description: New'));
    delete schema.classes.Person.attributes.name.description;
    delete schema.classes.Person.description;
    expect(serializeYaml(schema, source)).toBe(source.replace("    description: 'Original' # keep this\n", ''));
  });

  it('renames a class in place and preserves its contents and comments', () => {
    const renamed = renameYamlKey(source, [['classes']], 'Person', 'Employee')!;
    expect(renamed).toBe(source.replace('  Person:', '  Employee:'));
    const schema = parseYaml(renamed);
    schema.classes.Child.isA = 'Employee';
    expect(serializeYaml(schema, renamed)).toBe(renamed.replace('is_a: Person', 'is_a: Employee'));
  });

  it('keeps unsupported fields and earlier keys on a collection edit', () => {
    const schema = parseYaml(source);
    schema.imports.push('shared');
    const saved = serializeYaml(schema, source);
    expect(saved).toContain('aliases: [');
    expect(saved.indexOf('name: model')).toBeLessThan(saved.indexOf('id: '));
    expect(parseYaml(saved).imports).toEqual(['linkml:types', 'shared']);
  });
});
