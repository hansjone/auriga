import { describe, expect, it } from 'vitest';
import {
  diagnosticRepairHint,
  pluginFailureHeadline,
  resourceErrorMessage,
  resourceResponseError,
  ResourceDiagnosticError,
} from '../src/resource-diagnostics';

it.each([
  [
    'plugin_install_offline_metadata',
    'ERR_PNPM_NO_OFFLINE_META',
    '依赖信息',
    'dependency metadata',
  ],
  [
    'plugin_install_offline_archive',
    'ERR_PNPM_NO_OFFLINE_TARBALL',
    '依赖安装包',
    'dependency archive',
  ],
])(
  'localizes a recorded %s with only its short code and trace ID',
  async (reason, detail, zh, en) => {
    const trace_id = 'a'.repeat(32);
    const failure = await resourceResponseError(
      Response.json(
        { code: 'resource.apply_failed', reason, trace_id, detail },
        { status: 503 },
      ),
    );
    for (const [english, text] of [
      [false, zh],
      [true, en],
    ] as const) {
      const message = resourceErrorMessage(failure, english);
      expect(message).toContain(text);
      expect(message).toContain(trace_id);
      expect(message).toContain(detail);
      expect(pluginFailureHeadline(failure, english)).toBe(
        english ? 'Install failed' : '安装失败',
      );
    }
  },
);

describe('pluginFailureHeadline', () => {
  it.each([
    [
      { stage: 'download', reason: 'internal_error' },
      '下载失败',
      'Download failed',
    ],
    [
      { stage: 'verification', reason: 'signature_invalid' },
      '校验失败',
      'Verification failed',
    ],
    [
      { stage: 'trust_roots', reason: 'trust_roots_missing' },
      '校验失败',
      'Verification failed',
    ],
    [
      { stage: 'verification', reason: 'state_conflict' },
      '安装失败',
      'Install failed',
    ],
    [{ reason: 'signature_invalid' }, '校验失败', 'Verification failed'],
    [{ reason: 'clock_skew' }, '校验失败', 'Verification failed'],
    [{ reason: 'release_expired' }, '校验失败', 'Verification failed'],
    [{ reason: 'revocation_expired' }, '校验失败', 'Verification failed'],
    [{ reason: 'artifact_revoked' }, '校验失败', 'Verification failed'],
    [{ reason: 'rollback_detected' }, '校验失败', 'Verification failed'],
    [{ reason: 'local_apply_timeout' }, '安装失败', 'Install failed'],
    [{ reason: 'platform_unreachable' }, '下载失败', 'Download failed'],
    [{ reason: 'state_conflict' }, '安装失败', 'Install failed'],
    [{ reason: 'plugin_install_network' }, '安装失败', 'Install failed'],
    [{ reason: 'internal_error' }, '安装失败', 'Install failed'],
  ] as const)('maps %j', (failure, zh, en) => {
    expect(pluginFailureHeadline(failure, false)).toBe(zh);
    expect(pluginFailureHeadline(failure, true)).toBe(en);
  });
});

describe('fine-grained diagnostics and repair hints', () => {
  it('keeps the version mismatch and retry instruction in both languages', () => {
    const mismatch = new ResourceDiagnosticError('plugin_version_mismatch');
    expect(resourceErrorMessage(mismatch, false)).toMatch(/版本不符.*重试/);
    expect(resourceErrorMessage(mismatch, true)).toMatch(
      /version mismatch.*retry/i,
    );
  });

  it('renders localized messages for granular verification and timeout reasons', () => {
    for (const reason of [
      'clock_skew',
      'trust_root_kid_missing',
      'release_expired',
      'revocation_expired',
      'artifact_revoked',
      'rollback_detected',
      'local_apply_timeout',
      'plugin_schema_invalid',
      'plugin_activation_failed',
      'plugin_version_mismatch',
      'guardian_lease_expired',
      'fresh_trust_required',
      'guardian_verification_failed',
      'identity_changed',
    ]) {
      const err = new ResourceDiagnosticError(reason);
      expect(err.reason).toBe(reason);
      expect(resourceErrorMessage(err, false).length).toBeGreaterThan(8);
      expect(resourceErrorMessage(err, true).length).toBeGreaterThan(8);
    }
  });

  it('recommends controlled self-repair actions for recoverable failures', () => {
    expect(diagnosticRepairHint('host_busy')).toBe('reclaim_stale_lock');
    expect(diagnosticRepairHint('local_apply_timeout')).toBe(
      'reclaim_stale_lock',
    );
    expect(diagnosticRepairHint('revocation_expired')).toBe(
      'refresh_trust_and_sync',
    );
    expect(diagnosticRepairHint('guardian_lease_expired')).toBe(
      'refresh_trust_and_sync',
    );
    expect(diagnosticRepairHint('fresh_trust_required')).toBe(
      'refresh_trust_and_sync',
    );
    expect(diagnosticRepairHint('storage_unavailable')).toBe('clean_orphans');
    expect(diagnosticRepairHint('apply_failed')).toBe('clear_stale_failures');
    expect(diagnosticRepairHint('plugin_schema_invalid')).toBeUndefined();
    expect(diagnosticRepairHint('plugin_activation_failed')).toBeUndefined();
    expect(diagnosticRepairHint('not_found')).toBeUndefined();
  });
});
