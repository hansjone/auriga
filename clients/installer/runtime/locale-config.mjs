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
 * from `$DSH_HOME/cordis.patch.yml` (handles both JSON arrays and YAML block
 * sequences). Never evaluates `!!js` expressions.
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
  let inLocaleEntry = false;
  let entryIndent = 0;
  let inConfig = false;
  let configIndent = 0;
  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+#.*$/, '');
    if (!line.trim()) continue;
    const itemMatch = /^(\s*)-\s+(.*)$/.exec(line);
    if (itemMatch) {
      const indent = itemMatch[1].length;
      const rest = itemMatch[2].trim();
      if (indent === 0) {
        inLocaleEntry = /^id\s*:\s*['"]?locale['"]?\s*$/.test(rest);
        entryIndent = 0;
        inConfig = false;
        continue;
      }
      if (inLocaleEntry && indent <= entryIndent) {
        inLocaleEntry = false;
        inConfig = false;
      }
      continue;
    }
    if (!inLocaleEntry) continue;
    const indent = /^(\s*)/.exec(line)[1].length;
    if (indent <= entryIndent) {
      inLocaleEntry = false;
      inConfig = false;
      continue;
    }
    const trimmedLine = line.trim();
    const idMatch = /^id\s*:\s*['"]?([^'"]+)['"]?\s*$/.exec(trimmedLine);
    if (idMatch && !inConfig) {
      inLocaleEntry = idMatch[1].trim() === 'locale';
      continue;
    }
    if (/^config\s*:\s*\{/.test(trimmedLine)) {
      const inlinePref = /preference\s*:\s*['"]?([A-Za-z0-9_-]+)['"]?/.exec(
        trimmedLine,
      );
      if (inlinePref) found = inlinePref[1];
      inConfig = false;
      continue;
    }
    if (/^config\s*:\s*$/.test(trimmedLine)) {
      inConfig = true;
      configIndent = indent;
      continue;
    }
    if (inConfig) {
      if (indent <= configIndent) {
        inConfig = false;
        continue;
      }
      const prefMatch = /^preference\s*:\s*['"]?([A-Za-z0-9_-]+)['"]?\s*$/.exec(
        trimmedLine,
      );
      if (prefMatch) found = prefMatch[1];
    }
  }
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

/**
 * Merge `- id: locale / config: { preference }` into `$DSH_HOME/cordis.patch.yml`
 * without evaluating `!!js` tags or reserializing unrelated entries.
 */
export function mergeLocalePatch(source, parse, locale) {
  const normalized = normalizeLocale(locale);
  if (!normalized) throw new Error(`unsupported locale: ${locale}`);
  const block = `- id: locale\n  config:\n    preference: ${normalized}\n`;
  if (!source || !source.trim()) return block;
  const trimmed = source.trim();
  if (trimmed === '[]') return block;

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
    return JSON.stringify(parsed, null, 2) + '\n';
  }

  // Try to update an existing YAML `- id: locale` block in-place so we don't
  // accumulate duplicate locale entries across upgrades.
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(/\r?\n/);
  let localeStart = -1;
  let localeEnd = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^- id\s*:\s*['"]?locale['"]?\s*(?:#.*)?$/.exec(lines[i]);
    if (m) {
      localeStart = i;
      localeEnd = i + 1;
      while (localeEnd < lines.length) {
        const next = lines[localeEnd];
        if (next.trim() && !/^\s/.test(next)) break;
        localeEnd += 1;
      }
    }
  }
  if (localeStart >= 0) {
    const slice = lines.slice(localeStart, localeEnd);
    let replaced = false;
    const nextSlice = slice.map((line) => {
      if (
        !replaced &&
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
      if (
        !replaced &&
        /^(\s+)config\s*:\s*\{\s*preference\s*:\s*['"]?[A-Za-z0-9_-]+['"]?\s*\}(\s*(?:#.*)?)$/.test(
          line,
        )
      ) {
        replaced = true;
        return line.replace(
          /^(\s+)config\s*:\s*\{\s*preference\s*:\s*['"]?[A-Za-z0-9_-]+['"]?\s*\}(\s*(?:#.*)?)$/,
          `$1config: { preference: ${normalized} }$2`,
        );
      }
      return line;
    });
    if (replaced) {
      const result = [
        ...lines.slice(0, localeStart),
        ...nextSlice,
        ...lines.slice(localeEnd),
      ].join(newline);
      return result;
    }
  }

  // Otherwise append a clean block entry (Cordis applies patches in order so
  // the appended entry takes precedence).
  const normalizedBlock = block.replaceAll('\n', newline);
  const sep = source.endsWith('\n') ? '' : newline;
  return source + sep + normalizedBlock;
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
