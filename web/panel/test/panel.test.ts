import { afterEach, expect, it, vi } from 'vitest';
import { registerPanel, type AurigaTeamPanel } from '../src/index';
import { mountPanel, NativeWrapper } from './native-host';
const wrappers: NativeWrapper[] = [];
afterEach(() => wrappers.splice(0).forEach((wrapper) => wrapper.unmount()));
it('rejects a foreign constructor instead of silently treating it as this module', () => {
  const occupied = vi
    .spyOn(customElements, 'get')
    .mockReturnValue(class Foreign extends HTMLElement {});
  try {
    expect(() => registerPanel()).toThrow('different module');
  } finally {
    occupied.mockRestore();
  }
});
it('renders localized native content', () => {
  const wrapper = mountPanel({ locale: 'en', theme: 'light' });
  wrappers.push(wrapper);
  expect(wrapper.text()).toContain('Team panel');
  expect(wrapper.attributes('data-theme')).toBe('light');
});
it('mounts a native custom element with DSH shadow styles and reacts to host context', async () => {
  const wrapper = mountPanel({ locale: 'en', theme: 'light' });
  wrappers.push(wrapper);
  expect(
    wrapper.element.shadowRoot?.querySelector('style')?.textContent,
  ).toContain('--dsw-alias-bg-layer-1');
  await wrapper.setProps({ context: { locale: 'zh-CN', theme: 'dark' } });
  expect(wrapper.text()).toContain('团队面板');
  expect(wrapper.attributes('data-theme')).toBe('dark');
  expect(wrapper.findAll('[role="tab"]')).toHaveLength(2);
  expect(wrapper.find('[role="dialog"], form, iframe')).toEqual(
    expect.objectContaining({ element: undefined }),
  );
});
it('host presentation changes preserve resource filters and selected tab', async () => {
  const wrapper = mountPanel({
    mode: 'connect',
    protocol: 1,
    locale: 'en',
    fetch: async () =>
      new Response(JSON.stringify({ items: [] }), {
        headers: { 'content-type': 'application/json' },
      }),
  });
  wrappers.push(wrapper);
  await new Promise((resolve) => setTimeout(resolve, 0));
  await wrapper.get('input').setValue('keep');
  const before = wrapper.element.context!;
  await wrapper.setProps({
    context: { ...before, locale: 'zh-CN', theme: 'dark' },
  });
  expect(wrapper.get('input').element.value).toBe('keep');
  await wrapper.findAll('[role="tab"]')[1].trigger('click');
  await wrapper.setProps({ context: { ...before, locale: 'en' } });
  await vi.waitFor(() => expect(wrapper.text()).toContain('No installed'));
});
it('unchanged host snapshots and repeated active-tab clicks preserve DOM and requests', async () => {
  const fetch = vi.fn(
    async () =>
      new Response(JSON.stringify({ items: [] }), {
        headers: { 'content-type': 'application/json' },
      }),
  );
  const context = {
    mode: 'connect' as const,
    protocol: 1,
    locale: 'en',
    fetch,
  };
  const wrapper = mountPanel(context);
  wrappers.push(wrapper);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const input = wrapper.get('input').element;
  const tab = wrapper.findAll('[role="tab"]')[0].element!;
  const calls = fetch.mock.calls.length;
  input.focus();
  for (let i = 0; i < 5; i++) {
    await wrapper.setProps({ context: { ...context } });
    wrapper.element.showTab('market');
  }
  expect(wrapper.get('input').element).toBe(input);
  expect(wrapper.findAll('[role="tab"]')[0].element).toBe(tab);
  expect(wrapper.element.shadowRoot!.activeElement).toBe(input);
  expect(fetch.mock.calls.length).toBe(calls);
});

it('native tabs support keyboard navigation', () => {
  const wrapper = mountPanel({ locale: 'en' });
  wrappers.push(wrapper);
  wrapper
    .findAll('[role="tab"]')[0]
    .element!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    );
  expect(
    wrapper.findAll('[role="tab"]')[1].element?.getAttribute('aria-selected'),
  ).toBe('true');
});

it('has no product palette, font stack or standalone theme controls', () => {
  const wrapper = mountPanel();
  wrappers.push(wrapper);
  const css = wrapper.element.shadowRoot!.querySelector('style')!.textContent!;
  expect(css).not.toMatch(
    /#[0-9a-f]{3,8}\b|prefers-color-scheme|data-theme\s*=|font-family\s*:/i,
  );
  const themeLine =
    /color-mix\(\s*in srgb,\s*var\(--dsw-alias-label-primary, CanvasText\) (\d+%),\s*var\(--dsw-alias-bg-layer-1, Canvas\)\s*\)/g;
  expect([...css.matchAll(themeLine)].map((mix) => mix[1])).toEqual([
    '36%',
    '50%',
  ]);
  // Liquid-glass cards may color-mix host tokens; reject product RGB/HSL/hex glare.
  for (const mix of css.matchAll(/color-mix\((?:[^()]|\([^()]*\))+\)/g)) {
    expect(mix[0]).not.toMatch(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i);
    expect(mix[0]).toMatch(
      /--dsw-alias-|--dsw-menu-|--auriga-|--resource-|CanvasText|Canvas|currentColor|transparent/,
    );
  }
  expect(css).toContain('var(--resource-line, currentColor');
  expect(css).toContain('font: inherit');
  expect(css).toContain('--dsw-alias-state-error-primary');
  expect(css).toContain('--dsw-focus-ring-color');
  expect(css).toContain('.resource-install-progress-track');
  expect(css).toContain('animation: auriga-progress-indeterminate');
  // Installation activity stays visible even with reduced motion enabled.
  expect(css).not.toMatch(
    /\.resource-install-progress-bar\s*\{[^}]*animation(?:-name)?\s*:\s*none\b/,
  );
  expect(wrapper.attributes('data-theme')).toBe(null);
  expect(wrapper.findAll('select,[data-theme-toggle]')).toHaveLength(0);
});

it('showTab switches the resource view for a host-owned tab bar', async () => {
  registerPanel();
  const panel = document.createElement('auriga-team-panel') as AurigaTeamPanel;
  panel.context = {
    mode: 'connect',
    protocol: 1,
    locale: 'en',
    fetch: async () =>
      new Response(JSON.stringify({ items: [] }), {
        headers: { 'content-type': 'application/json' },
      }),
  };
  document.body.append(panel);
  const wrapper = new NativeWrapper(panel);
  wrappers.push(wrapper);
  expect(wrapper.find('[role="tab"][aria-selected="true"]').text()).toBe(
    'Resource market',
  );
  panel.showTab('mine');
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(wrapper.text()).toContain('No installed');
  expect(wrapper.text()).not.toContain('No shared');
  expect(wrapper.find('[role="tab"][aria-selected="true"]').text()).toBe(
    'My resources',
  );
});
