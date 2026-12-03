import { messages } from './messages';
import style from './panel.css?inline';
import { SkillPanel } from './SkillPanel';
import { catalogStatus, DesktopCatalog } from './desktop-catalog';
import { element } from './market-ui';
import { canReadResources, type PanelContext } from './resources';

/** Both resource kinds use the same authenticated catalog and installation view. */
export class AurigaTeamPanel extends HTMLElement {
  private static desktopCatalogs = new WeakMap<
    NonNullable<PanelContext['catalogSession']>,
    DesktopCatalog
  >();
  private static suspendedScopes = new WeakSet<
    NonNullable<PanelContext['catalogSession']>
  >();
  private static desktopCatalog(context: PanelContext) {
    const scope = context.catalogSession;
    if (context.mode !== 'connect' || !scope || !canReadResources(context))
      return undefined;
    let value = this.desktopCatalogs.get(scope);
    if (!value) {
      value = new DesktopCatalog(context.fetch!, scope);
      if (this.suspendedScopes.has(scope)) value.suspend();
      this.desktopCatalogs.set(scope, value);
    }
    return value;
  }
  static async prefetchCatalog(context: PanelContext) {
    const catalog = this.desktopCatalog(context);
    await catalog?.prefetch();
    return catalogStatus(catalog?.error);
  }
  static resumeCatalog(scope: NonNullable<PanelContext['catalogSession']>) {
    this.suspendedScopes.delete(scope);
    const catalog = this.desktopCatalogs.get(scope);
    if (catalog) void catalog.resume();
  }
  static suspendCatalog(scope: NonNullable<PanelContext['catalogSession']>) {
    this.suspendedScopes.add(scope);
    this.desktopCatalogs.get(scope)?.suspend();
  }
  static clearCatalog(scope: NonNullable<PanelContext['catalogSession']>) {
    this.desktopCatalogs.get(scope)?.dispose();
    this.desktopCatalogs.delete(scope);
    this.suspendedScopes.delete(scope);
  }
  private value?: PanelContext;
  private kind: 'plugin' | 'skill' = 'plugin';
  private tab: 'market' | 'mine' = 'market';
  private view?: SkillPanel;
  private viewKey?: string;
  private hostActive = false;
  private needsRender = true;
  private content = document.createElement('section');
  private header = element('div', undefined, 'resource-header');
  private tabs = element('nav');
  private kindsBar = element('div', undefined, 'resource-kinds-bar');
  private kinds = element('nav', undefined, 'resource-kinds');
  private actions = element('div', undefined, 'resource-header-actions');
  private root: HTMLElement;
  constructor() {
    super();
    const shadow = this.attachShadow({ mode: 'open' });
    const css = document.createElement('style');
    css.textContent = style;
    this.root = element('aside', undefined, 'resources');
    this.tabs.setAttribute('role', 'tablist');
    this.header.append(this.tabs);
    this.kindsBar.append(this.kinds, this.actions);
    shadow.append(css, this.root);
  }
  get context() {
    return this.value;
  }
  set context(value: PanelContext | undefined) {
    const previous = this.value;
    const changed =
      !previous ||
      previous.mode !== value?.mode ||
      previous.protocol !== value?.protocol ||
      previous.catalogSession !== value?.catalogSession ||
      (!value?.catalogSession && previous.fetch !== value?.fetch) ||
      JSON.stringify(previous.resourceIdentity) !==
        JSON.stringify(value?.resourceIdentity);
    const presentationChanged =
      previous?.locale !== value?.locale || previous?.theme !== value?.theme;
    const accessChanged =
      canReadResources(previous) !== canReadResources(value);
    this.value = value;
    if (!changed && !presentationChanged && !accessChanged) {
      this.view?.present(value ?? {}, false);
      return;
    }
    if (changed) {
      this.view?.dispose();
      this.view = undefined;
      this.viewKey = undefined;
      if (
        previous?.catalogSession &&
        value?.catalogSession &&
        previous.catalogSession !== value.catalogSession
      )
        AurigaTeamPanel.clearCatalog(previous.catalogSession);
    } else this.view?.present(value ?? {});
    if (this.isConnected) this.render();
    else this.needsRender = true;
  }
  connectedCallback() {
    if (this.needsRender) this.render();
    this.view?.resume();
  }
  disconnectedCallback() {
    this.view?.pause();
  }
  destroy() {
    this.view?.dispose();
    if (this.value?.catalogSession)
      AurigaTeamPanel.clearCatalog(this.value.catalogSession);
    this.view = undefined;
    this.viewKey = undefined;
    this.value = undefined;
    this.hostActive = false;
    this.kind = 'plugin';
    this.tab = 'market';
    this.content.replaceChildren();
    this.render();
  }
  showTab(value: 'market' | 'mine') {
    const starting =
      !this.hostActive &&
      this.getAttribute('tabs') === 'host' &&
      this.value?.mode === 'connect';
    this.hostActive = true;
    if (this.tab === value && !starting) {
      this.view?.revalidate();
      return;
    }
    this.tab = value;
    this.render();
  }
  private render() {
    this.needsRender = false;
    const text =
      messages[this.value?.locale?.startsWith('en') ? 'en' : 'zh-CN'];
    if (this.value?.theme) this.root.dataset.theme = this.value.theme;
    else delete this.root.dataset.theme;
    this.root.setAttribute('aria-label', text.panel);
    this.root.replaceChildren(element('span', text.panel, 'sr-only'));
    this.tabs.setAttribute('aria-label', text.panel);
    this.tabs.replaceChildren();
    for (const value of ['market', 'mine'] as const) {
      const button = element('button', text[value]);
      button.type = 'button';
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', String(value === this.tab));
      button.setAttribute('aria-pressed', String(value === this.tab));
      button.tabIndex = value === this.tab ? 0 : -1;
      button.onclick = () => this.showTab(value);
      button.onkeydown = (event) => {
        if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
          event.preventDefault();
          this.showTab(
            event.key === 'Home'
              ? 'market'
              : event.key === 'End'
                ? 'mine'
                : this.tab === 'market'
                  ? 'mine'
                  : 'market',
          );
          this.tabs
            .querySelector<HTMLButtonElement>('[aria-selected="true"]')
            ?.focus();
        }
      };
      this.tabs.append(button);
    }
    this.root.append(this.header);
    if (this.tab === 'mine') {
      this.kinds.replaceChildren();
      for (const kind of ['plugin', 'skill'] as const) {
        const button = element(
          'button',
          kind === 'plugin'
            ? this.value?.locale?.startsWith('en')
              ? 'Plugins'
              : '插件'
            : this.value?.locale?.startsWith('en')
              ? 'Skills'
              : '技能',
        );
        button.type = 'button';
        button.className = 'resource-kind-tab';
        button.setAttribute('aria-pressed', String(kind === this.kind));
        button.onclick = () => {
          if (this.kind === kind) return;
          this.kind = kind;
          this.render();
        };
        this.kinds.append(button);
      }
      this.kinds.setAttribute(
        'aria-label',
        this.value?.locale?.startsWith('en') ? 'Resource kind' : '资源类型',
      );
      this.root.append(this.kindsBar);
    } else this.actions.replaceChildren();
    if (!canReadResources(this.value)) {
      this.view?.dispose();
      this.view = undefined;
      this.viewKey = undefined;
      this.actions.replaceChildren();
      const notice = element(
        'p',
        this.value?.protocol !== undefined && this.value.protocol !== 1
          ? text.protocol
          : this.value?.mode === 'managed'
            ? text.managed
            : text.disconnected,
        'notice',
      );
      notice.setAttribute('role', 'status');
      this.root.append(notice);
      return;
    }
    if (
      this.value?.mode === 'connect' &&
      this.getAttribute('tabs') === 'host' &&
      !this.hostActive
    )
      return;
    this.root.append(this.content);
    const key = this.tab === 'market' ? 'market' : 'mine:' + this.kind;
    if (!this.view || this.viewKey !== key) {
      this.view?.dispose();
      this.viewKey = key;
      this.view = new SkillPanel(
        this.content,
        this.value!,
        this.tab === 'mine',
        this.tab === 'mine' ? this.kind : 'plugin',
        AurigaTeamPanel.desktopCatalog(this.value!),
        this.tab === 'mine' ? this.actions : undefined,
        (filter) => {
          if (filter === 'plugin' || filter === 'skill') this.kind = filter;
        },
      );
    }
  }
}
