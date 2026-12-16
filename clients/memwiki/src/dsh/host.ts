import type { Context } from '@deepseek-ai/cordis'
import type { PeerAdmission } from '@deepseek-ai/dsh-client-connection'
import type { IncomingMessage } from 'node:http'
import { fileURLToPath } from 'node:url'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { makeRoutes } from './routes.ts'
import { MemwikiSettingsService } from './service.ts'
import { installMemorySkill } from '../skill.ts'

interface HostContext extends Context {
  webServer: { register(route: WebRoute): () => void }
  connection: { admit(req: IncomingMessage): PeerAdmission }
  directoryPicker?: { capability(): { kind: string; pick?: (signal: AbortSignal) => Promise<string | null> } }
}

/** Only an active owner may access the local memory settings. */
export function memoryRejection(admission: PeerAdmission): number | undefined {
  if ('rejection' in admission) return admission.rejection || 403
  if (admission.peer?.principal?.kind !== 'owner' || admission.peer.signal?.aborted !== false) return 403
  return undefined
}

export function memoryMcpConfig(env = process.env) {
  const keys = [
    'DSH_HOME', 'AURIGA_MEMWIKI_HOME', 'AURIGA_DESKTOP_ROOT', 'AURIGA_GIT_RUNTIME',
    'AURIGA_GIT_PATH', 'AURIGA_GIT_CREDENTIAL_HELPER', 'AURIGA_GIT_SSH', 'AURIGA_GIT_ASKPASS',
    'GIT_SSL_CAINFO', 'GIT_SSL_CAPATH', 'MEMWIKI_DIR', 'MEMWIKI_GIT', 'MEMWIKI_GIT_PUSH',
    'MEMWIKI_SECRETS_FILE',
  ]
  const forwarded = Object.fromEntries(keys.flatMap(key => {
    const value = env[key]
    return value === undefined ? [] : [[key, value]]
  }))
  return {
    serverName: 'memwiki',
    transport: 'stdio' as const,
    command: process.execPath,
    args: [fileURLToPath(new URL('./cli.js', import.meta.url)), 'serve'],
    env: { ...forwarded, MEMWIKI_AGENT: 'dsh' },
  }
}

/** Called by the Auriga Desktop core to mount its local memory routes and tools. */
export async function installMemory(context: Context): Promise<void> {
  const ctx = context as HostContext
  ctx.effect(() => {
    const disposers: (() => void)[] = []
    const service = new MemwikiSettingsService({ directoryPicker: () => {
      const picker: HostContext['directoryPicker'] = ctx.get('directoryPicker')
      const capability = picker?.capability()
      return capability?.kind === 'native' && capability.pick ? { pick: capability.pick.bind(capability) } : undefined
    } })
    try {
      for (const route of makeRoutes(service, req => memoryRejection(ctx.connection.admit(req)))) disposers.push(ctx.webServer.register(route))
    }
    catch (e) { for (const dispose of disposers) dispose(); throw e }
    void service.prepare().catch(() => { /* The overview surfaces invalid or inaccessible vaults. */ })
    return () => { for (const dispose of disposers) dispose() }
  }, 'auriga: memory routes')

  // Use DSH's existing MCP bridge under Auriga's lifecycle, without a profile row.
  const bridge = await import('@deepseek-ai/dsh-mcp-client')
  await ctx.plugin(bridge, memoryMcpConfig())
  installMemorySkill(ctx)
}
