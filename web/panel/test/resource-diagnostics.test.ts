import { describe, expect, it } from 'vitest';
import { pluginFailureHeadline } from '../src/resource-diagnostics';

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
      '信任根不可用',
      'Trust roots unavailable',
    ],
    [
      { stage: 'verification', reason: 'state_conflict' },
      '状态冲突',
      'State conflict',
    ],
    [{ reason: 'signature_invalid' }, '校验失败', 'Verification failed'],
    [{ reason: 'platform_unreachable' }, '下载失败', 'Download failed'],
    [{ reason: 'state_conflict' }, '状态冲突', 'State conflict'],
    [{ reason: 'plugin_install_network' }, '安装失败', 'Install failed'],
    [{ reason: 'internal_error' }, '安装失败', 'Install failed'],
  ] as const)('maps %j', (failure, zh, en) => {
    expect(pluginFailureHeadline(failure, false)).toBe(zh);
    expect(pluginFailureHeadline(failure, true)).toBe(en);
  });
});
