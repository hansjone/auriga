import type { LintIssue, LogEntry } from '../types.ts'
import type { VersionControl } from '../core/git.ts'
export const API = {
  config: '/api/dsh-memwiki/config',
  status: '/api/dsh-memwiki/status',
  lint: '/api/dsh-memwiki/lint',
  location: '/api/dsh-memwiki/location',
  version: '/api/dsh-memwiki/version',
  secrets: '/api/dsh-memwiki/secrets',
  accessLog: '/api/dsh-memwiki/secrets/log',
  reveal: '/api/dsh-memwiki/secrets/reveal',
} as const
export interface RevealedSecret { name: string; scope: string; value: string }
export interface ConfigView { dir: string; defaultDir: string; autoPush: boolean; autoCommit: boolean; effectiveDir: string; overridden: boolean; commitOverridden: boolean; pushOverridden: boolean; canPick: boolean; canOpen: boolean }
export interface VaultStatus { dir: string; valid: boolean; pages: number; inbox: number; git: boolean; remote: boolean; version: VersionControl; recent: LogEntry[]; error?: string }
export interface HealthResult { issues: LintIssue[] }
