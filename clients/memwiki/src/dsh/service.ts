import path from 'node:path'
import os from 'node:os'
import { realpath, stat } from 'node:fs/promises'
import type { MemwikiConfig, PageRecord } from '../types.ts'
import { MemwikiError } from '../types.ts'
import { resolveConfig } from '../config.ts'
import { Store } from '../core/store.ts'
import { configureRemote, gitHistory, initialGitPending, initVersionControl, isGitRepo, listUncommitted, syncRepository, versionControl } from '../core/git.ts'
import { ensureVault, readManifest, resumeInitialGit } from '../core/vault.ts'
import { readLog } from '../core/log.ts'
import { createResolver, extractLinks } from '../core/links.ts'
import { scanSecrets } from '../core/secrets.ts'
import { lintRecords } from '../search/lint.ts'
import { openSecretStore, type SecretStore } from '../secrets/store.ts'
import { assertVaultLocation, defaultVaultDir, expandDir, resolveVaultLocation, savedAutoCommit, savedAutoPush, updateVaultSettings, validateDshConfig, vaultKey } from './config-store.ts'
import { canOpen, openDirectory } from './directory.ts'
import type { ConfigView, HealthResult, RevealedSecret, VaultStatus } from './protocol.ts'

export interface ServiceOptions {
  configFile?: string
  home?: string
  env?: Record<string, string | undefined>
  secrets?: SecretStore
  directoryPicker?: () => { pick(signal: AbortSignal): Promise<string | null> } | undefined
}
/** HTTP-independent operations; injected paths/environment keep tests off real user data. */
export class MemwikiSettingsService {
  private opts: ServiceOptions
  constructor(opts: ServiceOptions = {}) { this.opts = opts }
  private env() { return this.opts.env ?? process.env }
  private location() { return resolveVaultLocation(this.opts) }
  async prepare(): Promise<string> {
    return (await resolveConfig(this.opts)).dir
  }
  async config(): Promise<ConfigView> {
    const { dir: effectiveDir, saved, preferenceDir } = await this.location()
    const dir = saved.dir ? expandDir(saved.dir, this.opts.home) : effectiveDir
    const autoPush = this.env().MEMWIKI_GIT_PUSH !== undefined ? this.env().MEMWIKI_GIT_PUSH === '1'
      : await savedAutoPush(saved, effectiveDir, preferenceDir) ?? (await readManifest(effectiveDir).catch(() => undefined))?.settings?.autoPush ?? false
    const commitOverridden = this.env().MEMWIKI_GIT !== undefined
    const autoCommit = !await initialGitPending(effectiveDir)
      && (commitOverridden ? this.env().MEMWIKI_GIT !== '0' : await savedAutoCommit(saved, effectiveDir) ?? true)
      && await isGitRepo(effectiveDir)
    return { dir, effectiveDir, defaultDir: defaultVaultDir(this.opts), autoPush, autoCommit, commitOverridden, overridden: !!this.env().MEMWIKI_DIR?.trim(),
      pushOverridden: this.env().MEMWIKI_GIT_PUSH !== undefined, canPick: !!this.opts.directoryPicker?.(), canOpen }
  }
  private async selectedDirectory(input: string): Promise<string> {
    const home = this.opts.home ?? os.homedir()
    if (!path.isAbsolute(input) && !/^~[\\/]/.test(input)) throw new MemwikiError('INVALID_META', '请输入完整目录路径')
    const dir = expandDir(input, home)
    const actual = await realpath(dir).catch(() => undefined)
    if (!actual || !(await stat(actual)).isDirectory()) throw new MemwikiError('INVALID_META', '目录不存在或无法访问')
    await assertVaultLocation(actual, this.opts)
    return actual
  }
  async saveConfig(body: unknown): Promise<ConfigView> {
    const next = validateDshConfig(body)
    let freshDefault: string | undefined
    await updateVaultSettings(this.opts, async config => {
      const { dir, preferenceDir } = await this.location()
      let effectiveDir = dir
      if (config.autoPush !== undefined) {
        const key = await vaultKey(preferenceDir)
        config.autoPushByDir = { [key]: config.autoPush, ...config.autoPushByDir }
        delete config.autoPush
      }
      if (next.dir || next.useDefault) {
        if (this.env().MEMWIKI_DIR?.trim()) throw new MemwikiError('INVALID_META', '请先移除 MEMWIKI_DIR 环境变量再切换目录')
        effectiveDir = next.dir ? await this.selectedDirectory(next.dir) : defaultVaultDir(this.opts)
        await assertVaultLocation(effectiveDir, this.opts)
        const autoGit = !!next.useDefault && !!this.env().AURIGA_MEMWIKI_HOME
        await ensureVault(effectiveDir, { autoGit })
        if (autoGit && this.env().MEMWIKI_GIT !== '0') freshDefault = effectiveDir
        if (next.dir) {
          config.dir = effectiveDir
          delete config.useDefault
        } else {
          delete config.dir
          config.useDefault = true
        }
      }
      if (next.autoPush !== undefined) {
        if (this.env().MEMWIKI_GIT_PUSH !== undefined) throw new MemwikiError('INVALID_META', '自动推送由 MEMWIKI_GIT_PUSH 环境变量控制')
        if (next.autoPush && (await versionControl(effectiveDir)).state !== 'remote') throw new MemwikiError('INVALID_META', '配置 Git 远程后才能启用自动推送')
        config.autoPushByDir = { ...config.autoPushByDir, [await vaultKey(effectiveDir)]: next.autoPush }
      }
      if (next.autoCommit !== undefined) {
        if (this.env().MEMWIKI_GIT !== undefined) throw new MemwikiError('INVALID_META', '自动提交由 MEMWIKI_GIT 环境变量控制')
        if (!await isGitRepo(effectiveDir)) throw new MemwikiError('INVALID_META', '请先启用本地版本管理')
        config.autoCommitByDir = { ...config.autoCommitByDir, [await vaultKey(effectiveDir)]: next.autoCommit }
      }
      return config
    })
    if (freshDefault) await resumeInitialGit(freshDefault)
    return this.config()
  }
  async directory(action: unknown, signal: AbortSignal) {
    if (action === 'pick') {
      const picker = this.opts.directoryPicker?.()
      if (!picker) throw new MemwikiError('INVALID_META', '当前主机没有原生选择器，请输入目录路径')
      return { dir: await picker.pick(signal) ?? undefined }
    }
    if (action === 'open') {
      const { dir } = await this.location()
      if (!(await stat(dir).catch(() => undefined))?.isDirectory()) throw new MemwikiError('INVALID_META', '当前目录不存在或无法访问')
      await openDirectory(dir)
      return { opened: true }
    }
    throw new MemwikiError('INVALID_META', '未知的目录操作')
  }
  async version(body: Record<string, unknown>) {
    const dir = await this.prepare()
    if (body.action === 'init') await initVersionControl(dir)
    else if ((body.action === 'remote' && typeof body.url === 'string') || body.action === 'removeRemote') {
      const url = body.action === 'removeRemote' ? null : body.url as string
      await configureRemote(dir, url, async change => {
        const key = await vaultKey(dir)
        let old: boolean | undefined
        await updateVaultSettings(this.opts, async config => {
          old = config.autoPushByDir?.[key]
          config.autoPushByDir = { ...config.autoPushByDir, [key]: false }
          return config
        })
        try { await change() }
        catch (error) {
          await updateVaultSettings(this.opts, async config => {
            if (config.autoPushByDir?.[key] === false) {
              if (old === undefined) delete config.autoPushByDir[key]
              else config.autoPushByDir[key] = old
            }
            return config
          })
          throw error
        }
      })
    }
    else if (body.action === 'history') return { history: await gitHistory(dir) }
    else if (body.action === 'sync') {
      if ((await versionControl(dir)).state !== 'remote') throw new MemwikiError('INVALID_META', '当前记忆库没有可用的 Git 远程')
      return { sync: await syncRepository(dir), version: await versionControl(dir) }
    } else throw new MemwikiError('INVALID_META', '未知的版本管理操作')
    return { version: await versionControl(dir) }
  }
  private async snapshot(): Promise<{ config: MemwikiConfig; records: PageRecord[]; inboxEntries: { page: string; date: string }[] }> {
    const config = await resolveConfig(this.opts)
    const pages = await new Store(config).list()
    const resolver = createResolver(pages.map(p => ({ id: p.id, title: p.meta.title, aliases: p.meta.aliases })))
    const records: PageRecord[] = pages.map(page => {
      const links: string[] = [], brokenLinks: string[] = []
      for (const link of extractLinks(page.body)) {
        const target = resolver(link.target)
        if (!target || 'ambiguous' in target) brokenLinks.push(link.target)
        else links.push(target.id)
      }
      return { ...page, links: [...new Set(links)], brokenLinks: [...new Set(brokenLinks)] }
    })
    const inboxEntries = records.filter(r => r.meta.type === 'inbox' || r.id.toLowerCase().startsWith('inbox/')).flatMap(r =>
      [...r.body.matchAll(/^- (\d{4}-\d{2}-\d{2})/gm)].map(m => ({ page: r.id, date: m[1] })))
    return { config, records, inboxEntries }
  }
  async status(): Promise<VaultStatus> {
    const { dir } = await this.location()
    try {
      const { records, inboxEntries } = await this.snapshot()
      const version = await versionControl(dir)
      return { dir, valid: true, pages: records.length, inbox: inboxEntries.length, git: version.state === 'local' || version.state === 'remote', remote: version.state === 'remote', version, recent: await readLog(dir, 5) }
    } catch (e) {
      return { dir, valid: false, pages: 0, inbox: 0, git: false, remote: false, version: await versionControl(dir), recent: [], error: e instanceof MemwikiError ? e.message : '无法读取记忆库' }
    }
  }
  async health(): Promise<HealthResult> {
    const { config, records, inboxEntries } = await this.snapshot()
    const issues = lintRecords(records, { staleDays: config.staleDays, overlapThreshold: config.overlapThreshold, now: new Date(), inboxEntries, scanSecrets: config.secretScan ? scanSecrets : undefined })
    if (config.git.autoCommit && await isGitRepo(config.dir)) {
      const dirty = await listUncommitted(config.dir).catch(() => [])
      if (dirty.length) issues.push({ code: 'uncommitted', message: `有 ${dirty.length} 个未提交文件`, fixable: true })
    }
    return { issues }
  }
  private async secretStore(): Promise<SecretStore> {
    return this.opts.secrets ?? openSecretStore({ ...this.opts, vaultDir: (await this.location()).dir })
  }
  async listSecrets() {
    const store = await this.secretStore()
    return { entries: await store.list(), protection: store.protector.kind }
  }
  async setSecret(body: Record<string, unknown>) {
    if (typeof body.name !== 'string' || typeof body.value !== 'string' || typeof body.scope !== 'string') throw new MemwikiError('INVALID_META', '凭据需要名字、用途和密码')
    return { entry: await (await this.secretStore()).set(body.name, body.value, body.scope, { agent: 'human' }) }
  }
  async deleteSecret(body: Record<string, unknown>) {
    if (typeof body.name !== 'string') throw new MemwikiError('INVALID_ID', '需要凭据名字')
    await (await this.secretStore()).delete(body.name, { agent: 'human' })
    return { deleted: true }
  }
  async revealSecret(body: Record<string, unknown>): Promise<RevealedSecret> {
    if (typeof body.name !== 'string') throw new MemwikiError('INVALID_ID', '需要凭据名字')
    const secret = await (await this.secretStore()).getWithScope(body.name, { agent: 'human', purpose: 'DSH 设置页查看' })
    return { name: body.name, scope: secret.scope, value: secret.value }
  }
  async accessLog(limit = 20) { return { entries: await (await this.secretStore()).accessLog(limit) } }
}
