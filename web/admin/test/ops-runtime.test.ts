import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { createI18n } from 'vue-i18n';
import ElementPlus from 'element-plus';
import BackupsView from '../src/views/ops/BackupsView.vue';
import { adminApi } from '../src/admin/api';

vi.mock('../src/admin/api', () => ({
  adminApi: { membership: vi.fn() },
}));
const wrappers: ReturnType<typeof mount>[] = [];
function render(view: typeof BackupsView) {
  const wrapper = mount(view, {
    global: {
      plugins: [ElementPlus, createI18n({ legacy: false, locale: 'zh-CN' })],
      stubs: { RouterLink: { template: '<a><slot /></a>' } },
    },
  });
  wrappers.push(wrapper);
  return wrapper;
}
afterEach(() => {
  wrappers.splice(0).forEach((w) => w.unmount());
  vi.resetAllMocks();
});
describe('runtime operations', () => {
  it('shows recovery instructions without inventing backup results', () => {
    vi.mocked(adminApi.membership).mockResolvedValue({
      permissions: [],
    } as never);
    const w = render(BackupsView);
    expect(w.find('[data-testid="trigger-backup"]').exists()).toBe(false);
    expect(w.text()).toContain('pg_restore');
  });
});
