import { mount } from '@vue/test-utils';
import { createAurigaI18n } from '@auriga/shared';
import { it, expect } from 'vitest';
import EntryObservation from '../src/views/security/EntryObservation.vue';
import type { SecurityEntries } from '../src/admin/securityApi';
const now = Date.parse('2026-12-26T00:00:00Z');
function render(probe?: SecurityEntries['adminProbe']) {
  const w = mount(EntryObservation, {
    props: { now, origin: 'https://admin.example', probe, selected: true },
    global: { plugins: [createAurigaI18n('zh-CN')] },
  });
  const s = w.text();
  w.unmount();
  return s;
}
const probe = {
  state: 'reachable' as const,
  checkedAt: new Date(now).toISOString(),
  httpStatus: 200,
};
it('separates unavailable, failed and stale samples', () => {
  expect(render()).toContain('尚无检测结果');
  expect(render({ ...probe, state: 'http_error', httpStatus: 502 })).toContain(
    'HTTP 502',
  );
  expect(render({ state: 'timeout', checkedAt: probe.checkedAt })).toContain(
    '连接超时',
  );
  const stale = render({
    ...probe,
    checkedAt: new Date(now - 300001).toISOString(),
  });
  expect(stale).toContain('已过期');
  expect(stale).not.toContain('入口有响应');
});
it('does not infer certificate validity from HTTP success', () => {
  expect(render(probe)).toContain('未获取证书期限');
  expect(
    render({ ...probe, expiresAt: new Date(now + 86400000).toISOString() }),
  ).toContain('30 天内到期');
  expect(
    render({ ...probe, expiresAt: new Date(now).toISOString() }),
  ).toContain('已到期');
  expect(
    render({
      ...probe,
      expiresAt: new Date(now + 31 * 86400000).toISOString(),
    }),
  ).toContain('证书有效至');
});
