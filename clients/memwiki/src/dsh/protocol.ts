import type { LintIssue, LogEntry } from '../types.ts'
import type { VersionControl } from '../core/git.ts'
export const API = {
  config: '/auriga/memwiki/api/config',
  status: '/auriga/memwiki/api/status',
  lint: '/auriga/memwiki/api/lint',
  location: '/auriga/memwiki/api/location',
  version: '/auriga/memwiki/api/version',
  secrets: '/auriga/memwiki/api/secrets',
  accessLog: '/auriga/memwiki/api/secrets/log',
  reveal: '/auriga/memwiki/api/secrets/reveal',
} as const
export interface RevealedSecret { name: string; scope: string; value: string }
export interface ConfigView { dir: string; defaultDir: string; autoPush: boolean; autoCommit: boolean; effectiveDir: string; overridden: boolean; commitOverridden: boolean; pushOverridden: boolean; canPick: boolean; canOpen: boolean }
export interface VaultStatus { dir: string; valid: boolean; pages: number; inbox: number; git: boolean; remote: boolean; version: VersionControl; recent: LogEntry[]; error?: string }
export interface HealthResult { issues: LintIssue[] }
