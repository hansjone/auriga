import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { lstat, readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { safeResolve } from './ids.ts'
import { withLock } from './lock.ts'
import { remoteActor } from './actor.ts'
import { shortDescription } from './limits.ts'
import { atomicWrite } from './fs.ts'
import { MemwikiError } from '../types.ts'

const exec = promisify(execFile)
async function git(dir: string, args: string[], network = false): Promise<string> {
  const env = { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1' }
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_NAMESPACE']) delete (env as NodeJS.ProcessEnv)[key]
  const protocols = network ? ['-c', 'protocol.allow=never', ...['file', 'ssh', 'https', 'http', 'git'].flatMap(name => ['-c', `protocol.${name}.allow=always`])] : []
  const { stdout } = await exec('git', [...protocols, ...args], { cwd: path.resolve(dir), env, windowsHide: true, encoding: 'utf8', timeout: network ? 60_000 : 10_000, maxBuffer: 8 * 1024 * 1024 })
  return stdout
}

export type GitState = 'unavailable' | 'disabled' | 'parent' | 'local' | 'remote' | 'error'
export type GitAction = 'commit' | 'push' | 'sync'
export type GitOutcome = 'ok' | 'failed' | 'conflict' | 'denied' | 'timeout' | 'offline' | 'private-files'
export interface GitActivity { action: GitAction; outcome: GitOutcome; at: string }
export interface VersionControl { state: GitState; activity?: GitActivity }

async function repositoryState(dir: string): Promise<GitState> {
  try { await git(process.cwd(), ['--version']) }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'unavailable' : 'error' }
  try {
    const actual = await realpath(dir)
    try {
      const top = await realpath((await git(actual, ['rev-parse', '--show-toplevel'])).trim())
      return path.relative(actual, top) ? 'parent' : 'local'
    } catch (error) {
      const stderr = (error as { stderr?: string }).stderr ?? ''
      if (!/not a git repository/.test(stderr)) return 'error'
      // Broken .git metadata must not be mistaken for an uninitialized folder.
      for (let parent = actual; ; parent = path.dirname(parent)) {
        const marker = await lstat(path.join(parent, '.git')).catch(error => { if (error.code !== 'ENOENT') throw error })
        if (marker) return 'error'
        if (path.dirname(parent) === parent) return 'disabled'
      }
    }
  } catch { return 'error' }
}

export async function isGitRepo(dir: string): Promise<boolean> { return await repositoryState(dir) === 'local' }

export async function gitInit(dir: string): Promise<void> {
  const state = await repositoryState(dir)
  if (state === 'local') return
  if (state === 'parent') throw new MemwikiError('INVALID_META', '记忆库位于另一个 Git 仓库内，无法启用独立版本管理')
  if (state !== 'disabled') throw new MemwikiError('INVALID_META', state === 'unavailable' ? '本机未安装 Git' : '无法检查 Git 仓库')
  await git(dir, ['init'])
}

const gitLock = ':git-commit'
const activityFile = '.memwiki/git-operation.json'

export async function recordGitActivity(dir: string, action: GitAction, outcome: GitOutcome): Promise<void> {
  await atomicWrite(dir, activityFile, JSON.stringify({ action, outcome, at: new Date().toISOString() }) + '\n').catch(() => {})
}

export function gitFailure(error: unknown): GitOutcome {
  if (error instanceof MemwikiError && error.code === 'OUT_OF_VAULT') return 'private-files'
  if (error instanceof MemwikiError && error.code === 'CONFLICT') return 'conflict'
  const e = error as { killed?: boolean; stderr?: string; code?: string }
  if (e.killed || e.code === 'ETIMEDOUT') return 'timeout'
  if (/permission denied|authentication failed|could not read username|access denied/i.test(e.stderr ?? '')) return 'denied'
  if (/could not resolve host|failed to connect|connection (?:timed out|refused|reset)/i.test(e.stderr ?? '')) return 'offline'
  return 'failed'
}

async function currentRemote(dir: string): Promise<string | undefined> {
  const remotes = (await git(dir, ['remote'])).trim().split(/\r?\n/).filter(Boolean)
  if (!remotes.length) return undefined
  const branch = (await git(dir, ['branch', '--show-current'])).trim()
  const configured = branch ? (await git(dir, ['config', '--get', `branch.${branch}.remote`]).catch(() => '')).trim() : ''
  const remote = remotes.includes(configured) ? configured : remotes.includes('origin') ? 'origin' : remotes.length === 1 ? remotes[0] : undefined
  if (!remote || remote.startsWith('-')) return undefined
  const fetch = (await git(dir, ['remote', 'get-url', remote])).trim()
  const push = (await git(dir, ['remote', 'get-url', '--push', remote])).trim()
  return supportedRemote(fetch) && supportedRemote(push) ? remote : undefined
}

function supportedRemote(url: string): boolean {
  if (!url || url.startsWith('-') || /[\u0000-\u001f\u007f]/.test(url) || url.includes('::')) return false
  return !url.includes('://') || /^(https?|ssh|git|file):\/\//i.test(url)
}

export async function versionControl(dir: string): Promise<VersionControl> {
  let state = await repositoryState(dir)
  if (state === 'local') {
    try { if (await currentRemote(dir)) state = 'remote' }
    catch { state = 'error' }
  }
  let activity: GitActivity | undefined
  try { activity = JSON.parse(await readFile(safeResolve(dir, activityFile), 'utf8')) as GitActivity }
  catch { /* missing or unreadable status does not affect the Vault */ }
  return { state, ...(activity ? { activity } : {}) }
}

export async function initVersionControl(dir: string): Promise<void> {
  await withLock(dir, ':git-init', async () => {
    const state = await repositoryState(dir)
    if (state === 'local') return
    await gitInit(dir)
    try {
      await commit(dir, ['memwiki.json', '_guide.md', '.gitignore', 'index.md', ...await listUncommitted(dir)], { agent: 'memwiki', message: '[memwiki] 初始化记忆库版本管理' })
    } catch {
      throw new MemwikiError('INVALID_META', 'Git 仓库已创建，但首次提交失败')
    }
  })
}

export async function configureRemote(dir: string, input: string): Promise<void> {
  const url = input.trim()
  if (!supportedRemote(url) || /^https?:\/\/[^/]*@/i.test(url)) throw new MemwikiError('INVALID_META', '请输入 Git 远程地址，认证凭据由 Git 管理')
  await withLock(dir, gitLock, async () => {
    if (!await isGitRepo(dir)) throw new MemwikiError('INVALID_META', '请先启用本地版本管理')
    const current = await currentRemote(dir)
    if (current) throw new MemwikiError('INVALID_META', '当前记忆库已配置 Git 远程')
    const remotes = (await git(dir, ['remote'])).trim().split(/\r?\n/)
    await git(dir, remotes.includes('origin') ? ['remote', 'set-url', 'origin', url] : ['remote', 'add', 'origin', url])
    if (!await currentRemote(dir)) throw new MemwikiError('INVALID_META', 'Git 远程未生效，请检查现有远程设置')
  })
}

function privatePath(rel: string): boolean {
  return /(?:^|\/)(?:\.git|\.memwiki|node_modules|memwiki-private)(?:\/|$)|(?:^|\/)(?:secrets\.json|secrets-access\.log|audit[^/]*\.jsonl)(?:$|\/)|(?:^|\/)\.obsidian\/(?:workspace[^/]*\.json|cache|graph\.json)(?:$|\/)|^\.trash\/.*\.\d+\.merged\.md$/i.test(rel)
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
      try {
        const dirty = new Set(await listUncommitted(dir))
        const touched = selected.filter(p => dirty.has(p))
        if (!touched.length) return undefined
        const literal = touched.map(p => ':(literal)' + p)
        // Already-staged deletions are absent from the index and cannot be passed to git add.
        const indexed = new Set((await git(dir, ['ls-files', '-z', '--', ...literal])).split('\0'))
        const stage: string[] = []
        for (const rel of touched) {
          let exists = false
          try { await lstat(safeResolve(dir, rel)); exists = true }
          catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e }
          if (exists || indexed.has(rel)) stage.push(':(literal)' + rel)
        }
        if (stage.length) await git(dir, ['add', '-A', '--', ...stage])
        if (!(await git(dir, ['diff', '--cached', '--name-only', '-z', '--', ...literal]))) return undefined
        const actor = remoteActor.getStore()
        const author = actor ? `${actor.name} (${actor.sub})`.replace(/[<>\r\n]/g, '') : `${opts.agent} (memwiki)`
        const email = actor ? `${encodeURIComponent(actor.sub)}@memwiki.local` : `${opts.agent}@memwiki.local`
        const identity = ['-c', `user.name=${author}`, '-c', `user.email=${email}`]
        await git(dir, [...identity, 'commit', ...(actor ? [`--author=${author} <${email}>`] : []), '--only', '-m', shortDescription(opts.message), '--', ...literal])
        const sha = (await git(dir, ['rev-parse', 'HEAD'])).trim()
        await recordGitActivity(dir, 'commit', 'ok')
        return sha
      } catch (e) {
        const err = e as Error & { stderr?: string }
        if (!/index\.lock/.test(err.stderr ?? err.message) || attempt >= 5) {
          await recordGitActivity(dir, 'commit', gitFailure(e))
          throw e
        }
        await delay(50 * 2 ** attempt)
      }
    }
  })
}

export async function hasRemote(dir: string): Promise<boolean> {
  try { return await isGitRepo(dir) && !!await currentRemote(dir) }
  catch { return false }
}

async function remoteBranch(dir: string): Promise<{ remote: string; ref: string }> {
  const remote = await isGitRepo(dir) ? await currentRemote(dir) : undefined
  if (!remote) throw new MemwikiError('INVALID_META', '当前记忆库没有可用的 Git 远程')
  const branch = (await git(dir, ['branch', '--show-current'])).trim()
  if (!branch) throw new MemwikiError('INVALID_META', '请先切换到 Git 分支再同步')
  const trackingRemote = (await git(dir, ['config', '--get', `branch.${branch}.remote`]).catch(() => '')).trim()
  const merge = trackingRemote === remote ? (await git(dir, ['config', '--get', `branch.${branch}.merge`]).catch(() => '')).trim() : ''
  if (merge.startsWith('refs/heads/')) return { remote, ref: merge }
  const localRef = `refs/heads/${branch}`
  const refs = await git(dir, ['ls-remote', '--symref', remote, 'HEAD', 'refs/heads/*'], true)
  const heads = refs.split(/\r?\n/).map(line => line.split('\t')[1]).filter(ref => ref?.startsWith('refs/heads/'))
  if (!heads.length || heads.includes(localRef)) return { remote, ref: localRef }
  const defaultRef = /^ref: (refs\/heads\/[^\t]+)\tHEAD$/m.exec(refs)?.[1]
  if (defaultRef && heads.includes(defaultRef)) return { remote, ref: defaultRef }
  if (heads.length === 1) return { remote, ref: heads[0] }
  throw new MemwikiError('INVALID_META', '远程仓库没有明确的默认分支，请配置当前分支的 upstream')
}

async function assertSyncSafe(dir: string, ref = 'HEAD'): Promise<void> {
  const indexed = (await git(dir, ['ls-files', '-z'])).split('\0')
  const history = (await git(dir, ['log', ref, '--full-history', '-m', '--format=', '--name-only', '-z', '--diff-filter=AMCR']).catch(error => {
    if (ref === 'HEAD' && /does not have any commits|ambiguous argument 'HEAD'|bad revision 'HEAD'/i.test(error.stderr ?? '')) return ''
    throw error
  })).split('\0')
  if ([...indexed, ...history].some(rel => privatePath(rel.trimStart()))) {
    throw new MemwikiError('OUT_OF_VAULT', 'Git 索引或历史中含有本机私有文件，已阻止推送')
  }
}

async function unmergedPaths(dir: string): Promise<string[]> {
  return (await git(dir, ['diff', '--name-only', '--diff-filter=U', '-z'])).split('\0').filter(Boolean)
}

async function pushCheckedHead(dir: string, remote: string, ref: string): Promise<void> {
  const head = (await git(dir, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim()
  await assertSyncSafe(dir, head)
  await git(dir, ['push', '--no-follow-tags', remote, `${head}:${ref}`], true)
}

export async function push(dir: string): Promise<void> {
  await withLock(dir, gitLock, async () => {
    try {
      const { remote, ref } = await remoteBranch(dir)
      if ((await unmergedPaths(dir)).length) throw new MemwikiError('CONFLICT', '请先解决 Git 工作区冲突')
      await pushCheckedHead(dir, remote, ref)
      await recordGitActivity(dir, 'push', 'ok')
    } catch (error) {
      await recordGitActivity(dir, 'push', gitFailure(error))
      throw error
    }
  })
}

export interface PullRebaseResult {
  ok: boolean
  /** Set when rebase aborted due to conflicts. */
  conflicts?: string[]
}

/** Pulls with rebase + autostash; on conflict aborts rebase and returns conflict paths. */
export async function pullRebase(dir: string, target?: { remote: string; ref: string }): Promise<PullRebaseResult> {
  let incoming: string | undefined
  if (target) {
    await git(dir, ['fetch', '--no-tags', target.remote, target.ref], true)
    incoming = (await git(dir, ['rev-parse', '--verify', 'FETCH_HEAD^{commit}'])).trim()
    await assertSyncSafe(dir, incoming)
  }
  try {
    const priorStash = (await git(dir, ['rev-parse', '--verify', '--quiet', 'refs/stash']).catch(() => '')).trim()
    await git(dir, incoming ? ['rebase', '--autostash', incoming] : ['pull', '--rebase', '--autostash'], !incoming)
    const conflicts = await unmergedPaths(dir)
    const currentStash = (await git(dir, ['rev-parse', '--verify', '--quiet', 'refs/stash']).catch(() => '')).trim()
    return conflicts.length || priorStash !== currentStash ? { ok: false, conflicts } : { ok: true }
  } catch (e) {
    const err = e as Error & { stderr?: string; stdout?: string }
    const text = `${err.stderr ?? ''}\n${err.stdout ?? ''}\n${err.message}`
    if (/conflict|CONFLICT|could not apply|needs merge/i.test(text)) {
      try { await git(dir, ['rebase', '--abort']) } catch { /* already clean or not rebasing */ }
      let conflicts: string[] = []
      try {
        const names = (await git(dir, ['diff', '--name-only', '--diff-filter=U'])).trim()
        if (names) conflicts = names.split(/\r?\n/).map(s => s.replaceAll('\\', '/'))
      } catch { /* ignore */ }
      if (!conflicts.length) {
        const match = text.match(/(?:CONFLICT(?:\s+\([^)]+\))?\s*:?\s*(?:Merge conflict in|content conflict in)\s+)(.+)/gi)
        if (match) conflicts = [...new Set(match.map(line => line.replace(/^.*?in\s+/i, '').trim().replaceAll('\\', '/')))]
      }
      return { ok: false, conflicts }
    }
    throw e
  }
}

export async function syncRepository(dir: string): Promise<{ pulled: boolean; pushed: boolean; conflicts?: string[] }> {
  return withLock(dir, gitLock, async () => {
    let pulled = false
    try {
      if (!await isGitRepo(dir)) throw new MemwikiError('INVALID_META', '当前记忆库没有独立的 Git 仓库')
      const conflicts = await unmergedPaths(dir)
      if (conflicts.length) {
        await recordGitActivity(dir, 'sync', 'conflict')
        return { pulled, pushed: false, conflicts }
      }
      const target = await remoteBranch(dir)
      await assertSyncSafe(dir)
      const remoteHead = await git(dir, ['ls-remote', '--refs', target.remote, target.ref], true)
      if (remoteHead.trim()) {
        const result = await pullRebase(dir, target)
        if (!result.ok) {
          await recordGitActivity(dir, 'sync', 'conflict')
          return { pulled, pushed: false, conflicts: result.conflicts }
        }
        pulled = true
      }
      await pushCheckedHead(dir, target.remote, target.ref)
      await recordGitActivity(dir, 'sync', 'ok')
      return { pulled, pushed: true }
    } catch (error) {
      await recordGitActivity(dir, 'sync', gitFailure(error))
      return { pulled, pushed: false }
    }
  })
}
