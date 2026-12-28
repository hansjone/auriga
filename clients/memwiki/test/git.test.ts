import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, readFile, rename, symlink, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { commit, gitInit, isGitRepo, listUncommitted, push, syncRepository, versionControl } from '../src/core/git.ts'
import { code, temporary } from './helpers.ts'
import { resolveConfig } from '../src/config.ts'
import { MemwikiSettingsService } from '../src/dsh/service.ts'
import { desktopGit } from '../../installer/runtime/git-runtime.mjs'

const exec = promisify(execFile)
test('git commits touched paths only, uses local identity, and handles no changes and deletion', async t => {
  const dir = await temporary(t)
  assert.equal(await isGitRepo(dir), false)
  await gitInit(dir)
  const git = (args: string[]) => exec('git', args, { cwd: dir })
  await git(['config', 'user.name', 'Local Test'])
  await git(['config', 'user.email', 'local@example.test'])
  await writeFile(path.join(dir, '.gitignore'), '.memwiki/\n')
  await writeFile(path.join(dir, '中文 file.md'), 'one')
  await writeFile(path.join(dir, 'unrelated.md'), 'other')
  const opts = { agent: 'codex', message: '[codex] 新建：测试' }
  const sha = await commit(dir, ['中文 file.md', '.gitignore'], opts)
  assert.match(sha!, /^[a-f0-9]{40}$/)
  assert.deepEqual(await listUncommitted(dir), ['unrelated.md'])
  assert.equal((await git(['log', '-1', '--format=%an <%ae>'])).stdout.trim(), 'codex (memwiki) <codex@memwiki.local>')
  await git(['add', 'unrelated.md'])
  await writeFile(path.join(dir, '中文 file.md'), 'two')
  await commit(dir, ['中文 file.md'], opts)
  assert.equal((await git(['diff', '--cached', '--name-only'])).stdout.trim(), 'unrelated.md')
  assert.equal(await commit(dir, ['中文 file.md'], opts), undefined)
  assert.equal(await commit(dir, [], opts), undefined)
  await writeFile(path.join(dir, '中文 file.md'), 'staged alternative')
  await git(['add', '中文 file.md'])
  await writeFile(path.join(dir, '中文 file.md'), 'two')
  assert.equal(await commit(dir, ['中文 file.md'], opts), undefined)
  await unlink(path.join(dir, '中文 file.md'))
  assert.ok(await commit(dir, ['中文 file.md'], opts))
  assert.deepEqual(await listUncommitted(dir), ['unrelated.md'])
  await mkdir(path.join(dir, 'nested'))
  assert.equal(await isGitRepo(path.join(dir, 'nested')), false)
})

test('git retries transient index.lock and lists staged rename paths', async t => {
  const dir = await temporary(t)
  await gitInit(dir)
  const git = (args: string[]) => exec('git', args, { cwd: dir })
  await git(['config', 'user.name', 'Test'])
  await git(['config', 'user.email', 'test@example.test'])
  await writeFile(path.join(dir, '.gitignore'), '.memwiki/\n')
  await writeFile(path.join(dir, 'old.md'), 'body')
  await commit(dir, ['old.md', '.gitignore'], { agent: 'test', message: 'initial' })
  await rename(path.join(dir, 'old.md'), path.join(dir, 'new.md'))
  await git(['add', '-A'])
  assert.deepEqual(await listUncommitted(dir), ['new.md', 'old.md'])
  const lock = path.join(dir, '.git', 'index.lock')
  await writeFile(lock, 'busy')
  const release = delay(120).then(() => unlink(lock))
  assert.ok(await commit(dir, ['old.md', 'new.md'], { agent: 'test', message: 'rename' }))
  await release
  assert.equal(await readFile(path.join(dir, 'new.md'), 'utf8'), 'body')
})

test('Git will not commit externally edited Markdown containing a credential', async t => {
  const dir = await temporary(t)
  await gitInit(dir)
  await mkdir(path.join(dir, '.git', 'info'), { recursive: true })
  await writeFile(path.join(dir, '.git', 'info', 'exclude'), '.memwiki/\n')
  const file = path.join(dir, 'outside-edit.md')
  await writeFile(file, 'password=' + ['Synthetic', 'Fixture', '321'].join('') + '\n')
  await assert.rejects(commit(dir, ['outside-edit.md'], { agent: 'external', message: '外部编辑' }),
    code('SECRET_DETECTED'))
  assert.deepEqual(await listUncommitted(dir), ['outside-edit.md'])
  assert.equal((await exec('git', ['ls-files'], { cwd: dir })).stdout, '')
})

test('an external save during Git commit cannot replace the scanned file snapshot', async t => {
  const dir = await temporary(t)
  await gitInit(dir)
  const file = path.join(dir, 'page.md')
  await writeFile(file, '# Scanned page\n')
  const run = desktopGit.run.bind(desktopGit)
  const changed = 'password=' + ['Synthetic', 'Fixture', '891'].join('') + '\n'
  const hook = t.mock.method(desktopGit, 'run', async (args, options) => {
    if (args.includes('commit')) await writeFile(file, changed)
    return run(args, options)
  })
  try {
    assert.ok(await commit(dir, ['page.md'], { agent: 'external', message: '外部编辑' }))
    assert.equal((await exec('git', ['show', 'HEAD:page.md'], { cwd: dir })).stdout, '# Scanned page\n')
    assert.equal(await readFile(file, 'utf8'), changed)
  } finally {
    hook.mock.restore()
  }
})

test('changing a remote name after the push target was checked does not redirect the upload', async (t) => {
  const dir = await temporary(t)
  const approved = await temporary(t)
  const other = await temporary(t)
  await gitInit(dir)
  for (const target of [approved, other]) {
    await exec('git', ['init', '--bare', '--initial-branch=main'], {
      cwd: target,
    })
  }
  await writeFile(path.join(dir, 'page.md'), '# Test page\n')
  const commitId = await commit(dir, ['page.md'], {
    agent: 'test',
    message: 'initial',
  })
  assert.ok(commitId)
  await exec('git', ['remote', 'add', 'origin', approved], { cwd: dir })
  await push(dir, async () => {
    await exec('git', ['remote', 'set-url', 'origin', other], { cwd: dir })
    return true
  })
  assert.equal(
    (
      await exec('git', ['rev-parse', 'refs/heads/main'], { cwd: approved })
    ).stdout.trim(),
    commitId,
  )
  assert.equal(
    (await exec('git', ['for-each-ref'], { cwd: other })).stdout,
    '',
  )
})

test('a relative remote uses the physical repository path when the Vault is an alias', async t => {
  const home = await temporary(t)
  const dir = path.join(home, 'real', 'vault')
  const alias = path.join(home, 'alias', 'vault')
  const approved = path.join(home, 'real', 'remote.git')
  const other = path.join(home, 'alias', 'remote.git')
  for (const target of [approved, other]) {
    await mkdir(target, { recursive: true })
    await exec('git', ['init', '--bare', '--initial-branch=main'], { cwd: target })
  }
  await mkdir(dir, { recursive: true })
  await symlink(dir, alias, process.platform === 'win32' ? 'junction' : 'dir')
  await gitInit(dir)
  await writeFile(path.join(dir, 'page.md'), '# Test page\n')
  const id = await commit(dir, ['page.md'], { agent: 'test', message: 'initial' })
  assert.ok(id)
  await exec('git', ['remote', 'add', 'origin', '../remote.git'], { cwd: dir })
  await push(alias)
  assert.equal((await exec('git', ['rev-parse', 'refs/heads/main'], { cwd: approved })).stdout.trim(), id)
  assert.equal((await exec('git', ['for-each-ref'], { cwd: other })).stdout, '')
})

test('a failed remote edit preserves its fetch URL and automatic push preference', async (t) => {
  const git = (cwd: string, ...args: string[]) => exec('git', args, { cwd })
  const home = await temporary(t)
  const options = {
    home,
    env: { AURIGA_MEMWIKI_HOME: path.join(home, 'data') },
  }
  const service = new MemwikiSettingsService(options)
  const dir = (await resolveConfig(options)).dir
  const original = path.join(home, 'primary.git')
  await service.version({ action: 'remote', url: original })
  await service.saveConfig({ autoPush: true })
  for (const [key, value] of [
    ['remote.origin.pushurl', 'ext::unapproved'],
    ['remote.origin.pushurl', ''],
    ['remote.origin.url', ''],
  ]) {
    await git(dir, 'config', '--add', key, value)
    await assert.rejects(
      service.version({ action: 'remote', url: path.join(home, 'other.git') }),
      /独立推送地址或多个地址/,
    )
    const actual = (await git(dir, 'config', '-z', '--get-all', 'remote.origin.url')).stdout
    assert.equal(actual, original + (key.endsWith('.pushurl') ? '\0' : '\0\0'))
    assert.equal((await service.config()).autoPush, true)
    await git(dir, 'config', '--unset-all', 'remote.origin.pushurl').catch(() => {})
  }
})

test('unborn local repo can fast-forward sync from an existing remote and versionControl exposes branch and remoteUrl', async (t) => {
  const remote = await temporary(t)
  const seed = await temporary(t)
  const fresh = await temporary(t)
  await exec('git', ['init', '--bare', '--initial-branch=main'], { cwd: remote })
  await gitInit(seed)
  await writeFile(path.join(seed, 'topics.md'), '# Seeded note\n')
  const sha = await commit(seed, ['topics.md'], { agent: 'seed', message: 'seed' })
  assert.ok(sha)
  await exec('git', ['remote', 'add', 'origin', remote], { cwd: seed })
  await push(seed)

  await gitInit(fresh)
  await exec('git', ['remote', 'add', 'origin', remote], { cwd: fresh })
  const vc = await versionControl(fresh)
  assert.equal(vc.state, 'remote')
  assert.equal(vc.branch, 'main')
  assert.equal(vc.remoteUrl, remote)

  const synced = await syncRepository(fresh)
  assert.equal(synced.pulled, true)
  assert.equal(synced.pushed, true)
  assert.equal((await readFile(path.join(fresh, 'topics.md'), 'utf8')).replace(/\r\n/g, '\n'), '# Seeded note\n')

  // Sync failure surfaces structured outcome and Chinese detail instead of staying silent.
  await exec('git', ['remote', 'set-url', 'origin', path.join(remote, 'missing.git')], { cwd: fresh })
  const failed = await syncRepository(fresh)
  assert.equal(failed.pushed, false)
  assert.ok(failed.outcome && failed.outcome !== 'ok')
  assert.ok(failed.error && failed.error.length > 0)
})

test('incremental safe-commit cache still catches newly added private files in later commits', async (t) => {
  const remote = await temporary(t)
  const dir = await temporary(t)
  await exec('git', ['init', '--bare', '--initial-branch=main'], { cwd: remote })
  await gitInit(dir)
  await writeFile(path.join(dir, 'ok.md'), '# Clean\n')
  await commit(dir, ['ok.md'], { agent: 'test', message: 'clean' })
  await exec('git', ['remote', 'add', 'origin', remote], { cwd: dir })
  assert.equal((await syncRepository(dir)).pushed, true)

  // Now sneak a private file into history after the first commit was cached as safe.
  await writeFile(path.join(dir, '.env'), 'SECRET=1\n')
  await exec('git', ['add', '-f', '.env'], { cwd: dir })
  await exec('git', ['-c', 'user.name=Test', '-c', 'user.email=t@local', 'commit', '-m', 'leak'], { cwd: dir })
  await unlink(path.join(dir, '.env'))
  await exec('git', ['add', '-A'], { cwd: dir })
  await exec('git', ['-c', 'user.name=Test', '-c', 'user.email=t@local', 'commit', '-m', 'remove'], { cwd: dir })
  const blocked = await syncRepository(dir)
  assert.equal(blocked.pushed, false)
  assert.equal(blocked.outcome, 'private-files')
})

test('linked worktree rebase conflict aborts cleanly without leaving rebase-merge state', async (t) => {
  const remote = await temporary(t)
  const mainRepo = await temporary(t)
  const linked = await temporary(t)
  const peer = await temporary(t)
  await exec('git', ['init', '--bare', '--initial-branch=main'], { cwd: remote })
  await gitInit(mainRepo)
  await writeFile(path.join(mainRepo, 'note.md'), 'base\n')
  await commit(mainRepo, ['note.md'], { agent: 'test', message: 'base' })
  await exec('git', ['remote', 'add', 'origin', remote], { cwd: mainRepo })
  await exec('git', ['push', '-u', 'origin', 'main'], { cwd: mainRepo })
  await exec('git', ['worktree', 'add', '-b', 'wt-branch', linked, 'main'], { cwd: mainRepo })
  await exec('git', ['branch', '--set-upstream-to=origin/main', 'wt-branch'], { cwd: linked })

  await exec('git', ['clone', remote, peer])
  await writeFile(path.join(peer, 'note.md'), 'remote change\n')
  await exec('git', ['add', 'note.md'], { cwd: peer })
  await exec('git', ['-c', 'user.name=Peer', '-c', 'user.email=p@local', 'commit', '-m', 'remote'], { cwd: peer })
  await exec('git', ['push'], { cwd: peer })

  await writeFile(path.join(linked, 'note.md'), 'local committed change\n')
  await commit(linked, ['note.md'], { agent: 'test', message: 'local' })
  const res = await syncRepository(linked)
  assert.equal(res.pushed, false)
  assert.equal(res.outcome, 'conflict')
  assert.deepEqual(res.conflicts, ['note.md'])
  const gitPaths = (await exec('git', ['rev-parse', '--git-path', 'rebase-merge', '--git-path', 'rebase-apply'], { cwd: linked }))
    .stdout.trim().split(/\r?\n/)
  for (const p of gitPaths) {
    await assert.rejects(readFile(path.resolve(linked, p, 'head-name')))
  }
})
