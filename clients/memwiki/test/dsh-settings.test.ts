import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { initVault } from '../src/core/vault.ts'
import { Store } from '../src/core/store.ts'
import { appendLog } from '../src/core/log.ts'
import { SecretStore } from '../src/secrets/store.ts'
import { plainProtector } from '../src/secrets/protector.ts'
import { MemwikiSettingsService } from '../src/dsh/service.ts'
import { API } from '../src/dsh/protocol.ts'
import { memoryMcpConfig, memoryRejection } from '../src/dsh/host.ts'
import { allowedRequest, handleSettingsRequest, makeRoutes } from '../src/dsh/routes.ts'
import { readDshConfig, writeDshConfig, dshConfigFile, vaultKey } from '../src/dsh/config-store.ts'
import { temporary, config, code } from './helpers.ts'

test('memory routes require a live DSH owner and preserve admission failures', () => {
  for (const rejection of [401, 403, 503] as const)
    assert.equal(memoryRejection({ rejection }), rejection)
  const abort = new AbortController()
  const admission = (kind: string) => ({ peer: { principal: { kind }, signal: abort.signal } }) as Parameters<typeof memoryRejection>[0]
  assert.equal(memoryRejection(admission('member')), 403)
  assert.equal(memoryRejection(admission('owner')), undefined)
  abort.abort()
  assert.equal(memoryRejection(admission('owner')), 403)
})

test('settings config read/write is atomic, validated and respects environment override', async t => {
  const home = await temporary(t)
  const file = dshConfigFile(home)
  const service = new MemwikiSettingsService({ home, env: {} })
  assert.equal((await service.config()).dir, path.join(home, '.dsh', 'memwiki'))
  const dir = path.join(home, 'vault')
  await initVault(dir)
  const saved = await handleSettingsRequest(service, 'PUT', API.config, { dir, autoPush: false })
  assert.equal(saved.status, 200)
  const preferences = { dir, autoPushByDir: { [await vaultKey(dir)]: false } }
  assert.deepEqual(await readDshConfig(file), preferences)
  assert.equal((await service.config()).autoPush, false)
  const overridden = new MemwikiSettingsService({ home, env: { MEMWIKI_DIR: path.join(home, 'override') } })
  const view = await overridden.config()
  assert.equal(view.dir, dir)
  assert.equal(view.effectiveDir, path.join(home, 'override'))
  assert.equal(view.overridden, true)
  const bad = await handleSettingsRequest(service, 'PUT', API.config, { dir: 42, autoPush: 'true' })
  assert.equal(bad.status, 400)
  assert.deepEqual(await readDshConfig(file), preferences)
  assert.ok(!(await readdir(path.dirname(file))).some(name => name.endsWith('.tmp')))
  await writeFile(file, '{broken')
  await assert.rejects(readDshConfig(file), code('INVALID_META'))
  await assert.rejects(writeDshConfig({ dir: '' }, file), code('INVALID_META'))
})

test('settings status and health read pages/inbox/recent changes without writing indexes or locks', async t => {
  const home = await temporary(t)
  const dir = path.join(home, 'vault')
  await initVault(dir, { git: false })
  await writeDshConfig({ dir, autoPush: false }, dshConfigFile(home))
  const store = new Store(config(dir))
  await store.write({ kind: 'create', id: 'topics/test', meta: { title: '测试', summary: '状态测试' }, body: '[[missing-target]]\n' }, { agent: 'test', reason: 'setup' })
  await store.write({ kind: 'create', id: 'inbox/2026-10', meta: { title: '收件箱', summary: '两条', type: 'inbox' }, body: '- 2026-10-14 第一条\n- 2026-10-14 第二条\n' }, { agent: 'test', reason: 'setup' })
  for (let i = 0; i < 7; i++) await appendLog(dir, { at: `2026-10-14T10:0${i}:00+08:00`, action: '更新', agent: 'test', page: 'topics/test', reason: `变更 ${i}` })
  const before = await readdir(dir, { recursive: true })
  const service = new MemwikiSettingsService({ home, env: {} })
  const status = await service.status()
  assert.equal(status.valid, true)
  assert.equal(status.pages, 2)
  assert.equal(status.inbox, 2)
  assert.equal(status.git, false)
  assert.equal(status.remote, false)
  assert.equal(status.recent.length, 5)
  assert.equal(status.recent[0].reason, '变更 6')
  assert.ok((await service.health()).issues.some(i => i.code === 'broken_link'))
  assert.deepEqual(await readdir(dir, { recursive: true }), before)
  assert.ok(!before.includes('index.md'))
  const invalid = new MemwikiSettingsService({ home, env: { MEMWIKI_DIR: path.join(home, 'not-a-vault') } })
  assert.equal((await invalid.status()).valid, false)
  assert.equal((await handleSettingsRequest(invalid, 'POST', API.lint)).status, 400)
})

test('settings credential list/write/delete/log routes never return values, including injected exceptions', async t => {
  const home = await temporary(t)
  const secrets = new SecretStore({ file: path.join(home, 'private', 'secrets.json'), protector: plainProtector })
  const service = new MemwikiSettingsService({ home, env: {}, secrets })
  const value = 'settings-PASSWORD-NEVER-RETURN'
  const set = await handleSettingsRequest(service, 'POST', API.secrets, { name: 'test-admin', scope: '仅 localhost', value })
  assert.equal(set.status, 200)
  const list = await handleSettingsRequest(service, 'GET', API.secrets)
  assert.equal(list.status, 200)
  assert.match(JSON.stringify(list.body), /test-admin/)
  assert.ok(!JSON.stringify(list.body).includes('"value"'))
  assert.equal((await handleSettingsRequest(service, 'GET', API.secrets + '/get')).status, 405)
  const log = await handleSettingsRequest(service, 'GET', API.accessLog)
  assert.equal(log.status, 200)
  const bad = await handleSettingsRequest(service, 'POST', API.secrets, { name: value, scope: '仅测试', value })
  assert.equal(bad.status, 400)
  const deleted = await handleSettingsRequest(service, 'DELETE', API.secrets, { name: 'test-admin' })
  assert.equal(deleted.status, 200)
  const missing = await handleSettingsRequest(service, 'DELETE', API.secrets, { name: 'test-admin' })
  assert.equal(missing.status, 404)
  for (const response of [set, list, log, bad, deleted, missing]) assert.ok(!JSON.stringify(response).includes(value))
  assert.equal((await handleSettingsRequest(service, 'GET', API.accessLog, {}, -1)).status, 400)
  const failing = new SecretStore({ file: secrets.file, protector: { kind: 'plain', async protect() { throw new Error(value) }, async unprotect() { throw new Error(value) } } })
  const exception = await handleSettingsRequest(new MemwikiSettingsService({ home, env: {}, secrets: failing }), 'POST', API.secrets, { name: 'test-admin', scope: '仅测试', value })
  assert.equal(exception.status, 400)
  assert.ok(!JSON.stringify(exception).includes(value))
})

test('settings reveal returns value and scope and audits every view without logging the value', async t => {
  const home = await temporary(t)
  const secrets = new SecretStore({ file: path.join(home, 'private', 'secrets.json'), protector: plainProtector })
  const service = new MemwikiSettingsService({ home, env: {}, secrets })
  const value = 'reveal-test-password'
  await service.setSecret({ name: 'test-admin', scope: '仅 localhost', value })
  const before = (await service.accessLog()).entries.length
  for (let i = 0; i < 2; i++) {
    const revealed = await handleSettingsRequest(service, 'POST', API.reveal, { name: 'test-admin', agent: 'other', purpose: 'other' })
    assert.equal(revealed.status, 200)
    assert.deepEqual(revealed.body, { name: 'test-admin', scope: '仅 localhost', value })
  }
  const log = await service.accessLog()
  assert.equal(log.entries.length, before + 2)
  for (const entry of log.entries.slice(0, 2)) {
    assert.equal(entry.agent, 'human')
    assert.equal(entry.purpose, 'DSH 设置页查看')
    assert.equal(entry.action, 'get')
    assert.equal(entry.name, 'test-admin')
  }
  assert.ok(!JSON.stringify(log).includes(value))
  assert.ok(!(await readFile(secrets.logFile, 'utf8')).includes(value))
  const missing = await handleSettingsRequest(service, 'POST', API.reveal, { name: 'missing-admin' })
  assert.equal(missing.status, 404)
  assert.deepEqual(missing.body, { code: 'NOT_FOUND', error: '操作失败，请检查参数、配置和文件权限' })
  for (const body of [{}, { name: 42 }, { name: value + 'INVALID' }]) {
    const invalid = await handleSettingsRequest(service, 'POST', API.reveal, body)
    assert.equal(invalid.status, 400)
    assert.ok(!JSON.stringify(invalid).includes(value))
  }
  const failing = new SecretStore({ file: secrets.file, protector: { kind: 'plain', async protect() { return value }, async unprotect() { throw new Error(value) } } })
  const exception = await handleSettingsRequest(new MemwikiSettingsService({ home, env: {}, secrets: failing }), 'POST', API.reveal, { name: 'test-admin' })
  assert.equal(exception.status, 400)
  assert.ok(!JSON.stringify(exception).includes(value))
  for (const response of [await service.listSecrets(), await service.accessLog(), await service.setSecret({ name: 'test-admin', scope: '仅 localhost', value }), await service.deleteSecret({ name: 'test-admin' })]) {
    assert.ok(!JSON.stringify(response).includes(value))
    assert.ok(!JSON.stringify(response).includes('"value"'))
  }
})

test('reveal HTTP handler accepts only local same-origin POST and always responds no-store', async t => {
  const home = await temporary(t)
  const secrets = new SecretStore({ file: path.join(home, 'private', 'secrets.json'), protector: plainProtector })
  const service = new MemwikiSettingsService({ home, env: {}, secrets })
  await service.setSecret({ name: 'test-admin', scope: '仅测试', value: 'http-reveal-password' })
  const route = makeRoutes(service).find(r => r.path === API.reveal)!
  const request = async (method: string, address = '127.0.0.1', headers: IncomingMessage['headers'] = { host: 'localhost:123', origin: 'http://localhost:123' }, raw = JSON.stringify({ name: 'test-admin' })) => {
    const req = Object.assign(Readable.from([raw]), { method, url: API.reveal, headers, socket: { remoteAddress: address } }) as unknown as IncomingMessage
    const result = { status: 0, headers: {} as Record<string, string>, body: '' }
    const res = {
      writeHead(status: number, headers: Record<string, string>) { result.status = status; result.headers = headers },
      end(body: string) { result.body = body },
    } as unknown as ServerResponse
    await route.handler(req, res)
    assert.equal(result.headers['cache-control'], 'no-store')
    return result
  }
  const before = (await service.accessLog()).entries.length
  for (const method of ['GET', 'PUT', 'DELETE', 'HEAD', 'OPTIONS']) assert.equal((await request(method)).status, 405)
  assert.equal((await request('POST', '192.0.2.10')).status, 403)
  assert.equal((await request('POST', '127.0.0.1', { host: 'localhost:123', origin: 'https://evil.example' })).status, 403)
  assert.equal((await request('POST', '127.0.0.1', { 'sec-fetch-site': 'cross-site' })).status, 403)
  assert.equal((await request('POST', '127.0.0.1', undefined, '{bad-json')).status, 400)
  assert.equal((await service.accessLog()).entries.length, before)
  const revealed = await request('POST')
  assert.equal(revealed.status, 200)
  assert.deepEqual(JSON.parse(revealed.body), { name: 'test-admin', scope: '仅测试', value: 'http-reveal-password' })
  assert.equal((await service.accessLog()).entries.length, before + 1)
})

test('settings request guard rejects cross-origin and non-loopback requests', () => {
  assert.equal(allowedRequest('127.0.0.1', { host: 'localhost:123', origin: 'http://localhost:123' }), true)
  assert.equal(allowedRequest('::1', { host: 'dsh.example', origin: 'https://dsh.example' }), true)
  assert.equal(allowedRequest('192.0.2.10', {}), false)
  assert.equal(allowedRequest('127.0.0.1', { 'sec-fetch-site': 'cross-site' }), false)
  assert.equal(allowedRequest('127.0.0.1', { host: 'localhost', origin: 'https://evil.example' }), false)
  assert.equal(allowedRequest('127.0.0.1', { origin: 'http://localhost' }), false)
})

test('Auriga memory passes only explicit location and runtime overrides to its MCP bridge', async t => {
  const home = await temporary(t)
  assert.deepEqual(memoryMcpConfig({}).env, { MEMWIKI_AGENT: 'dsh' })
  const data = path.join(home, 'auriga-data')
  const external = path.join(home, '外部 Vault')
  const runtime = path.join(home, 'runtime', 'git')
  const mcp = memoryMcpConfig({
    DSH_HOME: data, AURIGA_MEMWIKI_HOME: data, MEMWIKI_DIR: external,
    AURIGA_GIT_RUNTIME: runtime, MEMWIKI_AGENT: 'other', UNRELATED: 'ignored',
  })
  assert.equal(mcp.command, process.execPath)
  assert.equal(path.basename(mcp.args[0]), 'cli.js')
  assert.equal(mcp.args[1], 'serve')
  assert.deepEqual(mcp.env, {
    DSH_HOME: data, AURIGA_MEMWIKI_HOME: data, MEMWIKI_DIR: external,
    AURIGA_GIT_RUNTIME: runtime, MEMWIKI_AGENT: 'dsh',
  })
})

test('health skips uncommitted warning when autoCommit is explicitly disabled', async t => {
  const home = await temporary(t)
  const dir = path.join(home, 'vault')
  await initVault(dir, { git: true })
  const service = new MemwikiSettingsService({ home, env: {} })
  await service.saveConfig({ dir })
  await writeFile(path.join(dir, 'topics', 'dirty.md'), '---\ntitle: Dirty\nsummary: Uncommitted\ntype: topic\nstatus: active\ntags: []\naliases: []\ncreated: 2026-10-14\nupdated: 2026-10-14T10:00:00+08:00\nupdated_by: test\n---\nbody\n')
  assert.ok((await service.health()).issues.some(i => i.code === 'uncommitted'))
  await service.saveConfig({ autoCommit: false })
  assert.equal((await service.health()).issues.some(i => i.code === 'uncommitted'), false)
})
