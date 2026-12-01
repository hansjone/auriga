import type { Context } from '@deepseek-ai/cordis'
import type { IncomingMessage } from 'node:http'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { makeRoutes } from './routes.ts'
import { MemwikiSettingsService } from './service.ts'

export const name = 'memwiki-host'
export const inject = ['webServer', 'connection']

interface HostContext extends Context {
  webServer: { register(route: WebRoute): () => void }
  connection: { requestRejection(req: IncomingMessage): number | undefined }
  directoryPicker?: { capability(): { kind: string; pick?: (signal: AbortSignal) => Promise<string | null> } }
}
/** Separate host entry; leaves the package's public API entry intact. */
export function apply(context: Context): void {
  const ctx = context as HostContext
  ctx.effect(() => {
    const disposers: (() => void)[] = []
    const service = new MemwikiSettingsService({ directoryPicker: () => {
      const picker: HostContext['directoryPicker'] = ctx.get('directoryPicker')
      const capability = picker?.capability()
      return capability?.kind === 'native' && capability.pick ? { pick: capability.pick.bind(capability) } : undefined
    } })
    try {
      for (const route of makeRoutes(service, req => ctx.connection.requestRejection(req))) disposers.push(ctx.webServer.register(route))
    }
    catch (e) { for (const dispose of disposers) dispose(); throw e }
    void service.prepare().catch(() => { /* The overview surfaces invalid or inaccessible vaults. */ })
    return () => { for (const dispose of disposers) dispose() }
  }, 'dsh-memwiki: routes')
}
