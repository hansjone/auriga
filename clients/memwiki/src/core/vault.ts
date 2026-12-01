import { copyFile, lstat, mkdir, readFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import path from 'node:path'
import { MemwikiError } from '../types.ts'
import type { VaultManifest } from '../types.ts'
import { safeResolve } from './ids.ts'
import { localDate } from './page.ts'
import { initVersionControl } from './git.ts'
import { atomicWrite } from './fs.ts'
import { withLock } from './lock.ts'

/** Reads the v1 manifest; throws NOT_A_VAULT for missing/invalid markers and UNSUPPORTED_SCHEMA for newer versions. */
export async function readManifest(dir: string): Promise<VaultManifest> {
  let value: unknown
  try { value = JSON.parse(await readFile(safeResolve(dir, 'memwiki.json'), 'utf8')) }
  catch (e) {
    if (e instanceof MemwikiError) throw e
    throw new MemwikiError('NOT_A_VAULT', '不是记忆库，请先运行 dsh-memwiki init')
  }
  if (!value || typeof value !== 'object' || !Number.isInteger((value as VaultManifest).schemaVersion)) {
    throw new MemwikiError('NOT_A_VAULT', '记忆库标记无效，请先运行 dsh-memwiki init')
  }
  const manifest = value as VaultManifest
  if (manifest.schemaVersion > 1) throw new MemwikiError('UNSUPPORTED_SCHEMA', '记忆库版本高于程序支持的版本', { schemaVersion: manifest.schemaVersion })
  if (manifest.schemaVersion !== 1 || typeof manifest.name !== 'string' || typeof manifest.created !== 'string' ||
    (manifest.settings !== undefined && (!manifest.settings || typeof manifest.settings !== 'object' || Array.isArray(manifest.settings)))) {
    throw new MemwikiError('NOT_A_VAULT', '记忆库标记无效')
  }
  return manifest
}

async function initialize(dir: string, opts: { name?: string; existing: boolean }): Promise<VaultManifest> {
  const root = path.resolve(dir)
  return withLock(root, ':vault-init', async () => {
    const marker = safeResolve(root, 'memwiki.json')
    const existing = await lstat(marker).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    if (existing) {
      if (!opts.existing) throw new MemwikiError('EXISTS', '记忆库已经存在')
      return readManifest(root)
    }
    for (const rel of ['user', 'rules', 'projects', 'topics', 'howto', 'decisions', 'reference', 'meta/feedback', 'inbox', '.trash']) {
      await mkdir(safeResolve(root, rel), { recursive: true })
    }
    const templates = new URL('../../templates/vault/', import.meta.url)
    for (const [source, target] of [['_guide.md', '_guide.md'], ['gitignore', '.gitignore']]) {
      await copyFile(new URL(source, templates), safeResolve(root, target), constants.COPYFILE_EXCL).catch(error => {
        if (error.code !== 'EEXIST') throw error
      })
    }
    const manifest: VaultManifest = { schemaVersion: 1, name: opts.name ?? path.basename(root), created: localDate() }
    // The marker is published last, so a failed initialization can safely resume.
    try { await atomicWrite(root, 'memwiki.json', JSON.stringify(manifest, null, 2) + '\n', true) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      if (opts.existing) return readManifest(root)
      throw new MemwikiError('EXISTS', '记忆库已经存在')
    }
    return manifest
  })
}

export async function ensureVault(dir: string): Promise<VaultManifest> {
  if (await lstat(safeResolve(dir, 'memwiki.json')).catch(error => { if (error.code !== 'ENOENT') throw error })) return readManifest(dir)
  return initialize(dir, { existing: true })
}

export async function initVault(dir: string, opts: { name?: string; git?: boolean } = {}): Promise<void> {
  await initialize(dir, { name: opts.name, existing: false })
  if (opts.git) await initVersionControl(dir)
}
