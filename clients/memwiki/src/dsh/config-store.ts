import os from 'node:os'
import path from 'node:path'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { atomicWrite } from '../core/fs.ts'
import { withLock } from '../core/lock.ts'
import { MemwikiError } from '../types.ts'

export interface DshConfig { dir?: string; useDefault?: boolean; autoPush?: boolean; autoCommit?: boolean; autoPushByDir?: Record<string, boolean>; autoCommitByDir?: Record<string, boolean> }
export function dshConfigFile(home = os.homedir()): string { return path.join(home, '.dsh', 'dsh-memwiki.json') }

export interface VaultLocationOptions {
  dir?: string
  env?: Record<string, string | undefined>
  home?: string
  configFile?: string
}

export function dataHome(opts: VaultLocationOptions = {}): string {
  const env = opts.env ?? process.env
  return expandDir(env.AURIGA_MEMWIKI_HOME || env.DSH_HOME || path.join(opts.home ?? os.homedir(), '.dsh'), opts.home)
}

export function defaultVaultDir(opts: VaultLocationOptions = {}): string {
  return path.join(dataHome(opts), 'memwiki')
}

export function settingsFile(opts: VaultLocationOptions = {}): string {
  return opts.configFile ?? path.join(dataHome(opts), 'dsh-memwiki.json')
}

export async function exists(file: string): Promise<boolean> {
  try { await lstat(file); return true }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error }
}

export function validateDshConfig(raw: unknown): DshConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new MemwikiError('INVALID_META', '记忆库设置格式无效')
  const c = raw as DshConfig
  const invalidPreferences = (value: Record<string, boolean> | undefined) => value !== undefined &&
    (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.entries(value).some(([dir, enabled]) => !path.isAbsolute(dir) || typeof enabled !== 'boolean'))
  if ((c.dir !== undefined && (typeof c.dir !== 'string' || !c.dir.trim() || c.useDefault === true)) ||
      (c.useDefault !== undefined && typeof c.useDefault !== 'boolean') ||
      (c.autoPush !== undefined && typeof c.autoPush !== 'boolean') ||
      (c.autoCommit !== undefined && typeof c.autoCommit !== 'boolean') ||
      invalidPreferences(c.autoPushByDir) || invalidPreferences(c.autoCommitByDir)) {
    throw new MemwikiError('INVALID_META', '库目录或自动推送设置无效')
  }
  return { ...(c.dir !== undefined ? { dir: c.dir.trim() } : {}), ...(c.useDefault ? { useDefault: true } : {}),
    ...(c.autoPush !== undefined ? { autoPush: c.autoPush } : {}), ...(c.autoPushByDir ? { autoPushByDir: c.autoPushByDir } : {}),
    ...(c.autoCommit !== undefined ? { autoCommit: c.autoCommit } : {}), ...(c.autoCommitByDir ? { autoCommitByDir: c.autoCommitByDir } : {}) }
}

function pathKey(dir: string): string {
  const key = path.resolve(dir)
  return process.platform === 'win32' ? key.toLowerCase() : key
}

export async function vaultKey(dir: string): Promise<string> {
  return pathKey(await physical(dir).catch(() => dir))
}

export async function savedAutoCommit(config: DshConfig, dir: string): Promise<boolean | undefined> {
  const key = await vaultKey(dir)
  return config.autoCommitByDir?.[key]
}

async function legacyWindowsKey(dir: string): Promise<string | undefined> {
  // A Windows short name denotes the same directory. A junction can be retargeted.
  for (let part = dir; ; part = path.dirname(part)) {
    const stat = await lstat(part).catch(() => undefined)
    if (!stat?.isDirectory()) return undefined
    if (path.dirname(part) === part) break
  }
  return pathKey(await realpath(dir).catch(() => dir))
}

export async function savedAutoPush(config: DshConfig, dir: string, preferenceDir: string): Promise<boolean | undefined> {
  const entries = config.autoPushByDir ?? {}
  const key = await vaultKey(dir)
  if (Object.hasOwn(entries, key)) return entries[key]
  if (process.platform === 'win32') {
    let enabled = false
    for (const [stored, value] of Object.entries(entries)) {
      if (await legacyWindowsKey(stored) !== key) continue
      if (!value) return false
      enabled = true
    }
    if (enabled) return true
  }
  return config.autoPush !== undefined && await vaultKey(preferenceDir) === key ? config.autoPush : undefined
}

export async function readDshConfig(file = dshConfigFile()): Promise<DshConfig> {
  let raw: string
  try { raw = await readFile(file, 'utf8') }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw new MemwikiError('INVALID_META', '无法读取记忆库设置') }
  try { return validateDshConfig(JSON.parse(raw)) }
  catch { throw new MemwikiError('INVALID_META', '记忆库设置格式无效，请检查 dsh-memwiki.json') }
}

export async function readVaultSettings(opts: VaultLocationOptions = {}): Promise<DshConfig> {
  const file = settingsFile(opts)
  const legacy = dshConfigFile(opts.home)
  const source = opts.configFile || pathKey(file) === pathKey(legacy) || await exists(file) ? file : legacy
  const saved = await readDshConfig(source)
  // The old settings file used ~/memwiki when it did not specify a directory.
  if (pathKey(source) === pathKey(legacy) && !saved.dir && !saved.useDefault && saved.autoPush !== undefined) {
    return { ...saved, dir: path.join(opts.home ?? os.homedir(), 'memwiki') }
  }
  return saved
}

export async function writeDshConfig(config: unknown, file = dshConfigFile()): Promise<DshConfig> {
  const next = validateDshConfig(config)
  await withLock(path.dirname(file), ':dsh-memwiki-config', () => atomicWrite(path.dirname(file), path.basename(file), JSON.stringify(next, null, 2) + '\n'))
  return next
}

export async function updateVaultSettings(opts: VaultLocationOptions, update: (saved: DshConfig) => Promise<DshConfig>): Promise<void> {
  const file = settingsFile(opts)
  await withLock(path.dirname(file), ':dsh-memwiki-config', async () => {
    const next = validateDshConfig(await update(await readVaultSettings(opts)))
    await atomicWrite(path.dirname(file), path.basename(file), JSON.stringify(next, null, 2) + '\n')
  })
}

export function expandDir(dir: string, home = os.homedir()): string {
  return path.resolve(dir === '~' ? home : /^~[\\/]/.test(dir) ? path.join(home, dir.slice(2)) : dir)
}

async function physical(dir: string): Promise<string> {
  try { return await realpath(dir) }
  catch (error) {
    const parent = path.dirname(dir)
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || parent === dir) throw error
    return path.join(await physical(parent), path.basename(dir))
  }
}

export async function assertVaultLocation(dir: string, opts: VaultLocationOptions): Promise<void> {
  const env = opts.env ?? process.env
  const actual = await physical(dir)
  const within = (root: string, target: string) => {
    const rel = path.relative(root, target)
    return !path.isAbsolute(rel) && rel.split(path.sep)[0] !== '..'
  }
  const privateRoot = await physical(path.join(dataHome(opts), 'memwiki-private'))
  const oldSecrets = await physical(path.join(opts.home ?? os.homedir(), '.memwiki'))
  const installed = env.AURIGA_DESKTOP_ROOT ? await physical(expandDir(env.AURIGA_DESKTOP_ROOT, opts.home)) : undefined
  const explicitSecrets = env.MEMWIKI_SECRETS_FILE ? await physical(expandDir(env.MEMWIKI_SECRETS_FILE, opts.home)) : undefined
  if (actual.split(path.sep).some(part => ['node_modules', 'memwiki-private'].includes(part.toLowerCase())) ||
      [privateRoot, oldSecrets].some(root => within(root, actual) || within(actual, root)) ||
      (installed && (within(installed, actual) || within(actual, installed))) ||
      (explicitSecrets && within(actual, explicitSecrets))) {
    throw new MemwikiError('INVALID_META', '请选择应用和凭据存储以外的目录')
  }
}
export async function resolveVaultLocation(opts: VaultLocationOptions = {}): Promise<{ dir: string; initialize: boolean; saved: DshConfig; preferenceDir: string }> {
  const home = opts.home ?? os.homedir()
  const env = opts.env ?? process.env
  const saved = await readVaultSettings(opts)
  const explicit = opts.dir || env.MEMWIKI_DIR?.trim()
  const defaultDir = defaultVaultDir(opts)
  const legacy = path.join(home, 'memwiki')
  const useLegacy = !saved.dir && !saved.useDefault && await exists(path.join(legacy, 'memwiki.json'))
  const preferenceDir = saved.dir ? expandDir(saved.dir, home) : useLegacy ? legacy : defaultDir
  return { dir: explicit ? expandDir(explicit, home) : preferenceDir, initialize: !explicit && !saved.dir && !useLegacy, saved, preferenceDir }
}

export async function resolveVaultDir(opts: VaultLocationOptions = {}): Promise<string> {
  return (await resolveVaultLocation(opts)).dir
}
