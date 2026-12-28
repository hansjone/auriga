import { resolveConfig, type ResolveConfigOpts } from '../config.ts'
import { resolveVaultDir } from '../dsh/config-store.ts'
import { Memwiki } from '../memwiki.ts'
import { openSecretStore } from '../secrets/store.ts'
import type { UseVault, VaultRuntime } from './server.ts'

interface ActiveVault {
  wiki: Memwiki
  users: number
  retired: boolean
  flushPush: boolean
  closing?: Promise<void>
  idleResolvers: Array<() => void>
}

/** The long-lived DSH MCP process follows local settings between tool calls. */
export function localVault(options: ResolveConfigOpts, file?: string) {
  let current: ActiveVault | undefined
  let pending = Promise.resolve()
  const retiring = new Set<Promise<void>>()
  const closeOnce = (vault: ActiveVault) => {
    vault.closing ??= vault.wiki.close({ flushPush: vault.flushPush })
    return vault.closing
  }
  const retire = (vault: ActiveVault, flushPush = false): Promise<void> => {
    vault.retired = true
    vault.flushPush ||= flushPush
    const task = (async () => {
      if (vault.users > 0) {
        await new Promise<void>(resolve => { vault.idleResolvers.push(resolve) })
      }
      await closeOnce(vault)
    })()
    retiring.add(task)
    task.then(() => { retiring.delete(task) }, () => { retiring.delete(task) })
    return task
  }
  const use: UseVault = async <T>(run: (runtime: VaultRuntime) => Promise<T>): Promise<T> => {
    const ready = pending.then(async () => {
      const config = await resolveConfig(options)
      if (!current || current.wiki.config.dir !== config.dir) {
        const previous = current
        const wiki = await Memwiki.open(config, { autoCommitAllowed: async () => {
          if (await resolveVaultDir(options) !== config.dir) return false
          return (await resolveConfig({ ...options, dir: config.dir })).git.autoCommit
        }, autoPushAllowed: async () => {
          if (await resolveVaultDir(options) !== config.dir) return false
          return (await resolveConfig({ ...options, dir: config.dir, git: false })).git.autoPush
        } })
        current = { wiki, users: 0, retired: false, flushPush: false, idleResolvers: [] }
        if (previous) retire(previous).catch(() => {})
      } else {
        current.wiki.config.git = config.git
      }
      current.users++
      return current
    })
    pending = ready.then(() => undefined, () => undefined)
    const vault = await ready
    try {
      return await run({ wiki: vault.wiki, secrets: () => openSecretStore({ ...options, file, vaultDir: vault.wiki.config.dir }) })
    } finally {
      vault.users--
      if (vault.users === 0) {
        const waiters = vault.idleResolvers.splice(0)
        for (const resolve of waiters) resolve()
        if (vault.retired && !waiters.length) {
          await closeOnce(vault).catch(() => {})
        }
      }
    }
  }
  return {
    use,
    close: async (flushPush = false) => {
      await pending
      const tasks: Promise<void>[] = [...retiring]
      if (current) tasks.push(retire(current, flushPush))
      if (tasks.length) await Promise.all(tasks)
    },
  }
}
