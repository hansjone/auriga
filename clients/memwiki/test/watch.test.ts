import assert from 'node:assert/strict'
import { readFile, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { desktopGit } from '../../installer/runtime/git-runtime.mjs'
import { computeRev } from '../src/core/page.ts'
import { initVault } from '../src/core/vault.ts'
import { Memwiki } from '../src/memwiki.ts'
import { watchVault } from '../src/watch.ts'
import { config, temporary } from './helpers.ts'

function expediteExternalCommit(t: TestContext) {
  const setTimer = globalThis.setTimeout
  t.mock.timers.enable({ apis: ['Date'] })
  t.mock.method(globalThis, 'setTimeout', (callback: () => void, ms?: number) =>
    setTimer(callback, ms === 60_000 ? 600 : ms),
  )
}

test('an external save inside the own-write window still refreshes and commits once', async t => {
  const dir = await temporary(t)
  const rel = 'page.md'
  const file = path.join(dir, rel)
  const own = '# Saved by the agent\n'
  const refreshes: string[][] = []
  const commits: string[][] = []
  expediteExternalCommit(t)
  const watcher = watchVault(dir, {
    onExternalChange(paths) { refreshes.push(paths) },
    onExternalCommit(paths) { commits.push(paths) },
  })
  t.after(() => watcher.close())
  watcher.noteWrite(rel, computeRev(own))
  await writeFile(file, own)
  await delay(750)
  assert.deepEqual(refreshes, [])
  assert.deepEqual(commits, [])
  await writeFile(file, '# Saved by an external editor\n')
  for (let attempt = 0; attempt < 30 && !commits.length; attempt++) await delay(100)
  assert.deepEqual(refreshes, [[rel]])
  assert.deepEqual(commits, [[rel]])

  watcher.noteWrite(rel, null)
  await unlink(file)
  await delay(750)
  assert.deepEqual(refreshes, [[rel]])
  assert.deepEqual(commits, [[rel]])
  await writeFile(file, '# Recreated by an external editor\n')
  for (let attempt = 0; attempt < 30 && commits.length < 2; attempt++) await delay(100)
  assert.deepEqual(refreshes, [[rel], [rel]])
  assert.deepEqual(commits, [[rel], [rel]])
})

test('an external save using the old spelling after a case-only move reaches Git', { skip: process.platform !== 'linux' }, async t => {
  const dir = await temporary(t)
  await initVault(dir, { git: true })
  expediteExternalCommit(t)
  const wiki = await Memwiki.open({ ...config(dir), git: { autoCommit: true, autoPush: false } })
  t.after(() => wiki.close())
  const ctx = { agent: 'test', reason: 'case-only move fixture' }
  const oldId = 'topics/Capital'
  const newId = 'topics/capital'
  const previous = path.join(dir, oldId + '.md')
  const external = '# External contents saved under the previous spelling\n'
  await wiki.write({
    kind: 'create', id: oldId, body: '# Original contents\n',
    meta: { title: 'Capital', summary: 'Original page' },
  }, ctx)
  await wiki.move(oldId, newId, ctx)
  await assert.rejects(stat(previous), { code: 'ENOENT' })
  await delay(750)
  await writeFile(previous, external)
  const tracked = async () => desktopGit.run(['show', 'HEAD:' + oldId + '.md'], { cwd: dir, repository: true }).catch(() => '')
  let saved = ''
  for (let attempt = 0; attempt < 30 && saved !== external; attempt++) {
    await delay(100)
    saved = await tracked()
  }
  assert.equal(saved, external)
  assert.match(await desktopGit.run(['log', '-1', '--format=%s'], { cwd: dir, repository: true }), /\[external\]/)
})

test('incremental external add and delete refresh both search index and index.md', async t => {
  const dir = await temporary(t)
  await initVault(dir, { git: false })
  const wiki = await Memwiki.open({ ...config(dir), git: { autoCommit: false, autoPush: false } })
  t.after(() => wiki.close())
  const extFile = path.join(dir, 'topics', 'external-note.md')
  await writeFile(extFile,
    '---\ntitle: 外部新增页\nsummary: 外部编辑器创建的页面\ntype: topic\nstatus: active\ntags: []\naliases: []\ncreated: 2026-10-14\nupdated: 2026-10-14T10:00:00+08:00\nupdated_by: human\n---\n外部内容\n')
  let indexMd = ''
  for (let i = 0; i < 30; i++) {
    await delay(100)
    indexMd = await readFile(path.join(dir, 'index.md'), 'utf8')
    if (indexMd.includes('topics/external-note')) break
  }
  assert.match(indexMd, /topics\/external-note/)
  assert.ok(wiki.search({ query: '外部新增页' }).some(h => h.id === 'topics/external-note'))
  await unlink(extFile)
  for (let i = 0; i < 30; i++) {
    await delay(100)
    indexMd = await readFile(path.join(dir, 'index.md'), 'utf8')
    if (!indexMd.includes('topics/external-note')) break
  }
  assert.doesNotMatch(indexMd, /topics\/external-note/)
})
