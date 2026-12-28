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
    expect(view.text()).toBe('共 0 条');
    expect(view.find('.admin-pagination__page').exists()).toBe(false);
    expect(view.findAll('button')).toHaveLength(0);
    await view.setProps({
      total: undefined,
      itemCount: 1,
      hideWhenIdle: false,
    });
    expect(view.text()).toContain('本页 1 条');
    expect(view.text()).not.toContain('共 ');
    expect(view.get('.admin-pagination__page').text()).toBe('1');
    view.unmount();
  });

  it('keeps the page size and restores navigation when the query finds rows', async () => {
    const view = mount(AdminPagination, {
      global: { plugins: [createAurigaI18n('en')] },
      props: {
        previousLabel: 'Previous',
        nextLabel: 'Next',
        pageSizeLabel: 'Rows',
        pageLabel: 'Page 1',
        total: 0,
      },
    });
    expect(view.get('.admin-pagination__summary').text()).toBe('0 items');
    expect(view.get('.admin-pagination__size').text()).toContain('Rows');
    expect(view.text()).not.toContain('Page 1');
    await view.setProps({ total: 20, itemCount: 20 });
    expect(view.text()).toContain('20 items');
    expect(view.find('.admin-pagination__size').exists()).toBe(true);
    expect(view.find('button[aria-label="Next"]').exists()).toBe(false);
    expect(view.find('button[aria-label="Previous"]').exists()).toBe(false);
    expect(view.find('.admin-pagination__page').exists()).toBe(false);
    await view.setProps({ total: 21, itemCount: 20, canNext: true });
    expect(view.text()).toContain('21 items · 2 pages');
    expect(view.text()).toContain('Page 1');
    await view.get('button[aria-label="Next"]').trigger('click');
    expect(view.emitted('next')).toHaveLength(1);

    // A usable cursor takes precedence over a stale total.
    await view.setProps({ total: 1, itemCount: 1, canNext: true });
    expect(
      view.get('button[aria-label="Next"]').attributes('disabled'),
    ).toBeUndefined();

    // Deleting the last row on a later page must not strand the user.
    await view.setProps({
      total: 0,
      itemCount: 0,
      page: 2,
      pageLabel: 'Page 2',
      canPrevious: true,
      canNext: false,
    });
    await view.get('button[aria-label="Previous"]').trigger('click');
    expect(view.emitted('previous')).toHaveLength(1);
    view.unmount();
  });
});
