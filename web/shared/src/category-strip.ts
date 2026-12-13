import { categoryLabel, type CategoryOption } from './plugin-market';

// Keep the selected category in the row even when it ranks below the fold.
export function visibleCategories(
  widths: number[],
  available: number,
  moreWidth: number,
  gap: number,
  active: number,
) {
  const visible = new Set([active]);
  const total = widths.reduce((sum, width) => sum + width + gap, -gap);
  if (total <= available || !available) return new Set(widths.keys());
  let remaining = available - widths[active] - gap - moreWidth;
  for (const [index, width] of widths.entries()) {
    if (index === active) continue;
    if (remaining < width + gap) break;
    remaining -= width + gap;
    visible.add(index);
  }
  return visible;
}

function button(text: string) {
  const element = document.createElement('button');
  element.textContent = text;
  element.type = 'button';
  return element;
}

export class CategoryStrip {
  readonly root = document.createElement('div');
  #more = button('»');
  #menu = document.createElement('div');
  #items: HTMLButtonElement[] = [];
  #observer?: ResizeObserver;
  #key = '';
  #active = 0;

  constructor(private choose: (value: string) => void) {
    this.root.className = 'market-categories';
    this.root.role = 'group';
    this.#more.className = 'market-category-more';
    this.#menu.className = 'market-category-menu';
    this.close();
    this.#more.onclick = (event) => {
      if (!this.#menu.hidden) return this.close();
      this.#menu.hidden = false;
      this.#more.ariaExpanded = 'true';
      this.#layout();
      if (!event.detail) this.#menu.querySelector('button')?.focus();
      document.addEventListener('pointerdown', this.#outside, true);
    };
    this.root.onkeydown = (event) => {
      if (event.key === 'Escape' && !this.#menu.hidden) {
        event.stopPropagation();
        this.close();
        this.#more.focus();
      }
    };
    this.root.addEventListener('focusout', (event) => {
      if (
        event.relatedTarget instanceof Node &&
        !this.root.contains(event.relatedTarget)
      )
        this.close();
    });
    if (typeof ResizeObserver !== 'undefined') {
      this.#observer = new ResizeObserver(() => this.#layout());
      this.#observer.observe(this.root);
    }
  }

  #outside = (event: PointerEvent) => {
    if (!event.composedPath().includes(this.root)) this.close();
  };

  close() {
    document.removeEventListener('pointerdown', this.#outside, true);
    if (this.#menu.hidden) return;
    this.#menu.hidden = true;
    this.#more.ariaExpanded = 'false';
    this.#layout();
  }

  dispose() {
    this.close();
    this.#observer?.disconnect();
    this.root.remove();
  }

  update(
    options: CategoryOption[],
    active: string,
    locale: string,
    disabled = false,
  ) {
    const key = JSON.stringify([options, active, locale]);
    if (key !== this.#key) {
      this.#key = key;
      this.close();
      const zh = locale.toLowerCase().startsWith('zh');
      this.root.ariaLabel = zh ? '功能分类' : 'Categories';
      this.#more.ariaLabel = zh ? '更多' : 'More';
      const labels = new Map<string, CategoryOption | undefined>([
        ['', undefined],
      ]);
      for (const row of options) {
        if (row.count > 0) labels.set(row.id, row);
      }
      // A type change can empty the active category. Keep All available to clear it.
      this.#active = 0;
      this.root.hidden = !active && labels.size === 1;
      this.#items = Array.from(labels, ([id, data], index) => {
        if (id === active) this.#active = index;
        const name = data
          ? categoryLabel(data, locale)
          : id || (zh ? '全部' : 'All categories');
        const item = button(name);
        item.title = name;
        if (data) item.dataset.count = String(data.count);
        item.value = id;
        item.className = 'market-category-filter';
        item.ariaPressed = String(id === active);
        item.onclick = () => {
          this.close();
          this.choose(id);
          this.#items
            .find((row) => row.value === id)
            ?.focus({ preventScroll: true });
        };
        return item;
      });
      this.#menu.replaceChildren();
      this.root.replaceChildren(this.#more, this.#menu);
      this.#layout();
    }
    if (disabled) this.close();
    for (const row of [...this.#items, this.#more]) row.disabled = disabled;
  }

  #layout() {
    if (this.root.hidden || !this.#items.length) return;
    const focused = this.root.querySelector<HTMLButtonElement>('button:focus');
    this.#more.hidden = false;
    // Measure in rank order with no flex shrink before moving the overflow.
    for (const item of this.#items) this.root.insertBefore(item, this.#more);
    this.root.classList.add('measuring');
    const width = (node: HTMLElement) => node.getBoundingClientRect().width;
    const visible = visibleCategories(
      this.#items.map(width),
      width(this.root),
      width(this.#more),
      parseFloat(getComputedStyle(this.root).columnGap) || 0,
      this.#active,
    );
    this.root.classList.remove('measuring');
    this.#items.forEach((item, index) => {
      if (!visible.has(index)) this.#menu.append(item);
    });
    this.#more.hidden = !this.#menu.childElementCount;
    if (this.#more.hidden) this.close();
    if (focused) {
      const next = focused.hidden
        ? this.#items[0]
        : this.#menu.hidden && this.#menu.contains(focused)
          ? this.#more
          : focused;
      next.focus({ preventScroll: true });
    }
  }
}
