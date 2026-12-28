import { setTimeout as delay } from 'node:timers/promises'
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { safeResolve } from './ids.ts'
import { withLock } from './lock.ts'
import { remoteActor } from './actor.ts'
import { shortDescription } from './limits.ts'
import { atomicWrite } from './fs.ts'
import { scanSecrets } from './secrets.ts'
import { MemwikiError } from '../types.ts'
import { desktopGit } from '../../../installer/runtime/git-runtime.mjs'

interface GitRunOpts {
  network?: boolean
  snapshot?: string
  timeout?: number
  maxBuffer?: number
}

async function git(dir: string, args: string[], networkOrOpts: boolean | GitRunOpts = false, snapshot?: string): Promise<string> {
  const opts: GitRunOpts = typeof networkOrOpts === 'boolean' ? { network: networkOrOpts, snapshot } : networkOrOpts
  const discovery = args[0] === 'init' || (args[0] === 'rev-parse' && args[1] === '--show-toplevel')
  return desktopGit.run(args, {
    cwd: path.resolve(dir),
    network: !!opts.network,
    repository: !discovery,
    snapshot: opts.snapshot,
    timeout: opts.timeout,
    maxBuffer: opts.maxBuffer,
  })
}

export type GitState = 'unavailable' | 'disabled' | 'parent' | 'local' | 'remote' | 'error'
export type GitAction = 'init' | 'commit' | 'push' | 'sync'
export type GitOutcome = 'ok' | 'failed' | 'conflict' | 'denied' | 'timeout' | 'offline' | 'private-files' | 'sensitive'
export interface GitActivity { action: GitAction; outcome: GitOutcome; at: string; detail?: string }
export interface VersionControl {
  state: GitState
  branch?: string
  remoteName?: string
  remoteUrl?: string
  activity?: GitActivity
  lastSync?: GitActivity
  initializing?: boolean
  errorDetail?: string
  runtime?: { source: string; path?: string; version?: string; helpers?: string[] }
}

interface RepoConfigSnapshot {
  remotes: Map<string, { fetch: string[]; push: string[] }>
  branches: Map<string, { remote?: string; merge?: string }>
}

async function readRepoConfig(dir: string): Promise<RepoConfigSnapshot> {
  const remotes = new Map<string, { fetch: string[]; push: string[] }>()
  const branches = new Map<string, { remote?: string; merge?: string }>()
  const raw = await git(dir, ['config', '--null', '--list', '--includes'])
  for (const record of raw.split('\0')) {
    if (!record) continue
    const newline = record.indexOf('\n')
    const key = newline < 0 ? record : record.slice(0, newline)
    const value = newline < 0 ? '' : record.slice(newline + 1)
    if (key.startsWith('remote.')) {
      const lastDot = key.lastIndexOf('.')
      if (lastDot <= 'remote.'.length) continue
      const name = key.slice('remote.'.length, lastDot)
      const prop = key.slice(lastDot + 1)
      if (prop !== 'url' && prop !== 'pushurl') continue
      let entry = remotes.get(name)
      if (!entry) {
        entry = { fetch: [], push: [] }
        remotes.set(name, entry)
      }
      if (prop === 'url') entry.fetch.push(value)
      else entry.push.push(value)
    } else if (key.startsWith('branch.')) {
      const lastDot = key.lastIndexOf('.')
      if (lastDot <= 'branch.'.length) continue
      const name = key.slice('branch.'.length, lastDot)
      const prop = key.slice(lastDot + 1)
      if (prop !== 'remote' && prop !== 'merge') continue
      let entry = branches.get(name)
      if (!entry) {
        entry = {}
        branches.set(name, entry)
      }
      if (prop === 'remote') entry.remote = value.trim()
      else entry.merge = value.trim()
    }
  }
  return { remotes, branches }
}

async function inspectRepositoryState(dir: string): Promise<{ state: GitState; errorDetail?: string }> {
  if ((await desktopGit.status()).source === 'unavailable') return { state: 'unavailable' }
  try {
    const actual = await realpath(dir)
    try {
      const top = await realpath((await git(actual, ['rev-parse', '--show-toplevel'])).trim())
      if (path.relative(actual, top)) return { state: 'parent' }
      // A gitfile can set this worktree's root while actually targeting another
      // repository. The shared boundary also verifies ownership of the metadata.
      return (await git(actual, ['rev-parse', '--is-inside-work-tree'])).trim() === 'true'
        ? { state: 'local' }
        : { state: 'error' }
    } catch (error) {
      const e = error as { code?: string; configKey?: string; stderr?: string }
      if (e.code === 'GIT_OWNERSHIP' || /dubious ownership/i.test(e.stderr ?? '')) {
        return { state: 'error', errorDetail: 'Git 拒绝访问此目录（目录归属不受信任 / safe.directory）' }
      }
      if (e.code === 'GIT_CONFIG') {
        return {
          state: 'error',
          errorDetail: e.configKey ? `仓库包含受限 Git 配置：${e.configKey}` : '仓库包含受限 Git 配置',
        }
      }
      const stderr = e.stderr ?? ''
      if (!/not a git repository/.test(stderr)) return { state: 'error' }
      // Broken .git metadata must not be mistaken for an uninitialized folder.
      for (let parent = actual; ; parent = path.dirname(parent)) {
        const marker = await lstat(path.join(parent, '.git')).catch(err => { if (err.code !== 'ENOENT') throw err })
        if (marker) return { state: 'error', errorDetail: '检测到损坏或不可访问的 .git 元数据' }
        if (path.dirname(parent) === parent) return { state: 'disabled' }
      }
    }
  } catch { return { state: 'error' } }
}

async function repositoryState(dir: string): Promise<GitState> {
  return (await inspectRepositoryState(dir)).state
}

export async function isGitRepo(dir: string): Promise<boolean> { return await repositoryState(dir) === 'local' }

export async function gitInit(dir: string): Promise<void> {
  const state = await repositoryState(dir)
  if (state === 'local') return
  if (state === 'parent') throw new MemwikiError('INVALID_META', '记忆库位于另一个 Git 仓库内，无法启用独立版本管理')
  if (state !== 'disabled') throw new MemwikiError('INVALID_META', state === 'unavailable' ? '本机未安装 Git' : '无法检查 Git 仓库')
  await git(dir, ['init', '--initial-branch=main', '--template='])
}

const gitLock = ':git-commit'
const gitSyncLock = ':git-sync'
const GIT_LOCK_WAIT_MS = 5_000
const activityFile = '.memwiki/git-operation.json'
const lastSyncFile = '.memwiki/git-sync.json'
const safeCommitsFile = '.memwiki/git-safe-commits.json'
export const gitBootstrapMarker = '.memwiki/initial-git'

export async function initialGitPending(dir: string): Promise<boolean> {
  try { return (await lstat(safeResolve(dir, gitBootstrapMarker))).isFile() }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ENOENT' }
}

export async function recordGitActivity(dir: string, action: GitAction, outcome: GitOutcome, detail?: string): Promise<void> {
  const payload: GitActivity = { action, outcome, at: new Date().toISOString(), ...(detail ? { detail } : {}) }
  const data = JSON.stringify(payload) + '\n'
  const files = action === 'sync' || action === 'push' ? [activityFile, lastSyncFile] : [activityFile]
  await Promise.all(files.map(file => atomicWrite(dir, file, data).catch(() => {})))
}

export function gitFailure(error: unknown): GitOutcome {
  if (error instanceof MemwikiError && error.code === 'OUT_OF_VAULT') return 'private-files'
  if (error instanceof MemwikiError && error.code === 'SECRET_DETECTED') return 'sensitive'
  if (error instanceof MemwikiError && error.code === 'CONFLICT') return 'conflict'
  const e = (error ?? {}) as { killed?: boolean; stderr?: string; code?: string }
  if (e.killed || e.code === 'ETIMEDOUT') return 'timeout'
  if (/permission denied|authentication failed|could not read username|access denied|terminal prompts disabled|invalid username or token/i.test(e.stderr ?? '')) return 'denied'
  if (/could not resolve host|failed to connect|connection (?:timed out|refused|reset)|unable to access/i.test(e.stderr ?? '')) return 'offline'
  return 'failed'
}

export function gitFailureDetail(error: unknown, outcome = gitFailure(error)): string {
  if (error instanceof MemwikiError) return error.message
  const e = (error ?? {}) as { code?: string; configKey?: string; stderr?: string }
  if (e.code === 'GIT_OWNERSHIP') return 'Git 拒绝访问此目录（目录归属不受信任）'
  if (e.code === 'GIT_CONFIG') return e.configKey ? `仓库包含受限 Git 配置（${e.configKey}），已阻止远程操作` : '仓库包含受限 Git 配置'
  if (outcome === 'denied') return 'Git 远程认证或权限被拒绝，请检查凭据助手、SSH 密钥或仓库访问权限'
  if (outcome === 'offline') return '无法连接到 Git 远程仓库，请检查网络、代理或远程地址'
  if (outcome === 'timeout') return 'Git 操作超时，请检查网络连接'
  if (outcome === 'conflict') return '工作区或远程存在合并冲突，请先处理冲突文件'
  if (/non-fast-forward|fetch first|rejected/i.test(e.stderr ?? '')) return '远程仓库有新提交，请先同步合并后再推送'
  if (/repository .* not found|does not appear to be a git repository/i.test(e.stderr ?? '')) return '找不到指定的 Git 远程仓库，请检查远程地址'
  return 'Git 操作失败，请检查 Git 配置和远程地址'
}

function selectPreferredRemote(config: RepoConfigSnapshot, branch: string): string | undefined {
  const names = [...config.remotes.keys()]
  if (!names.length) return undefined
  const configured = branch ? config.branches.get(branch)?.remote ?? '' : ''
  const remote = names.includes(configured)
    ? configured
    : names.includes('origin')
      ? 'origin'
      : names.length === 1
        ? names[0]
        : undefined
  return remote && !remote.startsWith('-') ? remote : undefined
}

async function currentBranch(dir: string): Promise<string> {
  return (await git(dir, ['branch', '--show-current'])).trim()
}

interface RemoteEndpoints {
  name: string
  fetchUrl: string
  pushUrl: string
  displayUrl: string
}

async function resolveRemoteFromConfig(dir: string, config: RepoConfigSnapshot, branch: string): Promise<RemoteEndpoints | undefined> {
  const name = selectPreferredRemote(config, branch)
  if (!name) return undefined
  const entry = config.remotes.get(name)
  if (!entry) return undefined
  const { fetch, push } = entry
  const pushUrl = push[0] ?? fetch[0]
  if (fetch.length !== 1 || push.length > 1 || !supportedRemote(fetch[0]) || !supportedRemote(pushUrl))
    return undefined
  // A plain relative address could be interpreted as another remote's name.
  const repository = await realpath(dir)
  const literal = (url: string) =>
    path.isAbsolute(url) || /^[^/\\:]+:/.test(url)
      ? url
      : path.resolve(repository, url)
  return { name, fetchUrl: literal(fetch[0]), pushUrl: literal(pushUrl), displayUrl: fetch[0] }
}

async function currentRemote(dir: string, preloaded?: { config: RepoConfigSnapshot; branch: string }): Promise<RemoteEndpoints | undefined> {
  const branch = preloaded?.branch ?? await currentBranch(dir)
  const config = preloaded?.config ?? await readRepoConfig(dir)
  return resolveRemoteFromConfig(dir, config, branch)
}

function supportedRemote(url: string): boolean {
  if (
    !url ||
    url.startsWith('-') ||
    /[\u0000-\u001f\u007f]/.test(url) ||
    url.includes('::')
  )
    return false
  if (/^https?:\/\/[^/]*@/i.test(url)) return false
  return !url.includes('://') || /^(https?|ssh|git|file):\/\//i.test(url)
}

export async function versionControl(dir: string): Promise<VersionControl> {
  const inspected = await inspectRepositoryState(dir)
  let state = inspected.state
  let errorDetail = inspected.errorDetail
  let branch: string | undefined
  let remoteName: string | undefined
  let remoteUrl: string | undefined
  if (state === 'local') {
    try {
      const [br, cfg] = await Promise.all([currentBranch(dir), readRepoConfig(dir)])
      if (br) branch = br
      const remote = await resolveRemoteFromConfig(dir, cfg, br)
      if (remote) {
        state = 'remote'
        remoteName = remote.name
        remoteUrl = scanSecrets(remote.displayUrl).length ? undefined : remote.displayUrl
      }
    } catch (error) {
      state = 'error'
      errorDetail = gitFailureDetail(error)
    }
  }
  const readActivity = async (file: string): Promise<GitActivity | undefined> => {
    try { return JSON.parse(await readFile(safeResolve(dir, file), 'utf8')) as GitActivity }
    catch { return undefined }
  }
  const [activity, lastSync, runtime, initializing] = await Promise.all([
    readActivity(activityFile),
    readActivity(lastSyncFile),
    desktopGit.status(),
    initialGitPending(dir),
  ])
  const helpers = runtime.helpers?.length ? runtime.helpers : runtime.bundledHelpers
  return {
    state,
    ...(branch ? { branch } : {}),
    ...(remoteName ? { remoteName } : {}),
    ...(remoteUrl ? { remoteUrl } : {}),
    initializing,
    ...(errorDetail ? { errorDetail } : {}),
    runtime: { source: runtime.source, path: runtime.path, version: runtime.version, ...(helpers?.length ? { helpers } : {}) },
    activity,
    lastSync,
  }
}

export async function initVersionControl(dir: string, options: { resume?: boolean } = {}): Promise<void> {
  await withLock(dir, ':git-init', async () => {
    const state = await repositoryState(dir)
    if (state === 'local' && !options.resume) return
    await gitInit(dir)
    try {
      const head = await git(dir, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']).catch(error => {
        if (error.code === 1 && !error.stderr) return ''
        throw error
      })
      if (head.trim()) return
      await commit(dir, ['memwiki.json', '_guide.md', '.gitignore', 'index.md'], { agent: 'memwiki', message: '[memwiki] 初始化记忆库' })
      if (!(await git(dir, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim()) throw new Error('Missing initial commit')
    } catch {
      throw new MemwikiError('INVALID_META', 'Git 仓库已创建，但首次提交失败')
    }
  }, { waitMs: GIT_LOCK_WAIT_MS })
}

export async function configureRemote(
  dir: string,
  input: string | null,
  persist: (change: () => Promise<void>) => Promise<void> = (change) =>
    change(),
): Promise<void> {
  const url = input?.trim() ?? ''
  if (input !== null && !supportedRemote(url))
    throw new MemwikiError(
      'INVALID_META',
      '请输入 Git 远程地址，认证凭据由 Git 管理',
    )
  await withLock(dir, gitSyncLock, () => withLock(dir, gitLock, async () => {
    if (!(await isGitRepo(dir)))
      throw new MemwikiError('INVALID_META', '请先启用本地版本管理')
    const [branch, cfg] = await Promise.all([currentBranch(dir), readRepoConfig(dir)])
    const current = selectPreferredRemote(cfg, branch)
    const apply = (args: string[]) =>
      persist(async () => {
        await git(dir, args)
      })
    if (input === null) {
      if (current) await apply(['remote', 'remove', current])
      return
    }
    if (current) {
      const entry = cfg.remotes.get(current) ?? { fetch: [], push: [] }
      if (entry.push.length || entry.fetch.length > 1)
        throw new MemwikiError(
          'INVALID_META',
          '此远程有独立推送地址或多个地址，请通过 Git 管理',
        )
      await apply(['remote', 'set-url', current, url])
      return
    }
    await apply(['remote', 'add', 'origin', url])
  }, { waitMs: GIT_LOCK_WAIT_MS }), { waitMs: GIT_LOCK_WAIT_MS })
}

export async function gitHistory(dir: string): Promise<{ id: string; author: string; at: string; summary: string }[]> {
  if (!await isGitRepo(dir)) return []
  const head = await git(dir, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']).catch(error => {
    if (error.code === 1 && !error.stderr) return ''
    throw error
  })
  if (!head.trim()) return []
  const fields = (await git(dir, ['log', '-30', '-z', '--format=%h%x00%an%x00%aI%x00%s'])).split('\0')
  const rows = []
  for (let i = 0; i + 3 < fields.length; i += 4) {
    const [id, author, at, summary] = fields.slice(i, i + 4)
    rows.push({ id, author: scanSecrets(author).length ? '已隐藏' : author, at,
      summary: scanSecrets(summary).length ? '提交说明含疑似凭据' : summary })
  }
  return rows
}

function privatePath(rel: string): boolean {
  return /(?:^|\/)(?:\.git|\.memwiki|node_modules|memwiki-private|\.ssh)(?:\/|$)|(?:^|\/)(?:secrets\.json|secrets-access\.log|audit[^/]*\.jsonl|\.env(?:\.[^/]*)?|\.git-credentials|[^/]+\.(?:p12|pfx|key|pem))(?:$|\/)|(?:^|\/)\.obsidian\/(?:workspace[^/]*\.json|cache|graph\.json)(?:$|\/)|^\.trash\/.*\.\d+\.merged\.md$/i.test(rel)
}

function versionedPath(rel: string): boolean {
  return !privatePath(rel) && (rel === 'memwiki.json' || rel === '.gitignore' || /\.md$/i.test(rel))
}

/** Lists staged, unstaged and untracked vault-relative paths, including both sides of renames. */
export async function listUncommitted(dir: string): Promise<string[]> {
  const records = (await git(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])).split('\0')
  const paths: string[] = []
  for (let i = 0; i < records.length; i++) {
    const record = records[i]
    if (!record) continue
    paths.push(record.slice(3).replaceAll('\\', '/'))
    if (/[RC]/.test(record.slice(0, 2)) && records[i + 1]) paths.push(records[++i].replaceAll('\\', '/'))
  }
  return [...new Set(paths)].sort()
}

/** Commits only requested paths with memwiki identity; retries index.lock failures five times, returns undefined for no changes. */
export async function commit(dir: string, paths: string[], opts: { agent: string; message: string }): Promise<string | undefined> {
  const selected = [...new Set(paths.filter(versionedPath).map(rel => {
    safeResolve(dir, rel)
    return path.relative(path.resolve(dir), safeResolve(dir, rel)).replaceAll('\\', '/')
  }))]
  if (!selected.length) return undefined
  return withLock(dir, gitLock, async () => {
    if (!await isGitRepo(dir)) return undefined
    for (let attempt = 0; ; attempt++) {
      let snapshot: string | undefined
      try {
        const dirty = new Set(await listUncommitted(dir))
        const touched = selected.filter(p => dirty.has(p))
        if (!touched.length) return undefined
        const literal = touched.map(p => ':(literal)' + p)
        // Already-staged deletions are absent from the index and cannot be passed to git add.
        const indexed = new Set((await git(dir, ['ls-files', '-z', '--', ...literal])).split('\0'))
        snapshot = await mkdtemp(path.join(tmpdir(), 'auriga-memwiki-commit-'))
        const attributes = (await git(dir, ['check-attr', '--cached', '-z', 'working-tree-encoding', 'filter', '--', ...touched], false, snapshot)).split('\0')
        for (let i = 2; i < attributes.length; i += 3) {
          if (!['unset', 'unspecified'].includes(attributes[i]))
            throw new MemwikiError('INVALID_META', '页面配置了 Git 内容转换，已阻止自动提交')
        }
        const stage: string[] = []
        for (const rel of touched) {
          let exists = false
          try {
            const file = safeResolve(dir, rel)
            const stat = await lstat(file)
            if (!stat.isFile() || stat.isSymbolicLink()) throw new MemwikiError('OUT_OF_VAULT', 'Git 仅跟踪库内的普通文件')
            if (stat.size > 8 * 1024 * 1024)
              throw new MemwikiError('INVALID_META', '文件过大，无法完成 Git 提交前检查')
            const bytes = await readFile(file)
            const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
            if (content.includes('\0') || scanSecrets(content).length)
              throw new MemwikiError('SECRET_DETECTED', '页面含有疑似凭据，已阻止 Git 提交')
            const copy = path.join(snapshot, rel)
            await mkdir(path.dirname(copy), { recursive: true })
            await writeFile(copy, bytes, { flag: 'wx', mode: 0o600 })
            exists = true
          }
          catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e }
          if (exists || indexed.has(rel)) stage.push(':(literal)' + rel)
        }
        if (stage.length) await git(dir, ['add', '-A', '--', ...stage], false, snapshot)
        if (!(await git(dir, ['diff', '--cached', '--name-only', '-z', '--', ...literal]))) return undefined
        const actor = remoteActor.getStore()
        const author = actor ? `${actor.name} (${actor.sub})`.replace(/[<>\r\n]/g, '') : `${opts.agent} (memwiki)`
        const email = actor ? `${encodeURIComponent(actor.sub)}@memwiki.local` : `${opts.agent}@memwiki.local`
        const identity = ['-c', `user.name=${author}`, '-c', `user.email=${email}`]
        await git(dir, [...identity, 'commit', ...(actor ? [`--author=${author} <${email}>`] : []), '--only', '-m', shortDescription(opts.message), '--', ...literal], false, snapshot)
        const sha = (await git(dir, ['rev-parse', 'HEAD'])).trim()
        await recordGitActivity(dir, 'commit', 'ok')
        return sha
      } catch (e) {
        const err = e as Error & { stderr?: string }
        if (!/index\.lock/.test(err.stderr ?? err.message) || attempt >= 5) {
          const outcome = gitFailure(e)
          await recordGitActivity(dir, 'commit', outcome, gitFailureDetail(e, outcome))
          throw e
        }
        await delay(50 * 2 ** attempt)
      } finally {
        if (snapshot) await rm(snapshot, { recursive: true, force: true }).catch(() => {})
      }
    }
  }, { waitMs: GIT_LOCK_WAIT_MS })
}

export async function hasRemote(dir: string): Promise<boolean> {
  try { return await isGitRepo(dir) && !!await currentRemote(dir) }
  catch { return false }
}

type RemoteTarget = RemoteEndpoints & {
  ref: string
  remoteHead?: string
  checkedRemoteHead?: boolean
}

async function remoteBranch(
  dir: string,
  remote: RemoteEndpoints | undefined,
  preloaded?: { config: RepoConfigSnapshot; branch: string },
): Promise<RemoteTarget> {
  if (!remote)
    throw new MemwikiError('INVALID_META', '当前记忆库没有可用的 Git 远程')
  const branch = preloaded?.branch ?? await currentBranch(dir)
  if (!branch)
    throw new MemwikiError('INVALID_META', '请先切换到 Git 分支再同步')
  const config = preloaded?.config ?? await readRepoConfig(dir)
  const tracking = config.branches.get(branch)
  const merge = tracking?.remote === remote.name ? tracking.merge ?? '' : ''
  if (merge.startsWith('refs/heads/')) return { ...remote, ref: merge }
  const localRef = `refs/heads/${branch}`
  const refs = await git(
    dir,
    ['ls-remote', '--symref', '--', remote.fetchUrl, 'HEAD', 'refs/heads/*'],
    true,
  )
  const refToSha = new Map<string, string>()
  const heads: string[] = []
  for (const line of refs.split(/\r?\n/)) {
    const [sha, ref] = line.split('\t')
    if (ref?.startsWith('refs/heads/') && /^[a-f0-9]{40}$/i.test(sha ?? '')) {
      heads.push(ref)
      refToSha.set(ref, sha)
    }
  }
  if (!heads.length || heads.includes(localRef)) {
    return { ...remote, ref: localRef, remoteHead: refToSha.get(localRef), checkedRemoteHead: true }
  }
  const defaultRef = /^ref: (refs\/heads\/[^\t]+)\tHEAD$/m.exec(refs)?.[1]
  if (defaultRef && heads.includes(defaultRef)) {
    return { ...remote, ref: defaultRef, remoteHead: refToSha.get(defaultRef), checkedRemoteHead: true }
  }
  if (heads.length === 1) {
    return { ...remote, ref: heads[0], remoteHead: refToSha.get(heads[0]), checkedRemoteHead: true }
  }
  throw new MemwikiError(
    'INVALID_META',
    '远程仓库没有明确的默认分支，请配置当前分支的 upstream',
  )
}

const HEX_SHA = /^[a-f0-9]{40}$/i

async function readSafeCommits(dir: string): Promise<string[]> {
  try {
    const raw = JSON.parse(await readFile(safeResolve(dir, safeCommitsFile), 'utf8')) as unknown
    if (!Array.isArray(raw)) return []
    return raw.filter((v): v is string => typeof v === 'string' && HEX_SHA.test(v)).slice(-32)
  } catch { return [] }
}

async function recordSafeCommit(dir: string, sha: string): Promise<void> {
  if (!HEX_SHA.test(sha)) return
  const existing = await readSafeCommits(dir)
  if (existing.includes(sha)) return
  const next = [...existing.slice(-31), sha]
  await atomicWrite(dir, safeCommitsFile, JSON.stringify(next) + '\n').catch(() => {})
}

async function resolveCommitSha(dir: string, ref: string): Promise<string | undefined> {
  try {
    const out = (await git(dir, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).trim()
    return HEX_SHA.test(out) ? out : undefined
  } catch (error) {
    const e = error as { code?: number; stderr?: string }
    if (e.code === 1 && !e.stderr) return undefined
    if (/does not have any commits|ambiguous argument|bad revision/i.test(e.stderr ?? '')) return undefined
    throw error
  }
}

async function assertSyncSafe(
  dir: string,
  ref = 'HEAD',
  opts: { checkIndex?: boolean; exclude?: string[] } = {},
): Promise<string | undefined> {
  if (opts.checkIndex !== false) {
    const indexed = (await git(dir, ['ls-files', '-z'])).split('\0')
    if (indexed.some(rel => privatePath(rel.trimStart()))) {
      throw new MemwikiError('OUT_OF_VAULT', 'Git 索引或历史中含有本机私有文件，已阻止推送')
    }
  }
  const sha = HEX_SHA.test(ref) ? ref : await resolveCommitSha(dir, ref)
  if (!sha) return undefined
  const cached = await readSafeCommits(dir)
  const known = new Set([...cached, ...(opts.exclude ?? []).filter(v => HEX_SHA.test(v))])
  if (known.has(sha)) return sha
  const excludes = [...known].slice(-8)
  const scanArgs = (notCommits: string[]) => [
    'log',
    sha,
    ...(notCommits.length ? ['--not', ...notCommits] : []),
    '--full-history',
    '-m',
    '--format=',
    '--name-only',
    '-z',
    '--diff-filter=AMCR',
  ]
  let rawHistory: string
  try {
    rawHistory = await git(dir, scanArgs(excludes), { timeout: 30_000, maxBuffer: 32 * 1024 * 1024 })
  } catch (error) {
    if (!excludes.length) throw error
    // Stale or GC'd cached commits must fall back to a complete history scan.
    rawHistory = await git(dir, scanArgs([]), { timeout: 30_000, maxBuffer: 32 * 1024 * 1024 })
  }
  if (rawHistory.split('\0').some(rel => privatePath(rel.trimStart()))) {
    throw new MemwikiError('OUT_OF_VAULT', 'Git 索引或历史中含有本机私有文件，已阻止推送')
  }
  await recordSafeCommit(dir, sha)
  return sha
}

async function unmergedPaths(dir: string): Promise<string[]> {
  return (await git(dir, ['diff', '--name-only', '--diff-filter=U', '-z'])).split('\0').filter(Boolean)
}

async function isRebaseInProgress(dir: string): Promise<boolean> {
  try {
    const paths = (await git(dir, ['rev-parse', '--git-path', 'rebase-merge', '--git-path', 'rebase-apply']))
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
    const checks = await Promise.all(paths.map(p => lstat(path.resolve(dir, p)).then(() => true, () => false)))
    return checks.some(Boolean)
  } catch {
    return false
  }
}

async function pushCheckedHead(dir: string, target: RemoteTarget, verifiedSha?: string): Promise<void> {
  const head = (await git(dir, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim()
  await assertSyncSafe(dir, head, { checkIndex: true, exclude: verifiedSha ? [verifiedSha] : undefined })
  await git(dir, ['push', '--no-follow-tags', '--', target.pushUrl, `${head}:${target.ref}`], true)
}

export async function push(dir: string, allowed?: () => Promise<boolean>): Promise<void> {
  await withLock(dir, gitSyncLock, async () => {
    try {
      let remote: RemoteEndpoints | undefined
      let preloaded: { config: RepoConfigSnapshot; branch: string } | undefined
      if (await isGitRepo(dir)) {
        const [branch, config] = await Promise.all([currentBranch(dir), readRepoConfig(dir)])
        preloaded = { branch, config }
        remote = await resolveRemoteFromConfig(dir, config, branch)
      }
      if (allowed && !await allowed()) return
      const target = await remoteBranch(dir, remote, preloaded)
      if ((await unmergedPaths(dir)).length) throw new MemwikiError('CONFLICT', '请先解决 Git 工作区冲突')
      await pushCheckedHead(dir, target)
      await recordGitActivity(dir, 'push', 'ok')
    } catch (error) {
      const outcome = gitFailure(error)
      await recordGitActivity(dir, 'push', outcome, gitFailureDetail(error, outcome))
      throw error
    }
  }, { waitMs: GIT_LOCK_WAIT_MS })
}

export interface PullRebaseResult {
  ok: boolean
  /** Set when rebase aborted due to conflicts. */
  conflicts?: string[]
  incomingSha?: string
}

/** Pulls with rebase + autostash (or ff-only merge on unborn HEAD); on conflict aborts rebase and returns conflict paths. */
export async function pullRebase(dir: string, target?: RemoteTarget, verifiedLocalSha?: string): Promise<PullRebaseResult> {
  let incoming: string | undefined
  if (target) {
    await git(dir, ['fetch', '--no-tags', '--', target.fetchUrl, target.ref], true)
    incoming = (await git(dir, ['rev-parse', '--verify', 'FETCH_HEAD^{commit}'])).trim()
    await assertSyncSafe(dir, incoming, { checkIndex: false, exclude: verifiedLocalSha ? [verifiedLocalSha] : undefined })
  }
  const localHead = await resolveCommitSha(dir, 'HEAD')
  if (!localHead && incoming) {
    // Unborn branch (newly initialized local repo syncing an existing remote): fast-forward instead of rebase.
    await git(dir, ['merge', '--ff-only', incoming])
    return { ok: true, incomingSha: incoming }
  }
  try {
    const priorStash = (await git(dir, ['rev-parse', '--verify', '--quiet', 'refs/stash']).catch(() => '')).trim()
    const identity = ['-c', 'user.name=memwiki (Auriga)', '-c', 'user.email=memwiki@memwiki.local']
    const command = incoming ? ['rebase', '--autostash', incoming] : ['pull', '--rebase', '--autostash']
    await git(dir, [...identity, ...command], !incoming)
    const conflicts = await unmergedPaths(dir)
    const currentStash = (await git(dir, ['rev-parse', '--verify', '--quiet', 'refs/stash']).catch(() => '')).trim()
    return conflicts.length || priorStash !== currentStash ? { ok: false, conflicts, incomingSha: incoming } : { ok: true, incomingSha: incoming }
  } catch (e) {
    const err = e as Error & { stderr?: string; stdout?: string }
    const text = `${err.stderr ?? ''}\n${err.stdout ?? ''}\n${err.message}`
    if (/conflict|CONFLICT|could not apply|needs merge/i.test(text)) {
      if (await isRebaseInProgress(dir)) {
        try { await git(dir, ['rebase', '--abort']) } catch { /* already clean */ }
      }
      let conflicts: string[] = []
      try {
        conflicts = await unmergedPaths(dir)
      } catch { /* ignore */ }
      if (!conflicts.length) {
        const match = text.match(/(?:CONFLICT(?:\s+\([^)]+\))?\s*:?\s*(?:Merge conflict in|content conflict in)\s+)(.+)/gi)
        if (match) conflicts = [...new Set(match.map(line => line.replace(/^.*?in\s+/i, '').trim().replaceAll('\\', '/')))]
      }
      return { ok: false, conflicts, incomingSha: incoming }
    }
    throw e
  }
}

export async function syncRepository(dir: string): Promise<{ pulled: boolean; pushed: boolean; conflicts?: string[]; outcome?: GitOutcome; error?: string }> {
  return withLock(dir, gitSyncLock, async () => {
    let pulled = false
    try {
      if (!await isGitRepo(dir)) throw new MemwikiError('INVALID_META', '当前记忆库没有独立的 Git 仓库')
      const conflicts = await unmergedPaths(dir)
      if (conflicts.length) {
        const detail = gitFailureDetail(undefined, 'conflict')
        await recordGitActivity(dir, 'sync', 'conflict', detail)
        return { pulled, pushed: false, conflicts, outcome: 'conflict', error: detail }
      }
      const [branch, config] = await Promise.all([currentBranch(dir), readRepoConfig(dir)])
      const remote = await resolveRemoteFromConfig(dir, config, branch)
      const target = await remoteBranch(dir, remote, { branch, config })
      const localSafeSha = await assertSyncSafe(dir, 'HEAD', { checkIndex: true })
      const hasRemoteHead = target.checkedRemoteHead
        ? !!target.remoteHead
        : !!(await git(dir, ['ls-remote', '--refs', '--', target.fetchUrl, target.ref], true)).trim()
      let incomingSha: string | undefined
      if (hasRemoteHead) {
        const result = await withLock(dir, gitLock, () => pullRebase(dir, target, localSafeSha), { waitMs: GIT_LOCK_WAIT_MS })
        incomingSha = result.incomingSha
        if (!result.ok) {
          const detail = gitFailureDetail(undefined, 'conflict')
          await recordGitActivity(dir, 'sync', 'conflict', detail)
          return { pulled, pushed: false, conflicts: result.conflicts, outcome: 'conflict', error: detail }
        }
        pulled = true
      }
      await pushCheckedHead(dir, target, incomingSha ?? localSafeSha)
      await recordGitActivity(dir, 'sync', 'ok')
      return { pulled, pushed: true, outcome: 'ok' }
    } catch (error) {
      const outcome = gitFailure(error)
      const detail = gitFailureDetail(error, outcome)
      await recordGitActivity(dir, 'sync', outcome, detail)
      return { pulled, pushed: false, outcome, error: detail }
    }
  }, { waitMs: GIT_LOCK_WAIT_MS })
}
