import { existsSync, readFileSync } from 'node:fs';
import { durableWrite } from './host-lock.mjs';
import { isAbsolute } from 'node:path';

export const SHARED_ROW = `- insert:
    - id: auriga-shared-skills
      name: '@deepseek-ai/dsh-skill-filesystem'
      config:
        providerName: auriga-shared
        includeDefaultRoots: false
        customSkillDirs:
          - !!js process.getBuiltinModule('node:path').join(process.env.DSH_HOME, 'auriga', 'skills-active', 'current')
        watch: true
`;

export function yamlParser(yaml) {
  return (source) => {
    const doc = yaml.parseDocument(source, {
      uniqueKeys: true,
      customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (value) => value }],
    });
    if (doc.errors.length || doc.warnings.length)
      throw new Error('invalid Cordis YAML');
    return doc.toJS({ maxAliasCount: 0 });
  };
}

// On Windows the native directory watcher can prevent replacing the watched
// `current` directory. This provider alone polls so commits can rename it.
const POLLING_ROW = SHARED_ROW.replace(
  '        watch: true\n',
  '        watch: true\n        watchUsePolling: true\n',
);

// Parse only. Never evaluate the upstream !!js expressions or serialize user YAML.
export function mergeSkillPatch(
  source,
  parse,
  dataHome,
  { polling = false, existingOnly = false, _fallbackUsed = false } = {},
) {
  if (!isAbsolute(dataHome)) throw new Error('DSH_HOME must be absolute');
  const rows = parse(source) ?? [];
  if (!Array.isArray(rows)) throw new Error('Cordis patch must be a sequence');
  const rowSource = polling ? POLLING_ROW : SHARED_ROW;
  const expected = parse(rowSource)[0].insert[0];
  const owned = [];
  const providers = [];
  function visit(value) {
    if (!value || typeof value !== 'object') return;
    if (value.id === expected.id) owned.push(value);
    if (value.config?.providerName === 'auriga-shared') providers.push(value);
    for (const child of Object.values(value)) {
      if (Array.isArray(child)) child.forEach(visit);
      else visit(child);
    }
  }
  rows.forEach(visit);
  if (owned.length || providers.length) {
    if (
      owned.length !== 1 ||
      providers.length !== 1 ||
      owned[0] !== providers[0]
    )
      throw new Error('duplicate shared provider');
    const row = owned[0];
    const host = rows.some((r) => r.insert?.includes(row));
    const equal = (a, b) => {
      if (a === b) return true;
      if (!a || !b || typeof a !== 'object' || typeof b !== 'object')
        return false;
      const keys = Object.keys(a);
      return (
        keys.length === Object.keys(b).length &&
        keys.every((k) => equal(a[k], b[k]))
      );
    };
    if (host && equal(row, expected)) return source;
    if (host && polling && equal(row, parse(SHARED_ROW)[0].insert[0])) {
      // Upgrade only the uniquely identified stock block without reserializing
      // any other entries (or accepting a semantically different provider).
      const stock = SHARED_ROW.trimEnd();
      // Previous profile writers could wrap the plain !!js scalar after the
      // comma. YAML folds it back to the same value, so preserve that spelling.
      const folded = stock.replace(
        "'auriga', 'skills-active'",
        "'auriga',\n            'skills-active'",
      );
      for (const newline of ['\n', '\r\n']) {
        for (const spelling of [stock, folded]) {
          const block = spelling.replaceAll('\n', newline);
          const index = source.indexOf(block);
          const end = index + block.length;
          if (
            index >= 0 &&
            (index === 0 || source[index - 1] === '\n') &&
            (end === source.length || source.startsWith(newline, end)) &&
            source.lastIndexOf(block) === index
          ) {
            const upgraded =
              source.slice(0, end) +
              newline +
              '        watchUsePolling: true' +
              source.slice(end);
            return mergeSkillPatch(upgraded, parse, dataHome, { polling });
          }
        }
      }
      // Fallback: semantics already proved identical to SHARED_ROW; insert
      // watchUsePolling right after the unique `watch: true` inside the
      // auriga-shared-skills block regardless of minor formatting/comments.
      const newline = source.includes('\r\n') ? '\r\n' : '\n';
      const anchor = source.indexOf('id: auriga-shared-skills');
      if (
        !_fallbackUsed &&
        anchor >= 0 &&
        source.lastIndexOf('id: auriga-shared-skills') === anchor
      ) {
        const afterAnchor = source.slice(anchor);
        // Bound the search to the auriga-shared-skills item block only.
        const nextItem = /\r?\n[ \t]{0,4}-[ \t]+(?:id:|insert:)/.exec(
          afterAnchor.slice(1),
        );
        const blockSlice = nextItem
          ? afterAnchor.slice(0, nextItem.index + 1)
          : afterAnchor;
        const match = /^([ \t]*)watch:\s*true[ \t]*(?:#[^\r\n]*)?$/m.exec(
          blockSlice,
        );
        if (match && match.index !== undefined) {
          const insertAt = anchor + match.index + match[0].length;
          const upgraded =
            source.slice(0, insertAt) +
            newline +
            match[1] +
            'watchUsePolling: true' +
            source.slice(insertAt);
          return mergeSkillPatch(upgraded, parse, dataHome, {
            polling,
            _fallbackUsed: true,
          });
        }
      }
    }
    throw new Error('conflicting shared provider');
  }
  if (existingOnly) return source;
  if (source.trim() === '[]') return source.replace('[]', rowSource.trimEnd());
  // Appending block items to a nonempty flow sequence is not valid YAML.
  if (source.trimStart().startsWith('['))
    throw new Error('flow sequence patch requires explicit conversion');
  return source + (source && !source.endsWith('\n') ? '\n' : '') + rowSource;
}

export function upgradeSkillPatch(file, parse, dataHome, options) {
  const source = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const merged = mergeSkillPatch(source, parse, dataHome, options);
  if (merged !== source) {
    durableWrite(file, merged);
  }
}
