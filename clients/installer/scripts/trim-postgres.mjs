#!/usr/bin/env node
/**
 * Trim an official PostgreSQL 17 archive (+ optional pgvector files) into a
 * lightweight (~50 MB) offline runtime archive and print the matching lock JSON.
 *
 * Usage:
 *   node clients/installer/scripts/trim-postgres.mjs \
 *     --input <pgsql-dir> --output <out.tar.gz> --version 17.4 [--pgvector <dir>] [--url <url>]
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { sha256File } from '../runtime/verify.mjs';
import { verifyPostgresRuntimeDir } from '../runtime/postgres-runtime.mjs';
import { trimPostgresDirectory } from './postgres-runtime.mjs';

const { values } = parseArgs({
  options: {
    input: { type: 'string' },
    output: { type: 'string' },
    version: { type: 'string' },
    pgvector: { type: 'string' },
    platform: { type: 'string', default: process.platform },
    url: { type: 'string', default: '' },
  },
});

if (!values.input || !values.output || !values.version) {
  console.error(
    'usage: trim-postgres.mjs --input <pgsql-dir> --output <out.tar.gz> --version <17.x> [--pgvector <dir>] [--platform win32|linux] [--url <url>]',
  );
  process.exit(2);
}

const stage = mkdtempSync(join(tmpdir(), 'auriga-pg-trim-'));
try {
  cpSync(resolve(values.input), stage, { recursive: true });
  if (values.pgvector) {
    cpSync(resolve(values.pgvector), stage, { recursive: true });
  }
  trimPostgresDirectory(stage);
  verifyPostgresRuntimeDir(stage, values.platform);
  const out = resolve(values.output);
  execFileSync('tar', ['-czf', out, '-C', stage, '.'], { stdio: 'inherit' });
  const hasPgvector =
    existsSync(join(stage, 'share', 'extension', 'vector.control')) ||
    existsSync(
      join(stage, 'share', 'postgresql', 'extension', 'vector.control'),
    );
  const lock = {
    version: values.version,
    filename: basename(out),
    url: values.url || `https://example.invalid/${basename(out)}`,
    sha256: sha256File(out),
    bytes: statSync(out).size,
    pgvector: hasPgvector,
  };
  console.log(JSON.stringify(lock, null, 2));
} finally {
  rmSync(stage, { recursive: true, force: true });
}
