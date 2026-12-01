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

async function git(dir: string, args: string[], network = false, snapshot?: string): Promise<string> {
  const discovery = args[0] === 'init' || (args[0] === 'rev-parse' && args[1] === '--show-toplevel')
  return desktopGit.run(args, { cwd: path.resolve(dir), network, repository: !discovery, snapshot })
}

export type GitState = 'unavailable' | 'disabled' | 'parent' | 'local' | 'remote' | 'error'
export type GitAction = 'init' | 'commit' | 'push' | 'sync'
export type GitOutcome = 'ok' | 'failed' | 'conflict' | 'denied' | 'timeout' | 'offline' | 'private-files' | 'sensitive'
export interface GitActivity { action: GitAction; outcome: GitOutcome; at: string }
export interface VersionControl { state: GitState; activity?: GitActivity; lastSync?: GitActivity; initializing?: boolean; runtime?: { source: string; path?: string; version?: string } }

async function repositoryState(dir: string): Promise<GitState> {
  if ((await desktopGit.status()).source === 'unavailable') return 'unavailable'
  try {
    const actual = await realpath(dir)
    try {
      const top = await realpath((await git(actual, ['rev-parse', '--show-toplevel'])).trim())
      if (path.relative(actual, top)) return 'parent'
      // A gitfile can set this worktree's root while actually targeting another
      // repository. The shared boundary also verifies ownership of the metadata.
      return (await git(actual, ['rev-parse', '--is-inside-work-tree'])).trim() === 'true' ? 'local' : 'error'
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
  await git(dir, ['init', '--initial-branch=main', '--template='])
}

const gitLock = ':git-commit'
const activityFile = '.memwiki/git-operation.json'
const lastSyncFile = '.memwiki/git-sync.json'
export const gitBootstrapMarker = '.memwiki/initial-git'

export async function initialGitPending(dir: string): Promise<boolean> {
  try { return (await lstat(safeResolve(dir, gitBootstrapMarker))).isFile() }
  catch (error) { return error.code !== 'ENOENT' }
}

export async function recordGitActivity(dir: string, action: GitAction, outcome: GitOutcome): Promise<void> {
  const data = JSON.stringify({ action, outcome, at: new Date().toISOString() }) + '\n'
  const files = action === 'sync' || action === 'push' ? [activityFile, lastSyncFile] : [activityFile]
  await Promise.all(files.map(file => atomicWrite(dir, file, data).catch(() => {})))
}

export function gitFailure(error: unknown): GitOutcome {
  if (error instanceof MemwikiError && error.code === 'OUT_OF_VAULT') return 'private-files'
  if (error instanceof MemwikiError && error.code === 'SECRET_DETECTED') return 'sensitive'
  if (error instanceof MemwikiError && error.code === 'CONFLICT') return 'conflict'
  const e = error as { killed?: boolean; stderr?: string; code?: string }
  if (e.killed || e.code === 'ETIMEDOUT') return 'timeout'
  if (/permission denied|authentication failed|could not read username|access denied/i.test(e.stderr ?? '')) return 'denied'
  if (/could not resolve host|failed to connect|connection (?:timed out|refused|reset)/i.test(e.stderr ?? '')) return 'offline'
  return 'failed'
}

async function preferredRemote(dir: string): Promise<string | undefined> {
  const remotes = (await git(dir, ['remote']))
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
  if (!remotes.length) return undefined
  const branch = (await git(dir, ['branch', '--show-current'])).trim()
  const configured = branch
    ? (
        await git(dir, ['config', '--get', `branch.${branch}.remote`]).catch(
          () => '',
        )
      ).trim()
    : ''
  const remote = remotes.includes(configured)
    ? configured
    : remotes.includes('origin')
      ? 'origin'
      : remotes.length === 1
        ? remotes[0]
        : undefined
  return remote && !remote.startsWith('-') ? remote : undefined
}

interface RemoteEndpoints {
  name: string
  fetchUrl: string
  pushUrl: string
}

async function configuredRemoteUrls(dir: string, remote: string): Promise<{ fetch: string[]; push: string[] }> {
  const fetch: string[] = []
  const push: string[] = []
  const prefix = `remote.${remote}.`
  const config = await git(dir, ['config', '--null', '--list', '--includes'])
  for (const record of config.split('\0')) {
    if (!record.startsWith(prefix)) continue
    const newline = record.indexOf('\n')
    const property = record.slice(prefix.length, newline < 0 ? undefined : newline)
    const value = newline < 0 ? '' : record.slice(newline + 1)
    if (property === 'url') fetch.push(value)
    else if (property === 'pushurl') push.push(value)
  }
  return { fetch, push }
}

async function currentRemote(dir: string): Promise<RemoteEndpoints | undefined> {
  const name = await preferredRemote(dir)
  if (!name) return undefined
  const { fetch, push } = await configuredRemoteUrls(dir, name)
  const pushUrl = push[0] ?? fetch[0]
  if (fetch.length !== 1 || push.length > 1 || !supportedRemote(fetch[0]) || !supportedRemote(pushUrl))
    return undefined
  // A plain relative address could be interpreted as another remote's name.
  const repository = await realpath(dir)
  const literal = (url: string) =>
    path.isAbsolute(url) || /^[^/\\:]+:/.test(url)
      ? url
      : path.resolve(repository, url)
  return { name, fetchUrl: literal(fetch[0]), pushUrl: literal(pushUrl) }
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
  let state = await repositoryState(dir)
  if (state === 'local') {
    try { if (await currentRemote(dir)) state = 'remote' }
    catch { state = 'error' }
  }
  const readActivity = async (file: string): Promise<GitActivity | undefined> => {
    try { return JSON.parse(await readFile(safeResolve(dir, file), 'utf8')) as GitActivity }
    catch { return undefined }
  }
  const [activity, lastSync] = await Promise.all([readActivity(activityFile), readActivity(lastSyncFile)])
  const { source, path: executable, version } = await desktopGit.status()
  return { state, initializing: await initialGitPending(dir),
    runtime: { source, path: executable, version }, activity, lastSync }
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
  })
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
  await withLock(dir, gitLock, async () => {
    if (!(await isGitRepo(dir)))
      throw new MemwikiError('INVALID_META', '请先启用本地版本管理')
    const current = await preferredRemote(dir)
    const apply = (args: string[]) =>
      persist(async () => {
        await git(dir, args)
      })
    if (input === null) {
      if (current) await apply(['remote', 'remove', current])
      return
    }
    if (current) {
      const { fetch, push } = await configuredRemoteUrls(dir, current)
      if (push.length || fetch.length > 1)
        throw new MemwikiError(
          'INVALID_META',
          '此远程有独立推送地址或多个地址，请通过 Git 管理',
        )
      await apply(['remote', 'set-url', current, url])
      return
    }
    await apply(['remote', 'add', 'origin', url])
  })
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
          await recordGitActivity(dir, 'commit', gitFailure(e))
          throw e
        }
        await delay(50 * 2 ** attempt)
      } finally {
        if (snapshot) await rm(snapshot, { recursive: true, force: true }).catch(() => {})
      }
    }
  })
}

export async function hasRemote(dir: string): Promise<boolean> {
  try { return await isGitRepo(dir) && !!await currentRemote(dir) }
  catch { return false }
}

type RemoteTarget = RemoteEndpoints & { ref: string }

async function remoteBranch(
  dir: string,
  remote: RemoteEndpoints | undefined,
): Promise<RemoteTarget> {
  if (!remote)
    throw new MemwikiError('INVALID_META', '当前记忆库没有可用的 Git 远程')
  const branch = (await git(dir, ['branch', '--show-current'])).trim()
  if (!branch)
    throw new MemwikiError('INVALID_META', '请先切换到 Git 分支再同步')
  const trackingRemote = (
    await git(dir, ['config', '--get', `branch.${branch}.remote`]).catch(
      () => '',
    )
  ).trim()
  const merge =
    trackingRemote === remote.name
      ? (
          await git(dir, ['config', '--get', `branch.${branch}.merge`]).catch(
            () => '',
          )
        ).trim()
      : ''
  if (merge.startsWith('refs/heads/')) return { ...remote, ref: merge }
  const localRef = `refs/heads/${branch}`
  const refs = await git(
    dir,
    ['ls-remote', '--symref', '--', remote.fetchUrl, 'HEAD', 'refs/heads/*'],
    true,
  )
  const heads = refs
    .split(/\r?\n/)
    .map((line) => line.split('\t')[1])
    .filter((ref) => ref?.startsWith('refs/heads/'))
  if (!heads.length || heads.includes(localRef))
    return { ...remote, ref: localRef }
  const defaultRef = /^ref: (refs\/heads\/[^\t]+)\tHEAD$/m.exec(refs)?.[1]
  if (defaultRef && heads.includes(defaultRef))
    return { ...remote, ref: defaultRef }
  if (heads.length === 1) return { ...remote, ref: heads[0] }
  throw new MemwikiError(
    'INVALID_META',
    '远程仓库没有明确的默认分支，请配置当前分支的 upstream',
  )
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

async function pushCheckedHead(dir: string, target: RemoteTarget): Promise<void> {
  const head = (await git(dir, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim()
  await assertSyncSafe(dir, head)
  await git(dir, ['push', '--no-follow-tags', '--', target.pushUrl, `${head}:${target.ref}`], true)
}

export async function push(dir: string, allowed?: () => Promise<boolean>): Promise<void> {
  await withLock(dir, gitLock, async () => {
    try {
      const remote = await isGitRepo(dir) ? await currentRemote(dir) : undefined
      if (allowed && !await allowed()) return
      const target = await remoteBranch(dir, remote)
      if ((await unmergedPaths(dir)).length) throw new MemwikiError('CONFLICT', '请先解决 Git 工作区冲突')
      await pushCheckedHead(dir, target)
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
export async function pullRebase(dir: string, target?: RemoteTarget): Promise<PullRebaseResult> {
  let incoming: string | undefined
  if (target) {
    await git(dir, ['fetch', '--no-tags', '--', target.fetchUrl, target.ref], true)
    incoming = (await git(dir, ['rev-parse', '--verify', 'FETCH_HEAD^{commit}'])).trim()
    await assertSyncSafe(dir, incoming)
  }
  try {
    const priorStash = (await git(dir, ['rev-parse', '--verify', '--quiet', 'refs/stash']).catch(() => '')).trim()
    const identity = ['-c', 'user.name=memwiki (Auriga)', '-c', 'user.email=memwiki@memwiki.local']
    const command = incoming ? ['rebase', '--autostash', incoming] : ['pull', '--rebase', '--autostash']
    await git(dir, [...identity, ...command], !incoming)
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
      const target = await remoteBranch(dir, await currentRemote(dir))
      await assertSyncSafe(dir)
      const remoteHead = await git(dir, ['ls-remote', '--refs', '--', target.fetchUrl, target.ref], true)
      if (remoteHead.trim()) {
        const result = await pullRebase(dir, target)
        if (!result.ok) {
          await recordGitActivity(dir, 'sync', 'conflict')
          return { pulled, pushed: false, conflicts: result.conflicts }
        }
        pulled = true
      }
      await pushCheckedHead(dir, target)
      await recordGitActivity(dir, 'sync', 'ok')
      return { pulled, pushed: true }
    } catch (error) {
      await recordGitActivity(dir, 'sync', gitFailure(error))
      return { pulled, pushed: false }
    }
  })
}
