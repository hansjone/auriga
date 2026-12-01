import assert from 'node:assert/strict'
import { unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { computeRev } from '../src/core/page.ts'
import { watchVault } from '../src/watch.ts'
import { temporary } from './helpers.ts'

test('an external save inside the own-write window still refreshes and commits once', async t => {
  const dir = await temporary(t)
  const rel = 'page.md'
  const file = path.join(dir, rel)
  const own = '# Saved by the agent\n'
  const refreshes: string[][] = []
  const commits: string[][] = []
  const setTimer = globalThis.setTimeout
  t.mock.timers.enable({ apis: ['Date'] })
  t.mock.method(globalThis, 'setTimeout', (callback: () => void, ms?: number) =>
    setTimer(callback, ms === 60_000 ? 600 : ms),
  )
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
