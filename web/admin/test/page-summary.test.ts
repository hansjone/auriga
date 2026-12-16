import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import { createAurigaI18n } from '@auriga/shared';
import AdminPagination from '../src/admin/ui/AdminPagination.vue';

describe('pagination summary', () => {
  it('uses the matching total and the actual page size even on a short page', async () => {
    const view = mount(AdminPagination, {
      global: { plugins: [createAurigaI18n()] },
      props: {
        previousLabel: 'previous',
        nextLabel: 'next',
        page: 3,
        pageSize: 20,
        itemCount: 1,
        total: 41,
        showPageSize: false,
        summary: '本页 1 条',
      },
    });
    expect(view.text()).toContain('共 41 条 · 共 3 页');
    await view.setProps({ page: 1, pageSize: 50 });
    expect(view.text()).toContain('共 41 条 · 共 1 页');
    await view.setProps({ total: 100 });
    expect(view.text()).toContain('共 100 条 · 共 2 页');
    await view.setProps({ total: 0, itemCount: 0, hideWhenIdle: true });
    expect(view.text()).toContain('共 0 条 · 共 0 页');
    await view.setProps({
      total: undefined,
      itemCount: 1,
      hideWhenIdle: false,
    });
    expect(view.text()).toContain('本页 1 条');
    expect(view.text()).not.toContain('共 ');
    view.unmount();
  });
});
