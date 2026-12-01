import { MemwikiError } from './types.ts'
import type { MemwikiConfig } from './types.ts'
import { ensureVault, readManifest, resumeInitialGit } from './core/vault.ts'
import { initialGitPending, isGitRepo } from './core/git.ts'
import { assertVaultLocation, resolveVaultLocation, savedAutoCommit, savedAutoPush, updateVaultSettings } from './dsh/config-store.ts'

export interface ResolveConfigOpts {
  dir?: string
  agent?: string
  git?: boolean
  /** Explicit auto-push override (`--push` / `--no-push`). */
  push?: boolean
  budget?: number
  env?: Record<string, string | undefined>
  /** Injectable home/config path for isolated clients and tests. */
  home?: string
  configFile?: string
}

/** Resolves CLI > environment > vault settings > defaults; requires a supported vault manifest. */
export async function resolveConfig(opts: ResolveConfigOpts = {}): Promise<MemwikiConfig> {
  const env = opts.env ?? process.env
  const { dir, initialize, saved, preferenceDir } = await resolveVaultLocation(opts)
  if (env.AURIGA_MEMWIKI_HOME) await assertVaultLocation(dir, opts)
  const managedDefault = initialize && !!env.AURIGA_MEMWIKI_HOME
  const bootstrapGit = managedDefault && env.MEMWIKI_GIT !== '0'
  const manifest = initialize ? await ensureVault(dir, { autoGit: managedDefault }) : await readManifest(dir)
  if (bootstrapGit && opts.git !== false) await resumeInitialGit(dir)
  if (initialize && !saved.useDefault && env.AURIGA_MEMWIKI_HOME) {
    await updateVaultSettings(opts, async current => {
      const latest = await resolveVaultLocation(opts)
      return latest.initialize && latest.dir === dir ? { ...current, useDefault: true } : current
    })
  }
  const settings = manifest.settings ?? {}
  const contextBudget = opts.budget ?? (env.MEMWIKI_CONTEXT_BUDGET !== undefined ? Number(env.MEMWIKI_CONTEXT_BUDGET) : settings.contextBudget ?? 4096)
  const staleDays = settings.staleDays ?? 90
  for (const key of ['similarCreateThreshold', 'overlapThreshold'] as const) {
    const value = settings[key]
    if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1)) {
      throw new MemwikiError('INVALID_META', `${key} 必须是 0 到 1 的数值`)
    }
  }
  if (!Number.isSafeInteger(contextBudget) || contextBudget <= 0 || !Number.isFinite(staleDays) || staleDays < 0 ||
    (settings.secretScan !== undefined && typeof settings.secretScan !== 'boolean') ||
    (settings.autoPush !== undefined && typeof settings.autoPush !== 'boolean')) {
    throw new MemwikiError('INVALID_META', '记忆库配置无效')
  }
  const initializing = await initialGitPending(dir)
  const autoCommit = !initializing && (opts.git ??
    (env.MEMWIKI_GIT !== undefined ? env.MEMWIKI_GIT !== '0'
      : await savedAutoCommit(saved, dir) ?? await isGitRepo(dir)))
  const autoPush = opts.push ?? (env.MEMWIKI_GIT_PUSH !== undefined ? env.MEMWIKI_GIT_PUSH === '1' : await savedAutoPush(saved, dir, preferenceDir) ?? settings.autoPush ?? false)
  return {
    dir,
    agent: opts.agent ?? env.MEMWIKI_AGENT ?? 'agent',
    git: { autoCommit, autoPush: !initializing && autoPush },
    contextBudget,
    staleDays,
    secretScan: settings.secretScan ?? true,
    ...(settings.similarCreateThreshold !== undefined ? { similarCreateThreshold: settings.similarCreateThreshold } : {}),
    ...(settings.overlapThreshold !== undefined ? { overlapThreshold: settings.overlapThreshold } : {}),
  }
}
