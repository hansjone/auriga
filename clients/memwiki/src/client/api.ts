import { API, type ConfigView, type HealthResult, type RevealedSecret, type VaultStatus } from '../dsh/protocol.ts'
import type { SecretAccess, SecretMeta, Protector } from '../secrets/store.ts'
import type { VersionControl } from '../core/git.ts'

export class MemwikiApi {
  private async request<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
    const res = await fetch(url, { method, cache: 'no-store', ...(body !== undefined ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) })
    if (!res.ok) {
      const data = await res.json().catch(() => undefined) as { error?: string } | undefined
      throw new Error(data?.error || '操作失败，请检查设置或稍后重试')
    }
    return res.json() as Promise<T>
  }
  async config() { return (await this.request<{ config: ConfigView }>(API.config)).config }
  async save(config: { dir?: string; useDefault?: boolean; autoPush?: boolean; autoCommit?: boolean }) { return (await this.request<{ config: ConfigView }>(API.config, 'PUT', config)).config }
  async status() { return (await this.request<{ status: VaultStatus }>(API.status)).status }
  health() { return this.request<HealthResult>(API.lint, 'POST') }
  location(action: 'pick' | 'open') { return this.request<{ dir?: string; opened?: boolean }>(API.location, 'POST', { action }) }
  version(action: 'init' | 'remote' | 'removeRemote' | 'sync', url?: string) {
    return this.request<{ version: VersionControl; sync?: { pulled: boolean; pushed: boolean; conflicts?: string[]; outcome?: string; error?: string } }>(API.version, 'POST', { action, url })
  }
  history() { return this.request<{ history: { id: string; author: string; at: string; summary: string }[] }>(API.version, 'POST', { action: 'history' }) }
  secrets() { return this.request<{ entries: SecretMeta[]; protection: Protector['kind'] }>(API.secrets) }
  async set(name: string, scope: string, value: string) { await this.request(API.secrets, 'POST', { name, scope, value }) }
  async delete(name: string) { await this.request(API.secrets, 'DELETE', { name }) }
  reveal(name: string) { return this.request<RevealedSecret>(API.reveal, 'POST', { name }) }
  async log() { return (await this.request<{ entries: SecretAccess[] }>(API.accessLog)).entries }
}
