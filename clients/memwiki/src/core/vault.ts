import { lstat, mkdir, readFile, readdir, unlink } from 'node:fs/promises'
import path from 'node:path'
import { MemwikiError } from '../types.ts'
import type { VaultManifest } from '../types.ts'
import { safeResolve } from './ids.ts'
import { localDate } from './page.ts'
import { gitFailure, initVersionControl, recordGitActivity } from './git.ts'
import { atomicWrite } from './fs.ts'
import { withLock } from './lock.ts'
import { buildIndexMd } from '../search/catalog.ts'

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

const initialGit = '.memwiki/initial-git'

async function initialize(dir: string, opts: { name?: string; existing: boolean; autoGit?: boolean }): Promise<VaultManifest> {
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
    if (opts.autoGit && (await readdir(root)).every(name => name === '.memwiki') &&
      (await readdir(safeResolve(root, '.memwiki'))).every(name =>
        name === 'locks' || name === 'initial-git' || /^initial-git\.[a-f0-9-]{36}\.tmp$/i.test(name))) {
      await atomicWrite(root, initialGit, 'pending\n', true).catch(error => {
        if (error.code !== 'EEXIST') throw error
      })
    }
    for (const rel of ['user', 'rules', 'projects', 'topics', 'howto', 'decisions', 'reference', 'meta/feedback', 'inbox', '.trash']) {
      await mkdir(safeResolve(root, rel), { recursive: true })
    }
    const templates = new URL('../../templates/vault/', import.meta.url)
    for (const [source, target] of [['_guide.md', '_guide.md'], ['gitignore', '.gitignore']]) {
      await atomicWrite(root, target, await readFile(new URL(source, templates)), true).catch(error => {
        if (error.code !== 'EEXIST') throw error
      })
    }
    if (opts.autoGit && await lstat(safeResolve(root, initialGit)).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })) {
      await atomicWrite(root, 'index.md', buildIndexMd([], { generatedAt: new Date() }), true).catch(error => {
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

export async function ensureVault(dir: string, opts: { autoGit?: boolean } = {}): Promise<VaultManifest> {
  if (await lstat(safeResolve(dir, 'memwiki.json')).catch(error => { if (error.code !== 'ENOENT') throw error })) return readManifest(dir)
  return initialize(dir, { existing: true, autoGit: opts.autoGit })
}

/** Resume only bootstrap work explicitly journaled before the default scaffold was created. */
export async function resumeInitialGit(dir: string): Promise<void> {
  try {
    const marker = safeResolve(dir, initialGit)
    if (await readFile(marker, 'utf8') !== 'pending\n') return
    await initVersionControl(dir, { resume: true })
    await unlink(marker).catch(error => { if (error.code !== 'ENOENT') throw error })
    await recordGitActivity(dir, 'init', 'ok')
  } catch (error) {
    if (error.code !== 'ENOENT') await recordGitActivity(dir, 'init', gitFailure(error))
  }
}

export async function initVault(dir: string, opts: { name?: string; git?: boolean } = {}): Promise<void> {
  await initialize(dir, { name: opts.name, existing: false })
  if (opts.git) await initVersionControl(dir)
}
