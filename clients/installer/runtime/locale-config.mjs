import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertLocalPath, durableWrite } from './host-lock.mjs';

export const SUPPORTED_LOCALES = ['zh', 'en'];

/**
 * Normalize a language tag (e.g. "zh-CN", "en-US", "en", "zh") to one of the
 * built-in DSH / Auriga client locales ("zh" | "en"), or null if unsupported.
 */
export function normalizeLocale(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase().replaceAll('_', '-');
  if (!trimmed) return null;
  if (trimmed === 'zh' || trimmed.startsWith('zh-')) return 'zh';
  if (trimmed === 'en' || trimmed.startsWith('en-')) return 'en';
  return null;
}

/**
 * Lightweight, zero-dependency extractor for `id: locale` -> `config.preference`
 * from `$DSH_HOME/cordis.patch.yml` (handles JSON arrays and YAML block
 * sequences regardless of key ordering). Never evaluates `!!js` expressions.
 */
export function extractLocalePreference(source) {
  if (typeof source !== 'string' || !source.trim()) return null;
  const trimmed = source.trimStart();
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return findLocaleInRows(parsed);
    } catch {
      // Fall through to line-based scan for flow YAML sequences.
    }
  }
  const lines = source.split(/\r?\n/);
  let found = null;
  let itemId = null;
  let itemPref = null;
  let inItem = false;
  let inConfig = false;
  let configIndent = 0;

  const commitItem = () => {
    if (inItem && itemId === 'locale' && itemPref) found = itemPref;
    itemId = null;
    itemPref = null;
    inConfig = false;
  };

  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+#.*$/, '');
    if (!line.trim() || line.trim() === '---' || line.trim() === '...') {
      if (line.trim() === '...') commitItem();
      continue;
    }
    const itemMatch = /^-\s+(.*)$/.exec(line);
    if (itemMatch) {
      commitItem();
      inItem = true;
      const rest = itemMatch[1].trim();
      const idMatch = /^id\s*:\s*['"]?([^'"]+)['"]?\s*$/.exec(rest);
      if (idMatch) {
        itemId = idMatch[1].trim();
      } else if (/^config\s*:\s*\{/.test(rest)) {
        const inlinePref = /preference\s*:\s*['"]?([A-Za-z0-9_-]+)['"]?/.exec(
          rest,
        );
        if (inlinePref) itemPref = inlinePref[1];
      } else if (/^config\s*:\s*$/.test(rest)) {
        inConfig = true;
        configIndent = 2;
      }
      continue;
    }
    if (!inItem) continue;
    const indent = /^(\s*)/.exec(line)[1].length;
    if (indent === 0) {
      commitItem();
      inItem = false;
      continue;
    }
    if (inConfig && indent <= configIndent) {
      inConfig = false;
    }
    const content = line.trim();
    if (inConfig) {
      const prefMatch = /^preference\s*:\s*['"]?([A-Za-z0-9_-]+)['"]?\s*$/.exec(
        content,
      );
      if (prefMatch) itemPref = prefMatch[1];
      continue;
    }
    const idMatch = /^id\s*:\s*['"]?([^'"]+)['"]?\s*$/.exec(content);
    if (idMatch) {
      itemId = idMatch[1].trim();
      continue;
    }
    if (/^config\s*:\s*\{/.test(content)) {
      const inlinePref = /preference\s*:\s*['"]?([A-Za-z0-9_-]+)['"]?/.exec(
        content,
      );
      if (inlinePref) itemPref = inlinePref[1];
      continue;
    }
    if (/^config\s*:\s*$/.test(content)) {
      inConfig = true;
      configIndent = indent;
    }
  }
  commitItem();
  return found;
}

function findLocaleInRows(rows) {
  let found = null;
  for (const row of rows) {
    if (
      row &&
      typeof row === 'object' &&
      row.id === 'locale' &&
      typeof row.config?.preference === 'string'
    ) {
      found = row.config.preference;
    }
  }
  return found;
}

/**
 * Read the normalized DSH locale preference ("zh" | "en") from
 * `$DSH_HOME/cordis.patch.yml`, or null if unset / unreadable.
 */
export function readDshLocalePreference(dataHome, parse) {
  if (!dataHome) return null;
  const file = join(dataHome, 'cordis.patch.yml');
  try {
    if (!existsSync(file)) return null;
    const source = readFileSync(file, 'utf8');
    if (typeof parse === 'function') {
      const rows = parse(source) ?? [];
      if (Array.isArray(rows)) {
        return normalizeLocale(findLocaleInRows(rows));
      }
    }
    return normalizeLocale(extractLocalePreference(source));
  } catch {
    return null;
  }
}

/**
 * Resolve the effective desktop client locale ("zh" | "en"):
 * 1. Explicit DSH `locale.preference` in `$DSH_HOME/cordis.patch.yml`
 * 2. Fallback language tag (e.g. OS locale / `LANG` / `LC_ALL`)
 * 3. Default to "zh" if fallback starts with zh, otherwise "en".
 */
export function resolveDesktopLocale({ dataHome, parse, fallbackLocale } = {}) {
  const stored = readDshLocalePreference(dataHome, parse);
  if (stored) return stored;
  const fromFallback = normalizeLocale(fallbackLocale);
  if (fromFallback) return fromFallback;
  return 'en';
}

function updateInlineConfigLine(line, normalized) {
  const match = /^(\s*config\s*:\s*\{)([^}]*)(\}\s*(?:#.*)?)$/.exec(line);
  if (!match) return null;
  const [, prefix, inner, suffix] = match;
  if (/(^|,)\s*preference\s*:/.test(inner)) {
    const updatedInner = inner.replace(
      /((?:^|,)\s*preference\s*:\s*)['"]?[A-Za-z0-9_-]+['"]?/,
      `$1${normalized}`,
    );
    return `${prefix}${updatedInner}${suffix}`;
  }
  const trimmedInner = inner.trim();
  const nextInner = trimmedInner
    ? ` ${trimmedInner}, preference: ${normalized} `
    : ` preference: ${normalized} `;
  return `${prefix}${nextInner}${suffix}`;
}

function verifyMergedPatch(result, parse, normalized) {
  if (typeof parse !== 'function') return;
  const verified = parse(result);
  if (!Array.isArray(verified) || findLocaleInRows(verified) !== normalized) {
    throw new Error('merged locale patch failed verification');
  }
}

/**
 * Merge `- id: locale / config: { preference }` into `$DSH_HOME/cordis.patch.yml`
 * without evaluating `!!js` tags or reserializing unrelated entries.
 */
export function mergeLocalePatch(source, parse, locale) {
  const normalized = normalizeLocale(locale);
  if (!normalized) throw new Error(`unsupported locale: ${locale}`);
  const block = `- id: locale\n  config:\n    preference: ${normalized}\n`;
  if (!source || !source.trim()) {
    verifyMergedPatch(block, parse, normalized);
    return block;
  }
  const trimmed = source.trim();
  if (trimmed === '[]') {
    verifyMergedPatch(block, parse, normalized);
    return block;
  }

  // Validate syntax via upstream YAML parser when provided.
  const rows = typeof parse === 'function' ? (parse(source) ?? []) : null;
  if (rows !== null && !Array.isArray(rows))
    throw new Error('Cordis patch must be a sequence');

  // If the current effective preference already matches, keep file untouched.
  const current = rows
    ? findLocaleInRows(rows)
    : extractLocalePreference(source);
  if (current === normalized) return source;

  // Handle JSON array patches directly.
  if (source.trimStart().startsWith('[')) {
    let parsed;
    try {
      parsed = JSON.parse(source);
    } catch {
      throw new Error('flow sequence patch requires explicit conversion');
    }
    if (!Array.isArray(parsed))
      throw new Error('Cordis patch must be a sequence');
    let updated = false;
    for (let i = parsed.length - 1; i >= 0; i -= 1) {
      if (
        parsed[i] &&
        typeof parsed[i] === 'object' &&
        parsed[i].id === 'locale'
      ) {
        parsed[i] = {
          ...parsed[i],
          config: { ...(parsed[i].config ?? {}), preference: normalized },
        };
        updated = true;
        break;
      }
    }
    if (!updated) {
      parsed.push({ id: 'locale', config: { preference: normalized } });
    }
    const result = JSON.stringify(parsed, null, 2) + '\n';
    verifyMergedPatch(result, parse, normalized);
    return result;
  }

  // Try to update the last YAML entry with `id: locale` in-place (scoping strictly
  // to its `config:` block so outer keys named `preference` are never touched).
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(/\r?\n/);
  let localeStart = -1;
  let localeEnd = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (!/^-\s+/.test(lines[i])) continue;
    let end = i + 1;
    while (end < lines.length) {
      const next = lines[end];
      if (next.trim() && !/^\s/.test(next)) break;
      end += 1;
    }
    const entryLines = lines.slice(i, end);
    const hasLocaleId = entryLines.some((l, idx) => {
      const clean = l.replace(/\s+#.*$/, '');
      if (idx === 0)
        return /^-\s+id\s*:\s*['"]?locale['"]?\s*$/.test(clean.trim());
      const indent = /^(\s*)/.exec(clean)[1].length;
      return (
        indent === 2 && /^id\s*:\s*['"]?locale['"]?\s*$/.test(clean.trim())
      );
    });
    if (hasLocaleId) {
      localeStart = i;
      localeEnd = end;
    }
  }
  if (localeStart >= 0) {
    const slice = lines.slice(localeStart, localeEnd);
    let inConfig = false;
    let configIndent = 0;
    let replaced = false;
    const nextSlice = slice.map((line, idx) => {
      if (replaced) return line;
      const clean = line.replace(/\s+#.*$/, '');
      if (!clean.trim()) return line;
      const indent = idx === 0 ? 2 : /^(\s*)/.exec(clean)[1].length;
      const body = idx === 0 ? clean.replace(/^-\s+/, '') : clean.trim();
      if (inConfig && indent <= configIndent) {
        inConfig = false;
      }
      if (inConfig) {
        if (
          /^(\s+)preference\s*:\s*['"]?[A-Za-z0-9_-]+['"]?(\s*(?:#.*)?)$/.test(
            line,
          )
        ) {
          replaced = true;
          return line.replace(
            /^(\s+)preference\s*:\s*['"]?[A-Za-z0-9_-]+['"]?(\s*(?:#.*)?)$/,
            `$1preference: ${normalized}$2`,
          );
        }
        return line;
      }
      if (/^config\s*:\s*\{/.test(body)) {
        const prefixDash = idx === 0 ? '- ' : '';
        const targetLine = idx === 0 ? line.replace(/^-\s+/, '') : line;
        const updatedInline = updateInlineConfigLine(targetLine, normalized);
        if (updatedInline !== null) {
          replaced = true;
          return prefixDash + updatedInline;
        }
      }
      if (/^config\s*:\s*$/.test(body)) {
        inConfig = true;
        configIndent = indent;
      }
      return line;
    });
    if (replaced) {
      const result = [
        ...lines.slice(0, localeStart),
        ...nextSlice,
        ...lines.slice(localeEnd),
      ].join(newline);
      verifyMergedPatch(result, parse, normalized);
      return result;
    }
  }

  // Insert before a trailing YAML document-end marker (`...`) if present,
  // otherwise append cleanly at the end of the sequence.
  const normalizedBlock = block.replaceAll('\n', newline);
  const docEndIndex = lines.findIndex((l) => l.trim() === '...');
  let result;
  if (docEndIndex >= 0) {
    const before = lines.slice(0, docEndIndex).join(newline);
    const after = lines.slice(docEndIndex).join(newline);
    const sep = before.length > 0 && !before.endsWith(newline) ? newline : '';
    result = before + sep + normalizedBlock + after;
  } else {
    const sep = source.endsWith('\n') ? '' : newline;
    result = source + sep + normalizedBlock;
  }
  verifyMergedPatch(result, parse, normalized);
  return result;
}

/**
 * Atomically persist `locale.preference` into `$DSH_HOME/cordis.patch.yml`.
 */
export function writeDshLocalePreference(dataHome, parse, locale) {
  assertLocalPath(dataHome);
  const file = join(dataHome, 'cordis.patch.yml');
  if (existsSync(file)) assertLocalPath(file);
  const current = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const next = mergeLocalePatch(current, parse, locale);
  if (next === current && existsSync(file)) return false;
  durableWrite(file, next);
  return true;
}
