import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, readFile, rename, symlink, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { resolveConfig } from '../src/config.ts'
import { initVault } from '../src/core/vault.ts'
import { versionControl } from '../src/core/git.ts'
import { dshConfigFile, settingsFile, writeDshConfig } from '../src/dsh/config-store.ts'
import { MemwikiSettingsService } from '../src/dsh/service.ts'
import { Memwiki } from '../src/memwiki.ts'
import { DpapiProtector, plainProtector } from '../src/secrets/protector.ts'
import { openSecretStore, SecretStore } from '../src/secrets/store.ts'
import { code, temporary } from './helpers.ts'

const exec = promisify(execFile)
const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
const git = (cwd: string, ...args: string[]) => exec('git', args, { cwd })
const ctx = { agent: 'test', reason: '测试独立记忆库' }

test('Auriga reuses the selected data home and retains legacy Vault and settings precedence', async t => {
  const home = await temporary(t)
  const data = path.join(home, 'data')
  const env = { AURIGA_MEMWIKI_HOME: data }
  const options = { env, home }
  const legacy = path.join(home, 'memwiki')
  const external = path.join(home, 'Obsidian notes')
  const defaultDir = path.join(data, 'memwiki')
  await initVault(legacy)
  await initVault(external)
  assert.equal((await resolveConfig(options)).dir, legacy)
  await writeDshConfig({ autoPush: true }, dshConfigFile(home))
  assert.equal((await resolveConfig(options)).git.autoPush, true)
  assert.equal((await resolveConfig({ ...options, dir: external })).git.autoPush, false)
  assert.equal((await resolveConfig({ ...options, env: { ...env, MEMWIKI_DIR: external } })).git.autoPush, false)
  await initVault(defaultDir)
  assert.equal((await resolveConfig(options)).dir, legacy)
  assert.equal((await resolveConfig(options)).git.autoPush, true)
  assert.equal((await resolveConfig({ ...options, dir: defaultDir })).git.autoPush, false)
  await writeDshConfig({ dir: external, autoPush: true }, dshConfigFile(home))
  assert.equal((await resolveConfig(options)).dir, external)
  assert.equal((await resolveConfig(options)).git.autoPush, true)
  assert.equal((await resolveConfig({ ...options, env: { ...env, MEMWIKI_DIR: legacy } })).dir, legacy)

  const service = new MemwikiSettingsService(options)
  await mkdir(defaultDir, { recursive: true })
  await writeFile(path.join(defaultDir, '_guide.md'), 'existing guide')
  const [first] = await Promise.all([service.saveConfig({ useDefault: true }), service.config()])
  assert.equal(first.effectiveDir, defaultDir)
  await Promise.all(Array.from({ length: 6 }, () => resolveConfig(options)))
  assert.equal(await readFile(path.join(defaultDir, '_guide.md'), 'utf8'), 'existing guide')
  assert.equal((await versionControl(defaultDir)).state, 'disabled')
  assert.equal((await resolveConfig(options)).git.autoPush, false)
  await service.saveConfig({ dir: external })
  assert.equal((await resolveConfig(options)).git.autoPush, true)
  assert.equal(await readFile(dshConfigFile(home), 'utf8'), JSON.stringify({ dir: external, autoPush: true }, null, 2) + '\n')
  assert.ok(await readFile(path.join(legacy, 'memwiki.json'), 'utf8'))
  await assert.rejects(service.saveConfig({ dir: path.join(data, 'missing') }), code('INVALID_META'))
  await writeDshConfig({ dir: path.join(home, 'missing') }, path.join(data, 'dsh-memwiki.json'))
  await assert.rejects(resolveConfig(options), code('NOT_A_VAULT'))
})

test('legacy auto-push survives selecting the same Vault through a directory alias', async t => {
  const home = await temporary(t)
  const data = path.join(home, 'data')
  const vault = path.join(home, 'existing Vault')
  const alias = path.join(home, 'vault alias')
  const options = { home, env: { AURIGA_MEMWIKI_HOME: data } }
  await initVault(vault)
  await symlink(vault, alias, 'junction')
  await writeDshConfig({ dir: alias, autoPush: true }, dshConfigFile(home))
  assert.equal((await resolveConfig({ ...options, dir: vault })).git.autoPush, true)

  const service = new MemwikiSettingsService(options)
  assert.equal((await service.saveConfig({ useDefault: true })).autoPush, false)
  const selected = await service.saveConfig({ dir: alias })
  assert.equal(selected.effectiveDir, vault)
  assert.equal(selected.autoPush, true)
  const env = { ...options.env, MEMWIKI_DIR: alias }
  assert.equal((await resolveConfig({ home, env })).git.autoPush, true)
})

test('an obsolete per-Vault link key cannot enable auto-push after the link changes target', async t => {
  const home = await temporary(t)
  const options = { home, env: { AURIGA_MEMWIKI_HOME: path.join(home, 'data') } }
  const vault = path.join(home, 'vault')
  const other = path.join(home, 'other')
  const alias = path.join(home, 'alias')
  const aliasKey = process.platform === 'win32' ? alias.toLowerCase() : alias
  await initVault(vault)
  await initVault(other)
  await symlink(vault, alias, 'junction')
  await writeDshConfig({ autoPushByDir: { [aliasKey]: true } }, settingsFile(options))
  await unlink(alias)
  await symlink(other, alias, 'junction')
  assert.equal((await resolveConfig({ ...options, dir: alias })).git.autoPush, false)
  assert.equal((await resolveConfig({ ...options, dir: other })).git.autoPush, false)
})

test('Windows retains preferences recorded with an NTFS short path', { skip: process.platform !== 'win32' }, async t => {
  const home = await temporary(t)
  const vault = path.join(home, 'Long Vault Directory')
  const options = { home, env: { AURIGA_MEMWIKI_HOME: path.join(home, 'data') } }
  await initVault(vault)
  const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    '(New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:MEMWIKI_SHORT_PATH_FIXTURE).ShortPath'], {
    env: { ...process.env, MEMWIKI_SHORT_PATH_FIXTURE: vault },
  })
  const short = stdout.trim()
  if (path.basename(short).toLowerCase() === path.basename(vault).toLowerCase()) {
    t.skip('NTFS short names are disabled for the temporary volume')
    return
  }
  await writeDshConfig({ autoPushByDir: { [short.toLowerCase()]: true } }, settingsFile(options))
  const service = new MemwikiSettingsService(options)
  assert.equal((await service.saveConfig({ dir: vault })).autoPush, true)
  assert.equal((await resolveConfig({ ...options, dir: short })).git.autoPush, true)
  assert.equal((await service.saveConfig({ autoPush: false })).autoPush, false)
  assert.equal((await resolveConfig({ ...options, dir: short })).git.autoPush, false)
})

test('Auriga retains an initialized default when a separate legacy Vault appears later', async t => {
  const home = await temporary(t)
  const data = path.join(home, 'data')
  const options = { home, env: { AURIGA_MEMWIKI_HOME: data } }
  const initial = await resolveConfig(options)
  assert.equal(initial.dir, path.join(data, 'memwiki'))
  await initVault(path.join(home, 'memwiki'))
  assert.equal((await resolveConfig(options)).dir, initial.dir)
})

test('fresh managed Vault resumes an interrupted initial commit once', async t => {
  const home = await temporary(t)
  const options = { home, env: { AURIGA_MEMWIKI_HOME: path.join(home, 'data') } }
  const first = await resolveConfig({ ...options, git: false })
  assert.equal((await versionControl(first.dir)).state, 'disabled')
  await git(first.dir, 'init', '--initial-branch=main')
  const indexLock = path.join(first.dir, '.git/index.lock')
  await writeFile(indexLock, 'fixture', { flag: 'wx' })
  await resolveConfig(options)
  assert.equal((await versionControl(first.dir)).activity?.action, 'init')
  assert.notEqual((await versionControl(first.dir)).activity?.outcome, 'ok')
  await unlink(indexLock)
  await Promise.all(Array.from({ length: 3 }, () => resolveConfig(options)))
  assert.equal((await git(first.dir, 'branch', '--show-current')).stdout.trim(), 'main')
  assert.equal((await git(first.dir, 'rev-list', '--count', 'HEAD')).stdout.trim(), '1')
  assert.equal((await git(first.dir, 'remote')).stdout, '')
  assert.equal((await git(first.dir, 'status', '--porcelain')).stdout, '')
  const service = new MemwikiSettingsService(options)
  const history = await service.version({ action: 'history' })
  assert.match(history.history![0].summary, /初始化记忆库/)
  await service.saveConfig({ autoCommit: false })
  assert.equal((await resolveConfig(options)).git.autoCommit, false)
})

test('legacy settings stay bound to the legacy Vault when it is temporarily unavailable', async t => {
  const home = await temporary(t)
  const data = path.join(home, 'data')
  const options = { home, env: { AURIGA_MEMWIKI_HOME: data } }
  const legacy = path.join(home, 'memwiki')
  const defaultDir = path.join(data, 'memwiki')
  await initVault(legacy)
  await writeDshConfig({ autoPush: true }, dshConfigFile(home))
  assert.equal((await resolveConfig(options)).git.autoPush, true)
  await initVault(defaultDir)
  const marker = path.join(legacy, 'memwiki.json')
  await rename(marker, marker + '.off')
  assert.equal((await new MemwikiSettingsService(options).config()).effectiveDir, legacy)
  await assert.rejects(resolveConfig(options), code('NOT_A_VAULT'))
  assert.equal((await resolveConfig({ ...options, dir: defaultDir })).git.autoPush, false)
  await rename(marker + '.off', marker)
  const restored = await resolveConfig(options)
  assert.equal(restored.dir, legacy)
  assert.equal(restored.git.autoPush, true)
})

test('a real stdio MCP child with no Git initializes, writes, searches, merges, restores and follows directory changes', async t => {
  const client = new Client({ name: 'isolated-auriga', version: '1.0.0' })
  t.after(() => client.close())
  const home = await temporary(t)
  const data = path.join(home, 'data')
  const emptyPath = path.join(home, 'bin')
  await mkdir(emptyPath)
  const external = path.join(home, 'Obsidian')
  await mkdir(external)
  await writeFile(path.join(external, 'existing.md'), '# Existing Obsidian note\n')
  const originalMetadata = '---\r\n# Obsidian metadata comment\r\ntitle: Preserved note\r\n---\r\nOriginal bytes.\r\n'
  await writeFile(path.join(external, 'metadata.md'), originalMetadata)
  await writeFile(path.join(external, '.hidden.md'), 'This auxiliary file must stay intact.\n')
  const env = { HOME: home, USERPROFILE: home, AURIGA_MEMWIKI_HOME: data, PATH: emptyPath, MEMWIKI_AGENT: 'test', MEMWIKI_DIR: '' }
  const transport = new StdioClientTransport({ command: process.execPath, args: [cli, 'serve'], cwd: home, env, stderr: 'pipe' })
  await client.connect(transport)
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const response = await client.callTool({ name, arguments: args })
    const result = (response.content as Array<{ text: string }>).map(block => block.text).join('\n')
    assert.equal(!!response.isError, false, result)
    return result
  }
  const dir = path.join(data, 'memwiki')
  assert.ok((await call('memwiki_context')).includes(dir))
  const localGit = await exec(process.execPath, ['--input-type=module', '-e',
    `import { versionControl } from ${JSON.stringify(new URL('../src/core/git.ts', import.meta.url).href)}; console.log((await versionControl(process.argv[1])).state)`, dir],
  { env: { ...process.env, ...env } })
  assert.equal(localGit.stdout.trim(), 'unavailable')
  assert.notEqual((await call('memwiki_lint')).trim(), '')
  await call('memwiki_write', { page: 'topics/source', mode: 'create', title: 'Source', summary: 'Traceable source', body: 'Original-omega contents', reason: 'Fixture' })
  await call('memwiki_write', { page: 'topics/owner', mode: 'create', title: 'Owner', summary: 'Consolidated note', body: 'Primary-alpha contents', reason: 'Fixture' })
  assert.match(await call('memwiki_search', { query: 'Original-omega' }), /topics\/source/)
  const revision = /rev：([a-f0-9]+)/.exec(await call('memwiki_read', { page: 'topics/owner' }))![1]
  const merge = await call('memwiki_merge', { from: ['topics/source'], into: 'topics/owner', rev: revision, reason: 'Fixture' })
  const backup = /\.trash\/topics\/source\.\d+\.merged\.md/.exec(merge)![0]
  await call('memwiki_restore', { trashPath: backup })
  assert.match(await call('memwiki_read', { page: 'topics/source' }), /Original-omega contents/)
  assert.match(await call('memwiki_log'), /merge/)
  await assert.rejects(readFile(path.join(dir, '.git', 'HEAD')), { code: 'ENOENT' })

  const service = new MemwikiSettingsService({ home, env })
  await service.saveConfig({ dir: external })
  assert.ok((await call('memwiki_context')).includes(external))
  assert.match(await call('memwiki_search', { query: 'Existing Obsidian' }), /existing/)
  assert.equal(await readFile(path.join(external, 'existing.md'), 'utf8'), '# Existing Obsidian note\n')
  const desktopRoot = path.join(home, 'app')
  const exported = await exec(process.execPath, [cli, 'setup', 'cursor'], {
    env: { ...process.env, ...env, AURIGA_DESKTOP_ROOT: desktopRoot, MEMWIKI_GIT: '0', MEMWIKI_GIT_PUSH: '1' },
  })
  const snippet = JSON.parse(exported.stdout.slice(exported.stdout.indexOf('{')))
  assert.equal(snippet.mcpServers.memwiki.env.MEMWIKI_DIR, external)
  assert.equal(snippet.mcpServers.memwiki.env.AURIGA_MEMWIKI_HOME, data)
  assert.equal(snippet.mcpServers.memwiki.env.AURIGA_DESKTOP_ROOT, desktopRoot)
  assert.equal(snippet.mcpServers.memwiki.env.MEMWIKI_GIT, '0')
  assert.equal(snippet.mcpServers.memwiki.env.MEMWIKI_GIT_PUSH, '1')
  await call('memwiki_write', { page: 'topics/owner', mode: 'create', title: 'Owner', summary: 'Collected notes', body: 'Consolidated text', reason: 'Fixture' })
  const externalRev = /rev：([a-f0-9]+)/.exec(await call('memwiki_read', { page: 'topics/owner' }))![1]
  const externalMerge = await call('memwiki_merge', { from: ['existing', 'metadata'], into: 'topics/owner', rev: externalRev, reason: 'Fixture' })
  await call('memwiki_restore', { trashPath: /\.trash\/existing\.\d+\.merged\.md/.exec(externalMerge)![0] })
  await call('memwiki_restore', { trashPath: /\.trash\/metadata\.\d+\.merged\.md/.exec(externalMerge)![0] })
  assert.match(await call('memwiki_read', { page: 'existing' }), /# Existing Obsidian note/)
  assert.equal(await readFile(path.join(external, 'existing.md'), 'utf8'), '# Existing Obsidian note\n')
  assert.equal(await readFile(path.join(external, 'metadata.md'), 'utf8'), originalMetadata)
  assert.equal(await readFile(path.join(external, '.hidden.md'), 'utf8'), 'This auxiliary file must stay intact.\n')
  const existingScanExample = '# Example note\npassword=' + ['Fixture', 'Value', '41'].join('') + '\n'
  await writeFile(path.join(external, 'example.md'), existingScanExample)
  const ownerBefore = await readFile(path.join(external, 'topics/owner.md'))
  const beforeRev = /rev：([a-f0-9]+)/.exec(await call('memwiki_read', { page: 'topics/owner' }))![1]
  const rejectedMerge = await client.callTool({ name: 'memwiki_merge', arguments: { from: ['example'], into: 'topics/owner', rev: beforeRev, reason: 'Fixture' } })
  assert.equal(rejectedMerge.isError, true)
  assert.match(JSON.stringify(rejectedMerge.content), /SECRET_DETECTED/)
  assert.equal(await readFile(path.join(external, 'example.md'), 'utf8'), existingScanExample)
  assert.deepEqual(await readFile(path.join(external, 'topics/owner.md')), ownerBefore)
  await service.saveConfig({ useDefault: true })
  assert.ok((await call('memwiki_context')).includes(dir))
  assert.match(await call('memwiki_read', { page: 'topics/source' }), /Original-omega contents/)
})

test('version management guards parent repositories, supports local history and detects sync failure', async t => {
  const home = await temporary(t)
  const data = path.join(home, 'data')
  const options = { home, env: { AURIGA_MEMWIKI_HOME: data } }
  const service = new MemwikiSettingsService(options)
  const parent = path.join(home, 'parent')
  await mkdir(parent)
  await git(parent, 'init')
  const child = path.join(parent, 'child')
  await mkdir(child)
  await service.saveConfig({ dir: child })
  assert.equal((await service.status()).version.state, 'parent')
  await assert.rejects(service.version({ action: 'init' }), /另一个 Git 仓库/)
  await assert.rejects(readFile(path.join(child, '.git', 'HEAD')), { code: 'ENOENT' })

  const { effectiveDir: dir } = await service.saveConfig({ useDefault: true })
  assert.equal((await service.status()).version.state, 'local')
  assert.equal((await service.version({ action: 'init' })).version.state, 'local')
  const initial = (await git(dir, 'rev-parse', 'HEAD')).stdout.trim()
  await service.version({ action: 'init' })
  assert.equal((await git(dir, 'rev-parse', 'HEAD')).stdout.trim(), initial)
  assert.equal((await service.config()).autoPush, false)
  await assert.rejects(service.saveConfig({ autoPush: true }), /配置 Git 远程/)
  const wiki = await Memwiki.open(await resolveConfig(options), { watch: false })
  t.after(() => wiki.close())
  const added = await wiki.write({ kind: 'create', id: 'topics/local', meta: { title: 'Local', summary: 'Local history' }, body: 'Notes.' }, ctx)
  assert.ok(added.commitSha)

  const remote = path.join(home, 'bare')
  await mkdir(remote)
  await git(remote, 'init', '--bare', '--initial-branch=main')
  await service.version({ action: 'remote', url: remote })
  assert.equal((await service.status()).version.state, 'remote')
  assert.equal((await service.version({ action: 'sync' })).sync?.pushed, true)
  assert.equal((await git(remote, 'rev-parse', 'HEAD')).stdout.trim(), added.commitSha)
  await git(remote, 'branch', '-m', 'vault-default')
  const changed = await wiki.write({ kind: 'create', id: 'topics/manual', meta: { title: 'Manual', summary: 'Tracks remote default' }, body: 'Manual sync.' }, ctx)
  assert.equal((await service.version({ action: 'sync' })).sync?.pushed, true)
  assert.equal((await git(remote, 'rev-parse', 'HEAD')).stdout.trim(), changed.commitSha)
  assert.equal((await git(remote, 'for-each-ref', '--format=%(refname)', 'refs/heads')).stdout.trim(), 'refs/heads/vault-default')
  await service.saveConfig({ autoPush: true })
  assert.equal((await resolveConfig(options)).git.autoPush, true)
  const autoWiki = await Memwiki.open(await resolveConfig(options), { watch: false })
  t.after(() => autoWiki.close())
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const automatic = await autoWiki.write({ kind: 'create', id: 'topics/auto', meta: { title: 'Auto', summary: 'Push preference' }, body: 'Scheduled push.' }, ctx)
  t.mock.timers.tick(30_000)
  t.mock.timers.reset()
  for (let i = 0; i < 30 && (await versionControl(dir)).activity?.action !== 'push'; i++) await delay(100)
  assert.equal((await git(remote, 'rev-parse', 'HEAD')).stdout.trim(), automatic.commitSha)
  assert.equal((await versionControl(dir)).activity?.action, 'push')
  await rename(remote, `${remote}-offline`)
  const failed = await service.version({ action: 'sync' })
  assert.equal(failed.sync?.pushed, false)
  assert.equal(failed.version.activity?.outcome, 'failed')
  assert.match((await wiki.read('topics/local')).page.body, /Notes/)
  assert.equal((await service.status()).valid, true)
})

test('merge keeps source bytes when commit fails and blocks private files from Git sync', async t => {
  const dir = await temporary(t)
  await initVault(dir, { git: true })
  const wiki = await Memwiki.open(await resolveConfig({ dir, env: {} }), { watch: false })
  t.after(() => wiki.close())
  const source = (await wiki.write({ kind: 'create', id: 'topics/source', meta: { title: 'Source', summary: 'Archive me' }, body: 'Recover these bytes' }, ctx)).result.page
  const raw = await readFile(path.join(dir, 'topics', 'source.md'))
  const owner = (await wiki.write({ kind: 'create', id: 'topics/owner', meta: { title: 'Owner', summary: 'Canonical owner' }, body: 'Consolidated' }, ctx)).result.page
  const indexLock = path.join(dir, '.git/index.lock')
  await writeFile(indexLock, 'fixture', { flag: 'wx' })
  const merged = await wiki.merge({ from: [source.id], into: owner.id, rev: owner.rev, ctx })
  await unlink(indexLock)
  assert.equal(merged.commitSha, undefined)
  assert.deepEqual(await readFile(path.join(dir, merged.result.trashPaths[0])), raw)
  assert.equal((await versionControl(dir)).activity?.outcome, 'failed')
  await wiki.restore(merged.result.trashPaths[0], ctx)
  assert.match((await wiki.read(source.id)).page.body, /Recover these bytes/)

  const remote = await temporary(t)
  await git(remote, 'init', '--bare', '--initial-branch=main')
  await git(dir, 'remote', 'add', 'origin', remote)
  await writeFile(path.join(dir, '.memwiki', 'audit.jsonl'), 'fixture-only')
  await git(dir, 'add', '-f', '.memwiki/audit.jsonl')
  assert.equal((await wiki.sync()).pushed, false)
  assert.equal((await versionControl(dir)).activity?.outcome, 'private-files')
  assert.equal((await git(remote, 'for-each-ref')).stdout, '')

  // The private file exists only in a merge's tree, never in the two parents or the current index.
  const head = (await git(dir, 'rev-parse', 'HEAD')).stdout.trim()
  const cleanTree = (await git(dir, 'rev-parse', 'HEAD^{tree}')).stdout.trim()
  const privateTree = (await git(dir, 'write-tree')).stdout.trim()
  const commitTree = async (tree: string, ...parents: string[]) => (await git(dir,
    '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit-tree', tree,
    ...parents.flatMap(parent => ['-p', parent]), '-m', 'Synthetic tree for privacy regression',
  )).stdout.trim()
  const side = await commitTree(cleanTree, head)
  const merge = await commitTree(privateTree, head, side)
  const clean = await commitTree(cleanTree, merge)
  await git(dir, 'reset', '--mixed', clean)
  assert.doesNotMatch((await git(dir, 'ls-files')).stdout, /audit\.jsonl/)
  assert.equal((await wiki.sync()).pushed, false)
  assert.equal((await versionControl(dir)).activity?.outcome, 'private-files')
  assert.equal((await git(remote, 'for-each-ref')).stdout, '')
})

test('manual sync surfaces a conflict reapplying local edits and does not report success', async t => {
  const dir = await temporary(t)
  const remote = await temporary(t)
  const peer = await temporary(t)
  const commit = (cwd: string, message: string) => git(cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', message)
  await initVault(dir, { git: true })
  await git(remote, 'init', '--bare', '--initial-branch=main')
  await writeFile(path.join(dir, 'topics', 'note.md'), 'Original note.\n')
  await git(dir, 'add', 'topics/note.md')
  await commit(dir, 'Add common note')
  await git(dir, 'remote', 'add', 'origin', remote)
  await git(dir, 'push', '-u', 'origin', 'HEAD')
  await git(peer, 'clone', remote, '.')
  await writeFile(path.join(peer, 'topics', 'note.md'), 'Edit on the remote.\n')
  await git(peer, 'add', 'topics/note.md')
  await commit(peer, 'Change the remote note')
  await git(peer, 'push')
  await writeFile(path.join(dir, 'topics', 'note.md'), 'Unsaved local edit.\n')
  const wiki = await Memwiki.open(await resolveConfig({ dir, env: {} }), { watch: false })
  t.after(() => wiki.close())
  const result = await wiki.sync()
  assert.equal(result.pushed, false)
  assert.deepEqual(result.conflicts, ['topics/note.md'])
  assert.equal((await versionControl(dir)).activity?.outcome, 'conflict')
  const conflicted = await readFile(path.join(dir, 'topics', 'note.md'), 'utf8')
  assert.match(conflicted, /Edit on the remote\./)
  assert.match(conflicted, /Unsaved local edit\./)
})

test('a failed remote edit preserves its fetch URL and automatic push preference', async (t) => {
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

test('Auriga imports credential ciphertext and audit once and retains access after Vault changes', async t => {
  const home = await temporary(t)
  const data = path.join(home, 'data')
  const env = { AURIGA_MEMWIKI_HOME: data }
  const oldFile = path.join(home, '.memwiki', 'secrets.json')
  const protector = process.platform === 'win32' ? new DpapiProtector() : plainProtector
  const legacy = new SecretStore({ file: oldFile, protector })
  const name = 'example-test'
  const value = 'fixture-only-value'
  await legacy.set(name, value, '本机测试', { agent: 'test' })
  const options = { home, env, protector }
  const dir = (await resolveConfig(options)).dir
  const store = await openSecretStore({ ...options, vaultDir: dir })
  assert.equal(store.file, path.join(data, 'memwiki-private', 'secrets.json'))
  assert.deepEqual(await readFile(store.file), await readFile(legacy.file))
  assert.deepEqual(await store.accessLog(), await legacy.accessLog())
  const external = path.join(home, 'external')
  await initVault(external)
  const reused = await openSecretStore({ ...options, vaultDir: external })
  assert.equal(await reused.get(name, { ...ctx, purpose: '迁移后解密回归' }), value)
  assert.equal((await legacy.accessLog()).length, 1)
  assert.equal((await reused.accessLog()).length, 2)
  await assert.rejects((await openSecretStore({ ...options, file: path.join(dir, 'secrets.json'), vaultDir: dir })).list(), code('OUT_OF_VAULT'))
})
