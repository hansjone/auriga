import { appendFile, chmod, mkdir, readFile, stat } from 'node:fs/promises'
import { existsSync, lstatSync, realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { atomicWrite } from '../core/fs.ts'
import { withLock } from '../core/lock.ts'
import { MemwikiError } from '../types.ts'
import { defaultProtector, type Protector } from './protector.ts'
import { dataHome, exists, expandDir, type VaultLocationOptions } from '../dsh/config-store.ts'

export type { Protector } from './protector.ts'
export interface SecretMeta { name: string; scope: string; created: string; updated: string; updated_by: string }
interface Entry extends SecretMeta { value: string }
interface StoreFile { version: 1; protection: Protector['kind']; entries: Entry[] }
export interface SecretAccess { at: string; agent: string; action: 'get' | 'set' | 'delete'; name: string; purpose: string }
export interface SecretStoreOptions { file?: string; logFile?: string; protector?: Protector; vaultDir?: string }

export function secretsFile(file?: string): string {
  const raw = file ?? process.env.MEMWIKI_SECRETS_FILE ?? path.join(os.homedir(), '.memwiki', 'secrets.json')
  return path.resolve(/^~[\\/]/.test(raw) ? path.join(os.homedir(), raw.slice(2)) : raw)
}

/** Resolves existing ancestors too, so an override cannot alias the wiki through a symlink. */
function physical(file: string): string {
  if (existsSync(file)) return realpathSync(file)
  const parent = path.dirname(file)
  return parent === file ? file : path.join(physical(parent), path.basename(file))
}
function within(root: string, target: string) {
  const rel = path.relative(root, target)
  return !rel || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep))
}

function hasMarker(file: string): boolean {
  try { lstatSync(file); return true }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error }
}

function assertPrivateLocation(file: string, vaultDir?: string): void {
  const target = physical(file)
  if (vaultDir && within(physical(path.resolve(vaultDir)), target)) {
    throw new MemwikiError('OUT_OF_VAULT', '凭据文件和访问日志必须放在记忆库之外')
  }
  for (let dir = path.dirname(target); ; dir = path.dirname(dir)) {
    if (hasMarker(path.join(dir, '.git')) || hasMarker(path.join(dir, 'memwiki.json')) ||
        (hasMarker(path.join(dir, 'HEAD')) && hasMarker(path.join(dir, 'objects')))) {
      throw new MemwikiError('OUT_OF_VAULT', '凭据文件和访问日志必须放在记忆库和 Git 仓库之外')
    }
    if (path.dirname(dir) === dir) break
  }
}

export async function openSecretStore(opts: VaultLocationOptions & SecretStoreOptions = {}): Promise<SecretStore> {
  const env = opts.env ?? process.env
  const home = opts.home ?? os.homedir()
  const legacyFile = path.join(home, '.memwiki', 'secrets.json')
  const explicit = opts.file || env.MEMWIKI_SECRETS_FILE
  if (explicit || !env.AURIGA_MEMWIKI_HOME) {
    return new SecretStore({ ...opts, file: explicit ? expandDir(explicit, home) : legacyFile })
  }
  const directory = path.join(dataHome(opts), 'memwiki-private')
  const store = new SecretStore({ ...opts, file: path.join(directory, 'secrets.json') })
  assertPrivateLocation(store.file, opts.vaultDir)
  assertPrivateLocation(store.logFile, opts.vaultDir)
  const legacyLog = path.join(path.dirname(legacyFile), 'secrets-access.log')
  const marker = path.join(directory, 'legacy-imported')
  if (!await exists(marker) && (await exists(legacyFile) || await exists(legacyLog))) {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    if (process.platform !== 'win32') await chmod(directory, 0o700)
    await withLock(directory, ':secrets', async () => {
      if (await exists(marker)) return
      await withLock(path.dirname(legacyFile), ':secrets', async () => {
        // Preserve the original ciphertext, DPAPI identity and complete audit history.
        for (const [source, target] of [[legacyLog, store.logFile], [legacyFile, store.file]]) {
          if (await exists(source) && !await exists(target)) {
            await atomicWrite(directory, path.basename(target), await readFile(source), true)
          }
        }
        await atomicWrite(directory, path.basename(marker), '1\n')
      })
    })
  }
  return store
}
function clipUtf8(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) return value
  const ellipsis = '…'
  const limit = Math.max(0, maxBytes - Buffer.byteLength(ellipsis, 'utf8'))
  let out = ''
  let bytes = 0
  for (const ch of value) {
    const size = Buffer.byteLength(ch, 'utf8')
    if (bytes + size > limit) break
    out += ch
    bytes += size
  }
  return out + ellipsis
}

function meta(entry: Entry): SecretMeta {
  return { name: entry.name, scope: entry.scope, created: entry.created, updated: entry.updated, updated_by: entry.updated_by }
}
function nameCheck(name: string) {
  if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(name)) throw new MemwikiError('INVALID_ID', '凭据名字须为 2–64 位小写字母、数字、点、下划线或连字符')
}
function required(value: string) {
  if (typeof value !== 'string' || !value.trim()) throw new MemwikiError('INVALID_META', '用途和写入方不能为空')
}

/** Separate local store. Never returns stored entries or underlying exception messages. */
export class SecretStore {
  readonly file: string
  readonly logFile: string
  readonly protector: Protector
  private vaultDir?: string
  constructor(opts: SecretStoreOptions = {}) {
    this.file = secretsFile(opts.file)
    this.logFile = path.resolve(opts.logFile ?? path.join(path.dirname(this.file), 'secrets-access.log'))
    this.protector = opts.protector ?? defaultProtector()
    this.vaultDir = opts.vaultDir
  }
  private async locked<T>(fn: () => Promise<T>): Promise<T> {
    try {
      for (const file of [this.file, this.logFile]) {
        assertPrivateLocation(file, this.vaultDir)
        const dir = path.dirname(file)
        await mkdir(dir, { recursive: true, mode: 0o700 })
        if (process.platform !== 'win32') await chmod(dir, 0o700)
      }
      // Shared directory lock also serializes access logs for multiple stores.
      return await withLock(path.dirname(this.file), ':secrets', fn)
    } catch (e) {
      // Only our fixed messages may cross the security boundary; never attach a cause.
      if (e instanceof MemwikiError && ['INVALID_ID', 'NOT_FOUND', 'OUT_OF_VAULT', 'LOCKED'].includes(e.code)) {
        const messages = { INVALID_ID: '凭据名字非法', NOT_FOUND: '凭据不存在', OUT_OF_VAULT: '凭据文件和访问日志必须放在记忆库之外', LOCKED: '凭据库被锁定，请稍后重试' }
        throw new MemwikiError(e.code, messages[e.code as keyof typeof messages])
      }
      throw new MemwikiError('INVALID_META', '凭据操作失败，请检查配置、文件或加密方式')
    }
  }
  private async read(): Promise<StoreFile> {
    let raw: string
    try { raw = await readFile(this.file, 'utf8') }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, protection: this.protector.kind, entries: [] }; throw e }
    const file = JSON.parse(raw) as StoreFile
    if (file.version !== 1 || file.protection !== this.protector.kind || !Array.isArray(file.entries)) throw new Error()
    const names = new Set<string>()
    for (const e of file.entries) {
      nameCheck(e.name)
      if (names.has(e.name) || ['scope', 'value', 'created', 'updated', 'updated_by'].some(key => typeof e[key as keyof Entry] !== 'string')) throw new Error()
      names.add(e.name)
    }
    if (process.platform !== 'win32') await chmod(this.file, 0o600)
    return file
  }
  private async write(file: StoreFile) {
    await atomicWrite(path.dirname(this.file), path.basename(this.file), JSON.stringify(file, null, 2) + '\n')
  }
  private async logs(): Promise<SecretAccess[]> {
    try {
      return (await readFile(this.logFile, 'utf8')).split('\n').filter(Boolean).map(line => {
        const e = JSON.parse(line) as SecretAccess
        return { at: e.at, agent: e.agent, action: e.action, name: e.name, purpose: e.purpose }
      })
    } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e }
  }
  private async audit(agent: string, action: SecretAccess['action'], name: string, purpose: string) {
    const maxBytes = 1024 * 1024
    const maxEntries = 2000
    const entry: SecretAccess = {
      at: new Date().toISOString(),
      agent: clipUtf8(agent, 256),
      action,
      name,
      purpose: clipUtf8(purpose, 4096),
    }
    const line = JSON.stringify(entry) + '\n'
    const size = await stat(this.logFile).then(s => s.size, () => 0)
    if (size + Buffer.byteLength(line, 'utf8') > maxBytes) {
      const existing = await this.logs()
      const kept: string[] = [line]
      let total = Buffer.byteLength(line, 'utf8')
      for (let i = existing.length - 1; i >= 0 && kept.length < maxEntries; i--) {
        const serialized = JSON.stringify(existing[i]) + '\n'
        const bytes = Buffer.byteLength(serialized, 'utf8')
        if (total + bytes > maxBytes) break
        kept.push(serialized)
        total += bytes
      }
      await atomicWrite(path.dirname(this.logFile), path.basename(this.logFile), kept.reverse().join(''))
      return
    }
    await appendFile(this.logFile, line, { mode: 0o600 })
    if (process.platform !== 'win32') await chmod(this.logFile, 0o600)
  }
  async list(): Promise<SecretMeta[]> { return this.locked(async () => (await this.read()).entries.map(meta)) }
  async get(name: string, ctx: { agent: string; purpose: string }): Promise<string> {
    return (await this.getWithScope(name, ctx)).value
  }
  /** Returns value and scope from one locked snapshot, for the MCP use reminder. */
  async getWithScope(name: string, ctx: { agent: string; purpose: string }): Promise<{ value: string; scope: string }> {
    return this.locked(async () => {
      nameCheck(name); required(ctx.agent); required(ctx.purpose)
      const file = await this.read()
      await this.audit(ctx.agent, 'get', name, ctx.purpose)
      const entry = file.entries.find(e => e.name === name)
      if (!entry) throw new MemwikiError('NOT_FOUND', '凭据不存在')
      return { value: await this.protector.unprotect(entry.value), scope: entry.scope }
    })
  }
  async set(name: string, value: string, scope: string, ctx: { agent: string }): Promise<SecretMeta> {
    return this.locked(async () => {
      nameCheck(name); required(scope); required(ctx.agent)
      if (typeof value !== 'string' || !value) throw new Error()
      const file = await this.read()
      const before = file.entries.find(e => e.name === name)
      const now = new Date().toISOString()
      const entry: Entry = { name, scope, value: await this.protector.protect(value), created: before?.created ?? now, updated: now, updated_by: ctx.agent }
      await this.audit(ctx.agent, 'set', name, scope)
      file.entries = [...file.entries.filter(e => e.name !== name), entry]
      await this.write(file)
      return meta(entry)
    })
  }
  async delete(name: string, ctx: { agent: string }): Promise<void> {
    return this.locked(async () => {
      nameCheck(name); required(ctx.agent)
      const file = await this.read()
      await this.audit(ctx.agent, 'delete', name, '删除凭据')
      if (!file.entries.some(e => e.name === name)) throw new MemwikiError('NOT_FOUND', '凭据不存在')
      file.entries = file.entries.filter(e => e.name !== name)
      await this.write(file)
    })
  }
  async accessLog(limit = 20): Promise<SecretAccess[]> {
    return this.locked(async () => {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new Error()
      return (await this.logs()).slice(-limit).reverse()
    })
  }
}
