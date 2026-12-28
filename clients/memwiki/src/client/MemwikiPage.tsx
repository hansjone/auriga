import React, { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import type { MemwikiApi } from './api.ts'
import type { ConfigView, VaultStatus } from '../dsh/protocol.ts'
import type { LintIssue } from '../types.ts'
import type { SecretAccess, SecretMeta } from '../secrets/store.ts'
import { SecretRevealController, copySecretTemporarily, type RevealState } from './secret-reveal.ts'
import { zh } from './locales.ts'

const versionLabels = {
  unavailable: '未检测到 Git',
  disabled: '未启用版本管理',
  parent: '当前目录位于另一个 Git 仓库内',
  local: '本地版本管理已启用',
  remote: '已配置 Git 远程',
  error: '无法读取 Git 状态',
}
const operationLabels = {
  init: '初始化',
  commit: '提交',
  push: '自动推送',
  sync: '同步',
}
const outcomeLabels = {
  ok: '成功',
  failed: '失败，请检查 Git 配置和远程地址',
  conflict: '遇到冲突',
  denied: '认证或访问被拒绝',
  timeout: '超时，请检查网络',
  offline: '失败，无法连接远程',
  sensitive: '已阻止，页面含疑似凭据',
  'private-files': '已停止，Git 索引或历史含有本机私有文件',
}

function Action({
  primary = false,
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { primary?: boolean }) {
  return (
    <button
      type="button"
      {...props}
      className={`auriga-setting-action${primary ? ' is-primary' : ''}${className ? ' ' + className : ''}`}
    />
  )
}

function Card({
  id,
  title,
  actions,
  children,
}: {
  id: string
  title: string
  actions?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="auriga-settings-card" aria-labelledby={id}>
      <header className="auriga-settings-card-header">
        <h3 className="auriga-settings-card-title" id={id}>
          {title}
        </h3>
        {actions && <div className="auriga-memory-actions">{actions}</div>}
      </header>
      <div className="auriga-settings-card-body">{children}</div>
    </section>
  )
}

function Row({ title, detail, actions }: { title: ReactNode; detail?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="auriga-setting-row">
      <div className="auriga-setting-row-meta">
        <div className="auriga-setting-row-copy">
          <div className="auriga-setting-row-label">{title}</div>
          {detail && <div className="auriga-setting-row-desc">{detail}</div>}
        </div>
      </div>
      {actions && <div className="auriga-setting-row-control">{actions}</div>}
    </div>
  )
}

function Toggle({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string
  checked: boolean
  disabled: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <span className="auriga-memory-toggle">
      <span aria-hidden="true">{label}</span>
      <button
        type="button"
        className="auriga-setting-switch"
        role="switch"
        aria-label={label}
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
      />
    </span>
  )
}

/** Local memory page. Password inputs are write-only and cleared on every attempt. */
export function MemwikiPage({ api, title }: { api: MemwikiApi; title: string }) {
  const [config, setConfig] = useState<ConfigView>()
  const [status, setStatus] = useState<VaultStatus>()
  const [dirInput, setDirInput] = useState<string>()
  const [remoteInput, setRemoteInput] = useState<string>()
  const [history, setHistory] = useState<{ id: string; author: string; at: string; summary: string }[]>()
  const [removeRemote, setRemoveRemote] = useState(false)
  const [entries, setEntries] = useState<SecretMeta[]>([])
  const [protection, setProtection] = useState('')
  const [editingSecret, setEditingSecret] = useState(false)
  const [issues, setIssues] = useState<LintIssue[]>()
  const [log, setLog] = useState<SecretAccess[]>()
  const [reveal, setReveal] = useState<RevealState>({ kind: 'hidden' })
  const revealController = useRef<SecretRevealController>()
  const section = useRef<HTMLElement>(null)
  const [name, setName] = useState(''),
    [scope, setScope] = useState(''),
    [value, setValue] = useState('')
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState('')
  const loadSecrets = async () => {
    const data = await api.secrets()
    setEntries(data.entries)
    setProtection(data.protection)
  }
  useEffect(() => {
    const controller = new SecretRevealController(setReveal)
    revealController.current = controller
    const hide = () => controller.hide()
    const visibility = () => {
      if (document.hidden) hide()
    }
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !section.current?.contains(event.target)) hide()
    }
    window.addEventListener('blur', hide)
    window.addEventListener('pagehide', hide)
    document.addEventListener('visibilitychange', visibility)
    document.addEventListener('pointerdown', outside, true)
    // Clear when leaving the memory page, including keyboard navigation.
    return () => {
      controller.dispose()
      revealController.current = undefined
      window.removeEventListener('blur', hide)
      window.removeEventListener('pagehide', hide)
      document.removeEventListener('visibilitychange', visibility)
      document.removeEventListener('pointerdown', outside, true)
    }
  }, [api])
  useEffect(() => {
    let active = true
    Promise.all([api.config(), api.status()])
      .then(([c, s]) => {
        if (!active) return
        setConfig(c)
        setStatus(s)
      })
      .catch(() => {
        if (active) setError('无法读取记忆库，请检查本机服务或刷新状态。')
      })
    api
      .secrets()
      .then((secrets) => {
        if (active) {
          setEntries(secrets.entries)
          setProtection(secrets.protection)
        }
      })
      .catch(() => {
        if (active) setProtection('error')
      })
    return () => {
      active = false
    }
  }, [api])
  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await action()
    } catch (error) {
      setError(error instanceof Error ? error.message : '操作失败，请稍后重试')
    } finally {
      setBusy(false)
    }
  }
  const saveLocation = async (next: { dir?: string; useDefault?: boolean }) => {
    setConfig(await api.save(next))
    setStatus(await api.status())
    setIssues(undefined)
    setDirInput(undefined)
    setRemoteInput(undefined)
    setHistory(undefined)
    setRemoveRemote(false)
  }
  const changeVersion = async (action: 'init' | 'remote' | 'removeRemote' | 'sync') => {
    try {
      const result = await api.version(action, action === 'remote' ? remoteInput : undefined)
      if (action === 'remote') setRemoteInput(undefined)
      if (action === 'removeRemote') setRemoveRemote(false)
      if (result.sync?.pushed) setMessage('同步完成')
      else if (result.sync?.conflicts?.length) setError(`请处理冲突文件 ${result.sync.conflicts.join('、')}`)
      else if (result.sync?.pulled) setError(result.sync.error || '已拉取远程更新，推送未完成')
      else if (action === 'sync') setError(result.sync?.error || '同步失败，请检查 Git 配置和远程地址')
    } finally {
      const [currentConfig, currentStatus] = await Promise.all([api.config(), api.status()])
      setConfig(currentConfig)
      setStatus(currentStatus)
    }
  }
  const version = status?.version
  const hint = 'auriga-settings-card-group-hint'
  const closeSecretForm = () => {
    setEditingSecret(false)
    setName('')
    setScope('')
    setValue('')
  }

  return (
    <section
      className="auriga-memory-content"
      ref={section}
      aria-labelledby="auriga-memory-title"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) revealController.current?.hide()
      }}
    >
      <h2 className="auriga-settings-page-title" id="auriga-memory-title">
        {title}
      </h2>
      {error && (
        <p className="auriga-setting-status is-error" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="auriga-setting-status" role="status">
          {message}
        </p>
      )}
      <Card id="auriga-memory-location" title="存储目录">
        {!config && !error && (
          <p className="auriga-settings-card-empty" role="status">
            正在读取配置…
          </p>
        )}
        {config && (
          <>
            <Row
              title="当前目录"
              detail={
                <>
                  <code className="auriga-memory-path">{config.effectiveDir}</code>
                  {config.overridden && <span>由 MEMWIKI_DIR 环境变量指定</span>}
                </>
              }
              actions={
                <>
                  <Action
                    disabled={busy || config.overridden}
                    onClick={() => {
                      if (!config.canPick) {
                        setDirInput(config.effectiveDir)
                        return
                      }
                      void run(async () => {
                        const { dir } = await api.location('pick')
                        if (dir) setDirInput(dir)
                      })
                    }}
                  >
                    选择目录
                  </Action>
                  {config.canPick && !config.overridden && (
                    <Action disabled={busy} onClick={() => setDirInput(config.effectiveDir)}>
                      输入路径
                    </Action>
                  )}
                  {config.canOpen && (
                    <Action
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await api.location('open')
                        })
                      }
                    >
                      打开目录
                    </Action>
                  )}
                  {config.effectiveDir !== config.defaultDir && (
                    <Action
                      disabled={busy || config.overridden}
                      title={config.defaultDir}
                      onClick={() => void run(() => saveLocation({ useDefault: true }))}
                    >
                      恢复默认目录
                    </Action>
                  )}
                </>
              }
            />
            {dirInput !== undefined && (
              <div className="auriga-memory-form">
                <label htmlFor="memwiki-dir">Markdown 或 Obsidian 目录</label>
                <input
                  id="memwiki-dir"
                  className="auriga-setting-input"
                  value={dirInput}
                  disabled={busy}
                  onChange={(event) => setDirInput(event.target.value)}
                />
                <div className="auriga-memory-actions">
                  <Action
                    primary
                    disabled={busy || !dirInput.trim()}
                    onClick={() => void run(() => saveLocation({ dir: dirInput }))}
                  >
                    使用此目录
                  </Action>
                  <Action disabled={busy} onClick={() => setDirInput(undefined)}>
                    取消
                  </Action>
                </div>
              </div>
            )}
          </>
        )}
      </Card>

      <Card
        id="auriga-memory-status"
        title="库状态"
        actions={
          <>
            <Action
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const [currentConfig, currentStatus] = await Promise.all([api.config(), api.status()])
                  setConfig(currentConfig)
                  setStatus(currentStatus)
                })
              }
            >
              刷新状态
            </Action>
            <Action
              title="只读扫描记忆库，报告发现的问题"
              disabled={busy || !status?.valid}
              onClick={() => void run(async () => setIssues((await api.health()).issues))}
            >
              体检
            </Action>
          </>
        }
      >
        {status &&
          (status.valid ? (
            <>
              <div className="auriga-memory-summary">
                <span>
                  <strong>{status.pages}</strong> 篇记忆
                </span>
                <span>
                  收件箱 <strong>{status.inbox}</strong> 条
                </span>
              </div>
              <div className="auriga-settings-card-group">
                <strong className="auriga-settings-card-group-label">最近变更</strong>
                {status.recent.length ? (
                  <ul className="auriga-memory-list">
                    {status.recent.map((entry, i) => (
                      <li key={i}>
                        {entry.at} [{entry.agent}] {entry.action} {entry.page}：{entry.reason}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <span className={hint}>暂无变更</span>
                )}
              </div>
            </>
          ) : (
            <p className="auriga-setting-status is-error">{status.error}</p>
          ))}
        {issues &&
          (issues.length ? (
            <ul className="auriga-memory-list">
              {issues.map((issue, i) => (
                <li key={i}>
                  [{issue.code}] {issue.page} {issue.message}
                </li>
              ))}
            </ul>
          ) : (
            <p className="auriga-setting-status" role="status">
              体检通过，无问题。
            </p>
          ))}
      </Card>

      <Card id="auriga-memory-version" title="版本管理">
        {version && (
          <Row
            title="本地版本追踪"
            detail={
              <>
                <div>
                  {versionLabels[version.state]}
                  {version.branch ? `（分支：${version.branch}）` : ''}
                </div>
                {version.errorDetail && <div role="alert">{version.errorDetail}</div>}
                {version.initializing && <div>初始 Git 提交待完成，记忆仍可使用。</div>}
                {version.activity && (
                  <div role="status">
                    最近一次{operationLabels[version.activity.action]}
                    {outcomeLabels[version.activity.outcome]}
                    {version.activity.detail && version.activity.outcome !== 'ok' ? `（${version.activity.detail}）` : ''}
                  </div>
                )}
              </>
            }
            actions={
              status?.valid &&
              (status.git ? (
                <>
                  <Toggle
                    label="自动提交"
                    checked={config?.autoCommit ?? false}
                    disabled={busy || !config || config.commitOverridden}
                    onChange={(autoCommit) => void run(async () => setConfig(await api.save({ autoCommit })))}
                  />
                  <Action
                    aria-expanded={!!history}
                    disabled={busy}
                    onClick={() =>
                      void run(async () => setHistory(history ? undefined : (await api.history()).history))
                    }
                  >
                    {history ? '收起版本历史' : '查看版本历史'}
                  </Action>
                </>
              ) : (
                version.state === 'disabled' && (
                  <Action disabled={busy} onClick={() => void run(() => changeVersion('init'))}>
                    启用本地版本管理
                  </Action>
                )
              ))
            }
          />
        )}
        {history &&
          (history.length ? (
            <ul className="auriga-memory-list">
              {history.map((entry) => (
                <li key={entry.id}>
                  {entry.summary} · {entry.author} · {entry.at}
                </li>
              ))}
            </ul>
          ) : (
            <p className="auriga-settings-card-empty">暂无提交</p>
          ))}
        {status?.valid && status.git && (
          <>
            <Row
              title="远程同步"
              detail={
                <>
                  {status.remote ? (
                    <>
                      已配置远程仓库
                      {version?.remoteUrl && (
                        <>
                          {' · '}
                          <code className="auriga-memory-path">{version.remoteUrl}</code>
                        </>
                      )}
                    </>
                  ) : (
                    '未配置远程仓库'
                  )}
                  {version?.lastSync && status.remote && (
                    <div>
                      最近{operationLabels[version.lastSync.action]}
                      {outcomeLabels[version.lastSync.outcome]} · {version.lastSync.at}
                    </div>
                  )}
                </>
              }
              actions={
                remoteInput === undefined && (
                  <>
                    <Action
                      disabled={busy}
                      onClick={() => {
                        setRemoveRemote(false)
                        setRemoteInput(version?.remoteUrl ?? '')
                      }}
                    >
                      {status.remote ? '修改远程地址' : '配置远程仓库'}
                    </Action>
                    {status.remote && (
                      <Action disabled={busy} onClick={() => setRemoveRemote(true)}>
                        解除远程
                      </Action>
                    )}
                  </>
                )
              }
            />
            {remoteInput !== undefined && (
              <div className="auriga-memory-form">
                <label htmlFor="memwiki-remote">Git 远程地址</label>
                <input
                  id="memwiki-remote"
                  className="auriga-setting-input"
                  aria-describedby="memwiki-remote-hint"
                  value={remoteInput}
                  disabled={busy}
                  onChange={(event) => setRemoteInput(event.target.value)}
                />
                <div id="memwiki-remote-hint" className={hint}>
                  同步会上传记忆内容，建议使用私有仓库。
                </div>
                <div className="auriga-memory-actions">
                  <Action
                    primary
                    disabled={busy || !remoteInput.trim()}
                    onClick={() => void run(() => changeVersion('remote'))}
                  >
                    保存远程地址
                  </Action>
                  <Action disabled={busy} onClick={() => setRemoteInput(undefined)}>
                    取消
                  </Action>
                </div>
              </div>
            )}
            {removeRemote && (
              <div className="auriga-memory-form">
                <span>解除此记忆库的远程关联？</span>
                <div className="auriga-memory-actions">
                  <Action
                    className="is-danger"
                    disabled={busy}
                    onClick={() => void run(() => changeVersion('removeRemote'))}
                  >
                    确认解除
                  </Action>
                  <Action disabled={busy} onClick={() => setRemoveRemote(false)}>
                    取消
                  </Action>
                </div>
              </div>
            )}
            {version?.state === 'remote' && remoteInput === undefined && !removeRemote && (
              <Row
                title="同步操作"
                actions={
                  <>
                    <Toggle
                      label="自动推送"
                      checked={config?.autoPush ?? false}
                      disabled={busy || !config || config.pushOverridden}
                      onChange={(autoPush) => void run(async () => setConfig(await api.save({ autoPush })))}
                    />
                    <Action disabled={busy} onClick={() => void run(() => changeVersion('sync'))}>
                      立即同步
                    </Action>
                  </>
                }
              />
            )}
          </>
        )}
        {version?.runtime?.version && (
          <details className="auriga-memory-diagnostic">
            <summary>Git 运行时</summary>
            <div className={hint}>
              {version.runtime.source === 'bundled'
                ? 'Auriga 内置'
                : version.runtime.source === 'override'
                  ? '用户指定'
                  : '系统 Git'}{' '}
              · {version.runtime.version}
            </div>
            <code className="auriga-memory-path">{version.runtime.path}</code>
          </details>
        )}
      </Card>

      <Card
        id="auriga-memory-credentials"
        title="凭据库"
        actions={
          <>
            <Action
              disabled={busy}
              aria-expanded={!!log}
              onClick={() => void run(async () => setLog(log ? undefined : await api.log()))}
            >
              {log ? '收起访问日志' : '查看访问日志'}
            </Action>
            <Action
              primary
              disabled={busy}
              aria-expanded={editingSecret}
              onClick={() => {
                revealController.current?.hide()
                if (editingSecret) closeSecretForm()
                else setEditingSecret(true)
              }}
            >
              {editingSecret ? '收起凭据表单' : '新增或更新凭据'}
            </Action>
          </>
        }
      >
        <div className="auriga-settings-card-desc">{zh['secrets.hint']}</div>
        <p className="auriga-setting-status">
          {protection === 'dpapi'
            ? 'Windows DPAPI 加密，凭据绑定本机当前用户。'
            : protection === 'plain'
              ? '凭据以文件权限 0600 保护，内容为明文。'
              : protection === 'error'
                ? '无法读取本机凭据库，请检查配置或文件权限。'
                : '正在读取保护方式…'}
        </p>
        {entries.map((entry) => {
          const secret = reveal.kind === 'revealed' && reveal.secret.name === entry.name ? reveal.secret : undefined
          const selected = !!secret || (reveal.kind === 'loading' && reveal.name === entry.name)
          return (
            <Row
              key={entry.name}
              title={entry.name}
              detail={
                <>
                  <div>{entry.scope}</div>
                  <time dateTime={entry.updated}>{entry.updated}</time>
                  {secret && <code className="auriga-memory-secret-value">{secret.value}</code>}
                </>
              }
              actions={
                <>
                  <Action
                    className="is-compact"
                    disabled={busy && !selected}
                    aria-label={`${selected ? zh['secrets.hide'] : zh['secrets.reveal']} ${entry.name}`}
                    onClick={() => {
                      const controller = revealController.current
                      if (!controller) return
                      if (selected) {
                        controller.hide()
                        return
                      }
                      void run(async () => {
                        await controller.reveal(entry.name, (name) => api.reveal(name))
                        if (log && revealController.current === controller) setLog(await api.log())
                      })
                    }}
                  >
                    {selected ? zh['secrets.hide'] : zh['secrets.reveal']}
                  </Action>
                  {secret && (
                    <Action
                      className="is-compact"
                      disabled={busy}
                      title={zh['secrets.copyHint']}
                      onClick={() =>
                        void run(async () => {
                          await copySecretTemporarily(secret.value, navigator.clipboard)
                          setMessage(zh['secrets.copied'])
                        })
                      }
                    >
                      {zh['secrets.copy']}
                    </Action>
                  )}
                  <Action
                    className="is-danger is-compact"
                    disabled={busy}
                    aria-label={`删除 ${entry.name}`}
                    onClick={() => {
                      if (!window.confirm(`删除凭据 ${entry.name}？不可恢复。`)) return
                      revealController.current?.hide()
                      void run(async () => {
                        await api.delete(entry.name)
                        await loadSecrets()
                        if (log) setLog(await api.log())
                      })
                    }}
                  >
                    删除
                  </Action>
                </>
              }
            />
          )
        })}
        {!entries.length && (protection === 'dpapi' || protection === 'plain') && (
          <p className="auriga-settings-card-empty">暂无凭据</p>
        )}
        {editingSecret && (
          <div className="auriga-memory-form">
            <label htmlFor="memwiki-secret-name">名称</label>
            <input
              id="memwiki-secret-name"
              className="auriga-setting-input"
              aria-describedby="memwiki-secret-name-hint"
              value={name}
              disabled={busy}
              onChange={(event) => setName(event.target.value)}
            />
            <div id="memwiki-secret-name-hint" className={hint}>
              2–64 位，使用小写字母、数字、点、下划线或连字符
            </div>
            <label htmlFor="memwiki-secret-scope">用途</label>
            <input
              id="memwiki-secret-scope"
              className="auriga-setting-input"
              value={scope}
              disabled={busy}
              placeholder="仅用于本机开发实例"
              onChange={(event) => setScope(event.target.value)}
            />
            <label htmlFor="memwiki-secret-value">密码</label>
            <input
              id="memwiki-secret-value"
              className="auriga-setting-input"
              type="password"
              autoComplete="new-password"
              value={value}
              disabled={busy}
              onChange={(event) => setValue(event.target.value)}
            />
            <div className="auriga-memory-actions">
              <Action
                primary
                disabled={busy || !name || !scope.trim() || !value}
                onClick={() => {
                  if (entries.some((entry) => entry.name === name) && !window.confirm(`覆盖凭据 ${name}？`)) return
                  const password = value
                  setValue('')
                  revealController.current?.hide()
                  void run(async () => {
                    await api.set(name, scope, password)
                    closeSecretForm()
                    await loadSecrets()
                    if (log) setLog(await api.log())
                    setMessage('凭据已保存')
                  })
                }}
              >
                保存凭据
              </Action>
              <Action disabled={busy} onClick={closeSecretForm}>
                取消
              </Action>
            </div>
          </div>
        )}
        {log &&
          (log.length ? (
            <ul className="auriga-memory-list">
              {log.map((entry, i) => (
                <li key={i}>
                  {entry.at} [{entry.agent}] {entry.action} {entry.name}：{entry.purpose}
                </li>
              ))}
            </ul>
          ) : (
            <p className="auriga-settings-card-empty">暂无访问日志</p>
          ))}
      </Card>
    </section>
  )
}
