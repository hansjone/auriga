import { expect, it, vi } from 'vitest';
import {
  CategoryStrip,
  visibleCategories,
} from '../../shared/src/category-strip';

it('accounts for natural widths, gaps, the More button and a distant selection', () => {
  const widths = [80, 90, 70, 68];
  expect([...visibleCategories(widths, 320, 30, 4, 0)]).toEqual([0, 1, 2, 3]);
  expect([...visibleCategories(widths, 319, 30, 4, 0)]).toEqual([0, 1, 2]);
  expect([...visibleCategories(widths, 187, 30, 4, 3)]).toEqual([3, 0]);
  expect([...visibleCategories(widths, 143, 30, 4, 3)]).toEqual([3]);
});
it('shows only overflow entries, moves the selection into view, closes on outside click or Escape and repacks on resize', () => {
  let width = 220;
  const rect = vi
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockImplementation(function (this: HTMLElement) {
      return new DOMRect(
        0,
        0,
        this.classList.contains('market-categories')
          ? width
          : this.classList.contains('market-category-more')
            ? 30
            : this.dataset.count &&
                this.parentElement?.querySelector('[aria-expanded="true"]')
              ? 97
              : 80,
        30,
      );
    });
  let resize = () => {};
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  const options = ['dev', 'ops', 'docs'].map((id) => ({
    id,
    zh: id,
    en: id,
    icon: '',
    count: 1,
  }));
  options.push({ id: 'empty', zh: '空', en: 'Empty', icon: '', count: 0 });
  const strip = new CategoryStrip((id) => strip.update(options, id, 'zh-CN'));
  try {
    document.body.append(strip.root);
    strip.update(options, '', 'zh-CN');
    const more = strip.root.querySelector<HTMLButtonElement>(
      '.market-category-more',
    )!;
    const menu = strip.root.querySelector<HTMLElement>(
      '.market-category-menu',
    )!;
    const values = () =>
      Array.from(menu.querySelectorAll('button'), (item) => item.value);
    expect(values()).toEqual(['ops', 'docs']);
    expect(more.getAttribute('aria-label')).toBe('更多');
    const counts = () =>
      Array.from(
        strip.root.querySelectorAll<HTMLButtonElement>(
          '.market-category-filter',
        ),
        (item) => item.dataset.count,
      );
    expect(counts()).toEqual([undefined, '1', '1', '1']);
    width = 194;
    resize();
    expect(values()).toEqual(['ops', 'docs']);
    more.click();
    expect(more.ariaExpanded).toBe('true');
    expect(values()).toEqual(['dev', 'ops', 'docs']);
    more.click();
    expect(more.ariaExpanded).toBe('false');
    expect(values()).toEqual(['ops', 'docs']);
    width = 220;
    resize();
    more.click();
    expect(menu.hidden).toBe(false);
    menu.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    expect(menu.hidden).toBe(true);
    expect(more.ariaExpanded).toBe('false');
    more.click();
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(menu.hidden).toBe(true);
    expect(more.ariaExpanded).toBe('false');
    more.click();
    menu.querySelector<HTMLButtonElement>('[value="docs"]')!.click();
    expect(menu.hidden).toBe(true);
    expect(more.ariaExpanded).toBe('false');
    expect(values()).toEqual(['dev', 'ops']);
    expect(
      strip.root.querySelector(':scope > [aria-pressed="true"]')?.textContent,
    ).toBe('docs');
    width = 360;
    resize();
    expect(more.hidden).toBe(true);
    expect(values()).toEqual([]);
    width = 110;
    resize();
    expect(values()).toEqual(['', 'dev', 'ops']);
  } finally {
    strip.dispose();
    rect.mockRestore();
    vi.unstubAllGlobals();
  }
});

it('hides an empty strip and restores it when resources return', () => {
  const strip = new CategoryStrip(vi.fn());
  const empty = {
    id: 'dev',
    zh: '研发',
    en: 'Development',
    icon: '',
    count: 0,
  };
  try {
    strip.update([empty], '', 'en');
    expect(strip.root.hidden).toBe(true);
    strip.update([{ ...empty, count: 1 }], '', 'en');
    expect(strip.root.hidden).toBe(false);
    expect(strip.root.textContent).toContain('Development');
  } finally {
    strip.dispose();
  }
});
