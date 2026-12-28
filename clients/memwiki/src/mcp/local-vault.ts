import { resolveConfig, type ResolveConfigOpts } from '../config.ts'
import { resolveVaultDir } from '../dsh/config-store.ts'
import { Memwiki } from '../memwiki.ts'
import { openSecretStore } from '../secrets/store.ts'
import type { UseVault, VaultRuntime } from './server.ts'

interface ActiveVault { wiki: Memwiki; users: number; retired: boolean }

/** The long-lived DSH MCP process follows local settings between tool calls. */
export function localVault(options: ResolveConfigOpts, file?: string) {
  let current: ActiveVault | undefined
  let pending = Promise.resolve()
  const retire = async (vault: ActiveVault, flushPush = false) => {
    vault.retired = true
    if (!vault.users) await vault.wiki.close({ flushPush })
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
        current = { wiki, users: 0, retired: false }
        if (previous) await retire(previous)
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
      if (vault.retired && !vault.users) await vault.wiki.close()
    }
  }
  return { use, close: async (flushPush = false) => { await pending; if (current) await retire(current, flushPush) } }
}
