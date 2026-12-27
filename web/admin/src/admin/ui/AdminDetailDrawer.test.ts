import { flushPromises, mount } from '@vue/test-utils';
import { createAurigaI18n } from '@auriga/shared';
import { h, nextTick } from 'vue';
import { afterEach, expect, it } from 'vitest';
import App from '../../App.vue';
import AdminDetailDrawer from './AdminDetailDrawer.vue';

function render(size?: string) {
  const i18n = createAurigaI18n();
  const wrapper = mount(App, {
    attachTo: document.body,
    global: {
      plugins: [i18n],
      stubs: {
        RouterView: {
          render: () =>
            h(AdminDetailDrawer, { open: true, title: '请求详情', size }),
        },
      },
    },
  });
  return { i18n, wrapper };
}

afterEach(() => {
  document.body.innerHTML = '';
});

it.each([undefined, '600px', 'min(660px, 96vw)'])(
  'keeps the requested size %s on wide screens and caps the drawer on small screens',
  async (size) => {
    const { wrapper } = render(size);
    try {
      await flushPromises();
      const dialog = wrapper.get<HTMLElement>('[role="dialog"]').element;
      expect(dialog.style.maxWidth).toBe('100%');
      expect(dialog.style.width).toBe(size ?? '640px');
    } finally {
      wrapper.unmount();
    }
  },
);

it('follows the active admin language while a detail drawer is open', async () => {
  const { i18n, wrapper } = render();
  try {
    await flushPromises();
    const closeLabel = () =>
      wrapper.get('.el-drawer__close-btn').attributes('aria-label');
    expect(closeLabel()).toBe('关闭此对话框');
    i18n.global.locale.value = 'en';
    await nextTick();
    expect(closeLabel()).toBe('Close this dialog');
    i18n.global.locale.value = 'zh-CN';
    await nextTick();
    expect(closeLabel()).toBe('关闭此对话框');
  } finally {
    wrapper.unmount();
  }
});
