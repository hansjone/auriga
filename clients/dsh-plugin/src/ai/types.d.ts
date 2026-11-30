/** Optional host peer: resolved against its actual public root by public-api.test.js.
 * No bundled implementation or private upstream import is used at runtime. */
import type * as PublicLlm from '@deepseek-ai/dsh-llm';
export type HostApi = Pick<
  typeof PublicLlm,
  'LlmAdapter' | 'attributionHeaders' | 'resolveRetryPolicy' | 'ToolCallId'
>;
export type HostService = Pick<PublicLlm.LlmRuntime, 'registerAdapter'>;
export type GenerateOptions = PublicLlm.GenerateOptions;
export type StreamChunk = PublicLlm.StreamChunk;
export type ModelInfo = PublicLlm.LlmResolvedModelInfo;
export type Limits = {
  maxOutputTokens?: number;
  defaultMaxTokens?: number;
  contextWindow?: number;
  tools?: boolean;
  temperature?: boolean;
  stop?: boolean;
};
export interface AccessToken {
  token: string;
  /** Absolute Unix milliseconds, never a duration. */
  expiresAt: number;
  /** Aborted by logout, device/member revocation or broker invalidation. */
  signal: AbortSignal;
}
/** Trusted native composition only. Never filled from browser settings or the
 * public model directory; the gateway independently checks policy and usage. */
export interface GenerationPorts {
  modelLimits?: Record<string, Limits>;
  countInputTokens?(body: object): number;
}
export interface AdapterOptions {
  hostApi: HostApi;
  /** Trusted deployment origin, with no path/query/userinfo/fragment. */
  apiBase: string;
  /** OS-authenticated fixed-operation backend port; never a platform token. */
  broker: any;
  /** Optional installation-owned restrictions; absent metadata does not block calls. */
  modelLimits?: Record<string, Limits>;
  /** Optional exact counter: local context enforcement runs only when both exist. */
  countInputTokens?(body: object): number;
  responseMode?: 'sse' | 'json';
  /** Fixed structural diagnostics only; never request/response values. */
  onDiagnostic?(event: {
    code: string;
    stage: string;
    location?: string;
  }): void;
}
