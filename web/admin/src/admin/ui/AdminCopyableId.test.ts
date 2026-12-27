import { mount, flushPromises } from '@vue/test-utils';
import { createAurigaI18n } from '@auriga/shared';
import { afterEach, expect, it, vi } from 'vitest';
import AdminCopyableId from './AdminCopyableId.vue';

const id = '11223344-0000-4000-8000-1234567890ab';
const clip = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
function clipboard(writeText: ReturnType<typeof vi.fn>) {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
}
afterEach(() => {
  if (clip) Object.defineProperty(navigator, 'clipboard', clip);
  else Reflect.deleteProperty(navigator, 'clipboard');
});
function render() {
  return mount(AdminCopyableId, {
    props: { value: id, compact: true },
    global: { plugins: [createAurigaI18n('zh-CN')] },
  });
}
it('exposes the complete selectable ID on failure and clears feedback on retry', async () => {
  const write = vi
    .fn()
    .mockRejectedValueOnce(new Error('denied'))
    .mockResolvedValue(undefined);
  clipboard(write);
  const w = render();
  expect(w.get('code').text()).toBe('11223344…90ab');
  await w.get('button').trigger('click');
  await flushPromises();
  expect(write).toHaveBeenCalledWith(id);
  expect(w.get('code').text()).toBe(id);
  expect(w.get('[role="status"]').text()).toContain('手动复制');
  await w.get('button').trigger('click');
  await flushPromises();
  expect(w.text()).toContain('已复制');
  expect(w.text()).not.toContain('手动复制');
  await w.setProps({ value: 'other' });
  expect(w.text()).not.toContain('已复制');
  w.unmount();
});
it('ignores late feedback for a replaced value even when the value returns', async () => {
  let resolve!: () => void;
  clipboard(
    vi.fn(
      () =>
        new Promise<void>((r) => {
          resolve = r;
        }),
    ),
  );
  const w = render();
  await w.get('button').trigger('click');
  await w.setProps({ value: 'other' });
  await w.setProps({ value: id });
  resolve();
  await flushPromises();
  expect(w.text()).not.toContain('已复制');
  expect(w.get('button').text()).toBe('复制');
  w.unmount();
});
