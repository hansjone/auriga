import React, { useEffect, useRef, useState, type CSSProperties } from 'react'
import type { MemwikiSettingsCardProps } from './context.ts'
import type { ConfigView, VaultStatus } from '../dsh/protocol.ts'
import type { LintIssue } from '../types.ts'
import type { SecretAccess, SecretMeta } from '../secrets/store.ts'
import { SecretRevealController, copySecretTemporarily, type RevealState } from './secret-reveal.ts'
import { zh } from './locales.ts'

export type { MemwikiSettingsFace, MemwikiSettingsCardProps } from './context.ts'
const field: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 8, padding: '14px 0', borderTop: '1px solid var(--dsw-alias-border-l2)' }
const input: CSSProperties = { height: 34, borderRadius: 8, border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-3)', color: 'var(--dsw-alias-label-primary)', padding: '0 12px', fontSize: 13 }
const button: CSSProperties = { border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 8, padding: '6px 16px', background: 'var(--dsw-alias-bg-layer-3)', color: 'var(--dsw-alias-label-primary)', cursor: 'pointer', fontSize: 13 }
const hint: CSSProperties = { color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, margin: 0, lineHeight: 1.5 }
const actions: CSSProperties = { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }
const versionLabels = {
  unavailable: '未检测到 Git', disabled: '未启用版本管理', parent: '当前目录位于另一个 Git 仓库内',
  local: '本地版本管理已启用', remote: '已配置 Git 远程', error: '无法读取 Git 状态',
}
const operationLabels = { init: '初始化', commit: '提交', push: '自动推送', sync: '同步' }
const outcomeLabels = { ok: '成功', failed: '失败，请检查 Git 配置和远程地址', conflict: '遇到冲突', denied: '认证或访问被拒绝', timeout: '超时，请检查网络', offline: '失败，无法连接远程', sensitive: '已阻止，页面含疑似凭据', 'private-files': '已停止，Git 索引或历史含有本机私有文件' }

/** Desktop settings section; password inputs are write-only and cleared on every attempt. */
export function MemwikiSettingsCard({ api }: MemwikiSettingsCardProps) {
  const [config, setConfig] = useState<ConfigView>()
  const [status, setStatus] = useState<VaultStatus>()
  const [dirInput, setDirInput] = useState<string>()
  const [remoteInput, setRemoteInput] = useState<string>()
  const [history, setHistory] = useState<{ id: string; author: string; at: string; summary: string }[]>()
  const [removeRemote, setRemoveRemote] = useState(false)
  const [entries, setEntries] = useState<SecretMeta[]>([])
  const [protection, setProtection] = useState('')
  const [issues, setIssues] = useState<LintIssue[]>()
  const [log, setLog] = useState<SecretAccess[]>()
  const [reveal, setReveal] = useState<RevealState>({ kind: 'hidden' })
  const revealController = useRef<SecretRevealController>()
  const section = useRef<HTMLElement>(null)
  const [name, setName] = useState(''), [scope, setScope] = useState(''), [value, setValue] = useState('')
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState('')
  const loadSecrets = async () => { const data = await api.secrets(); setEntries(data.entries); setProtection(data.protection) }
  useEffect(() => {
    const controller = new SecretRevealController(setReveal)
    revealController.current = controller
    const hide = () => controller.hide()
    const visibility = () => { if (document.hidden) hide() }
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !section.current?.contains(event.target)) hide() }
    window.addEventListener('blur', hide)
    window.addEventListener('pagehide', hide)
    document.addEventListener('visibilitychange', visibility)
    document.addEventListener('pointerdown', outside, true)
    // Clear on section teardown, including keyboard/programmatic settings navigation.
    return () => {
      controller.dispose(); revealController.current = undefined
      window.removeEventListener('blur', hide)
      window.removeEventListener('pagehide', hide)
      document.removeEventListener('visibilitychange', visibility)
      document.removeEventListener('pointerdown', outside, true)
    }
  }, [api])
  useEffect(() => {
    let active = true
    Promise.all([api.config(), api.status()]).then(([c, s]) => {
      if (!active) return
      setConfig(c); setStatus(s)
    }).catch(() => { if (active) setError('读取失败，请检查插件配置后重试') })
    api.secrets().then(secrets => { if (active) { setEntries(secrets.entries); setProtection(secrets.protection) } })
      .catch(() => { if (active) setProtection('error') })
    return () => { active = false }
  }, [api])
  const run = async (action: () => Promise<void>) => {
    setBusy(true); setError(''); setMessage('')
    try { await action() } catch (error) { setError(error instanceof Error ? error.message : '操作失败，请稍后重试') }
    finally { setBusy(false) }
  }
  const saveLocation = async (next: { dir?: string; useDefault?: boolean }) => {
    setConfig(await api.save(next)); setStatus(await api.status()); setIssues(undefined); setDirInput(undefined); setRemoteInput(undefined); setHistory(undefined); setRemoveRemote(false)
  }
  const changeVersion = async (action: 'init' | 'remote' | 'removeRemote' | 'sync') => {
    try {
      const result = await api.version(action, action === 'remote' ? remoteInput : undefined)
      if (action === 'remote') setRemoteInput(undefined)
      if (action === 'removeRemote') setRemoveRemote(false)
      if (result.sync?.pushed) setMessage('同步完成')
      else if (result.sync?.conflicts?.length) setError(`请处理冲突文件 ${result.sync.conflicts.join('、')}`)
      else if (result.sync?.pulled) setMessage('已拉取远程更新，推送未完成')
    } finally {
      const [currentConfig, currentStatus] = await Promise.all([api.config(), api.status()])
      setConfig(currentConfig); setStatus(currentStatus)
    }
  }
  const version = status?.version
  return <section ref={section} aria-label="记忆库" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) revealController.current?.hide() }} style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '4px 4px 24px', color: 'var(--dsw-alias-label-primary, #1f2329)', fontSize: 13 }}>
    <h2 style={{ margin: 0, fontSize: 20, lineHeight: '28px' }}>记忆库</h2>
    {error && <p role="alert" style={{ color: 'var(--dsw-alias-label-error, #c33)' }}>{error}</p>}
    {message && <p role="status">{message}</p>}
    {!config ? !error && <p style={hint}>正在读取配置…</p> : <div style={field}>
      <strong>当前目录</strong>
      <code style={{ overflowWrap: 'anywhere' }}>{config.effectiveDir}</code>
      {config.overridden && <p style={hint}>当前目录由 MEMWIKI_DIR 环境变量指定。</p>}
      <div style={actions}>
        <button style={button} disabled={busy || config.overridden} onClick={() => {
          if (!config.canPick) { setDirInput(config.effectiveDir); return }
          void run(async () => { const { dir } = await api.location('pick'); if (dir) setDirInput(dir) })
        }}>选择目录</button>
        {config.canPick && !config.overridden && <button style={button} disabled={busy} onClick={() => setDirInput(config.effectiveDir)}>输入路径</button>}
        {config.canOpen && <button style={button} disabled={busy} onClick={() => void run(async () => { await api.location('open') })}>打开目录</button>}
        {config.effectiveDir !== config.defaultDir && <button style={button} disabled={busy || config.overridden} title={config.defaultDir} onClick={() => void run(() => saveLocation({ useDefault: true }))}>恢复默认目录</button>}
      </div>
      {dirInput !== undefined && <>
        <label htmlFor="memwiki-dir">Markdown 或 Obsidian 目录</label>
        <input id="memwiki-dir" style={input} value={dirInput} disabled={busy} onChange={e => setDirInput(e.target.value)} />
        <div style={actions}>
          <button style={button} disabled={busy || !dirInput.trim()} onClick={() => void run(() => saveLocation({ dir: dirInput }))}>使用此目录</button>
          <button style={button} disabled={busy} onClick={() => setDirInput(undefined)}>取消</button>
        </div>
      </>}
    </div>}
    <div style={field}>
      <strong>库状态</strong>
      {status && <><p style={{ margin: 0 }}>{status.valid ? `${status.pages} 页 · 收件箱 ${status.inbox} 条` : status.error}</p>
        <strong>最近 5 条变更</strong>{status.recent.length ? <ul>{status.recent.map((e, i) => <li key={i}>{e.at} [{e.agent}] {e.action} {e.page}：{e.reason}</li>)}</ul> : <p style={hint}>暂无变更</p>}</>}
      <div style={actions}><button style={button} disabled={busy} onClick={() => void run(async () => {
        const [currentConfig, currentStatus] = await Promise.all([api.config(), api.status()]); setConfig(currentConfig); setStatus(currentStatus)
      })}>刷新状态</button><button style={button} disabled={busy || !status?.valid} onClick={() => void run(async () => setIssues((await api.health()).issues))}>体检</button></div>
      {issues && (issues.length ? <ul>{issues.map((e, i) => <li key={i}>[{e.code}] {e.page} {e.message}</li>)}</ul> : <p style={hint}>体检通过，无问题。</p>)}
      <p style={hint}>体检只读，不修复。</p>
    </div>
    <div style={field}>
      <strong>版本管理</strong>
      {version && <p style={{ margin: 0 }}>{versionLabels[version.state]}</p>}
      {version?.initializing && <p role="status" style={hint}>初始 Git 提交待完成，记忆库仍可使用。</p>}
      {version?.activity && <p role="status" style={hint}>
        最近一次{operationLabels[version.activity.action]}{outcomeLabels[version.activity.outcome]}
      </p>}
      {status?.valid && version?.state === 'disabled' && <div>
        <button style={button} disabled={busy} onClick={() => void run(() => changeVersion('init'))}>启用本地版本管理</button>
      </div>}
      {status?.valid && status.git && <>
        <div style={actions}>
          <label><input type="checkbox" checked={config?.autoCommit ?? false} disabled={busy || !config || config.commitOverridden}
            onChange={e => void run(async () => setConfig(await api.save({ autoCommit: e.target.checked })))} />自动提交</label>
          <button style={button} disabled={busy} onClick={() => void run(async () => setHistory(history ? undefined : (await api.history()).history))}>{history ? '收起版本历史' : '查看版本历史'}</button>
        </div>
        {history && (history.length ? <ul>{history.map(entry => <li key={entry.id}>{entry.summary} · {entry.author} · {entry.at}</li>)}</ul> : <p style={hint}>暂无提交</p>)}
        <p style={hint}>{status.remote ? '远程已配置' : '远程未配置'}</p>
        {remoteInput === undefined ? <div style={actions}>
          <button style={button} disabled={busy} onClick={() => setRemoteInput('')}>{status.remote ? '修改远程地址' : '配置远程仓库'}</button>
          {status.remote && <button style={button} disabled={busy} onClick={() => setRemoveRemote(true)}>解除远程</button>}
        </div> : <>
          <label htmlFor="memwiki-remote">Git 远程地址</label>
          <input id="memwiki-remote" style={input} value={remoteInput} disabled={busy} onChange={e => setRemoteInput(e.target.value)} />
          <p style={hint}>同步会将记忆内容发送到此地址，建议使用私有仓库。</p>
          <div style={actions}>
            <button style={button} disabled={busy || !remoteInput.trim()} onClick={() => void run(() => changeVersion('remote'))}>保存远程地址</button>
            <button style={button} disabled={busy} onClick={() => setRemoteInput(undefined)}>取消</button>
          </div>
        </>}
        {removeRemote && <div style={actions}>
          <button style={button} disabled={busy} onClick={() => void run(() => changeVersion('removeRemote'))}>确认解除</button>
          <button style={button} disabled={busy} onClick={() => setRemoveRemote(false)}>取消</button>
        </div>}
      </>}
      {status?.valid && version?.state === 'remote' && <div style={actions}>
        <button style={button} disabled={busy} onClick={() => void run(() => changeVersion('sync'))}>立即同步</button>
        <label><input type="checkbox" checked={config?.autoPush ?? false} disabled={busy || !config || config.pushOverridden}
          onChange={e => { const autoPush = e.target.checked; void run(async () => setConfig(await api.save({ autoPush }))) }} /> 自动推送</label>
      </div>}
      {status?.remote && version?.lastSync && version.lastSync.at !== version.activity?.at &&
        <p style={hint}>最近{operationLabels[version.lastSync.action]}{outcomeLabels[version.lastSync.outcome]} · {version.lastSync.at}</p>}
      {version?.runtime?.version && <details><summary>Git 运行时</summary>
        <p style={hint}>{version.runtime.source === 'bundled' ? 'Auriga 内置' : version.runtime.source === 'override' ? '用户指定' : '系统 Git'} · {version.runtime.version}</p>
        <code style={{ overflowWrap: 'anywhere' }}>{version.runtime.path}</code>
      </details>}
    </div>
    <div style={field}>
      <strong>凭据库</strong><p style={hint}>{zh['secrets.hint']}</p>
      <p style={hint}>{protection === 'dpapi' ? 'Windows DPAPI：绑定当前用户，不能跨机器同步。' : protection === 'plain' ? '当前平台为明文文件存储，以 0600 文件权限保护。' : protection === 'error' ? '无法读取本机凭据库，请检查配置或文件权限。' : '正在读取保护方式…'}</p>
      {entries.length ? <table style={{ width: '100%', textAlign: 'left', borderCollapse: 'collapse' }}><thead><tr><th>名字</th><th>用途</th><th>更新时间</th><th>操作</th></tr></thead><tbody>{entries.map(e => {
        const secret = reveal.kind === 'revealed' && reveal.secret.name === e.name ? reveal.secret : undefined
        const selected = !!secret || (reveal.kind === 'loading' && reveal.name === e.name)
        return <tr key={e.name}><td>{e.name}</td><td>{e.scope}</td><td>{e.updated}</td><td>
          <div style={{ display: 'flex', gap: 8 }}>
            <button style={button} disabled={busy && !selected} onClick={() => {
              const controller = revealController.current
              if (!controller) return
              if (selected) { controller.hide(); return }
              void run(async () => {
                await controller.reveal(e.name, name => api.reveal(name))
                if (log && revealController.current === controller) setLog(await api.log())
              })
            }}>{selected ? zh['secrets.hide'] : zh['secrets.reveal']}</button>
            {secret && <button style={button} disabled={busy} title={zh['secrets.copyHint']} onClick={() => void run(async () => {
              await copySecretTemporarily(secret.value, navigator.clipboard)
              setMessage(zh['secrets.copied'])
            })}>{zh['secrets.copy']}</button>}
            <button style={button} disabled={busy} onClick={() => { if (window.confirm(`删除凭据 ${e.name}？不可恢复。`)) {
              revealController.current?.hide()
              void run(async () => { await api.delete(e.name); await loadSecrets(); if (log) setLog(await api.log()) })
            } }}>删除</button>
          </div>
          {secret && <code style={{ display: 'block', fontFamily: 'monospace', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', marginTop: 8 }}>{secret.value}</code>}
        </td></tr>
      })}</tbody></table> : <p style={hint}>暂无凭据</p>}
      <label htmlFor="memwiki-secret-name">名字（2–64 位，小写字母、数字、点、下划线、连字符）</label><input id="memwiki-secret-name" style={input} value={name} disabled={busy} onChange={e => setName(e.target.value)} />
      <label htmlFor="memwiki-secret-scope">用途</label><input id="memwiki-secret-scope" style={input} value={scope} disabled={busy} placeholder="仅用于 localhost 开发实例" onChange={e => setScope(e.target.value)} />
      <label htmlFor="memwiki-secret-value">密码</label><input id="memwiki-secret-value" type="password" autoComplete="new-password" style={input} value={value} disabled={busy} onChange={e => setValue(e.target.value)} />
      <div style={{ display: 'flex', gap: 10 }}><button style={button} disabled={busy || !name || !scope.trim() || !value} onClick={() => {
        if (entries.some(e => e.name === name) && !window.confirm(`凭据 ${name} 已存在，覆盖？`)) return
        const password = value; setValue('')
        revealController.current?.hide()
        void run(async () => { await api.set(name, scope, password); setName(''); setScope(''); await loadSecrets(); if (log) setLog(await api.log()); setMessage('凭据已保存') })
      }}>新增 / 更新</button><button style={button} disabled={busy} onClick={() => void run(async () => setLog(await api.log()))}>查看访问日志</button></div>
      {log && (log.length ? <ul>{log.map((e, i) => <li key={i}>{e.at} [{e.agent}] {e.action} {e.name}：{e.purpose}</li>)}</ul> : <p style={hint}>暂无访问日志</p>)}
    </div>
  </section>
}
