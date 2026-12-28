import { CategoryStrip } from '../../shared/src/category-strip';
import { pickResourceText } from '../../shared/src/locale';
import { type ResourceTagOptions } from '../../shared/src/resource-metadata';
import {
  canInstallVersion,
  canReadPackage,
  canRequest,
  installVersionId,
  plannedTarget,
} from './install-access';
import { compareVersions } from './version';
import type { NativePluginBundle } from './resources';
import {
  marketAuthor,
  marketCategories,
  categoryLabel,
  type CategoryOption,
  type MarketCategory,
  marketDepartment,
  marketSummary,
  marketTitle,
  validateStar,
  type MarketSort,
} from '../../shared/src/plugin-market';
import {
  departmentDisplay,
  element,
  fitResourceTags,
  fieldList,
  formatResourceTime,
  lucideIcon,
  pageWindow,
  refreshCwIcon,
  resourceHeading,
  resourceIcon,
  resourceUsage,
  type ResourceIconOptions,
} from './market-ui';
import {
  diagnosticRepairHint,
  pluginFailureHeadline,
  resourceErrorMessage,
  ResourceDiagnosticError,
  type ResourceRepairAction,
} from './resource-diagnostics';
import {
  catalogRequest,
  catalogStatus,
  defaultMarketPageSize,
  isCatalogAccessError,
  marketQueryKey,
  marketPath,
  readMarketPage,
  marketVersionId,
  needsNativeIdentity,
  nativeIndex,
  validateInstallations,
  type DesktopCatalog,
  type InstallationSnapshot,
  type MarketListQuery,
} from './desktop-catalog';
import type {
  LocalObservation,
  LocalResource,
  PanelContext,
  SkillPackage as Package,
  SkillVersion as Version,
  SkillInstallation as Installation,
} from './resources';

type Artwork = Pick<ResourceIconOptions, 'category' | 'icon'>;
type MyResource = { name: string } & (
  | { source: 'local'; item: LocalResource; row?: Installation }
  | { source: 'platform'; row: Installation }
);
function wantsEnabled({ resource }: Installation) {
  return (
    (resource.desiredState ?? (resource.enabled ? 'ENABLED' : 'DISABLED')) ===
    'ENABLED'
  );
}

type MarketStatus = 'all' | 'installed' | 'upgradable' | 'failed';
function validNativeSource(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

type MineStatus = 'all' | 'enabled' | 'disabled' | 'private';
type MarketMenu = 'kind' | 'tag' | 'status' | 'sort';
const marketPageSizes: readonly number[] = [24, defaultMarketPageSize, 100];

function sizeResourceGrid(grid: HTMLElement, width: number) {
  const gap = Number.parseFloat(getComputedStyle(grid).columnGap);
  const min = 260;
  const ideal = 300;
  const max = 360;
  const widthWithGap = width + gap;
  const fits = Math.max(1, Math.floor(widthWithGap / (min + gap)));
  const idealColumns = widthWithGap / (ideal + gap);
  const lower = Math.max(1, Math.floor(idealColumns));
  const upper = Math.min(fits, lower + 1);
  const track = (columns: number) => widthWithGap / columns - gap;
  // Track widths decrease as columns are added. Only the two counts around
  // the ideal can be closest, and the higher count must fit the minimum.
  const columns =
    Math.abs(track(upper) - ideal) <= Math.abs(track(lower) - ideal)
      ? upper
      : lower;
  const cardWidth = Math.min(max, track(columns));
  grid.style.setProperty('--resource-grid-columns', String(columns));
  grid.style.setProperty('--resource-card-width', `${cardWidth}px`);
}

/** Native resource channel owns identity, downloads and all filesystem operations. */
export class SkillPanel {
  #epoch = 0;
  #controller?: AbortController;
  #packages: Package[] = [];
  #rows: Installation[] = [];
  #installationsByPackage = new Map<string, Installation>();
  #replaceRows(rows: Installation[]) {
    this.#rows = rows;
    this.#installationsByPackage.clear();
    for (const row of rows) {
      const id = row.resource.identity.packageId;
      // Keep the first match, as multiple installations can share a package.
      if (!this.#installationsByPackage.has(id))
        this.#installationsByPackage.set(id, row);
    }
  }
  #versions: Version[] = [];
  #selected?: Package;
  #detailTab: 'status' | 'overview' | 'versions' = 'overview';
  // undefined while reading, null after an empty or failed inspection.
  #nativeBundle?: NativePluginBundle | null;
  #nativeRead?: {
    name: string;
    row?: Installation;
    inventory?: DesktopCatalog['nativeInventory'];
  };
  #nativeBundleBusy = false;
  #nativeBundleError = '';
  #nativeBundleNotice = '';
  /** Bumped on detail reset / newer action so late native results cannot mutate another pack. */
  #nativeActionSeq = 0;
  #expandedVersionIds = new Set<string>();
  #pendingListScroll?: number;
  #versionCursor?: string;
  #busy = false;
  #sharedAvailable?: boolean;
  #summaries = new Map<string, Version>();
  #mineVersions = new Map<string, { version?: Version; pack?: Package }>();
  #mineVersionRead?: AbortController;
  #pendingRestart = false;
  #hostBusy = false;
  #search = '';
  #activeTag = '';
  #activeCategory = '';
  #categoryOptions?: CategoryOption[];
  #tagOptions?: ResourceTagOptions;
  #gridResize?: ResizeObserver;
  #kindFilter: 'all' | 'plugin' | 'skill' = 'all';
  #page = 1;
  #pageSize = defaultMarketPageSize;
  #total = 0;
  #openMarketMenu?: MarketMenu;
  #marketMenuCloser?: () => void;
  #sort: MarketSort = '';
  #sharedReason?: string;
  #confirmation?: {
    packageId: string;
    versionId: string;
    action: string;
    key: string;
    token: string;
    kind: 'plugin' | 'skill';
  };
  #skillInstallRequest?: string;
  #noticeText = '';
  #noticeTimer?: ReturnType<typeof setTimeout>;
  get #refreshNotice() {
    return this.#text(
      '如需更新斜杠指令，请保存草稿后刷新页面。',
      'Save drafts and reload to refresh slash commands.',
    );
  }
  get #notice() {
    return this.#noticeText;
  }
  set #notice(message: string) {
    clearTimeout(this.#noticeTimer);
    this.#noticeTimer = undefined;
    this.#noticeText = this.#paused && !this.#confirmation ? '' : message;
    if (
      this.#noticeText &&
      !this.#confirmation &&
      this.#noticeText !== this.#refreshNotice
    )
      this.#noticeTimer = setTimeout(() => this.#dismissNotice(), 4500);
  }
  #dismissNotice() {
    this.#notice = '';
    this.root.querySelector('.resource-operation-notice')?.remove();
  }
  #failed = false;
  #doctorOpen = false;
  #doctorLoading = false;
  private doctorData?: {
    environment?: { platform?: string; localPathOk?: boolean };
    trust?: {
      loaded?: boolean;
      releaseKids?: string[];
      revocationKids?: string[];
      reason?: string;
    };
    guardian?: { state?: string; leaseRemainingMs?: number };
    locks?: { hostLock?: { occupied?: boolean; stale?: boolean } };
    reconciliation?: {
      failedPlugins?: number;
      orphans?: {
        stagingCount?: number;
        tempPluginCount?: number;
        recoveredCount?: number;
      };
    };
  };
  #doctorError = '';
  #repairNotice = '';
  #mineStatusFilter: MineStatus = 'all';
  #batchUpdate?: {
    total: number;
    done: number;
    succeeded: number;
    failed: string[];
    cancelled: boolean;
    running: boolean;
  };
  #mineNativeBusy = new Set<string>();
  #confirmDeletePrivateSkill?: string;
  #confirmUninstallPlugin?: { name: string; source: string };
  #privateEditor?: {
    name: string;
    enabled: boolean;
    revision?: string;
    source: string;
    busy?: boolean;
    error?: string;
  };
  private privateSubmit?: {
    name: string;
    enabled: boolean;
    revision: string;
    snapshotId?: string;
    targets: Array<{ id: string; name: string }>;
    packageId: string;
    version: string;
    license: string;
    author: string;
    reason: string;
    busy?: boolean;
    error?: string;
  };
  #searchTimer?: ReturnType<typeof setTimeout>;
  #paused = false;
  #checkNativeChanges = () => {
    if (!this.#paused && document.visibilityState === 'visible')
      void this.desktop?.checkNativeChanges(
        this.#selected,
        this.mine,
        this.#controller?.signal,
      );
  };
  #scrollPosition?: { key: string; top: number };
  get #scrollKey() {
    return this.#selected?.id ?? this.#renderedMarketKey ?? 'mine';
  }
  #trackScroll = (event: Event) => {
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      target.matches('.cards, .resource-detail')
    )
      this.#scrollPosition = { key: this.#scrollKey, top: target.scrollTop };
  };
  constructor(
    private root: HTMLElement,
    private context: PanelContext,
    private mine: boolean,
    private kind: 'plugin' | 'skill' = 'skill',
    private desktop?: DesktopCatalog,
    private onKind?: (kind: 'all' | 'plugin' | 'skill') => void,
  ) {
    this.root.addEventListener('scroll', this.#trackScroll, true);
    if (desktop) {
      this.#controller = new AbortController();
      desktop.listeners.add(this.#syncDesktop);
      document.addEventListener('visibilitychange', this.#checkNativeChanges);
      document.defaultView?.addEventListener('focus', this.#checkNativeChanges);
      this.revalidate();
      this.#syncDesktop();
    } else void this.#load();
  }
  pause() {
    this.#paused = true;
    if (this.#portalMine && this.#busy) {
      // A detached panel aborts the read. Resume from a clean list.
      this.#selected = undefined;
      this.#mineVersions.clear();
      this.#syncMinePackages();
    }
    this.#categories?.close();
    this.#mineVersionRead?.abort();
    if (!this.#confirmation) this.#dismissNotice();
    this.#detailRequest++;
    this.#closeMarketMenu();
  }
  resume() {
    if (!this.#paused) return;
    this.#paused = false;
    if (this.desktop) this.#syncDesktop();
    if (this.#doctorOpen || this.mine) this.render();
    const scroll = this.root.querySelector('.cards, .resource-detail');
    if (scroll && this.#scrollPosition?.key === this.#scrollKey)
      scroll.scrollTop = this.#scrollPosition.top;
    this.revalidate();
  }
  revalidate() {
    this.#checkNativeChanges();
    if (this.mine) void this.desktop?.prefetch(true);
    else void this.desktop?.refresh(undefined, this.#marketQuery(), false);
  }
  dispose() {
    this.#resetNativeBundleState();
    this.#categories?.dispose();
    this.#gridResize?.disconnect();
    this.#mineVersionRead?.abort();
    this.root.removeEventListener('scroll', this.#trackScroll, true);
    document.removeEventListener('visibilitychange', this.#checkNativeChanges);
    document.defaultView?.removeEventListener(
      'focus',
      this.#checkNativeChanges,
    );
    this.desktop?.listeners.delete(this.#syncDesktop);
    this.#dismissNotice();
    this.#detailRequest++;
    this.#closeMarketMenu(false);
    if (this.#searchTimer) clearTimeout(this.#searchTimer);
    if (this.#keyHandler) {
      this.root.removeEventListener('keydown', this.#keyHandler);
      this.#keyHandler = undefined;
    }
    this.#searchWrap = undefined;
    this.#searchInput = undefined;
    this.#chromeEl = undefined;
    this.#marketCountEl = undefined;
    this.#epoch++;
    this.#controller?.abort();
  }

  #closeMarketMenu(sync = true) {
    this.#marketMenuCloser?.();
    this.#marketMenuCloser = undefined;
    if (!this.#openMarketMenu) return;
    this.#openMarketMenu = undefined;
    if (sync) this.#syncMarketMenus();
  }
  #desktopError?: unknown;
  #pluginActionErrors = new Map<
    string,
    { versionId?: string; reason: string; trace_id?: string; message: string }
  >();
  #statusFilter: MarketStatus = 'all';
  #keyHandler?: (event: KeyboardEvent) => void;
  #activeKinds(): ('plugin' | 'skill')[] {
    if (this.mine) return [this.kind];
    if (this.#kindFilter === 'all') return ['plugin', 'skill'];
    return [this.#kindFilter];
  }

  #marketQuery(): MarketListQuery {
    return {
      page: this.#page,
      pageSize: this.#pageSize,
      kind: this.#kindFilter === 'all' ? undefined : this.#kindFilter,
      search: this.#search,
      category: this.#activeCategory || undefined,
      tag: this.#activeTag || undefined,
      tagLocale: this.#activeTag ? this.#locale : undefined,
      sort: this.#sort,
    };
  }

  #desktopView?: readonly unknown[];
  #listReading = false;
  get #kindNavigationBlocked() {
    return (
      (this.#busy && !this.#listReading) || this.desktop?.mutating === true
    );
  }

  #syncDesktop = () => {
    if (this.#paused) return;
    const desktop = this.desktop!;
    const snapshot = desktop.snapshot;
    const confirmation = this.#confirmUninstallPlugin;
    if (confirmation) {
      const item = nativeIndex(desktop.nativeInventory)?.byName.plugin.get(
        confirmation.name,
      );
      if (
        !item ||
        !this.#currentLocalPlugin(item) ||
        item.nativeSourceId !== confirmation.source
      )
        this.#confirmUninstallPlugin = undefined;
    }
    // Snapshots and version pages are replaced, not mutated. A progress tick
    // need not serialize every resource and every previously opened detail.
    // Phase/attempt omitted so progress ticks only hit syncPluginProgress.
    // Tracking/queue still remount cards so Install↔Installing stays accurate.
    const view = [
      snapshot,
      desktop.nativeInventory,
      !this.mine && !snapshot && desktop.pageFor(this.#marketQuery()),
      this.#selected && desktop.versions.get(this.#selected.id),
      this.#selected && desktop.versionFailure,
      desktop.pendingPluginResult,
      desktop.pluginTrackingKey,
      desktop.mutating,
      desktop.stale,
      marketQueryKey(this.#marketQuery()),
    ];
    if (
      this.#desktopView &&
      view.every((value, i) => value === this.#desktopView![i])
    ) {
      // A read with a usable snapshot only updates the refresh indicator.
      const previousError = this.#desktopError;
      this.#desktopError = desktop.error;
      this.#syncReadNotice();
      this.#syncPluginProgress();
      if (
        catalogStatus(desktop.error) === 401 &&
        catalogStatus(previousError) !== 401
      )
        this.#authenticationRequired();
      const refresh = this.root.querySelector<HTMLButtonElement>(
        'button.resource-refresh',
      );
      if (refresh) this.#syncRefreshButton(refresh);
      this.#syncBusyState();
      if (
        !this.mine &&
        snapshot?.marketPage &&
        !desktop.pageFor(this.#marketQuery()) &&
        !desktop.loading &&
        !desktop.stale &&
        !desktop.error
      )
        void this.#load();
      return;
    }
    this.#desktopView = view;
    const page = this.mine ? undefined : desktop.pageFor(this.#marketQuery());
    this.#tagOptions = page?.tagOptions;
    if (page || !snapshot || desktop.stale)
      this.#categoryOptions = page?.categoryOptions;
    this.#installationSnapshot(snapshot?.installations ?? { items: [] });
    if (this.mine) {
      if (this.#portal && desktop.mutating) this.#mineVersionRead?.abort();
      this.#syncMinePackages();
    } else if (page) {
      this.#packages = page.packages;
      this.#summaries = page.summaries;
      this.#total = page.total;
      this.#page = page.query.page;
    } else if (snapshot && !snapshot.marketPage) {
      const kinds = this.#activeKinds();
      this.#packages = kinds.flatMap((kind) => snapshot.market[kind].packages);
      this.#summaries = new Map();
      for (const kind of kinds)
        for (const [id, version] of snapshot.market[kind].summaries)
          this.#summaries.set(id, version);
      this.#total = this.#packages.length;
    } else {
      this.#packages = [];
      this.#summaries = new Map();
      this.#total = 0;
    }
    if (this.#selected) {
      this.#selected = this.#packages.find(
        (pack) => pack.id === this.#selected?.id && canReadPackage(pack),
      );
      if (!this.#portalMine || !this.#selected) {
        const details =
          this.#selected && desktop.versions.get(this.#selected.id);
        this.#versions = details?.items ?? [];
        this.#versionCursor = details?.nextCursor;
      }
    }
    if ((desktop.stale || !snapshot) && this.#confirmation) {
      this.#confirmation = undefined;
      this.#dismissNotice();
    }
    const needsAuth =
      desktop.error !== this.#desktopError &&
      catalogStatus(desktop.error) === 401;
    this.#desktopError = desktop.error;
    this.render();
    if (needsAuth) this.#authenticationRequired();
    // A tab opened during another query's refresh waits for that read, then
    // loads only its missing query rather than enqueueing duplicate refreshes.
    if (
      !this.mine &&
      snapshot?.marketPage &&
      !page &&
      !desktop.loading &&
      !desktop.stale &&
      !desktop.error
    )
      void this.#load();
  };
  get #pending() {
    return (
      this.#busy ||
      (this.desktop?.loading === true && !this.desktop.snapshot) ||
      this.desktop?.mutating === true
    );
  }
  #syncBusyState() {
    this.root.setAttribute(
      'aria-busy',
      String(this.#pending || this.desktop?.loading === true),
    );
  }
  present(context: PanelContext, render = true) {
    if (this.context.locale !== context.locale) {
      this.#chromeEl = undefined;
      this.#searchWrap = undefined;
      this.#searchInput = undefined;
    }
    this.context = context;
    if (render) this.render();
  }
  get #label() {
    return this.kind === 'plugin'
      ? this.#text('插件', 'Plugin')
      : this.#text('技能', 'Skill');
  }
  #installationSnapshot(value: InstallationSnapshot) {
    validateInstallations(value);
    const kinds = this.#activeKinds();
    this.#replaceRows(
      value.items.filter((r: Installation) =>
        kinds.includes(r.resource.identity.kind as 'plugin' | 'skill'),
      ),
    );
    this.#sharedAvailable = value.sharedAvailable !== false;
    this.#sharedReason = value.sharedUnavailableReason;
    this.#pendingRestart = !!value.pendingRestart;
    this.#hostBusy = value.hostBusy === true;
  }
  get #portal() {
    return this.context.catalogSession?.portal;
  }
  get #portalMine() {
    return !!(this.mine && this.#portal);
  }
  get #zh() {
    return !this.context.locale?.startsWith('en');
  }
  get #locale(): 'zh-CN' | 'en' {
    return this.#zh ? 'zh-CN' : 'en';
  }
  #text(zh: string, en: string) {
    return this.#zh ? zh : en;
  }
  #status(value: string) {
    const zh: Record<string, string> = {
      applying: '正在应用',
      applied: '已生效',
      failed: '失败',
      pending_restart: '待重启 DSH',
      superseded: '已被新选择替代',
      overridden: '被同名技能覆盖',
      expired: '已过期',
      revoked: '已撤销',
      disabled: '已关闭',
      removed: '已卸载',
      draft: '草稿',
      pending_review: '待审核',
      approved: '审核通过',
      rejected: '审核驳回',
      published: '已发布',
      deprecated: '已下架',
      withdrawn: '已撤回',
    };
    return this.#zh
      ? (zh[value] ?? '未知状态')
      : value === 'published'
        ? 'Published'
        : value.replaceAll('_', ' ');
  }

  #nativePluginText(
    value: string | Readonly<Record<string, string>> | undefined,
    fallback = '',
  ) {
    if (typeof value === 'string') return value.trim() || fallback;
    const language = this.context.locale?.toLowerCase() ?? 'zh';
    const localized =
      this.#zh && (value?.[language] ?? value?.zh ?? value?.['zh-cn']);
    return localized || value?.en || fallback;
  }
  #nativeBundleErrors(bundle?: NativePluginBundle | null): string | undefined {
    if (!bundle) return undefined;
    const parts: string[] = [];
    const pushUnique = (text?: string) => {
      const trimmed = text?.trim();
      if (trimmed && !parts.includes(trimmed)) parts.push(trimmed);
    };
    pushUnique(bundle.error);
    for (const comp of bundle.components ?? []) {
      const err = comp.error?.trim();
      if (!err) continue;
      const label = this.#nativePluginText(
        comp.meta?.title,
        comp.title || comp.moduleName,
      );
      pushUnique(label && !err.includes(label) ? `${label}: ${err}` : err);
    }
    return parts.length ? parts.join('\n') : undefined;
  }

  #pluginFailure(
    card: HTMLElement,
    row?: Installation,
    packageId?: string,
    compactPack?: Package,
    fallbackDetail?: string,
  ) {
    const serverFailure =
      row?.state === 'failed' || row?.lastInstallFailed
        ? row.resource.identity.kind === 'plugin'
          ? row.pluginFailure
          : row.skillFailure
        : undefined;
    if (row && serverFailure) {
      this.#pluginActionErrors.delete(row.resource.identity.packageId);
      const { reason, trace_id, stage, detail } = serverFailure;
      const effectiveDetail = detail?.trim() || fallbackDetail?.trim();
      const headline = pluginFailureHeadline({ reason, stage }, !this.#zh);
      if (compactPack)
        return card.append(this.#detailButton(compactPack, headline));
      card.append(this.#badge(headline));
      card.append(
        element(
          'p',
          resourceErrorMessage(
            new ResourceDiagnosticError(reason, trace_id),
            !this.#zh,
          ),
          'notice',
        ),
      );
      if (effectiveDetail) {
        card.append(element('pre', effectiveDetail, 'native-plugin-error'));
      }
      this.#appendCopyDiagnostic(card, {
        packageId: row.resource.identity.packageId,
        reason,
        stage,
        trace_id,
        detail: effectiveDetail,
      });
      return;
    }
    const id = packageId ?? row?.resource.identity.packageId;
    if (!id) return;
    const local = this.#pluginActionErrors.get(id);
    if (!local) return;
    // Keep upgrade/action failures until retry, success for that version, or
    // the server itself reports failed — do not clear when the row stays applied.
    if (
      row &&
      row.state === 'applied' &&
      row.resource.identity.versionId === local.versionId
    ) {
      this.#pluginActionErrors.delete(id);
      return;
    }
    const localHeadline = pluginFailureHeadline(
      { reason: local.reason },
      !this.#zh,
    );
    if (compactPack)
      return card.append(this.#detailButton(compactPack, localHeadline));
    card.append(this.#badge(localHeadline));
    card.append(element('p', local.message, 'notice'));
    const localFallback = fallbackDetail?.trim();
    if (localFallback && !local.message.includes(localFallback)) {
      card.append(element('pre', localFallback, 'native-plugin-error'));
    }
    this.#appendCopyDiagnostic(card, {
      packageId: id,
      reason: local.reason,
      trace_id: local.trace_id,
      ...(localFallback ? { detail: localFallback } : {}),
    });
  }

  #appendCopyDiagnostic(
    card: HTMLElement,
    info: {
      packageId: string;
      reason: string;
      stage?: string;
      trace_id?: string;
      detail?: string;
    },
  ) {
    if (typeof navigator?.clipboard?.writeText !== 'function') return;
    const copyBtn = this.#button(
      this.#text('复制诊断信息', 'Copy diagnostics'),
      () => {
        const text = [
          `packageId=${info.packageId}`,
          `reason=${info.reason}`,
          ...(info.stage ? [`stage=${info.stage}`] : []),
          ...(info.trace_id ? [`trace_id=${info.trace_id}`] : []),
          ...(info.detail ? [`detail=${info.detail}`] : []),
        ].join(' ');
        void navigator.clipboard.writeText(text).then(() => {
          copyBtn.textContent = this.#text('已复制', 'Copied');
          setTimeout(() => {
            copyBtn.textContent = this.#text(
              '复制诊断信息',
              'Copy diagnostics',
            );
          }, 1500);
        });
      },
    );
    copyBtn.className = 'secondary';
    const actions = element('div', undefined, 'resource-actions');
    actions.append(copyBtn);
    if (this.desktop) {
      const exportBtn = this.#button(
        this.#text('导出诊断包', 'Export diagnostics'),
        () => {
          exportBtn.disabled = true;
          exportBtn.textContent = this.#text('正在导出…', 'Exporting…');
          void this.#exportDiagnosticsBundle().then((ok) => {
            exportBtn.disabled = false;
            exportBtn.textContent = ok
              ? this.#text('已导出诊断包', 'Exported')
              : this.#text('导出失败，点击重试', 'Export failed, retry');
          });
        },
      );
      exportBtn.className = 'secondary';
      actions.append(exportBtn);
      const repairAction = diagnosticRepairHint(info.reason);
      if (repairAction) {
        const repairBtn = this.#button(
          this.#repairActionLabel(repairAction),
          () => {
            void this.#triggerRepair(repairAction);
          },
        );
        repairBtn.className = 'secondary';
        actions.append(repairBtn);
      }
    }
    card.append(actions);
  }

  #repairActionLabel(action: ResourceRepairAction): string {
    switch (action) {
      case 'reclaim_stale_lock':
        return this.#text('回收僵尸锁', 'Reclaim stale lock');
      case 'clean_orphans':
        return this.#text('清理孤儿缓存', 'Clean orphan cache');
      case 'refresh_trust_and_sync':
        return this.#text('刷新信任根并同步', 'Refresh trust & sync');
      case 'clear_stale_failures':
        return this.#text('清除陈旧失败态', 'Clear stale failures');
    }
  }

  async #loadDoctor() {
    if (!this.desktop || this.#doctorLoading) return;
    const signal = this.#controller?.signal;
    this.#doctorLoading = true;
    this.#doctorError = '';
    this.render();
    try {
      this.doctorData = (await this.desktop.fetchDoctor(
        signal,
      )) as typeof this.doctorData;
    } catch (error) {
      this.#doctorError = resourceErrorMessage(error, !this.#zh);
    } finally {
      this.#doctorLoading = false;
      if (!signal?.aborted && !this.#paused) this.render();
    }
  }

  async #triggerRepair(action: ResourceRepairAction) {
    if (!this.desktop) return;
    const signal = this.#controller?.signal;
    this.#repairNotice = this.#text('正在执行修复…', 'Running repair…');
    this.render();
    try {
      const res = await this.desktop.runRepair(action, signal);
      this.#repairNotice = res?.changed
        ? this.#text(
            '修复完成，正在刷新状态。',
            'Repair completed; refreshing state.',
          )
        : this.#text('检查完成，暂无可清理项。', 'Nothing stale to clean.');
      if (this.#doctorOpen && !signal?.aborted && !this.#paused)
        void this.#loadDoctor();
    } catch (error) {
      this.#repairNotice = resourceErrorMessage(error, !this.#zh);
    } finally {
      if (!signal?.aborted && !this.#paused) this.render();
    }
  }

  #renderDoctorPanel(): HTMLElement {
    const panel = element('section', undefined, 'card resource-doctor-panel');
    const head = element('div', undefined, 'resource-card-footer');
    head.append(
      element(
        'strong',
        this.#text('资源市场诊断与自愈', 'Resource Market Diagnostics'),
      ),
    );
    const headActions = element('div', undefined, 'resource-actions');
    const reload = this.#button(
      this.#text('重新检测', 'Re-check'),
      () => {
        void this.#loadDoctor();
      },
      this.#doctorLoading,
    );
    reload.className = 'secondary';
    const exportBtn = this.#button(
      this.#text('导出诊断包', 'Export bundle'),
      () => {
        exportBtn.disabled = true;
        void this.#exportDiagnosticsBundle().then((ok) => {
          exportBtn.disabled = false;
          this.#repairNotice = ok
            ? this.#text('诊断包已导出。', 'Diagnostics bundle exported.')
            : this.#text(
                '诊断包导出失败，请检查桌面设置服务。',
                'Diagnostics export failed.',
              );
          this.render();
        });
      },
    );
    exportBtn.className = 'secondary';
    const closeBtn = this.#button(this.#text('收起', 'Close'), () => {
      this.#doctorOpen = false;
      this.render();
    });
    closeBtn.className = 'secondary';
    headActions.append(reload, exportBtn, closeBtn);
    head.append(headActions);
    panel.append(head);
    const readError = element('p', undefined, 'muted');
    readError.dataset.catalogReadError = '';
    panel.append(readError);
    if (this.#repairNotice)
      panel.append(element('p', this.#repairNotice, 'notice'));
    if (this.#doctorLoading) {
      panel.append(
        element(
          'p',
          this.#text('正在采集本机诊断信息…', 'Collecting diagnostics…'),
          'muted',
        ),
      );
      return panel;
    }
    if (this.#doctorError) {
      panel.append(element('p', this.#doctorError, 'notice'));
      return panel;
    }
    const d = this.doctorData;
    if (d) {
      const leaseMs = d.guardian?.leaseRemainingMs;
      const leaseText =
        typeof leaseMs === 'number'
          ? leaseMs > 0
            ? this.#text(
                `剩余 ${Math.ceil(leaseMs / 60000)} 分钟`,
                `${Math.ceil(leaseMs / 60000)}m remaining`,
              )
            : this.#text('已过期', 'Expired')
          : this.#text('未知', 'Unknown');
      const lockText = d.locks?.hostLock?.occupied
        ? d.locks.hostLock.stale
          ? this.#text('已占用（疑似僵尸锁）', 'Occupied (stale)')
          : this.#text('正常占用中', 'Active')
        : this.#text('空闲', 'Idle');
      const orphans = d.reconciliation?.orphans ?? {};
      const orphanTotal =
        (orphans.stagingCount ?? 0) +
        (orphans.tempPluginCount ?? 0) +
        (orphans.recoveredCount ?? 0);
      panel.append(
        fieldList([
          [
            this.#text('运行环境', 'Environment'),
            `${d.environment?.platform ?? '-'} · ${d.environment?.localPathOk ? this.#text('路径正常', 'Path OK') : this.#text('路径受限', 'Path restricted')}`,
          ],
          ...(this.#portal
            ? []
            : ([
                [
                  this.#text('信任根', 'Trust roots'),
                  d.trust?.loaded
                    ? `release=${(d.trust.releaseKids ?? []).length}, revocation=${(d.trust.revocationKids ?? []).length}`
                    : (d.trust?.reason ?? this.#text('未加载', 'Not loaded')),
                ],
                [
                  this.#text('守护进程与租约', 'Guardian & lease'),
                  `${d.guardian?.state ?? 'unavailable'} · ${leaseText}`,
                ],
              ] as [string, string][])),
          [this.#text('宿主锁状态', 'Host lock'), lockText],
          [
            this.#text('孤儿与失败项', 'Orphans & failures'),
            this.#text(
              `孤儿 ${orphanTotal} 项 · 插件失败 ${d.reconciliation?.failedPlugins ?? 0} 项`,
              `${orphanTotal} orphans · ${d.reconciliation?.failedPlugins ?? 0} failed plugins`,
            ),
          ],
        ]),
      );
      const repairBar = element('div', undefined, 'resource-actions');
      for (const act of [
        'refresh_trust_and_sync',
        'reclaim_stale_lock',
        'clean_orphans',
        'clear_stale_failures',
      ] as ResourceRepairAction[]) {
        if (this.#portal && act === 'refresh_trust_and_sync') continue;
        const b = this.#button(this.#repairActionLabel(act), () => {
          void this.#triggerRepair(act);
        });
        b.className = 'secondary';
        repairBar.append(b);
      }
      panel.append(repairBar);
    }
    return panel;
  }

  async #exportDiagnosticsBundle(): Promise<boolean> {
    // Resource-scoped context.fetch rewrites absolute settings paths under
    // /auriga/resources/; use the page fetch for the settings host only.
    const pageFetch = globalThis.fetch?.bind(globalThis);
    if (!pageFetch) return false;
    try {
      const response = await pageFetch('/auriga/settings/diagnostics/export', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-auriga-settings': '1',
        },
        body: '{}',
      });
      if (!response.ok) return false;
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'auriga-diagnostics.zip';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return true;
    } catch {
      return false;
    }
  }

  #syncPluginProgress() {
    for (const slot of this.root.querySelectorAll<HTMLElement>(
      '.resource-install-progress',
    )) {
      if (slot.dataset.skillProgress !== undefined) continue;
      const packageId = slot.dataset.packageId;
      const operation = this.desktop?.pluginOperation;
      const row = packageId ? this.#installation(packageId) : undefined;
      const isQueued =
        !!packageId && operation?.queued?.includes(packageId) === true;
      const tracked = packageId
        ? operation?.packageId === packageId ||
          isQueued ||
          this.desktop?.isTrackingPlugin(packageId) ||
          row?.state === 'pending_restart' ||
          (row?.state === 'applying' &&
            row.pluginObservation?.state !== 'installed')
        : !!operation || this.desktop?.pendingPluginResult;
      slot.hidden = !tracked;
      if (!tracked) continue;
      const phases: Record<string, [string, string]> = {
        downloading: ['下载插件包', 'Downloading'],
        verifying: ['校验内容', 'Verifying content'],
        installing_dependencies: ['安装依赖', 'Installing dependencies'],
        checking_installation: ['确认加载', 'Checking installation'],
        enabling: ['启用插件', 'Enabling'],
      };
      const current =
        operation && (!packageId || operation.packageId === packageId)
          ? operation
          : undefined;
      const phase = current && phases[current.phase];
      const message = phase
        ? this.#text(...phase)
        : isQueued
          ? this.#text('排队等待安装', 'Queued for installation')
          : row?.state === 'pending_restart'
            ? this.#text(
                '当前更改需重启 DSH 后生效。请保存工作，退出并重新打开 Auriga 客户端；仅重载插件不会生效。',
                'Save your work and restart DSH. Quit and reopen Auriga because reloading the plugin is not sufficient.',
              )
            : this.#text(
                '正在确认安装结果，请稍候。',
                'Confirming installation result, please wait.',
              );
      const attempt = current?.attempt;
      const text =
        message +
        (attempt
          ? ` · ${this.#text('安装源', 'Registry')} ${attempt.index}/${attempt.total}`
          : '');
      const isPendingRestart = row?.state === 'pending_restart';
      const track = slot.querySelector<HTMLElement>(
        '.resource-install-progress-track',
      );
      if (track) track.hidden = isPendingRestart;
      const label = slot.querySelector('span')!;
      if (label.textContent !== text) label.textContent = text;
    }
  }

  #installationStatus(row: Installation) {
    if (row.resource.identity.kind === 'skill') {
      if (row.skillUnconfirmed)
        return this.#text('安装状态待核实', 'Check installation');
      if (row.state === 'pending_restart')
        return this.#portal
          ? this.#text('等待工作台确认', 'Awaiting host confirmation')
          : this.#text('等待刷新', 'Awaiting refresh');
      if (row.state === 'applied') return this.#text('已安装', 'Installed');
    }
    if (row.activationRestart === 'pending')
      return this.#text('等待确认重启', 'Awaiting restart confirmation');
    if (row.activationRestart === 'deferred')
      return this.#text('待重启生效', 'Restart deferred');
    if (row.activationRestart === 'unavailable')
      return this.#text('重启确认暂不可用', 'Restart confirmation unavailable');
    return this.#status(row.state);
  }
  #restartPrompt(row: Installation) {
    const prompt = element('div');
    const requestId = row.activationRestartRequestId;
    prompt.append(
      element(
        'p',
        requestId
          ? this.#text(
              '启用此技能需要重启 DSH。请保存工作，重启会断开当前会话。',
              'Restart DSH to enable this skill. Save your work first. Restarting disconnects this session.',
            )
          : row.activationRestart === 'unavailable'
            ? this.#text(
                '请保存工作，退出并重新打开更新后的 Auriga，再重试启用技能。',
                'Save your work, quit and reopen the updated Auriga, then retry enabling the skill.',
              )
            : this.#text(
                '请在 Auriga 桌面提示中查看重启选项。',
                'See the Auriga Desktop prompt for restart options.',
              ),
        'notice',
      ),
    );
    if (!requestId) return prompt;
    const actions = element('div', undefined, 'resource-actions');
    actions.append(
      this.#button(
        this.#text('立即重启 DSH', 'Restart DSH now'),
        () => this.#chooseSkillRestart(requestId, 'restart'),
        this.#actionsBlocked,
      ),
    );
    if (row.activationRestart === 'pending')
      actions.append(
        this.#button(
          this.#text('稍后重启', 'Restart later'),
          () => this.#chooseSkillRestart(requestId, 'later'),
          this.#actionsBlocked,
        ),
      );
    prompt.append(actions);
    return prompt;
  }
  #chooseSkillRestart(requestId: string, decision: 'restart' | 'later') {
    if (this.#actionsBlocked) return;
    void this.#run(async () => {
      await this.#request('skill-restart', { requestId, decision });
      if (this.#controller?.signal.aborted) return;
      if (decision === 'later') {
        if (this.desktop)
          await this.desktop.refresh(this.#selected, undefined, true, {
            installationsOnly: this.mine,
          });
        else this.#installationSnapshot(await this.#request('installations'));
      } else {
        this.#notice = this.#text('已请求重启 DSH。', 'DSH restart requested.');
      }
    });
  }
  #skillProgress(pack: Package, row?: Installation) {
    if (
      this.#resourceKind(pack) !== 'skill' ||
      (this.#skillInstallRequest !== pack.id && row?.state !== 'applying')
    )
      return undefined;
    const slot = element('div', undefined, 'resource-install-progress');
    slot.dataset.skillProgress = '';
    slot.setAttribute('role', 'status');
    slot.setAttribute('aria-live', 'polite');
    if (row?.activationRestart) {
      slot.append(this.#restartPrompt(row));
      return slot;
    }
    const label = this.#text('正在安装技能…', 'Installing skill…');
    const track = this.#installProgressTrack();
    track.setAttribute('role', 'progressbar');
    track.setAttribute('aria-label', label);
    slot.append(track, element('span', label));
    return slot;
  }

  #progressSlot(packageId?: string) {
    const slot = element('div', undefined, 'resource-install-progress');
    if (packageId) slot.dataset.packageId = packageId;
    slot.setAttribute('role', 'status');
    slot.setAttribute('aria-live', 'polite');
    // Mounted on every plugin card for in-place updates; stay hidden until
    // syncPluginProgress finds an active install/queue/restart for this id.
    slot.hidden = true;
    const track = this.#installProgressTrack();
    track.setAttribute('aria-hidden', 'true');
    slot.append(track, element('span'));
    return slot;
  }

  #installProgressTrack() {
    // Div track: Chromium/Electron often does not animate <progress> backgrounds.
    const track = element('div', undefined, 'resource-install-progress-track');
    track.append(element('div', undefined, 'resource-install-progress-bar'));
    return track;
  }

  /**
   * Ignore in-place progress and tag layout when deciding whether to remount.
   */
  #stableCardMarkup(card: HTMLElement) {
    const clone = card.cloneNode(true) as HTMLElement;
    for (const slot of clone.querySelectorAll(
      '.resource-install-progress[data-package-id]',
    )) {
      slot.remove();
    }
    clone.querySelector('.resource-tag-overflow')?.remove();
    for (const tag of clone.querySelectorAll('.resource-tags > button'))
      tag.removeAttribute('hidden');
    return clone.outerHTML;
  }

  #pluginInProgress(
    packageId: string,
    row?: Installation,
    versionId?: string,
    kind: 'plugin' | 'skill' = this.kind,
  ) {
    return (
      kind === 'plugin' &&
      (this.desktop?.isTrackingPlugin(packageId) ||
        (row &&
          row.resource.identity.versionId === versionId &&
          ['applying', 'pending_restart'].includes(row.state)))
    );
  }
  #retryPluginInstall(
    row: Installation | undefined,
    versionId: string,
    kind: 'plugin' | 'skill' = this.kind,
  ) {
    return (
      kind === 'plugin' &&
      row?.state === 'failed' &&
      Boolean(row.pluginFailure) &&
      row.pluginObservation?.state !== 'installed' &&
      row.resource.identity.versionId === versionId &&
      wantsEnabled(row)
    );
  }
  #authenticationRequired() {
    this.root.dispatchEvent(
      new CustomEvent('auriga-auth-required', {
        bubbles: true,
        composed: true,
      }),
    );
  }
  async #request(path: string, body?: unknown) {
    if (!this.context.fetch) throw new Error('unavailable');
    try {
      return await catalogRequest(
        this.context.fetch,
        path,
        this.#controller?.signal,
        body,
        this.context.catalogSession,
      );
    } catch (error) {
      if (!this.desktop && catalogStatus(error) === 401)
        this.#authenticationRequired();
      throw error;
    }
  }
  async #run(work: () => Promise<void>, restart = false) {
    if (this.#pending && !restart) return;
    const epoch = this.#epoch;
    this.#busy = true;
    this.#notice = '';
    this.#failed = false;
    this.render();
    try {
      await work();
    } catch (error) {
      if (this.#epoch === epoch) this.#reportRunFailure(error);
    } finally {
      if (this.#epoch === epoch) {
        this.#busy = false;
        this.render();
      }
    }
  }
  #reportRunFailure(error: unknown) {
    if (
      this.desktop &&
      this.desktop.error !== error &&
      isCatalogAccessError(error)
    )
      this.desktop.rejectAccess(error);
    this.#failed = true;
    if (!this.desktop) {
      this.#packages = [];
      this.#versions = [];
      this.#selected = undefined;
      this.#replaceRows([]);
      this.#summaries.clear();
    }
    this.#notice = this.#errorMessage(error);
  }
  async #load(options?: { force?: boolean }) {
    this.#dismissNotice();
    const request = ++this.#detailRequest;
    this.#detailVersionError = undefined;
    this.#failedVersionCursor = undefined;
    if (this.mine && options?.force) {
      this.#mineVersionRead?.abort();
      const selected = this.#selected;
      if (this.#portal && selected && this.desktop) {
        this.#confirmation = undefined;
        // Keep the old detail read-only until the inventory and both scoped
        // reads have completed. A back navigation cancels the reopen.
        const current = () =>
          request === this.#detailRequest &&
          this.#selected === selected &&
          !this.desktop?.stale;
        return this.#run(async () => {
          await this.desktop!.refreshMine(selected);
          // Back cancels reopening, not the revalidation of the list entry.
          await this.#readMineVersions(selected.id);
          if (!current()) return;
          const fresh = this.#packages.find((p) => p.id === selected.id);
          if (fresh) await this.#open(fresh, true);
          else this.#backToMarket();
        });
      }
      this.#mineVersions.clear();
      this.#syncMinePackages();
    }
    if (this.desktop) {
      if (this.#confirmation) {
        this.#confirmation = undefined;
        this.render();
      }
      this.#failed = false;
      if (this.mine) {
        await this.desktop.refreshMine(this.#selected);
        if (
          options?.force &&
          !this.#paused &&
          !this.#controller?.signal.aborted
        )
          this.render();
      } else {
        await this.desktop.refresh(
          this.#selected,
          this.#marketQuery(),
          options?.force ?? false,
        );
      }
      return;
    }
    this.#controller?.abort();
    this.#controller = new AbortController();
    const epoch = ++this.#epoch;
    this.#listReading = !this.mine && !this.#selected;
    if (
      this.#listReading &&
      this.#renderedMarketKey !== marketQueryKey(this.#marketQuery())
    ) {
      this.#packages = [];
      this.#summaries.clear();
      this.#total = 0;
    }
    this.#sharedAvailable = undefined;
    this.#sharedReason = undefined;
    await this.#run(async () => {
      if (this.mine) {
        const value = await this.#request('installations');
        if (epoch !== this.#epoch) return;
        this.#installationSnapshot(value);
      } else {
        const query = this.#marketQuery();
        const value = await this.#request(marketPath(query));
        if (epoch !== this.#epoch) return;
        const page = readMarketPage(query, value);
        this.#packages = page.packages;
        this.#total = page.total;
        this.#tagOptions = page.tagOptions;
        this.#categoryOptions = page.categoryOptions;
        const totalPages = Math.max(1, Math.ceil(this.#total / this.#pageSize));
        if (this.#page > totalPages) {
          this.#page = totalPages;
          return this.#load({ force: true });
        }
        this.#summaries.clear();
        this.#replaceRows([]);
        this.render(); // Present the list while installation and version data load.
        const installed = await this.#request('installations');
        if (epoch !== this.#epoch) return;
        this.#installationSnapshot(installed);
        const pendingVersions = this.#packages.flatMap((pack) => {
          const versionId = marketVersionId(pack);
          return versionId && !pack.market ? [{ pack, versionId }] : [];
        });
        for (let index = 0; index < pendingVersions.length; index += 4) {
          await Promise.allSettled(
            pendingVersions
              .slice(index, index + 4)
              .map(async ({ pack, versionId }) => {
                const version = await this.#request(
                  'packages/' + pack.id + '/versions/' + versionId,
                );
                if (
                  epoch === this.#epoch &&
                  version.kind === pack.kind &&
                  version.packageId === pack.id &&
                  version.id === versionId
                )
                  this.#summaries.set(pack.id, version);
              }),
          );
        }
        const selected = this.#selected;
        if (selected) {
          const current = () =>
            epoch === this.#epoch && this.#selected?.id === selected.id;
          try {
            const detail = await this.#readDetailVersions(selected);
            if (current()) {
              this.#versions = detail.items;
              this.#versionCursor = detail.nextCursor;
            }
          } catch (error) {
            if (!current()) return;
            if (isCatalogAccessError(error)) throw error;
            this.#detailVersionError = this.#errorMessage(error);
          }
        }
      }
    }, true);
    if (epoch === this.#epoch) this.#listReading = false;
  }

  #goToPage(page: number) {
    const totalPages = Math.max(1, Math.ceil(this.#total / this.#pageSize));
    const next = Math.min(Math.max(1, page), totalPages);
    if (next === this.#page) return;
    this.#page = next;
    void this.#load();
  }
  #button(label: string, action: () => void, disabled = false) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.disabled = this.#pending || disabled;
    b.onclick = action;
    return b;
  }
  get #actionsBlocked() {
    return (
      this.#detailBlocked ||
      this.desktop?.stale === true ||
      this.desktop?.mutating === true ||
      this.#hostBusy ||
      this.desktop?.snapshot?.installations.cloudUnavailable === true
    );
  }
  get #detailBlocked() {
    return (
      (!!this.desktop && !this.desktop.snapshot) ||
      (this.#portalMine && this.#busy && !this.#selected)
    );
  }
  #detailRequest = 0;
  #detailVersionError?: string;
  #failedVersionCursor?: string;
  async #open(pack: Package, refresh = false) {
    const available = () =>
      !this.#detailBlocked &&
      this.#packages.some(
        (item) => item.id === pack.id && canReadPackage(item),
      );
    if (!canReadPackage(pack) || !available()) return;
    this.#dismissNotice();
    const request = ++this.#detailRequest;
    const marketKey = marketQueryKey(this.#marketQuery());
    const cached = this.#portalMine
      ? undefined
      : this.desktop?.versions.get(pack.id);
    const current = () =>
      request === this.#detailRequest &&
      !this.#controller?.signal.aborted &&
      available() &&
      marketKey === marketQueryKey(this.#marketQuery());
    const show = (page?: { items: Version[]; nextCursor?: string }) => {
      this.#pendingListScroll =
        this.root.querySelector('.cards')?.scrollTop ?? 0;
      this.#selected = pack;
      this.#expandedVersionIds = new Set();
      this.#versions = page?.items ?? [];
      this.#versionCursor = page?.nextCursor;
      const installed = this.#installation(pack.id);
      this.#resetNativeBundleState();
      const pkgName = this.#nativeStatusName(pack, installed);
      this.#detailTab = this.#detailVersionError
        ? 'versions'
        : refresh
          ? this.#detailTab
          : pkgName
            ? 'status'
            : 'overview';
    };
    this.#detailVersionError = undefined;
    this.#failedVersionCursor = undefined;
    const opened = !!cached || this.#actionsBlocked;
    if (opened) {
      show(cached);
      this.render();
      if (this.#actionsBlocked) return;
    }
    try {
      const page = await this.#readDetailVersions(pack);
      if (!current()) return;
      if (opened) {
        this.#versions = page.items;
        this.#versionCursor = page.nextCursor;
      } else show(page);
    } catch (error) {
      if (
        !current() ||
        (error instanceof DOMException && error.name === 'AbortError')
      )
        return;
      if (this.#rejectDetailAccess(error)) {
        return;
      }
      this.#detailVersionError = this.#errorMessage(error);
      if (!opened) show();
    }
    this.render();
  }

  async #readDetailVersions(
    pack: Package,
    cursor?: string,
  ): Promise<{ items: Version[]; nextCursor?: string }> {
    const path =
      'packages/' + encodeURIComponent(pack.id) + '/versions?limit=200';
    const value = this.desktop
      ? await this.desktop.versionsFor(
          pack,
          this.#controller!.signal,
          cursor,
          this.#portalMine,
        )
      : await this.#request(
          cursor ? path + '&cursor=' + encodeURIComponent(cursor) : path,
        );
    if (
      !Array.isArray(value.items) ||
      value.items.some(
        (v: Version) => v.kind !== pack.kind || v.packageId !== pack.id,
      )
    )
      throw new Error('invalid');
    return value;
  }

  #rejectDetailAccess(error: unknown) {
    if (!isCatalogAccessError(error)) return false;
    if (this.desktop) this.desktop.rejectAccess(error);
    else {
      this.#reportRunFailure(error);
      this.render();
    }
    return true;
  }

  async #loadDetailVersions(
    pack: Package,
    button: HTMLButtonElement,
    cursor?: string,
  ) {
    const request = ++this.#detailRequest;
    const current = () =>
      request === this.#detailRequest &&
      !this.#controller?.signal.aborted &&
      !this.desktop?.stale &&
      this.#selected?.id === pack.id;
    button.disabled = true;
    try {
      const page = await this.#readDetailVersions(pack, cursor);
      if (!current()) return;
      if (cursor) {
        const merged = [...this.#versions, ...page.items];
        if (
          page.items.length > 200 ||
          (pack.kind === 'skill' && page.nextCursor === cursor) ||
          new Set(merged.map((version) => version.id)).size !== merged.length
        )
          throw new Error('invalid');
        this.#versions = merged;
        if (!this.#portalMine)
          this.desktop?.versions.set(pack.id, {
            items: merged,
            nextCursor: page.nextCursor || undefined,
          });
      } else this.#versions = page.items;
      this.#versionCursor = page.nextCursor || undefined;
      this.#detailVersionError = undefined;
      this.#failedVersionCursor = undefined;
    } catch (error) {
      if (
        !current() ||
        (error instanceof DOMException && error.name === 'AbortError')
      )
        return;
      if (this.#rejectDetailAccess(error)) return;
      this.#detailVersionError = this.#errorMessage(error);
      this.#failedVersionCursor = cursor;
    }
    this.render();
  }

  #backToMarket() {
    this.#dismissNotice();
    this.#detailRequest++;
    this.#detailVersionError = undefined;
    this.#failedVersionCursor = undefined;
    const packageId = this.#selected?.id;
    this.#selected = undefined;
    this.#versions = [];
    this.#versionCursor = undefined;
    this.#detailTab = 'overview';
    this.#expandedVersionIds = new Set();
    this.render(packageId);
  }
  #action(
    packageId: string,
    versionId: string,
    action: string,
    confirmation?: string,
    key: string = crypto.randomUUID(),
    kind: 'plugin' | 'skill' = this.kind,
    upgrade: boolean | { from: string; overwriteSourceId?: string } = false,
  ): Promise<void> | undefined {
    if (this.#pending || this.#actionsBlocked) return;
    const pack = this.#packages.find((item) => item.id === packageId);
    if (action === 'install' && pack && !canInstallVersion(pack, versionId))
      return;
    if (kind === 'plugin') {
      const row = this.#installation(packageId);
      const summary = this.#summaries.get(packageId);
      const version =
        this.#versions.find((item) => item.id === versionId) ??
        (summary?.id === versionId ? summary : undefined);
      if (
        !pack ||
        pack.kind !== 'plugin' ||
        action !== 'install' ||
        this.#pluginInProgress(packageId, row, versionId, kind) ||
        (version
          ? version.state !== 'published'
          : versionId !== installVersionId(pack)) ||
        (upgrade
          ? this.#pluginUpgrade(pack, row, versionId, version)?.overwrite !==
            (typeof upgrade === 'object')
          : !(
              this.#retryPluginInstall(row, versionId, kind) ||
              (this.#canInstallPlugin(row) &&
                !this.#pluginMarketStatus(pack, row, version))
            ))
      )
        return;
    }
    const trackSkill = kind === 'skill' && action === 'install';
    if (trackSkill) this.#skillInstallRequest = packageId;
    if (kind === 'plugin') this.#pluginActionErrors.delete(packageId);
    return this.#run(async () => {
      this.#confirmation = undefined;
      const old = this.#installation(packageId);
      const input = {
        packageId,
        versionId,
        action,
        revision:
          pack?.desktopPlan && pack.desktopPlan !== 'unavailable'
            ? pack.desktopPlan.installationRevision
            : old?.localOnly
              ? (old.platformRevision ?? 0)
              : (old?.installationRevision ?? 0),
        key,
        ...(confirmation ? { confirmation } : {}),
        ...(upgrade ? { upgrade: true as const } : {}),
        ...(typeof upgrade === 'object'
          ? {
              overwriteFromVersion: upgrade.from,
              overwriteSourceId: upgrade.overwriteSourceId,
            }
          : {}),
      };
      let result;
      try {
        result = this.desktop
          ? await this.desktop.act(input, kind)
          : await this.#request('actions', input);
      } catch (error) {
        // Keep host_busy / auth on the page notice path; only pin package-local
        // apply failures onto the affected plugin card.
        const hostBusy =
          error instanceof ResourceDiagnosticError &&
          error.reason === 'host_busy';
        if (kind === 'plugin' && !isCatalogAccessError(error) && !hostBusy) {
          const reason =
            error instanceof ResourceDiagnosticError
              ? error.reason
              : 'apply_failed';
          const trace_id =
            error instanceof ResourceDiagnosticError ? error.trace : undefined;
          this.#pluginActionErrors.set(packageId, {
            versionId,
            reason,
            trace_id,
            message: this.#errorMessage(error),
          });
          return;
        }
        throw error;
      }
      if (result.confirmationRequired) {
        this.#confirmation = {
          packageId,
          versionId,
          action,
          key,
          token: result.confirmation,
          kind,
        };
        this.#notice =
          this.#text(
            '发现同名私有或宿主技能，安装后可能被覆盖。请确认后继续：',
            'A private or host skill has the same name and may take precedence. Confirm to continue:',
          ) +
          ' ' +
          result.conflicts
            .map(
              (item: { provider: string; path?: string }) =>
                item.provider + (item.path ? ' · ' + item.path : ''),
            )
            .join('；');
        return;
      }
      // The web host caches slash completions across sessions. Leave drafts
      // intact until the user chooses to reload the page.
      if (
        kind === 'skill' &&
        this.#portal &&
        ['applied', 'pending_restart', 'disabled', 'removed'].includes(
          result.installation?.state,
        )
      )
        this.#notice = this.#refreshNotice;
      else if (
        !(kind === 'plugin' && this.desktop) &&
        !(kind === 'skill' && ['install', 'enable'].includes(action))
      )
        this.#notice = this.#text(
          '等待结果。停用或卸载后请新建会话。',
          'Waiting. Start a new chat after disabling or removing.',
        );
      if (!this.desktop && result.installation) {
        this.#replaceRows([
          ...this.#rows.filter(
            (row) => row.resource.identity.packageId !== packageId,
          ),
          result.installation,
        ]);
      }
    }).finally(() => {
      if (trackSkill && this.#skillInstallRequest === packageId) {
        this.#skillInstallRequest = undefined;
        if (!this.#controller?.signal.aborted) this.render();
      }
    });
  }
  #badge(text: string) {
    return element('span', text, 'resource-badge');
  }
  #canInstallPlugin(row?: Installation) {
    if (!row) return true;
    return row.pluginObservation?.state !== 'installed';
  }
  #pluginStatus(row?: Installation) {
    if (row?.state === 'failed' && row.pluginFailure)
      return pluginFailureHeadline(row.pluginFailure, !this.#zh);
    const observation = row?.pluginObservation;
    if (observation?.state === 'unknown')
      return this.#text('状态待确认', 'Status unconfirmed');
    if (observation?.state === 'not_installed')
      return this.#text('未安装', 'Not installed');
    if (observation?.state === 'installed')
      return row?.state === 'pending_restart'
        ? this.#text('待重启 DSH', 'Restart DSH required')
        : observation.enabled === false
          ? this.#text('已停用', 'Disabled')
          : undefined;
    return this.#text('状态待确认', 'Status unconfirmed');
  }
  #installation(packageId: string) {
    return this.#installationsByPackage.get(packageId);
  }
  #permissions(version: Version) {
    const permissions = version.manifest.permissions;
    return fieldList([
      [
        this.#text('工具', 'Tools'),
        permissions?.tools?.join('、') || this.#text('无声明', 'None declared'),
      ],
      [
        this.#text('外部访问', 'Outbound hosts'),
        permissions?.outboundHosts?.join('、') ||
          this.#text('无声明', 'None declared'),
      ],
      [
        this.#text('数据访问', 'Data access'),
        permissions?.dataAccess?.join('、') ||
          this.#text('无声明', 'None declared'),
      ],
    ]);
  }
  #cloudSessionUnavailable(error: unknown) {
    return (
      !!this.desktop &&
      (catalogStatus(error) === 401 ||
        (error instanceof ResourceDiagnosticError &&
          error.reason === 'runtime_unavailable'))
    );
  }
  #errorMessage(error: unknown) {
    if (this.#cloudSessionUnavailable(error))
      return this.#text(
        '云端会话不可用，请在首页检查连接。',
        'The cloud session is unavailable. See Home.',
      );
    return resourceErrorMessage(error, !this.#zh);
  }

  #searchWrap?: HTMLElement;
  #searchInput?: HTMLInputElement;
  #chromeEl?: HTMLElement;
  #marketCountEl?: HTMLElement;
  #renderedMarketKey?: string;

  #searchControl() {
    if (this.#searchWrap && this.#searchInput) {
      if (this.#searchInput.value !== this.#search)
        this.#searchInput.value = this.#search;
      return this.#searchWrap;
    }
    const wrap = element('div', undefined, 'market-search');
    const icon = element('span', undefined, 'market-search-icon');
    icon.setAttribute('aria-hidden', 'true');
    icon.append(lucideIcon('search', 16));
    const search = element('input');
    search.type = 'search';
    search.value = this.#search;
    search.className = 'market-search-input';
    const placeholder = this.mine
      ? this.#text('搜索我的资源…', 'Search my resources…')
      : this.#text(
          '搜索资源名称、简介、作者或标签…',
          'Search names, descriptions, authors or tags…',
        );
    search.setAttribute('aria-label', placeholder);
    search.placeholder = placeholder;
    const searchChanged = () => {
      if (this.#search === search.value) return;
      this.#search = search.value;
      this.#page = 1;
      if (this.#searchTimer) clearTimeout(this.#searchTimer);
      if (this.mine) {
        this.render();
        return;
      }
      this.#searchTimer = setTimeout(() => {
        this.#searchTimer = undefined;
        void this.#load();
      }, 300);
    };
    search.oninput = (event) => {
      if (!(event as InputEvent).isComposing) searchChanged();
    };
    search.addEventListener('compositionend', searchChanged);
    search.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !event.isComposing && search.value) {
        event.preventDefault();
        search.value = '';
        searchChanged();
      }
    });
    if (!this.#keyHandler) {
      this.#keyHandler = (event: KeyboardEvent) => {
        if (
          event.key === '/' &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey &&
          this.#searchInput
        ) {
          const tag = (event.target as HTMLElement | null)?.tagName;
          if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
            event.preventDefault();
            this.#searchInput.focus();
          }
        }
      };
      this.root.addEventListener('keydown', this.#keyHandler);
    }
    wrap.append(icon, search);
    this.#searchWrap = wrap;
    this.#searchInput = search;
    return wrap;
  }

  #sortOptions(): [MarketSort, string][] {
    const options: [MarketSort, string][] = [
      ['', this.#text('热门排序', 'Popular')],
      ['publishedAt', this.#text('最新发布', 'Newest')],
      ['installationCount', this.#text('安装最多', 'Most installed')],
      ['starCount', this.#text('点赞最多', 'Most liked')],
      ['name', this.#text('名称排序', 'Name')],
    ];
    if (
      this.#sort === 'downloadCount' ||
      this.#packages.some((pack) => pack.market?.downloadCount !== undefined)
    )
      options.splice(2, 0, [
        'downloadCount',
        this.#text('下载最多', 'Most downloaded'),
      ]);
    return options;
  }

  #marketDropdown<T extends string>(
    key: MarketMenu,
    name: string,
    options: [T, string][],
    current: T,
    select: (value: T) => void,
    disabled = false,
  ) {
    const open = this.#openMarketMenu === key;
    const root = element('div', undefined, 'market-dropdown');
    root.dataset.menu = key;
    const trigger = element('button', undefined, 'market-dropdown-trigger');
    trigger.type = 'button';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', String(open));
    trigger.disabled = disabled;
    const label =
      options.find(([value]) => value === current)?.[1] ?? options[0][1];
    if (key === 'kind') trigger.title = name;
    trigger.setAttribute(
      'aria-label',
      key !== 'sort' && label !== name
        ? this.#text(`${name}：${label}`, `${name}: ${label}`)
        : name,
    );
    if (key === 'sort' && !current)
      trigger.title = this.#text(
        '按下载量、点赞数降序',
        'Downloads, then likes',
      );
    trigger.append(element('span', label), lucideIcon('chevron-down', 14));
    trigger.onclick = (event) => {
      if (open) {
        this.#closeMarketMenu();
        return;
      }
      this.#closeMarketMenu(false);
      this.#openMarketMenu = key;
      this.#syncMarketMenus();
      this.#categories?.close();
      const closer = (outside: Event) => {
        const path = outside.composedPath();
        if (
          !this.#chromeEl ||
          ![...this.#chromeEl.querySelectorAll('.market-dropdown')].some(
            (menu) => path.includes(menu),
          )
        )
          this.#closeMarketMenu();
      };
      document.addEventListener('pointerdown', closer, true);
      this.#marketMenuCloser = () =>
        document.removeEventListener('pointerdown', closer, true);
      if (event.detail === 0)
        this.#chromeEl
          ?.querySelector<HTMLButtonElement>(
            `[data-menu="${key}"] [aria-selected="true"]`,
          )
          ?.focus();
    };
    root.append(trigger);
    if (open) {
      const menu = element('div', undefined, 'market-dropdown-menu');
      menu.setAttribute('role', 'listbox');
      menu.setAttribute('aria-label', name);
      for (const [value, text] of options) {
        const option = element('button', undefined, 'market-dropdown-option');
        option.type = 'button';
        option.setAttribute('role', 'option');
        option.setAttribute('aria-selected', String(value === current));
        option.append(element('span', text));
        if (value === current) option.append(lucideIcon('check', 14));
        option.onclick = () => {
          this.#closeMarketMenu();
          if (value !== current) select(value);
        };
        menu.append(option);
      }
      root.append(menu);
      root.onkeydown = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          this.#closeMarketMenu();
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const options = [...menu.querySelectorAll('button')];
          const index = options.indexOf(event.target as HTMLButtonElement);
          const next =
            event.key === 'ArrowDown'
              ? (index + 1) % options.length
              : index <= 0
                ? options.length - 1
                : index - 1;
          options[next]?.focus();
        }
      };
    }
    return root;
  }

  #resourceMenus() {
    if (this.mine) {
      const options: [MineStatus, string][] = [
        ['all', this.#text('全部状态', 'All statuses')],
        ['enabled', this.#text('已启用', 'Active')],
        ['disabled', this.#text('已停用', 'Inactive')],
      ];
      if (this.kind === 'skill')
        options.push(['private', this.#text('本地自建', 'Private')]);
      return [
        this.#marketDropdown(
          'status',
          this.#text('启用状态', 'Status'),
          options,
          this.#mineStatusFilter,
          (value) => {
            this.#mineStatusFilter = value;
            this.render();
          },
        ),
      ];
    }
    const status = this.#text('安装状态', 'Installation status');
    const tagFilter = this.#text('标签', 'Tags');
    const locale = this.#locale;
    const tags = new Set(
      this.#tagOptions?.[locale] ??
        this.#packages.flatMap((pack) =>
          this.#resourceTags(pack, this.#summaries.get(pack.id)),
        ),
    );
    if (this.#activeTag) tags.add(this.#activeTag);
    return [
      this.#marketDropdown<'all' | 'plugin' | 'skill'>(
        'kind',
        this.#text('资源类型', 'Resource kind'),
        [
          ['all', this.#text('所有', 'All types')],
          ['plugin', this.#text('插件', 'Plugins')],
          ['skill', this.#text('技能', 'Skills')],
        ],
        this.#kindFilter,
        (value) => {
          this.#kindFilter = value;
          this.#tagOptions = undefined;
          if (value !== 'all') this.kind = value;
          this.onKind?.(value);
          this.#changeTag('', false);
          // A new query may be queued behind an uncancellable identity refresh.
          if (
            this.desktop &&
            this.#renderedMarketKey !== marketQueryKey(this.#marketQuery())
          )
            this.#syncDesktop();
        },
        this.#kindNavigationBlocked,
      ),
      this.#marketDropdown(
        'tag',
        tagFilter,
        [
          ['', tagFilter],
          ...[...tags]
            .sort((a, b) => a.localeCompare(b, locale))
            .map((tag): [string, string] => [tag, tag]),
        ],
        this.#activeTag,
        (tag) => this.#changeTag(tag, false),
      ),
      this.#marketDropdown<MarketStatus>(
        'status',
        status,
        [
          ['all', status],
          ['installed', this.#text('已安装', 'Installed')],
          ['upgradable', this.#text('可更新', 'Upgradable')],
          ['failed', this.#text('异常', 'Failed')],
        ],
        this.#statusFilter,
        (value) => {
          this.#statusFilter = value;
          this.render();
        },
      ),
      this.#marketDropdown(
        'sort',
        this.#text('排序', 'Sort'),
        this.#sortOptions(),
        this.#sort,
        (value) => {
          this.#sort = value;
          this.#page = 1;
          void this.#load();
        },
        this.#kindNavigationBlocked,
      ),
    ];
  }

  #syncMarketMenus() {
    const tools = this.#chromeEl;
    if (!tools) return;
    const focused = (
      tools.getRootNode() as Document | ShadowRoot
    ).activeElement?.closest<HTMLElement>('.market-dropdown');
    for (const menu of tools.querySelectorAll('.market-dropdown'))
      menu.remove();
    const menus = this.#resourceMenus();
    const refresh = tools.querySelector('.resource-refresh')!;
    if (this.mine) refresh.before(...menus);
    else {
      refresh.before(menus.pop()!);
      tools.querySelector('.market-toolbar-tools')!.append(...menus);
    }
    if (focused && !focused.isConnected)
      tools
        .querySelector<HTMLButtonElement>(
          `[data-menu="${focused.dataset.menu}"] > button`,
        )
        ?.focus({ preventScroll: true });
  }

  #refreshButton() {
    const button = element('button', undefined, 'resource-refresh');
    button.type = 'button';
    button.onclick = () => void this.#load({ force: true });
    button.setAttribute(
      'aria-label',
      (button.title = this.#text('刷新', 'Refresh')),
    );
    button.append(refreshCwIcon());
    this.#syncRefreshButton(button);
    return button;
  }

  #syncRefreshButton(button: HTMLButtonElement) {
    button.disabled = this.#pending || this.desktop?.loading === true;
    button.classList.toggle('is-loading', this.desktop?.loading ?? this.#busy);
  }

  #doctorButton() {
    const doctor = this.#button(this.#text('诊断', 'Diagnostics'), () => {
      this.#doctorOpen = !this.#doctorOpen;
      if (this.#doctorOpen) void this.#loadDoctor();
      else this.render();
    });
    doctor.setAttribute('aria-expanded', String(this.#doctorOpen));
    return doctor;
  }

  #syncResourceChrome() {
    if (!this.#chromeEl) return;
    const doctor = this.#chromeEl.querySelector<HTMLButtonElement>(
      '.resource-doctor-btn',
    );
    if (doctor) {
      doctor.disabled = this.#pending;
      doctor.setAttribute('aria-expanded', String(this.#doctorOpen));
    }

    this.#syncMarketMenus();
    if (!this.mine) {
      this.#categories!.update(
        this.#categoryOptions ?? [],
        this.#activeCategory,
        this.#locale,
        this.#kindNavigationBlocked,
      );
      const clear =
        this.#chromeEl.querySelector<HTMLButtonElement>('.market-clear')!;
      clear.disabled = this.#kindNavigationBlocked;
      clear.hidden =
        !this.#search.trim() &&
        !this.#activeCategory &&
        !this.#activeTag &&
        this.#kindFilter === 'all' &&
        this.#statusFilter === 'all';
    }
    this.#syncTagFilter();
    this.#chromeEl.querySelector('.market-update-all')?.remove();
    const refresh = this.#chromeEl.querySelector<HTMLButtonElement>(
      'button.resource-refresh',
    );
    if (refresh) this.#syncRefreshButton(refresh);
  }

  #resourceChrome() {
    const chrome = element(
      'div',
      undefined,
      this.mine ? 'mine-chrome' : 'market-chrome',
    );
    const toolbar = element('div', undefined, 'market-toolbar');
    const refresh = this.#refreshButton();
    const tools = element('div', undefined, 'market-toolbar-tools');
    if (this.mine) {
      const kinds = element('nav', undefined, 'market-kind-filters');
      kinds.setAttribute('aria-label', this.#text('资源类型', 'Resource kind'));
      if (this.onKind)
        for (const kind of ['plugin', 'skill'] as const) {
          const button = element(
            'button',
            kind === 'plugin'
              ? this.#text('插件', 'Plugins')
              : this.#text('技能', 'Skills'),
            'market-kind-filter',
          );
          button.type = 'button';
          button.dataset.kind = kind;
          button.setAttribute('aria-pressed', String(this.kind === kind));
          button.onclick = () => this.onKind!(kind);
          kinds.append(button);
        }
      if (this.desktop) {
        const doctor = this.#doctorButton();
        doctor.className = 'secondary resource-doctor-btn';
        tools.append(doctor);
      }
      tools.append(refresh);
      toolbar.append(kinds, tools);
    }
    if (this.#selected) {
      this.root.append(toolbar);
      return;
    }
    const summary = element('div', undefined, 'market-summary');
    this.#marketCountEl = element('p', undefined, 'market-count');
    if (this.mine) this.#marketCountEl.setAttribute('role', 'status');
    this.#tagClear = element(
      'button',
      undefined,
      'resource-tag resource-tag-clear',
    );
    this.#tagClear.type = 'button';
    this.#tagClear.onclick = () => this.#changeTag('');
    summary.append(this.#marketCountEl, this.#tagClear);
    const search = this.#searchControl();
    if (this.mine) chrome.append(search, toolbar, summary);
    else {
      this.#categories = new CategoryStrip((id) => this.#changeCategory(id));
      tools.append(this.#categories.root);
      search.append(tools);
      const clear = element(
        'button',
        this.#text('清空筛选', 'Clear filters'),
        'market-clear',
      );
      clear.type = 'button';
      clear.onclick = () => {
        this.#search = this.#searchInput!.value = this.#activeCategory = '';
        this.#kindFilter = this.#statusFilter = 'all';
        this.#tagOptions = undefined;
        this.onKind?.('all');
        this.#changeTag('');
      };
      summary.append(clear, refresh);
      chrome.append(search, summary);
    }
    this.#chromeEl = chrome;
    this.root.append(chrome);
    this.#syncResourceChrome();
  }

  #changeCategory(id: string) {
    if (this.#activeCategory === id || this.#kindNavigationBlocked) return;
    this.#activeCategory = id;
    this.#tagOptions = undefined;
    this.#changeTag('', false);
  }

  #categories?: CategoryStrip;
  #pageSizeControl() {
    const wrap = element('div', undefined, 'market-page-size');
    wrap.append(
      element('span', this.#text('每页', 'Per page'), 'market-page-size-label'),
    );
    const select = element('select');
    select.setAttribute('aria-label', this.#text('每页数量', 'Page size'));
    select.disabled = this.#pending;
    for (const size of marketPageSizes) {
      const option = element('option', String(size));
      option.value = String(size);
      if (size === this.#pageSize) option.selected = true;
      select.append(option);
    }
    select.onchange = () => {
      const next = Number(select.value);
      if (!marketPageSizes.includes(next) || next === this.#pageSize) return;
      this.#pageSize = next;
      this.#page = 1;
      void this.#load();
    };
    wrap.append(select);
    return wrap;
  }

  #marketPager() {
    if (
      this.#total <= this.#pageSize &&
      this.#pageSize === defaultMarketPageSize
    )
      return;
    const totalPages = Math.max(1, Math.ceil(this.#total / this.#pageSize));
    const start = this.#total === 0 ? 0 : (this.#page - 1) * this.#pageSize + 1;
    const end = Math.min(this.#page * this.#pageSize, this.#total);
    const pager = element('div', undefined, 'market-pager');
    pager.setAttribute('role', 'navigation');
    pager.setAttribute('aria-label', this.#text('分页', 'Pagination'));
    pager.append(
      element(
        'p',
        this.#text(
          `第 ${start}–${end} 个，共 ${this.#total} 个`,
          `${start}–${end} of ${this.#total}`,
        ),
        'market-pager-range',
      ),
    );
    const pages = element('div', undefined, 'market-pager-pages');
    const prev = document.createElement('button');
    prev.type = 'button';
    prev.className = 'market-pager-nav';
    prev.disabled = this.#pending || this.#page <= 1;
    prev.setAttribute('aria-label', this.#text('上一页', 'Previous page'));
    prev.append(lucideIcon('chevron-left', 16));
    prev.onclick = () => this.#goToPage(this.#page - 1);
    pages.append(prev);
    for (const item of pageWindow(this.#page, totalPages)) {
      if (item === '…') {
        pages.append(element('span', '…', 'market-pager-ellipsis'));
        continue;
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'market-pager-page';
      button.textContent = String(item);
      button.disabled = this.#pending;
      button.setAttribute(
        'aria-label',
        this.#text('第 ' + item + ' 页', 'Page ' + item),
      );
      button.setAttribute(
        'aria-current',
        item === this.#page ? 'page' : 'false',
      );
      button.onclick = () => this.#goToPage(item);
      pages.append(button);
    }
    const next = document.createElement('button');
    next.type = 'button';
    next.className = 'market-pager-nav';
    next.disabled = this.#pending || this.#page >= totalPages;
    next.setAttribute('aria-label', this.#text('下一页', 'Next page'));
    next.append(lucideIcon('chevron-right', 16));
    next.onclick = () => this.#goToPage(this.#page + 1);
    pages.append(next);
    pager.append(pages, this.#pageSizeControl());
    this.root.append(pager);
  }

  #formatTime(value: string | number | undefined) {
    return formatResourceTime(value, this.#locale);
  }

  #departmentNode(path: string) {
    const display = departmentDisplay(path);
    if (!display) return document.createTextNode(this.#text('未知', 'Unknown'));
    const node = element('span', display.text, 'resource-department-label');
    node.title = display.title ?? display.text;
    return node;
  }

  #starButton(pack: Package) {
    const market = pack.market!;
    const label = market.starred
      ? this.#text('取消点赞', 'Unlike')
      : this.#text('点赞', 'Like');
    const button = document.createElement('button');
    button.type = 'button';
    button.disabled = this.#pending || this.#actionsBlocked;
    button.className = 'resource-star';
    button.setAttribute('aria-label', label);
    button.title = label;
    button.setAttribute('aria-pressed', String(market.starred));
    button.append(
      lucideIcon('heart', 14, { filled: market.starred }),
      document.createTextNode(String(market.starCount)),
    );
    button.onclick = () => {
      const desktop = this.desktop;
      if (desktop) {
        if (this.#pending || this.#actionsBlocked) return;
        this.#dismissNotice();
        const request = this.#detailRequest;
        const detailTab = this.#detailTab;
        void desktop
          .star(pack, this.#selected, (patch) => {
            for (const info of this.#mineVersions.values())
              if (info.pack === pack) info.pack = patch(pack);
          })
          .catch((error: unknown) => {
            if (
              this.#paused ||
              this.#controller?.signal.aborted ||
              request !== this.#detailRequest ||
              detailTab !== this.#detailTab ||
              isCatalogAccessError(error)
            )
              return;
            this.#failed = true;
            this.#notice = this.#errorMessage(error);
            this.#renderOperationNotice();
          });
        return;
      }
      void this.#run(async () => {
        const epoch = this.#epoch;
        const result = validateStar(
          await this.#request(
            'packages/' + encodeURIComponent(pack.id) + '/star',
            { starred: !market.starred },
          ),
        );
        if (epoch !== this.#epoch) return;
        const updated = { ...pack, market: { ...market, ...result } };
        this.#packages = this.#packages.map((item) =>
          item.id === pack.id ? updated : item,
        );
        if (this.#selected?.id === pack.id) this.#selected = updated;
        await this.#load({ force: true });
      });
    };
    return button;
  }

  /** dshmarket 1.66.14 src/updates.ts; MIT, see embedded notice below. */
  #newerVersion(candidate: string, current: string) {
    return (compareVersions(candidate, current) ?? 0) > 0;
  }

  // A name in DSH only explains a potential conflict. It never identifies a
  // market install or determines whether that release can be upgraded.
  #skillStatus(
    pack: Package,
    row?: Installation,
    version = this.#summaries.get(pack.id),
  ) {
    const target = version?.version ?? pack.market?.version;
    const installed =
      !!row &&
      !row.skillUnconfirmed &&
      ['applied', 'disabled', 'overridden'].includes(row.state);
    const upgrade =
      installed &&
      !!target &&
      !!pack.defaultVersionId &&
      row.resource.identity.versionId !==
        (version?.id ?? pack.defaultVersionId) &&
      this.#newerVersion(target, row.resource.identity.version);
    return { installed, upgrade };
  }

  #nativeObservation(pack: Package, version?: Version) {
    const kind = this.#resourceKind(pack);
    const inventory = this.desktop?.nativeInventory;
    const manifestName =
      version?.manifest?.kind === 'plugin'
        ? version.manifest.plugin?.packageName
        : undefined;
    if (!manifestName && needsNativeIdentity(pack, inventory))
      return { state: 'unknown' as const };
    const nativeName =
      kind === 'plugin'
        ? (manifestName ??
          pack.packageName ??
          pack.market?.packageName ??
          pack.name)
        : (version?.manifest?.name ?? pack.name);
    const local = nativeIndex(inventory)?.byName[kind].get(nativeName);
    if (kind === 'plugin' && inventory?.unknownPlugins?.includes(nativeName))
      return { state: 'unknown' as const };
    if (
      inventory?.localInventory?.[kind === 'plugin' ? 'plugins' : 'skills'] ===
      'unknown'
    ) {
      // A fresh positive result belongs to this device even if another
      // inventory source failed. Never promote stale or ambiguous entries.
      if (local && !local.lastKnown) return local;
      return { state: 'unknown' as const };
    }
    if (kind === 'skill' && inventory?.localInventory?.skills === 'available')
      return local ?? { state: 'not_installed' as const, installed: false };
    return local ?? version?.localObservation ?? pack.localObservation;
  }

  #pluginUpgrade(
    pack: Package,
    row: Installation | undefined,
    targetId: string,
    version?: Version,
  ) {
    const targetVersion = plannedTarget(pack)?.version ?? pack.market?.version;
    const marketTarget = pack.market && installVersionId(pack) === targetId;
    if (
      pack.kind !== 'plugin' ||
      !canInstallVersion(pack, targetId) ||
      pack.enabled !== true ||
      pack.archived ||
      !this.desktop?.snapshot ||
      !targetId ||
      row?.state === 'pending_restart' ||
      row?.state === 'applying' ||
      this.desktop?.nativeInventory?.localInventory?.plugins === 'unknown' ||
      (version &&
        (version.id !== targetId ||
          version.packageId !== pack.id ||
          version.kind !== 'plugin' ||
          version.state !== 'published' ||
          (marketTarget && version.version !== targetVersion))) ||
      (pack.latestVersion?.versionId === targetId &&
        pack.latestVersion.state !== 'published')
    )
      return undefined;

    // Only the native catalog may attest to market provenance for this offer.
    // A local/npm name match (even exact) is never evidence of that provenance.
    // An unresolved plan can use an exact native version offer, never another build.
    const plan = pack.desktopPlan;
    const offer =
      plan &&
      plan !== 'unavailable' &&
      (plan.localObservation ||
        plan.packageName ||
        plan.upgradeAvailable !== undefined)
        ? plan
        : marketTarget &&
            targetId === pack.defaultVersionId &&
            pack.upgradeAvailable === true
          ? pack
          : version;
    const from = offer?.upgradeFromVersion;
    const target = version?.version ?? targetVersion;
    if (
      offer?.upgradeAvailable !== true ||
      typeof from !== 'string' ||
      typeof target !== 'string' ||
      !this.#newerVersion(target, from)
    )
      return undefined;

    // Offers can outlive a native inventory refresh. Don't honor a stale offer
    // when the current observations disagree with its installed version.
    const local: (LocalObservation & { lastKnown?: true }) | undefined =
      this.#nativeObservation(pack, version);
    const observations = [
      local,
      row?.pluginObservation,
      offer.localObservation,
    ];
    if (
      local?.lastKnown ||
      !observations.some((o) => o?.version === from) ||
      observations.some(
        (o) =>
          o &&
          (o.state !== 'installed' ||
            o.installed === false ||
            (o.version !== undefined && o.version !== from)),
      )
    )
      return;
    return {
      from,
      target,
      overwrite: offer.upgradeOverwriteConfirm === true,
      overwriteSourceId: offer.overwriteSourceId,
    };
  }

  #pluginUpdateButton(
    pack: Package,
    row: Installation | undefined,
    versionId: string,
    upgrade: {
      from: string;
      target: string;
      overwrite?: boolean;
      overwriteSourceId?: string;
    },
    className: string,
  ) {
    const button = this.#button(
      upgrade.overwrite
        ? this.#text('覆盖更新', 'Overwrite update')
        : this.#text('更新', 'Update'),
      () => {
        if (
          upgrade.overwrite &&
          !window.confirm(
            this.#text(
              `本机来源未核实。用 ${upgrade.target} 覆盖 ${upgrade.from}？`,
              `Unverified source. Replace ${upgrade.from} with ${upgrade.target}?`,
            ),
          )
        )
          return;
        void this.#action(
          pack.id,
          versionId,
          'install',
          undefined,
          undefined,
          'plugin',
          upgrade.overwrite ? upgrade : true,
        );
      },
      this.#actionsBlocked ||
        !!this.#pluginInProgress(pack.id, row, versionId, 'plugin'),
    );
    button.className = className;
    button.title = `${upgrade.from} → ${upgrade.target}`;
    return button;
  }

  #pluginObservation(pack: Package, row?: Installation, version?: Version) {
    const nativeObserved = this.#nativeObservation(pack, version);
    return nativeObserved && nativeObserved.state !== 'unknown'
      ? nativeObserved
      : (row?.pluginObservation ?? nativeObserved);
  }
  #pluginMarketStatus(
    pack: Package,
    row?: Installation,
    version?: Version,
  ): { label: string; help?: true; current?: true } | undefined {
    const observed = this.#pluginObservation(pack, row, version);
    if (row?.state === 'pending_restart') {
      const enabled = observed?.state === 'installed' || wantsEnabled(row);
      return {
        label:
          enabled && !this.mine
            ? this.#text(
                '已安装，待重启 DSH',
                'Installed · restart DSH required',
              )
            : this.#text('待重启 DSH 生效', 'Restart DSH required'),
      };
    }
    if (observed?.state !== 'installed') return undefined;
    const target =
      plannedTarget(pack)?.version ?? version?.version ?? pack.market?.version;
    const lifecycle = version?.state ?? pack.latestVersion?.state;
    if (
      pack.enabled === true &&
      !pack.archived &&
      this.desktop?.nativeInventory?.localInventory?.plugins !== 'unknown' &&
      (!lifecycle || lifecycle === 'published') &&
      target &&
      observed.version &&
      this.#newerVersion(target, observed.version)
    )
      return {
        label:
          this.#text('市场有较新版本', 'Newer market version') +
          ` · ${observed.version} → ${target}`,
        ...(pack.upgradeAvailable !== true && version?.upgradeAvailable !== true
          ? { help: true as const }
          : {}),
      };
    if (observed.enabled === false)
      return {
        label: row
          ? this.#text('已停用', 'Disabled')
          : this.#text('已安装 · 已停用', 'Installed · Disabled'),
      };
    if (!observed.version && this.mine)
      return { label: this.#text('版本待确认', 'Version unconfirmed') };
    if (!observed.version && !row)
      return {
        label: this.#text(
          '已安装 · 版本待确认',
          'Installed · Version unconfirmed',
        ),
      };
    // Equal SemVer precedence can still describe different installed builds.
    if (
      observed.version &&
      target &&
      (this.mine
        ? target !== observed.version
        : compareVersions(target, observed.version) !== 0)
    )
      return {
        label:
          (this.mine
            ? this.#text('本地版本 ', 'Local version ')
            : this.#text('已安装 · 本地版本 ', 'Installed · Local version ')) +
          observed.version,
      };
    return { label: this.#text('已安装', 'Installed'), current: true };
  }

  #pluginUpdateHelp(label: string) {
    const details = element('details', undefined, 'resource-update-help');
    details.append(
      element(
        'summary',
        `${label} · ${this.#text('如何更新', 'How to update')}`,
      ),
      element(
        'p',
        this.#text(
          '请在 DSH 侧栏 → 插件 → 已安装中管理，或从可信来源获取新版。',
          'Use DSH sidebar → Plugins → Installed, or obtain a newer package from a trusted source.',
        ),
      ),
    );
    return details;
  }

  /** The card body opens version detail for permissions. */
  #marketPrimaryButton(
    pack: Package,
    row: Installation | undefined,
    version: Version | undefined,
    options?: { emphasize?: boolean },
  ) {
    const kind = this.#resourceKind(pack);
    const lifecycle = version?.state ?? pack.latestVersion?.state;
    const targetId = installVersionId(pack);
    if (!targetId && (pack.desktopPlan || !canReadPackage(pack))) return;
    if (!targetId || (lifecycle && lifecycle !== 'published' && !pack.market)) {
      const button = this.#button(
        this.#status(lifecycle ?? 'draft') +
          this.#text(' · 不可安装', ' · Not installable'),
        () => undefined,
        true,
      );
      button.className = 'secondary resource-card-action';
      return button;
    }
    const defaultId = pack.desktopPlan ? targetId : (version?.id ?? targetId);
    if (kind === 'plugin' && defaultId === targetId) {
      const upgrade = this.#pluginUpgrade(pack, row, defaultId, version);
      if (upgrade)
        return this.#pluginUpdateButton(
          pack,
          row,
          defaultId,
          upgrade,
          options?.emphasize
            ? 'primary resource-detail-action'
            : 'primary resource-card-action',
        );
    }
    const blocked =
      kind === 'plugin'
        ? this.#pluginMarketStatus(pack, row, version)
        : undefined;
    if (this.mine && blocked?.current) return;
    if (blocked?.help) return this.#pluginUpdateHelp(blocked.label);
    if (blocked) {
      const button = this.#button(blocked.label, () => undefined, true);
      button.className = 'secondary resource-card-action';
      return button;
    }
    // Skill status is shared with the installed and update filters.
    const defaultVersion =
      plannedTarget(pack)?.version ?? version?.version ?? pack.market?.version;
    if (!defaultId || !defaultVersion) return undefined;
    if (kind === 'plugin') {
      const retry = this.#retryPluginInstall(row, defaultId, kind);
      const inProgress = !!this.#pluginInProgress(
        pack.id,
        row,
        defaultId,
        kind,
      );
      const button = this.#button(
        inProgress
          ? this.#text('正在安装…', 'Installing…')
          : retry
            ? this.#text('重试', 'Retry')
            : this.#text('安装', 'Install'),
        () =>
          this.#action(
            pack.id,
            defaultId,
            'install',
            undefined,
            undefined,
            kind,
          ),
        this.#actionsBlocked ||
          inProgress ||
          (version && version.state !== 'published'),
      );
      button.className = options?.emphasize
        ? 'primary resource-detail-action'
        : 'secondary resource-card-action';
      return button;
    }
    const { installed, upgrade } = this.#skillStatus(pack, row, version);
    const inProgress =
      this.#skillInstallRequest === pack.id || row?.state === 'applying';
    const awaitingRefresh = row?.state === 'pending_restart';
    const enable = installed && !upgrade && row?.state === 'disabled';
    const current = installed && !upgrade && !enable;
    const unavailable =
      row &&
      (row.state === 'expired' || row.state === 'revoked') &&
      row.resource.identity.versionId === defaultId;
    if (this.mine && current && !inProgress) return;
    const local = !installed && this.#nativeObservation(pack, version);
    const check = row?.skillUnconfirmed;
    let label = this.#text('安装', 'Install');
    if (inProgress)
      label = row?.activationRestart
        ? this.#installationStatus(row)
        : this.#text('正在安装…', 'Installing…');
    else if (awaitingRefresh)
      label =
        this.#hostBusy || this.#pendingRestart
          ? this.#text(
              '共享目录占用，等待刷新',
              'Shared directory busy · awaiting refresh',
            )
          : this.#installationStatus(row);
    else if (unavailable) label = this.#status(row.state);
    else if (check) label = this.#text('核对安装', 'Check installation');
    else if (upgrade) label = this.#text('更新', 'Update');
    else if (enable) label = this.#text('启用', 'Enable');
    else if (current) label = this.#text('已安装', 'Installed');
    else if (local && local.state === 'installed')
      label = this.#text('本地已有', 'Available locally');
    const button = this.#button(
      label,
      () =>
        check
          ? this.#load({ force: true })
          : this.#action(
              pack.id,
              enable ? row.resource.identity.versionId : defaultId,
              enable && !row.localOnly ? 'enable' : 'install',
              undefined,
              undefined,
              kind,
            ),
      current ||
        unavailable ||
        awaitingRefresh ||
        inProgress ||
        this.#actionsBlocked ||
        !this.#sharedAvailable ||
        (version && version.state !== 'published'),
    );
    if (options?.emphasize) {
      button.className = 'primary resource-detail-action';
    } else {
      button.className = upgrade ? 'primary' : 'secondary';
      button.classList.add('resource-card-action');
    }
    return button;
  }

  #resourceKind(pack: Package): 'plugin' | 'skill' {
    return pack.kind === 'plugin' ? 'plugin' : 'skill';
  }

  #packLabel(pack: Package) {
    if (this.#resourceKind(pack) === 'skill')
      return this.#text('技能', 'Skill');
    const label = this.#text('插件', 'Plugin');
    const os = pack.market?.os;
    if (os === 'windows') return label + ' · Windows';
    if (os === 'linux') return label + ' · Linux';
    return label;
  }

  #marketIcon(
    pack: Package,
    version: Version | undefined,
    tags: string[],
  ): ResourceIconOptions {
    const market = pack.market as Artwork | undefined;
    const manifest = version?.manifest as Artwork | undefined;
    return {
      id: pack.id,
      category: market?.category ?? manifest?.category,
      icon: market?.icon ?? manifest?.icon,
      tags,
    };
  }

  #resourceTags(pack?: Package, version?: Version) {
    const manifest = version?.manifest;
    const metadata =
      manifest?.kind === 'plugin'
        ? manifest.plugin
        : manifest?.kind === 'skill'
          ? manifest.skill
          : undefined;
    const source =
      (pack?.localizedTags ??
        (manifest?.kind === 'plugin' || manifest?.kind === 'skill'
          ? manifest.localizedTags
          : undefined))?.[this.#locale] ??
      pack?.market?.tags ??
      (metadata as { tags?: unknown } | undefined)?.tags ??
      (manifest as { tags?: unknown } | undefined)?.tags;
    if (!Array.isArray(source)) return [];
    return [
      ...new Set(
        source.flatMap((tag: unknown) =>
          typeof tag === 'string' && tag.trim() ? [tag.trim()] : [],
        ),
      ),
    ];
  }

  #changeTag(tag: string, focus = true) {
    this.#activeTag = tag;
    this.#page = 1;
    if (this.#searchTimer) clearTimeout(this.#searchTimer);
    this.#searchTimer = undefined;
    if (this.mine) {
      const cards = this.root.querySelector('.cards');
      if (cards) cards.scrollTop = 0;
      this.render();
    } else {
      this.#syncTagFilter();
      void this.#load();
    }
    if (focus) (tag ? this.#tagClear : this.#searchInput)?.focus();
  }

  #tagClear?: HTMLButtonElement;
  #syncTagFilter() {
    const tag = this.#activeTag;
    const clear = this.#tagClear!;
    clear.hidden = !tag;
    clear.textContent = tag + ' ×';
    clear.setAttribute(
      'aria-label',
      this.#text('清除标签筛选 ', 'Clear tag filter ') + tag,
    );
  }

  #observeResourceGrid(cards: HTMLElement) {
    if (typeof ResizeObserver === 'undefined') return;
    this.#gridResize ??= new ResizeObserver((entries) => {
      for (const { target, contentRect } of entries) {
        if (!(target instanceof HTMLElement) || contentRect.width <= 0)
          continue;
        if (target.classList.contains('resource-tags')) fitResourceTags(target);
        else sizeResourceGrid(target, contentRect.width);
      }
    });
    this.#gridResize.observe(cards);
    for (const row of cards.querySelectorAll<HTMLElement>('.resource-tags'))
      this.#gridResize.observe(row);
  }

  #appendResourceCardContent(
    card: HTMLElement,
    title: string,
    kind: 'plugin' | 'skill',
    label: string,
    version: string | undefined,
    statuses: string[],
    icon: ResourceIconOptions,
    description: string,
    tags: string[],
    categories: MarketCategory[] = [],
  ) {
    card.append(
      resourceHeading(
        title,
        kind,
        label,
        icon,
        version,
        statuses.map((text) => this.#badge(text)),
      ),
    );
    if (description)
      card.append(element('p', description, 'resource-description'));
    const feedback = element('div', undefined, 'resource-card-feedback');
    if (tags.length || categories.length) {
      const chips = element('div', undefined, 'resource-tags');
      for (const chip of [...categories, ...tags.slice(0, 5)]) {
        const category = typeof chip !== 'string';
        const name = category ? categoryLabel(chip, this.#locale) : chip;
        const button = element(
          'button',
          name,
          category ? 'resource-tag resource-category' : 'resource-tag',
        );
        const active = category
          ? this.#activeCategory === chip.id
          : this.#activeTag === chip;
        button.type = 'button';
        button.title = category
          ? this.#text('分类 · ', 'Category · ') + name
          : name;
        button.setAttribute('aria-pressed', String(active));
        button.onclick = () =>
          category
            ? this.#changeCategory(active ? '' : chip.id)
            : this.#changeTag(active ? '' : chip);
        chips.append(button);
      }
      const overflow = element('span', undefined, 'resource-tag-overflow');
      overflow.setAttribute('role', 'img');
      overflow.hidden = true;
      chips.append(overflow);
      feedback.append(chips);
    }
    card.append(feedback);
    return feedback;
  }

  #installMode({ desktopPlan: plan }: Package) {
    return (
      plan &&
      plan !== 'unavailable' &&
      (plan.status === 'ready' || plan.status === 'no_downgrade'
        ? plan.installationMode
        : plan.status === 'opted_out' && plan.status)
    );
  }

  #appendPlanNotice(container: HTMLElement, pack: Package) {
    const { installAccess: access, desktopPlan: plan } = pack;
    const note = (line: string) =>
      container.append(element('span', line, 'resource-access-note'));
    if (typeof access?.reason === 'string' && access.reason.trim())
      note(access.reason);
    if (access?.expiresAt && canReadPackage(pack))
      note(
        this.#text('授权有效至 ', 'Access until ') +
          this.#formatTime(access.expiresAt),
      );
    if (plan === 'unavailable')
      note(
        this.#text(
          '设备选版不可用，请刷新确认版本。',
          'Plan unavailable. Refresh.',
        ),
      );
    else if (
      plan &&
      plan.status !== 'opted_out' &&
      plan.status !== 'no_downgrade'
    ) {
      if (plan.status === 'ready') {
        const target = plan.identity;
        if (target && target.version !== pack.market?.version)
          note(
            this.#text('本机兼容版本 ', 'Compatible version ') + target.version,
          );
      } else if (plan.status !== 'approval_required' || access?.reapply)
        note(
          {
            approval_required: this.#text(
              '兼容版本需重新授权',
              'Compatible version needs approval',
            ),
            incompatible: this.#text(
              '暂无兼容版本。',
              'No compatible version.',
            ),
            conflict: this.#text('分发规则冲突。', 'Rule conflict.'),
            blocked: this.#text('安装受限。', 'Installation blocked.'),
          }[plan.status],
        );
    }
  }

  #application?: { pack: Package; reason: string; key?: string };

  #restrictedFooter(card: HTMLElement, pack: Package) {
    const state = pack.installAccess?.state;
    const footer = element('div', undefined, 'resource-card-footer');
    card.append(footer);
    if (installVersionId(pack)) {
      const install = this.#marketPrimaryButton(
        pack,
        this.#installation(pack.id),
        undefined,
      );
      if (install) footer.append(install);
      return;
    }
    if (state !== 'requestable') {
      const status =
        state === 'pending'
          ? this.#text('待审批', 'Pending')
          : state === 'rejected'
            ? this.#text('申请已驳回', 'Rejected')
            : state === 'allowed'
              ? this.#text('授权已到期，请刷新', 'Access expired. Refresh.')
              : this.#text('仅查看', 'View only');
      const label = element('span', status, 'resource-access-note');
      label.setAttribute('role', 'status');
      footer.append(label);
    }
    const desktop = this.desktop;
    if (!desktop || !canRequest(pack) || this.#portal) return;
    const draft = this.#application;
    if (draft?.pack !== pack) {
      const start = this.#button(
        state === 'rejected' || pack.installAccess?.reapply
          ? this.#text('重新申请', 'Request again')
          : this.#text('申请安装', 'Request install'),
        () => {
          this.#application = {
            pack,
            reason: '',
          };
          this.render(pack.id);
        },
        this.#actionsBlocked,
      );
      start.className = 'secondary resource-card-action resource-accent';
      footer.append(start);
      return;
    }
    const form = element('form', undefined, 'resource-request');
    const input = element('textarea');
    input.ariaLabel = input.placeholder = this.#text('申请理由', 'Reason');
    input.required = true;
    input.maxLength = 1024;
    input.value = draft.reason;
    input.disabled = this.#pending;
    const cancel = this.#button(this.#text('取消', 'Cancel'), () => {
      this.#application = undefined;
      this.render(pack.id);
    });
    cancel.className = 'secondary';
    const submit = element(
      'button',
      this.#text('提交申请', 'Submit'),
      'primary',
    );
    submit.type = 'submit';
    const blocked = () =>
      this.#pending || this.#actionsBlocked || !draft.reason.trim();
    submit.disabled = blocked();
    input.oninput = () => {
      if (input.value.trim() !== draft.reason.trim()) draft.key = undefined;
      draft.reason = input.value;
      submit.disabled = blocked();
    };
    form.onsubmit = (event) => {
      event.preventDefault();
      if (blocked() || draft !== this.#application) return;
      void this.#run(async () => {
        const status = await desktop.requestInstall(
          pack,
          draft.reason,
          (draft.key ??= crypto.randomUUID()),
        );
        this.#application = undefined;
        if (status === 'approved') {
          await this.#load({ force: true });
          this.#notice = this.#text('申请已批准。', 'Request approved.');
        } else if (status === 'revoked')
          this.#notice = this.#text('授权已撤销。', 'Access revoked.');
        else if (status === 'expired')
          this.#notice = this.#text('授权已到期。', 'Access expired.');
      });
    };
    form.append(input, cancel, submit);
    footer.append(form);
  }

  #detailButton(pack: Package, headline?: string) {
    const details = element(
      'button',
      headline
        ? this.#text(
            `状态异常 · ${headline} · 查看原因`,
            `Issue · ${headline} · View details`,
          )
        : this.#text('详情', 'Details'),
      headline ? 'resource-card-alert' : 'resource-card-detail-btn',
    );
    details.type = 'button';
    details.disabled = this.#detailBlocked;
    details.onclick = (event) => {
      event.stopPropagation();
      void this.#open(pack);
    };
    return details;
  }

  #marketCardFooter(
    pack: Package,
    row: Installation | undefined,
    version: Version | undefined,
  ) {
    const footer = element('div', undefined, 'resource-card-footer');
    const meta = element('div', undefined, 'resource-card-meta');
    if (pack.market)
      meta.append(
        this.#marketDownloadStat(pack.market),
        this.#starButton(pack),
      );
    footer.append(meta);
    const actions = element('div', undefined, 'resource-card-actions');
    actions.append(this.#detailButton(pack));
    const primary = this.#marketPrimaryButton(pack, row, version);
    if (primary) {
      if (primary.matches('button.resource-card-action'))
        primary.classList.add('resource-accent');
      actions.append(primary);
    }
    footer.append(actions);
    return footer;
  }

  #marketDownloadStat(market: NonNullable<Package['market']>) {
    const stat = element('span', undefined, 'resource-stat');
    stat.title =
      market.downloadCount === undefined
        ? this.#text('安装数', 'Installations')
        : this.#text('下载数', 'Downloads');
    stat.append(
      lucideIcon('download', 14),
      document.createTextNode(
        String(market.downloadCount ?? market.installationCount),
      ),
    );
    return stat;
  }

  #readNoticeKey?: string;
  get #compactMarketStatus() {
    return (
      !!this.desktop &&
      !this.mine &&
      !this.#selected &&
      this.#packages.length > 0
    );
  }
  get #sharedPlatformOffline() {
    return (
      this.#sharedAvailable === false &&
      this.#sharedReason === 'platform_offline'
    );
  }

  #syncReadNotice() {
    const reason =
      this.#desktopError instanceof ResourceDiagnosticError
        ? this.#desktopError.reason
        : undefined;
    const syncing = this.desktop?.syncReason === 'host_busy';
    const busyError = syncing || reason === 'host_busy';
    const nativeWhileBusy =
      syncing && !!this.desktop?.nativeInventory?.localInventory;
    const showingStale =
      this.desktop?.stale === true &&
      (this.mine || !!this.desktop?.pageFor(this.#marketQuery()));
    const cloudOffline =
      this.desktop?.snapshot?.installations.cloudUnavailable ||
      this.#sharedPlatformOffline;
    const cloudSessionUnavailable = this.#cloudSessionUnavailable(
      this.#desktopError,
    );
    const compact = this.#compactMarketStatus;
    // Outside the market, native inventory already explains a busy host.
    const quietBusy = !compact && busyError && this.desktop?.stale === true;
    const message = nativeWhileBusy
      ? this.#text(
          '共享资源同步中，本机清单只读。',
          'Local inventory is read-only until sync finishes.',
        )
      : this.#desktopError && !quietBusy
        ? this.#errorMessage(this.#desktopError)
        : compact && cloudOffline
          ? this.#text(
              '平台不可用，请联网后刷新。',
              'Platform unavailable. Reconnect and refresh.',
            )
          : compact && (busyError || this.#hostBusy)
            ? this.#errorMessage(new ResourceDiagnosticError('host_busy'))
            : undefined;
    const details =
      message && showingStale && !nativeWhileBusy
        ? this.#text(
            '仅可查看上次加载的结果。',
            'Showing the last successfully loaded results (read-only).',
          ) +
          ' ' +
          message
        : message;
    const diagnostics = this.root.querySelector<HTMLElement>(
      '[data-catalog-read-error]',
    );
    if (diagnostics) {
      diagnostics.textContent = details ?? '';
      diagnostics.hidden = !details;
    }
    let compactLabel: string | undefined;
    if (compact && message) {
      if (cloudSessionUnavailable)
        compactLabel = this.#text(
          '云端暂不可用 · 只读',
          'Cloud session unavailable · Read-only',
        );
      else if (nativeWhileBusy || busyError || this.#hostBusy)
        compactLabel = nativeWhileBusy
          ? this.#text('可查看本机清单', 'Local inventory available')
          : this.#text('主机忙', 'Host busy');
      else if (showingStale)
        compactLabel = this.#text('只读缓存', 'Read-only cache');
      else if (
        reason === 'platform_unreachable' ||
        (!this.#desktopError && cloudOffline)
      )
        compactLabel = this.#actionsBlocked
          ? this.#text(
              '平台暂不可用 · 只读',
              'Platform unavailable · Read-only',
            )
          : this.#text('共享状态待确认', 'Shared status unavailable');
      else compactLabel = this.#text('同步失败', 'Sync failed');
    }
    const retryable =
      !cloudSessionUnavailable &&
      (this.#desktopError !== undefined ||
        !!(compactLabel && (cloudOffline || busyError || this.#hostBusy)));
    const retryDisabled = this.#pending || this.desktop?.loading === true;
    const alert = !quietBusy && (this.#desktopError !== undefined || busyError);
    const key = JSON.stringify([
      details,
      compactLabel,
      retryable,
      alert,
      this.#zh,
    ]);
    const existing = this.root.querySelector('.resource-sync-notice');
    if (key === this.#readNoticeKey && existing) {
      const retry = existing.querySelector<HTMLButtonElement>(
        '.resource-sync-retry',
      );
      if (retry) retry.disabled = retryDisabled;
      existing
        .querySelector('.resource-sync-diagnostics')
        ?.setAttribute('aria-expanded', String(this.#doctorOpen));
      return;
    }
    this.#readNoticeKey = key;
    existing?.remove();
    if (!details) return;
    const notice = element(
      'div',
      undefined,
      (compactLabel ? 'market-status' : 'notice') +
        ' resource-read-notice resource-sync-notice',
    );
    const status = element('p', details);
    status.setAttribute('role', alert ? 'alert' : 'status');
    if (compactLabel) {
      notice.title = details;
      const label = element('span', compactLabel);
      label.setAttribute('aria-hidden', 'true');
      status.className = 'sr-only';
      notice.append(label);
    }
    notice.append(status);
    if (retryable) {
      const retryLabel = this.#text('重试刷新', 'Retry refresh');
      const retry = this.#button(
        compactLabel ? this.#text('重试', 'Retry') : retryLabel,
        () => void this.#load({ force: true }),
        retryDisabled,
      );
      retry.setAttribute('aria-label', retryLabel);
      retry.classList.add('resource-sync-retry');
      notice.append(retry);
    }
    if (compactLabel && showingStale && !cloudSessionUnavailable) {
      const diagnostics = this.#doctorButton();
      diagnostics.className = 'resource-sync-diagnostics';
      notice.append(diagnostics);
    }
    if (compactLabel) this.#marketCountEl?.parentElement?.append(notice);
    else
      this.root.insertBefore(
        notice,
        this.#chromeEl?.nextSibling ?? this.root.firstChild,
      );
  }

  #renderOperationNotice() {
    if (!this.#notice || this.#confirmation) return;
    this.root.querySelector('.resource-operation-notice')?.remove();
    const notice = element(
      'div',
      undefined,
      'notice resource-read-notice resource-operation-notice',
    );
    const status = element('p', this.#notice);
    status.setAttribute('role', this.#failed ? 'alert' : 'status');
    const close = element('button', '×', 'resource-notice-close');
    close.type = 'button';
    close.setAttribute('aria-label', this.#text('关闭提示', 'Dismiss notice'));
    close.onclick = () => this.#dismissNotice();
    notice.append(status);
    if (this.#notice === this.#refreshNotice)
      notice.append(
        this.#button(this.#text('刷新页面', 'Reload page'), () =>
          window.location.reload(),
        ),
      );
    notice.append(close);
    this.root.append(notice);
  }

  #defaultDetailVersion(pack: Package) {
    const summary = this.#summaries.get(pack.id);
    if (summary) return summary;
    if (pack.desktopPlan || this.#portalMine)
      return this.#versions.find(
        (version) => version.id === installVersionId(pack),
      );
    const marketVersion = pack.market?.version;
    return (
      this.#versions.find(
        (version) =>
          version.state === 'published' &&
          (version.id === pack.defaultVersionId ||
            version.version === marketVersion),
      ) ?? this.#versions.find((version) => version.state === 'published')
    );
  }

  #renderMarketDetail(pack: Package) {
    const locale = this.#locale;
    const kind = this.#resourceKind(pack);
    const title = marketTitle(pack, locale);
    const summary = marketSummary(pack, locale) || '';
    const installed = this.#installation(pack.id);
    const defaultVersion = this.#defaultDetailVersion(pack);
    const page = element('div', undefined, 'resource-detail');
    const pkgName = this.#nativeStatusName(pack, installed);
    if (this.#detailTab === 'status' && !pkgName) this.#detailTab = 'overview';
    page.append(
      this.#detailBackNav(),
      this.#detailHero(pack, title, kind, installed, defaultVersion),
      this.#detailTabs(pkgName),
    );
    if (this.#detailTab === 'status' && pkgName)
      page.append(this.#detailNativeStatus(pack, pkgName));
    else if (this.#detailTab === 'overview')
      page.append(this.#detailOverview(pack, summary, defaultVersion));
    else page.append(this.#detailVersions(pack, installed));
    this.root.append(page);
  }

  #detailBackNav() {
    const nav = element('nav', undefined, 'resource-detail-nav');
    nav.setAttribute(
      'aria-label',
      this.#text('资源详情导航', 'Resource detail navigation'),
    );
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'resource-detail-back';
    back.append(
      lucideIcon('chevron-left', 16),
      document.createTextNode(
        this.mine
          ? this.#text('我的资源', 'My resources')
          : this.#text('资源市场', 'Marketplace'),
      ),
    );
    back.onclick = () => this.#backToMarket();
    nav.append(back);
    return nav;
  }

  #detailHero(
    pack: Package,
    title: string,
    kind: 'plugin' | 'skill',
    installed: Installation | undefined,
    defaultVersion: Version | undefined,
  ) {
    const hero = element('header', undefined, 'resource-detail-hero');
    const main = element('div', undefined, 'resource-detail-hero-main');
    const copy = element('div', undefined, 'resource-detail-hero-copy');
    const meta = element('div', undefined, 'resource-detail-hero-meta');
    const heading = element('div', undefined, 'resource-detail-heading');
    heading.append(
      element('h2', title, 'resource-detail-title'),
      element(
        'span',
        plannedTarget(pack)?.version ??
          defaultVersion?.version ??
          pack.market?.version ??
          '—',
        'resource-detail-version',
      ),
    );
    copy.append(heading, meta);
    meta.append(element('span', this.#packLabel(pack), 'resource-kind'));
    if (pack.market) {
      meta.append(this.#marketDownloadStat(pack.market));
      if (this.#detailTab !== 'versions') meta.append(this.#starButton(pack));
    }
    main.append(
      resourceIcon(kind, 'resource-icon resource-detail-icon', {
        ...this.#marketIcon(
          pack,
          defaultVersion,
          this.#resourceTags(pack, defaultVersion),
        ),
        name: title,
      }),
      copy,
    );
    hero.append(main);
    if (
      kind === 'skill' &&
      installed?.state === 'overridden' &&
      !installed.skillUnconfirmed
    )
      meta.append(this.#badge(this.#installationStatus(installed)));
    this.#appendPlanNotice(meta, pack);
    if (this.#detailTab === 'versions' || (this.#portalMine && !defaultVersion))
      return hero;
    const primary = this.#marketPrimaryButton(
      pack,
      installed,
      defaultVersion ?? this.#summaries.get(pack.id),
      { emphasize: true },
    );
    if (primary) {
      const actions = element('div', undefined, 'resource-detail-actions');
      actions.append(primary);
      hero.append(actions);
    }
    const progress =
      kind === 'plugin'
        ? this.#progressSlot(pack.id)
        : this.#skillProgress(pack, installed);
    if (progress) hero.append(progress);
    return hero;
  }

  #nativeStatusName(pack: Package, installed?: Installation) {
    if (
      this.#resourceKind(pack) !== 'plugin' ||
      !this.context?.nativePluginManager
    )
      return;
    const nativeId = installed?.nativeResourceId?.trim();
    const fromNativeId = nativeId?.replace(/^plugin:/, '');
    // A profile can outlive the market receipt. Require a fresh local match
    // and consistent npm identities, never just a display name or basename.
    if (!this.#hasNativeReceipt(installed)) {
      const manifest = this.#defaultDetailVersion(pack)?.manifest;
      const names = [
        pack.packageName,
        pack.market?.packageName,
        manifest?.kind === 'plugin' ? manifest.plugin?.packageName : undefined,
      ].filter(Boolean);
      const name = fromNativeId || names[0];
      if (!name || !names.length || names.some((item) => item !== name)) return;
      const inventory = this.desktop?.nativeInventory;
      const local = nativeIndex(inventory)?.byName.plugin.get(name);
      if (
        local &&
        !local.lastKnown &&
        !inventory?.unknownPlugins?.includes(name)
      )
        return name;
      return;
    }
    // Keep the retry UI for recorded installs even if discovery failed.
    if (fromNativeId) return fromNativeId;
    const version =
      this.#versions.find(
        (item) =>
          item.packageId === pack.id &&
          item.id === installed?.resource.identity.versionId,
      ) ??
      this.#versions.find(
        (item) =>
          item.packageId === pack.id && item.id === pack.defaultVersionId,
      ) ??
      this.#versions.find((item) => item.packageId === pack.id);
    const fromManifest =
      version?.manifest?.kind === 'plugin'
        ? version.manifest.plugin?.packageName
        : undefined;
    return (
      fromManifest || pack.packageName || pack.market?.packageName || pack.name
    );
  }

  #hasNativeReceipt(installed?: Installation) {
    const obs = installed?.pluginObservation;
    return (
      !!installed &&
      installed.state !== 'removed' &&
      obs?.state !== 'not_installed' &&
      obs?.installed !== false
    );
  }

  #resetNativeBundleState() {
    this.#nativeActionSeq += 1;
    this.#nativeBundle = undefined;
    this.#nativeRead = undefined;
    this.#nativeBundleBusy = false;
    this.#nativeBundleError = '';
    this.#nativeBundleNotice = '';
  }

  async #loadNativeBundle(name: string, render = true) {
    const api = this.context?.nativePluginManager;
    const packId = this.#selected?.id;
    if (!api || !packId) return;
    const seq = this.#nativeActionSeq;
    const read = (this.#nativeRead = {
      name,
      row: this.#installation(packId),
      inventory: this.desktop?.nativeInventory,
    });
    const current = () =>
      this.#nativeRead === read &&
      this.#nativeActionSeq === seq &&
      this.#selected?.id === packId;
    this.#nativeBundle = undefined;
    this.#nativeBundleError = '';
    if (render) this.render();
    try {
      const bundle = await api.inspect(name);
      if (current()) this.#nativeBundle = bundle ?? null;
    } catch (error) {
      if (!current()) return;
      this.#nativeBundle = null;
      this.#nativeBundleError =
        error instanceof Error
          ? error.message
          : this.#text(
              '读取原生插件状态失败',
              'Failed to load native plugin status',
            );
    } finally {
      if (current()) this.render();
    }
  }

  async #runNativePluginAction(
    pack: Package,
    packageName: string,
    action: () => Promise<{ restartRequired?: boolean }>,
    options?: { removed?: boolean },
  ) {
    if (this.#nativeBundleBusy) return;
    const packId = pack.id;
    const removed = options?.removed ? this.#installation(packId) : undefined;
    const view = this.#controller?.signal;
    const seq = ++this.#nativeActionSeq;
    this.#nativeBundleBusy = true;
    this.#nativeBundleError = '';
    this.#nativeBundleNotice = '';
    this.render();
    try {
      const result = await action();
      if (this.#nativeActionSeq !== seq || this.#selected?.id !== packId)
        return;
      if (result?.restartRequired) {
        this.#nativeBundleNotice = this.#text(
          '已保存，重启 DSH 后生效。',
          'Saved. Restart DSH to apply.',
        );
      }
      if (options?.removed) {
        this.#pluginActionErrors.delete(packId);
        const existingRow = this.#installation(packId);
        if (this.desktop && existingRow?.state === 'failed') {
          try {
            await this.desktop.runRepair('clear_stale_failures');
          } catch {
            // Best-effort cleanup of stale plugin failure diagnostics after uninstall.
          }
          if (this.#nativeActionSeq !== seq || this.#selected?.id !== packId)
            return;
        }
        this.#nativeBundle = null;
        this.#detailTab = 'overview';
        this.#notice = result?.restartRequired
          ? this.#text(
              '插件已卸载，请重启 DSH 完成。',
              'Plugin uninstalled. Restart DSH to finish.',
            )
          : this.#text('插件已卸载。', 'Plugin uninstalled.');
      } else {
        await this.#loadNativeBundle(packageName);
        if (this.#nativeActionSeq !== seq || this.#selected?.id !== packId)
          return;
      }
      if (this.desktop) {
        await this.desktop.refresh(
          options?.removed ? undefined : pack,
          this.#marketQuery(),
          true,
          { installationsOnly: this.mine },
        );
        if (removed) this.desktop.followPluginRemoval(removed, view);
      }
    } catch (error) {
      if (this.#nativeActionSeq !== seq || this.#selected?.id !== packId)
        return;
      this.#nativeBundleError =
        error instanceof Error
          ? error.message
          : this.#text('原生插件操作失败', 'Native plugin operation failed');
    } finally {
      if (this.#nativeActionSeq === seq) {
        this.#nativeBundleBusy = false;
        this.render();
      }
    }
  }

  #createSwitch(
    checked: boolean,
    disabled: boolean,
    label: string,
    onToggle: () => void,
  ) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'native-plugin-switch';
    btn.setAttribute('role', 'switch');
    btn.setAttribute('aria-checked', String(checked));
    btn.setAttribute('aria-label', label);
    btn.disabled = disabled;
    btn.onclick = onToggle;
    return btn;
  }

  #detailNativeStatus(pack: Package, pkgName: string) {
    const wrap = element('div', undefined, 'native-plugin-status');
    // Installation results and inventory scans replace immutable snapshots.
    // A same-name upgrade must invalidate the old version and components too.
    const installedRow = this.#installation(pack.id);
    const read = this.#nativeRead;
    if (
      read?.name !== pkgName ||
      read.row !== installedRow ||
      read.inventory !== this.desktop?.nativeInventory
    )
      void this.#loadNativeBundle(pkgName, false);
    const bundle = this.#nativeBundle;
    // A rejected first install can have a diagnostic but no bundle to inspect.
    this.#pluginFailure(
      wrap,
      installedRow,
      pack.id,
      undefined,
      this.#nativeBundleErrors(bundle),
    );
    if (bundle === undefined) {
      wrap.append(
        element(
          'p',
          this.#text(
            '正在读取 DSH 原生插件状态…',
            'Loading native DSH plugin status…',
          ),
          'muted',
        ),
      );
      return wrap;
    }
    const error = this.#nativeBundleError;
    if (error || !bundle) {
      const empty = element('div', undefined, 'native-plugin-empty');
      const retry = element('button', this.#text('刷新状态', 'Refresh status'));
      retry.type = 'button';
      retry.onclick = () => void this.#loadNativeBundle(pkgName);
      empty.append(
        element(
          'p',
          error ||
            this.#text(
              '未在 DSH 原生插件列表中找到该插件，可刷新重试。',
              'Plugin missing in DSH. Refresh.',
            ),
          error ? 'native-plugin-error' : 'muted',
        ),
        retry,
      );
      wrap.append(empty);
      if (!bundle) return wrap;
    }
    if (this.#nativeBundleNotice) {
      wrap.append(
        element('p', this.#nativeBundleNotice, 'native-plugin-notice'),
      );
    }
    const failure = installedRow?.pluginFailure;
    const message = bundle.error?.trim();
    if (
      message &&
      !this.#pluginActionErrors.has(pack.id) &&
      !(
        failure &&
        (installedRow.state === 'failed' || installedRow.lastInstallFailed) &&
        (!failure.detail?.trim() || failure.detail.includes(message))
      )
    )
      wrap.append(element('p', message, 'native-plugin-error'));

    // Native discovery alone must not grant management actions.
    const api = this.#hasNativeReceipt(installedRow)
      ? this.context?.nativePluginManager
      : undefined;
    const header = element('div', undefined, 'native-plugin-header');
    const info = element('div', undefined, 'native-plugin-info');
    const titleRow = element('div', undefined, 'native-plugin-title-row');
    titleRow.append(
      element('h3', this.#nativePluginText(bundle.meta?.title, bundle.name)),
    );
    if (bundle.version) {
      titleRow.append(
        element('span', `v${bundle.version}`, 'native-plugin-version'),
      );
    }
    info.append(titleRow);
    const description = this.#nativePluginText(
      bundle.meta?.description,
      bundle.description,
    );
    if (description) {
      info.append(element('p', description, 'native-plugin-desc'));
    }
    const controls = element('div', undefined, 'native-plugin-controls');
    if (bundle.removable !== false && api) {
      const uninstallBtn = document.createElement('button');
      uninstallBtn.type = 'button';
      uninstallBtn.className = 'native-plugin-uninstall-btn';
      uninstallBtn.disabled = this.#nativeBundleBusy;
      uninstallBtn.textContent = this.#text('卸载', 'Uninstall');
      uninstallBtn.onclick = () => {
        if (
          typeof window !== 'undefined' &&
          !window.confirm(
            this.#text(
              `确定要卸载插件 ${bundle.name} 吗？`,
              `Uninstall plugin ${bundle.name}?`,
            ),
          )
        )
          return;
        void this.#runNativePluginAction(
          pack,
          bundle.name,
          () => api.removeBundle(bundle.name),
          { removed: true },
        );
      };
      controls.append(uninstallBtn);
    }
    if (api) {
      controls.append(
        this.#createSwitch(
          bundle.enabled,
          this.#nativeBundleBusy,
          this.#text('启用或停用插件', 'Toggle plugin'),
          () =>
            void this.#runNativePluginAction(pack, bundle.name, () =>
              api.setBundleEnabled(bundle.name, !bundle.enabled),
            ),
        ),
      );
    }
    header.append(info, controls);
    wrap.append(header);

    const failedCount = bundle.components.filter(
      (c) => c.fiberPhase === 'failed' || Boolean(c.error),
    ).length;
    const activeCount = bundle.components.filter(
      (c) => c.fiberPhase === 'active' && !c.error,
    ).length;
    const compSummaryPartsZh = [`共 ${bundle.components.length} 个`];
    const compSummaryPartsEn = [`${bundle.components.length} total`];
    if (activeCount > 0 || failedCount === 0) {
      compSummaryPartsZh.push(`${activeCount} 运行中`);
      compSummaryPartsEn.push(`${activeCount} running`);
    }
    if (failedCount > 0) {
      compSummaryPartsZh.push(`${failedCount} 异常`);
      compSummaryPartsEn.push(`${failedCount} failed`);
    }
    const compSection = element('section', undefined, 'native-plugin-section');
    const compHead = element('div', undefined, 'native-plugin-section-head');
    compHead.append(
      element('h4', this.#text('包含的组件', 'Components')),
      element(
        'span',
        this.#text(
          compSummaryPartsZh.join(' · '),
          compSummaryPartsEn.join(' · '),
        ),
        'muted',
      ),
    );
    compSection.append(compHead);
    if (bundle.components.length) {
      const list = element('div', undefined, 'native-plugin-components');
      for (const comp of bundle.components) {
        const title = this.#nativePluginText(
          comp.meta?.title,
          comp.title || comp.moduleName,
        );
        const description = this.#nativePluginText(
          comp.meta?.description,
          comp.description,
        );
        const row = element('div', undefined, 'native-plugin-component');
        const meta = element('div', undefined, 'native-plugin-component-meta');
        meta.append(element('div', title, 'native-plugin-component-title'));
        if (description) {
          meta.append(
            element('p', description, 'native-plugin-component-desc'),
          );
        }
        meta.append(
          element('code', comp.moduleName, 'native-plugin-component-mod'),
        );
        if (comp.error) {
          meta.append(element('p', comp.error, 'native-plugin-error'));
        }
        const right = element(
          'div',
          undefined,
          'native-plugin-component-right',
        );
        const isFailed = comp.fiberPhase === 'failed' || Boolean(comp.error);
        const isActive = !isFailed && comp.fiberPhase === 'active';
        const isLoading =
          !isFailed &&
          (comp.fiberPhase === 'loading' || comp.fiberPhase === 'pending');
        const statePill = element('span', undefined, 'native-plugin-state');
        const dot = element('span', undefined, 'native-plugin-dot');
        dot.dataset.active = String(isActive);
        if (isFailed) {
          dot.dataset.state = 'failed';
          statePill.dataset.state = 'failed';
        }
        statePill.append(
          dot,
          document.createTextNode(
            isFailed
              ? this.#text('异常', 'Failed')
              : isActive
                ? this.#text('运行中', 'Running')
                : isLoading
                  ? this.#text('启动中', 'Starting')
                  : !bundle.enabled
                    ? this.#text('主插件已停用', 'Plugin disabled')
                    : comp.enabled
                      ? this.#text('已启用', 'Enabled')
                      : this.#text('已停用', 'Disabled'),
          ),
        );
        right.append(statePill);
        if (api && comp.entryId) {
          right.append(
            this.#createSwitch(
              bundle.enabled && comp.enabled,
              this.#nativeBundleBusy || !bundle.enabled,
              this.#text(
                `启用或停用组件 ${title}`,
                `Toggle component ${title}`,
              ),
              () =>
                void this.#runNativePluginAction(pack, bundle.name, () =>
                  api.setPluginEnabled(comp.entryId!, !comp.enabled),
                ),
            ),
          );
        }
        row.append(meta, right);
        list.append(row);
      }
      compSection.append(list);
    }
    wrap.append(compSection);

    const srcSection = element('section', undefined, 'native-plugin-section');
    srcSection.append(element('h4', this.#text('来源信息', 'Source Info')));
    const srcTable = element('div', undefined, 'native-plugin-source-table');
    if (bundle.source) {
      const r1 = element('div', undefined, 'native-plugin-source-row');
      r1.append(
        element('span', this.#text('代码来源', 'Source'), 'muted'),
        element('code', bundle.source, 'native-plugin-source-code'),
      );
      srcTable.append(r1);
    }
    if (bundle.version) {
      const r2 = element('div', undefined, 'native-plugin-source-row');
      r2.append(
        element('span', this.#text('当前版本', 'Current version'), 'muted'),
        element('span', bundle.version, 'native-plugin-source-val'),
      );
      srcTable.append(r2);
    }
    srcSection.append(srcTable);
    wrap.append(srcSection);
    return wrap;
  }

  #detailTabs(pkgName?: string) {
    const tabs = element('div', undefined, 'resource-detail-tabs');
    tabs.setAttribute('role', 'tablist');
    const items = [
      ['status', '状态', 'Status'],
      ['overview', '概览', 'Overview'],
      ['versions', '版本记录', 'Versions'],
    ] as const;
    for (const [id, zh, en] of items) {
      if (id === 'status' && !pkgName) continue;
      const tab = element('button', this.#text(zh, en), 'resource-detail-tab');
      tab.type = 'button';
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(this.#detailTab === id));
      tab.onclick = () => {
        if (this.#detailTab === id) return;
        this.#dismissNotice();
        this.#detailTab = id;
        if (id === 'status') this.#nativeRead = undefined;
        this.render();
      };
      tabs.append(tab);
    }
    return tabs;
  }

  #detailOverview(
    pack: Package,
    summary: string,
    defaultVersion: Version | undefined,
  ) {
    const layout = element('div', undefined, 'resource-detail-layout');
    const main = element('section', undefined, 'resource-detail-main');
    main.setAttribute(
      'aria-label',
      this.#text('资源介绍', 'Resource overview'),
    );
    const installedRow = this.#installation(pack.id);
    this.#pluginFailure(main, installedRow, pack.id);
    if (summary)
      main.append(
        element(
          'h3',
          this.#text('资源介绍', 'Description'),
          'resource-detail-section-title',
        ),
        element('p', summary, 'resource-detail-summary'),
      );
    const labels = [
      ...marketCategories(pack).map((item) =>
        categoryLabel(item, this.#locale),
      ),
      ...this.#resourceTags(pack, defaultVersion),
    ];
    if (labels.length) {
      const tags = element('div', undefined, 'resource-detail-tags');
      for (const tag of labels)
        tags.append(element('span', tag, 'resource-tag'));
      main.append(tags);
    }
    if (
      defaultVersion &&
      installedRow &&
      installedRow.state !== 'removed' &&
      installedRow.resource.identity.versionId !== defaultVersion.id
    ) {
      const currentVer = this.#versions.find(
        (v) => v.id === installedRow.resource.identity.versionId,
      );
      const addedPerms: string[] = [];
      const curPerms = currentVer?.manifest?.permissions;
      const nextPerms = defaultVersion.manifest?.permissions;
      if (curPerms && nextPerms) {
        const diffList = (
          next: string[] | undefined,
          cur: string[] | undefined,
          prefix: string,
        ) => {
          const curSet = new Set(cur ?? []);
          for (const item of next ?? []) {
            if (!curSet.has(item)) addedPerms.push(`${prefix}:${item}`);
          }
        };
        diffList(nextPerms.tools, curPerms.tools, this.#text('工具', 'tool'));
        diffList(
          nextPerms.outboundHosts,
          curPerms.outboundHosts,
          this.#text('外连', 'outbound'),
        );
        diffList(
          nextPerms.dataAccess,
          curPerms.dataAccess,
          this.#text('数据', 'data'),
        );
      }
      const upgradeBox = element(
        'div',
        undefined,
        'card resource-upgrade-preview',
      );
      upgradeBox.append(
        element(
          'strong',
          this.#text(
            `可更新预览：${installedRow.resource.identity.version} → ${defaultVersion.version}`,
            `Update preview: ${installedRow.resource.identity.version} → ${defaultVersion.version}`,
          ),
        ),
      );
      if (defaultVersion.changeNotes?.trim()) {
        upgradeBox.append(
          element(
            'p',
            this.#text('更新说明：', 'Release notes: ') +
              defaultVersion.changeNotes.trim(),
            'muted',
          ),
        );
      }
      if (addedPerms.length) {
        upgradeBox.append(
          element(
            'p',
            this.#text('新增权限：', 'Added permissions: ') +
              addedPerms.join('、'),
            'notice',
          ),
        );
      }
      main.append(upgradeBox);
    }
    const manifest =
      this.#versions.find((v) => v.id === defaultVersion?.id)?.manifest ??
      defaultVersion?.manifest;
    const usage = pickResourceText(
      (manifest?.kind === 'plugin' || manifest?.kind === 'skill'
        ? manifest.usage
        : undefined) ?? pack.usage,
      this.#locale,
    );
    if (usage) {
      const section = element('section', undefined, 'resource-detail-usage');
      section.append(
        element(
          'h3',
          this.#text('使用说明', 'Usage instructions'),
          'resource-detail-section-title',
        ),
        resourceUsage(usage),
      );
      main.append(section);
    }
    if (defaultVersion) {
      const capabilities = element(
        'div',
        undefined,
        'resource-detail-capabilities',
      );
      capabilities.append(
        element(
          'h3',
          this.#text('权限与能力', 'Permissions'),
          'resource-detail-section-title',
        ),
        this.#permissions(defaultVersion),
      );
      main.append(capabilities);
    }
    const side = element('aside', undefined, 'resource-detail-side');
    const infoTitle = this.#text('资源信息', 'Resource information');
    side.setAttribute('aria-label', infoTitle);
    const info = this.#detailInfo(pack, defaultVersion);
    if (info.childElementCount)
      side.append(
        element('h3', infoTitle, 'resource-detail-section-title'),
        info,
      );
    const identity = element('details', undefined, 'resource-origin');
    identity.append(
      element(
        'summary',
        this.#text('来源与资源标识', 'Source and resource identity'),
      ),
      fieldList([
        [this.#text('资源所有者 ID', 'Resource owner ID'), pack.ownerId ?? '—'],
        [this.#text('资源 ID', 'Resource ID'), pack.id],
        ...(pack.market
          ? [
              [this.#text('作者 ID', 'Author ID'), pack.market.authorId] as [
                string,
                string,
              ],
            ]
          : []),
        [this.#text('技术名称', 'Technical name'), pack.name],
      ]),
    );
    side.append(identity);
    layout.append(main, side);
    return layout;
  }

  #detailInfo(pack: Package, defaultVersion: Version | undefined) {
    const list = element('dl', undefined, 'resource-detail-info');
    const add = (label: string, value: Node | string | undefined) => {
      if (!value) return;
      const dd = element('dd');
      dd.append(value);
      list.append(element('dt', label), dd);
    };
    const author =
      (pack.market && marketAuthor(pack.market)) ||
      defaultVersion?.authorName ||
      defaultVersion?.manifest.author?.displayName;
    add(this.#text('作者', 'Author'), author);
    const department =
      (pack.market && marketDepartment(pack.market)) ||
      defaultVersion?.authorDepartment;
    if (department)
      add(this.#text('部门', 'Department'), this.#departmentNode(department));
    add(
      this.#text('发布时间', 'Published'),
      this.#formatTime(pack.market?.publishedAt) ||
        this.#formatTime(defaultVersion?.createdAt),
    );
    const range =
      pack.market?.dshVersionRange ||
      (defaultVersion?.manifest.kind === 'plugin'
        ? defaultVersion.manifest.plugin?.dshVersionRange
        : defaultVersion?.manifest.kind === 'skill'
          ? defaultVersion.manifest.skill?.dshVersionRange
          : undefined);
    add(this.#text('DSH 兼容范围', 'DSH compatibility'), range);
    add(this.#text('许可证', 'License'), defaultVersion?.manifest.license);
    if (defaultVersion?.manifest.kind === 'plugin')
      add(
        this.#text('npm 包名', 'npm package'),
        defaultVersion.manifest.plugin?.packageName,
      );
    const mode = this.#installMode(pack);
    if (mode && mode !== 'optional')
      add(
        this.#text('安装策略', 'Installation policy'),
        mode === 'opted_out'
          ? this.#text('已停止自动安装。', 'Auto-install off.')
          : mode === 'required'
            ? this.#text(
                '每次启动后首次连接云平台时自动安装并启用，可停用或卸载。',
                'Auto-install and enable on first connection each launch. Disable or uninstall anytime.',
              )
            : this.#text(
                '默认安装，可停用或卸载。',
                'Auto-install. Disable or uninstall anytime.',
              ),
      );
    return list;
  }

  #detailVersions(pack: Package, installed: Installation | undefined) {
    const kind = this.#resourceKind(pack);
    const list = element('div', undefined, 'resource-version-list');
    list.setAttribute('aria-label', this.#text('版本记录', 'Version history'));
    const refreshFailure = this.desktop?.versionFailure;
    const versionError =
      this.#detailVersionError ??
      (refreshFailure?.packageId === pack.id
        ? this.#errorMessage(refreshFailure.error)
        : undefined);
    if (versionError) {
      const row = element('div', undefined, 'resource-version-read-error');
      const message = element(
        'p',
        this.#text('版本读取失败。', 'Could not load versions.'),
        'muted',
      );
      message.title = versionError;
      message.setAttribute('role', 'alert');
      const retry = this.#button(
        this.#text('重试', 'Retry'),
        () =>
          void this.#loadDetailVersions(pack, retry, this.#failedVersionCursor),
        this.#actionsBlocked,
      );
      row.append(message, retry);
      list.append(row);
    }
    const latest = pack.market?.version;
    for (const version of this.#versions) {
      const expanded = this.#expandedVersionIds.has(version.id);
      const row = element(
        'article',
        undefined,
        'resource-version-row' + (expanded ? ' is-expanded' : ''),
      );
      const head = element('div', undefined, 'resource-version-row-head');
      const identity = element('div', undefined, 'resource-version-row-id');
      identity.append(element('strong', version.version));
      if (latest && version.version === latest) {
        const latestBadge = this.#badge(this.#text('最新', 'Latest'));
        latestBadge.classList.add('resource-version-latest');
        identity.append(latestBadge);
      }
      if (version.state !== 'published')
        identity.append(this.#badge(this.#status(version.state)));
      const selected = installed?.resource.identity.versionId === version.id;
      const toggle = this.#button(
        expanded ? this.#text('收起', 'Hide') : this.#text('详情', 'Details'),
        () => {
          if (expanded) this.#expandedVersionIds.delete(version.id);
          else this.#expandedVersionIds.add(version.id);
          this.render();
        },
      );
      toggle.className = 'resource-version-toggle';
      toggle.setAttribute('aria-expanded', String(expanded));
      const observation =
        kind === 'plugin'
          ? this.#pluginObservation(pack, installed, version)
          : undefined;
      const current =
        kind === 'plugin'
          ? observation?.state === 'installed' &&
            observation.version === version.version
          : selected &&
            !installed?.skillUnconfirmed &&
            installed?.state === 'applied';
      if (current)
        identity.append(this.#badge(this.#text('当前版本', 'Current version')));
      if (
        selected &&
        installed &&
        (!current ||
          installed.state !== 'applied' ||
          installed.activationRestart)
      )
        identity.append(this.#badge(this.#installationStatus(installed)));
      const time = this.#formatTime(version.createdAt);
      if (time) identity.append(element('span', time, 'resource-version-time'));
      head.append(identity, toggle);
      row.append(head);
      if (expanded) row.append(this.#versionExpanded(pack, version));
      list.append(row);
    }
    if (!this.#versions.length && !this.#pending && !versionError)
      list.append(
        element(
          'p',
          this.#text(
            '暂无可见版本，请刷新或联系管理员。',
            'No visible versions. Refresh or ask an admin.',
          ),
          'notice',
        ),
      );
    const cursor = this.#versionCursor;
    if (cursor && !this.#failedVersionCursor) {
      const more = this.#button(
        this.#text('更多版本', 'More versions'),
        () => void this.#loadDetailVersions(pack, more, cursor),
        this.#actionsBlocked,
      );
      list.append(more);
    }
    return list;
  }

  #versionExpanded(pack: Package, version: Version) {
    const body = element('div', undefined, 'resource-version-row-body');
    const notes = version.changeNotes?.trim();
    if (notes)
      body.append(
        element(
          'h4',
          this.#text('更新说明', 'Release notes'),
          'resource-detail-section-title',
        ),
        element('p', notes, 'resource-detail-summary'),
      );
    const marketSummaryText = pack.market
      ? marketSummary(pack, this.#locale)
      : '';
    const versionSummary = pickResourceText(
      version.manifest.description,
      this.#locale,
    );
    if (
      versionSummary &&
      versionSummary.trim() &&
      versionSummary.trim() !== marketSummaryText.trim()
    )
      body.append(
        element(
          'h4',
          this.#text('本版简介', 'Version summary'),
          'resource-detail-section-title',
        ),
        element('p', versionSummary, 'resource-detail-summary'),
      );
    body.append(
      element(
        'h4',
        this.#text('权限与内容摘要', 'Permissions and content digest'),
        'resource-detail-section-title',
      ),
      this.#permissions(version),
    );
    const fields: [string, string][] = [
      [this.#text('内容摘要', 'Content digest'), version.digest ?? '—'],
      [
        this.#text('签名密钥编号', 'Signing key ID'),
        version.resourceEnvelope?.signature?.kid ?? '—',
      ],
    ];
    if (version.manifest.license)
      fields.push([this.#text('许可证', 'License'), version.manifest.license]);
    if (version.manifest.kind === 'plugin') {
      fields.push([
        this.#text('npm 包名', 'npm package'),
        version.manifest.plugin?.packageName ?? '—',
      ]);
      fields.push([
        this.#text('DSH 兼容范围', 'DSH compatibility'),
        version.manifest.plugin?.dshVersionRange ?? '—',
      ]);
    } else if (version.manifest.kind === 'skill') {
      fields.push([
        this.#text('DSH 兼容范围', 'DSH compatibility'),
        version.manifest.skill?.dshVersionRange ?? '—',
      ]);
    }
    body.append(fieldList(fields));
    return body;
  }

  #myResources(): MyResource[] {
    const resources: MyResource[] = [];
    for (const item of this.desktop?.nativeInventory?.localResources ?? [])
      if (item.kind === this.kind)
        resources.push({ name: item.name, source: 'local', item });
    for (const row of this.#rows) {
      if (['removed', 'superseded'].includes(row.state)) continue;
      const local = resources.find(
        (entry) =>
          entry.source === 'local' &&
          row.nativeResourceId === entry.item.id &&
          (entry.item.kind !== 'plugin' ||
            (validNativeSource(row.nativeSourceId) &&
              entry.item.nativeSourceId === row.nativeSourceId &&
              this.#currentLocalPlugin(entry.item))) &&
          (entry.item.kind !== 'skill' ||
            entry.item.provider === 'auriga-shared'),
      );
      if (local?.source === 'local') local.row ??= row;
      else
        resources.push({
          name: row.resource.envelope.statement.name,
          source: 'platform',
          row,
        });
    }
    // Names (even with matching versions) are not cross-source identities.
    const names = new Intl.Collator(this.#locale, {
      numeric: true,
      sensitivity: 'base',
    });
    return resources.sort((a, b) => names.compare(a.name, b.name));
  }

  #myResourceIsPrivate(entry: MyResource) {
    return entry.source === 'local' && entry.item.provider === 'private';
  }

  #myResourceIsEnabled(entry: MyResource) {
    if (this.kind === 'skill' && entry.row)
      return entry.row.state !== 'disabled' && entry.row.resource.enabled;
    if (entry.source === 'local') return entry.item.enabled !== false;
    if (this.kind === 'plugin') {
      const observation = entry.row.pluginObservation;
      if (observation?.state === 'installed')
        return observation.enabled !== false;
    }
    return wantsEnabled(entry.row);
  }

  #myResourceBadge(entry: MyResource) {
    if (this.#myResourceIsPrivate(entry))
      return this.#text('本地自建', 'Private');
    if (entry.source === 'local' && entry.item.lastKnown)
      return this.#text('状态待确认', 'Status unconfirmed');
    if (entry.row) {
      if (this.kind === 'plugin') return this.#pluginStatus(entry.row);
      if (entry.row.skillUnconfirmed || entry.row.state !== 'applied')
        return this.#installationStatus(entry.row);
    }
    return this.#myResourceIsEnabled(entry)
      ? undefined
      : this.#text('已停用', 'Disabled');
  }

  #syncMinePackages() {
    const listing = this.desktop?.snapshot?.market[this.kind];
    this.#summaries = listing?.summaries ?? new Map();
    this.#packages = listing?.packages ?? [];
    // Market pages are filtered and can predate a refresh. Never infer an
    // installed portal package from a visible sibling or a local name.
    if (this.#portal) {
      this.#summaries = new Map(this.#summaries);
      this.#packages = this.#packages.filter((p) => !this.#installation(p.id));
      for (const row of this.#rows) {
        if (row.state === 'removed' || row.state === 'superseded') continue;
        const { packageId, versionId, tenantId } = row.resource.identity;
        this.#summaries.delete(packageId);
        const pack = this.#mineVersions.get(versionId)?.pack;
        if (pack && pack.id === packageId && pack.tenantId === tenantId)
          this.#packages.push(pack);
      }
    }
    this.#total = this.#packages.length;
  }

  #marketPackForMine(entry: MyResource) {
    const packageId = entry.row?.resource.identity.packageId;
    if (packageId) {
      const byId = this.#packages.find((pack) => pack.id === packageId);
      if (byId?.kind === this.kind) return byId;
      if (this.#portal || this.kind === 'skill') return;
    }
    if (this.#portal && this.#myResourceIsPrivate(entry)) return;
    const npmName = this.#myResourcePackageName(entry);
    if (!npmName) return undefined;
    return this.#packages.find((pack) => {
      if (
        pack.kind !== this.kind ||
        (this.#portal && this.#installation(pack.id))
      )
        return false;
      if (this.kind === 'plugin') {
        const packageName =
          pack.packageName ?? pack.market?.packageName ?? pack.name;
        return packageName === npmName;
      }
      return pack.name === npmName || pack.name === entry.name;
    });
  }

  #myResourceDisplay(entry: MyResource, pack?: Package) {
    const locale = this.#locale;
    const local = entry.source === 'local' ? entry.item : undefined;
    const version = this.#mineVersions.get(
      entry.row?.resource.identity.versionId ?? '',
    )?.version;
    // Prefer market displayName; otherwise keep the local/envelope title instead
    // of falling back to a raw package id or catalog code name.
    const display = {
      market: entry.row ? undefined : pack?.market,
      latestVersion:
        version?.manifest ?? (entry.row ? undefined : pack?.latestVersion),
    };
    return {
      title: pack
        ? marketTitle({ ...pack, name: entry.name || pack.name }, locale)
        : entry.name,
      description: marketSummary(display, locale, local?.description),
      tags: this.#resourceTags(undefined, version),
    };
  }

  async #readMineVersions(force?: string) {
    const { fetch, catalogSession } = this.context;
    if (
      !fetch ||
      this.#paused ||
      this.#controller?.signal.aborted ||
      (this.#portal && (this.desktop?.mutating || (this.#busy && !force))) ||
      this.#mineVersionRead?.signal.aborted === false
    )
      return;
    const rows = this.#rows;
    const installed = new Map(
      rows
        .filter((row) => {
          if (row.state === 'removed' || row.state === 'superseded')
            return false;
          return (
            this.desktop?.canReadInstalled(row.resource.identity.packageId) ??
            true
          );
        })
        .map((row) => [row.resource.identity.versionId, row.resource.identity]),
    );
    for (const id of this.#mineVersions.keys())
      if (!installed.has(id)) this.#mineVersions.delete(id);
    const pending = [...installed.values()].filter(
      ({ versionId, packageId }) =>
        force ? packageId === force : !this.#mineVersions.has(versionId),
    );
    if (!pending.length) return;
    const read = (this.#mineVersionRead = new AbortController());
    const { signal } = read;
    try {
      for (
        let offset = 0;
        offset < pending.length && !signal.aborted;
        offset += 6
      ) {
        await Promise.all(
          pending
            .slice(offset, offset + 6)
            .map(async ({ packageId, versionId, kind, tenantId }) => {
              const path = 'packages/' + encodeURIComponent(packageId);
              const info: { version?: Version; pack?: Package } = {};
              try {
                const candidate = await catalogRequest(
                  fetch,
                  path + '/versions/' + encodeURIComponent(versionId),
                  signal,
                  undefined,
                  catalogSession,
                  true,
                );
                if (
                  candidate?.id === versionId &&
                  candidate.packageId === packageId &&
                  candidate.kind === kind
                ) {
                  info.version = candidate;
                  // Only the portal may use the scoped package read. Desktop
                  // approvals and target versions come from its directory plan.
                  if (this.#portal && !signal.aborted) {
                    const pack = await catalogRequest(
                      fetch,
                      path,
                      signal,
                      undefined,
                      catalogSession,
                    );
                    if (
                      pack?.id === packageId &&
                      pack.kind === kind &&
                      pack.tenantId === tenantId &&
                      !pack.desktopPlan &&
                      canReadPackage(pack)
                    )
                      info.pack = pack;
                  }
                }
              } catch {
                // An unavailable catalog must not block the local inventory.
              }
              if (!signal.aborted) this.#mineVersions.set(versionId, info);
            }),
        );
      }
    } finally {
      if (this.#mineVersionRead === read) this.#mineVersionRead = undefined;
    }
    if (signal.aborted || this.#paused) return;
    this.#syncMinePackages();
    // A failed read settles the search too. Empty entries above prevent
    // render from retrying these versions until the next explicit refresh.
    if (!this.#selected) this.render();
  }

  #myResourceCard(entry: MyResource) {
    const card = element('article', undefined, 'card resource-card');
    card.setAttribute('role', 'listitem');
    const local = entry.source === 'local' ? entry.item : undefined;
    const row = entry.row;
    const pack = this.#marketPackForMine(entry);
    const { title, description, tags } = this.#myResourceDisplay(entry, pack);
    const versionLabel =
      local && !(this.kind === 'skill' && row)
        ? (local.version ?? this.#text('未提供版本', 'Version not provided'))
        : (row?.pluginObservation?.version ??
          row?.resource.identity.version ??
          pack?.market?.version ??
          '—');
    const badge = this.#myResourceBadge(entry);
    const market = pack?.market as Artwork | undefined;
    const feedback = this.#appendResourceCardContent(
      card,
      title,
      this.kind,
      this.#label,
      versionLabel,
      badge ? [badge] : [],
      {
        id: row?.resource.identity.packageId ?? local?.id ?? entry.name,
        tags,
        category: market?.category,
        icon: market?.icon,
      },
      description,
      tags,
    );
    if (row?.activationRestart) feedback.append(this.#restartPrompt(row));
    if (row)
      this.#pluginFailure(feedback, row, row.resource.identity.packageId);
    if (this.kind === 'plugin' && row)
      feedback.append(this.#progressSlot(row.resource.identity.packageId));
    this.#appendMyResourceFooter(card, entry, pack);
    return card;
  }

  #appendMyResourceFooter(
    card: HTMLElement,
    entry: MyResource,
    pack?: Package,
  ) {
    const actions = element('div', undefined, 'resource-card-actions');
    const local = entry.source === 'local' ? entry.item : undefined;
    const row = entry.row;

    if (pack && canReadPackage(pack)) actions.append(this.#detailButton(pack));

    if (
      local &&
      this.kind === 'skill' &&
      local.provider === 'private' &&
      this.desktop
    ) {
      this.#appendPrivateSkillActions(actions, local);
    } else if (entry.source === 'local' && this.kind === 'plugin') {
      this.#appendMyPluginNativeActions(actions, entry);
    } else if (this.kind === 'skill' && row) {
      this.#appendMyPlatformSkillActions(
        actions,
        row,
        this.#myResourceIsEnabled(entry),
      );
    }

    const targetId = pack && installVersionId(pack);
    if (pack && this.kind === 'plugin' && targetId) {
      const installed = row ?? this.#installation(pack.id);
      const upgrade = this.#pluginUpgrade(pack, installed, targetId);
      if (upgrade) {
        actions.append(
          this.#pluginUpdateButton(
            pack,
            installed,
            targetId,
            upgrade,
            'primary resource-card-action',
          ),
        );
      }
    }

    if (!actions.childNodes.length) return;
    const footer = element('div', undefined, 'resource-card-footer');
    footer.append(actions);
    card.append(footer);
  }

  async #settingsSkillsRequest(body?: Record<string, unknown>) {
    // A cloud client may be mounted below /i/<id>/. Use its scoped fetch and
    // the very same account/generation fence as an install.
    if (this.#portal) return this.#request('private-skills', body);
    const pageFetch = globalThis.fetch?.bind(globalThis);
    if (!pageFetch) throw new Error('settings_unavailable');
    const response = await pageFetch('/auriga/settings/skills', {
      method: body ? 'POST' : 'GET',
      headers: body
        ? {
            'content-type': 'application/json',
            'x-auriga-settings': '1',
          }
        : undefined,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const err = new Error(data?.reason || `HTTP ${response.status}`);
      throw err;
    }
    return data;
  }

  async #freezePrivateSubmission(
    sub: NonNullable<SkillPanel['privateSubmit']>,
    file?: File,
  ) {
    const desktop = this.desktop;
    if (sub.busy || this.privateSubmit !== sub || !desktop) return;
    const previousPackage = sub.targets.length ? sub.packageId : undefined;
    sub.busy = true;
    sub.snapshotId = undefined;
    sub.error = undefined;
    this.render();
    try {
      let manifest;
      if (file) {
        if (
          file.name !== 'auriga-resource.json' ||
          !file.size ||
          file.size > 262144
        )
          throw new Error('invalidManifest');
        manifest = new TextDecoder('utf-8', {
          fatal: true,
          ignoreBOM: true,
        }).decode(await file.arrayBuffer());
      }
      if (this.privateSubmit !== sub) return;
      const frozen = await this.#settingsSkillsRequest({
        action: 'freeze',
        name: sub.name,
        enabled: sub.enabled,
        revision: sub.revision,
        ...(manifest === undefined ? {} : { manifest }),
      });
      if (this.privateSubmit !== sub) return;
      if (typeof frozen.snapshotId !== 'string')
        throw new Error('invalidSnapshot');
      const targets = await desktop.submissionTargets(
        frozen.snapshotId,
        this.#controller?.signal,
      );
      if (this.privateSubmit !== sub) return;
      sub.targets = targets.items ?? [];
      sub.packageId =
        previousPackage === '' ||
        sub.targets.some((target) => target.id === previousPackage)
          ? (previousPackage ?? '')
          : (sub.targets[0]?.id ?? '');
      sub.snapshotId = frozen.snapshotId;
    } catch {
      sub.error = this.#text(
        '无法送审。请选本技能的 auriga-resource.json，检查双语标签和用法。若文件有变，请重开表单。',
        'Could not prepare the submission. Check bilingual tags and usage in this skill’s auriga-resource.json. Reopen if files changed.',
      );
    } finally {
      sub.busy = false;
      if (this.privateSubmit === sub) this.render();
    }
  }

  #appendPrivateSkillActions(actions: HTMLElement, item: LocalResource) {
    const enabled = item.enabled !== false;
    const editBtn = this.#button(this.#text('编辑', 'Edit'), () => {
      void (async () => {
        try {
          const data = await this.#settingsSkillsRequest({
            action: 'read',
            name: item.name,
            enabled,
          });
          const source = data.files?.['SKILL.md'] ?? data.source;
          if (typeof source !== 'string' || !source) throw new Error('invalid');
          this.privateSubmit = undefined;
          this.#privateEditor = {
            name: item.name,
            enabled,
            revision: data.revision,
            source,
          };
          this.render();
        } catch {
          this.#notice = this.#text(
            '读取私有技能失败，请检查文件权限或刷新。',
            'Failed to read private skill.',
          );
          this.render();
        }
      })();
    });
    editBtn.className = 'resource-card-detail-btn';

    const publishBtn = this.#button(
      this.#text('发布', 'Publish'),
      () => {
        void (async () => {
          try {
            const data = await this.#settingsSkillsRequest({
              action: 'read',
              name: item.name,
              enabled,
            });
            this.#privateEditor = undefined;
            const sub = (this.privateSubmit = {
              name: item.name,
              enabled,
              revision: data.revision,
              targets: [],
              packageId: '',
              version: '1.0.0',
              license: 'MIT',
              author: '',
              reason: '',
            });
            this.render();
            if (typeof data.files?.['auriga-resource.json'] === 'string')
              await this.#freezePrivateSubmission(sub);
          } catch {
            this.#notice = this.#text(
              '无法读取私有技能，请检查 SKILL.md。',
              'Cannot read skill. Check SKILL.md.',
            );
            this.render();
          }
        })();
      },
      this.#actionsBlocked,
    );
    publishBtn.className = 'secondary resource-card-action';

    const toggleBtn = this.#button(
      enabled ? this.#text('禁用', 'Disable') : this.#text('启用', 'Enable'),
      () => {
        void (async () => {
          try {
            const data = await this.#settingsSkillsRequest({
              action: 'read',
              name: item.name,
              enabled,
            });
            await this.#settingsSkillsRequest({
              action: enabled ? 'disable' : 'enable',
              name: item.name,
              enabled,
              revision: data.revision,
            });
            this.#notice = enabled
              ? this.#text('已禁用私有技能。', 'Private skill disabled.')
              : this.#text('已启用私有技能。', 'Private skill enabled.');
            await this.desktop?.refresh(undefined, undefined, true, {
              installationsOnly: true,
              view: this.#controller?.signal,
            });
          } catch {
            this.#notice = this.#text(
              '切换失败，请检查并发修改或锁冲突。',
              'Skill toggle failed. Check for edits or locks.',
            );
          } finally {
            this.render();
          }
        })();
      },
    );
    toggleBtn.className = 'secondary resource-card-action';
    if (!enabled) toggleBtn.classList.add('resource-accent');

    const confirmKey = `${enabled ? 'on' : 'off'}:${item.name}`;
    const confirmingDelete = this.#confirmDeletePrivateSkill === confirmKey;
    const removeBtn = this.#button(
      confirmingDelete
        ? this.#text('确认删除', 'Confirm delete')
        : this.#text('删除', 'Delete'),
      () => {
        if (!confirmingDelete) {
          this.#confirmDeletePrivateSkill = confirmKey;
          this.render();
          return;
        }
        this.#confirmDeletePrivateSkill = undefined;
        void (async () => {
          try {
            const data = await this.#settingsSkillsRequest({
              action: 'read',
              name: item.name,
              enabled,
            });
            await this.#settingsSkillsRequest({
              action: 'remove',
              name: item.name,
              enabled,
              revision: data.revision,
            });
            this.#notice = this.#text(
              '已删除私有技能。',
              'Private skill deleted.',
            );
            await this.desktop?.refresh(undefined, undefined, true, {
              installationsOnly: true,
              view: this.#controller?.signal,
            });
          } catch {
            this.#notice = this.#text(
              '删除私有技能失败。',
              'Failed to delete private skill.',
            );
          } finally {
            this.render();
          }
        })();
      },
    );
    removeBtn.className = 'secondary resource-card-action';

    actions.append(editBtn);
    if (!this.#portal) actions.append(publishBtn);
    actions.append(toggleBtn, removeBtn);
  }

  #renderPrivateSkillEditor(): HTMLElement {
    const ed = this.#privateEditor!;
    const box = element('section', undefined, 'card resource-private-editor');
    box.append(
      element(
        'strong',
        this.#text(
          `编辑私有技能：${ed.name}`,
          `Edit private skill: ${ed.name}`,
        ),
      ),
    );
    if (ed.error) box.append(element('p', ed.error, 'notice'));
    const textarea = document.createElement('textarea');
    textarea.rows = 10;
    textarea.style.width = '100%';
    textarea.value = ed.source;
    textarea.oninput = () => {
      ed.source = textarea.value;
    };
    box.append(textarea);
    const actions = element('div', undefined, 'resource-actions');
    const saveBtn = this.#button(
      ed.busy ? this.#text('保存中…', 'Saving…') : this.#text('保存', 'Save'),
      () => {
        void (async () => {
          ed.busy = true;
          ed.error = undefined;
          this.render();
          try {
            await this.#settingsSkillsRequest({
              action: 'edit',
              name: ed.name,
              enabled: ed.enabled,
              revision: ed.revision,
              source: ed.source,
            });
            this.#notice = this.#text(
              '私有技能已更新。',
              'Private skill updated.',
            );
            this.#privateEditor = undefined;
            await this.desktop?.refresh(undefined, undefined, true, {
              installationsOnly: true,
              view: this.#controller?.signal,
            });
          } catch {
            ed.error = this.#text(
              '保存失败。请检查 YAML 头的 name、description 和重名冲突。',
              'Save failed. Check YAML name, description and duplicate names.',
            );
          } finally {
            ed.busy = false;
            this.render();
          }
        })();
      },
      !!ed.busy,
    );
    const cancelBtn = this.#button(this.#text('取消', 'Cancel'), () => {
      this.#privateEditor = undefined;
      this.render();
    });
    cancelBtn.className = 'secondary';
    actions.append(saveBtn, cancelBtn);
    box.append(actions);
    return box;
  }

  #renderPrivateSkillSubmit(): HTMLElement {
    const sub = this.privateSubmit!;
    const box = element('section', undefined, 'card resource-private-submit');
    box.append(
      element(
        'strong',
        this.#text(
          `提交共享审核：${sub.name}`,
          `Submit to market: ${sub.name}`,
        ),
      ),
    );
    if (sub.error) box.append(element('p', sub.error, 'notice'));
    const manifestLabel = element('label', undefined, 'resource-field');
    manifestLabel.append(
      element(
        'span',
        this.#text('导入 auriga-resource.json', 'Import auriga-resource.json'),
      ),
    );
    const manifestInput = document.createElement('input');
    manifestInput.type = 'file';
    manifestInput.accept = '.json';
    manifestInput.disabled = !!sub.busy || this.#actionsBlocked;
    manifestInput.onchange = () => {
      const file = manifestInput.files?.[0];
      if (file) void this.#freezePrivateSubmission(sub, file);
    };
    manifestLabel.append(manifestInput);
    box.append(manifestLabel);
    box.append(
      element(
        'p',
        sub.snapshotId
          ? this.#text('已读取发布清单。', 'Release manifest loaded.')
          : this.#text(
              '请选择发布清单，也可让 Agent 准备。',
              'Select a release manifest or ask your Agent.',
            ),
        'muted',
      ),
    );
    const mkInput = (
      label: string,
      val: string,
      onChange: (v: string) => void,
      placeholder = '',
    ) => {
      const wrap = element('label', undefined, 'resource-field');
      wrap.append(element('span', label, 'muted'));
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.value = val;
      inp.placeholder = placeholder;
      inp.oninput = () => onChange(inp.value);
      wrap.append(inp);
      return wrap;
    };
    if (sub.targets.length > 0) {
      const targetWrap = element('label', undefined, 'resource-field');
      targetWrap.append(
        element('span', this.#text('目标资源包', 'Target package'), 'muted'),
      );
      const select = document.createElement('select');
      const createOpt = document.createElement('option');
      createOpt.value = '';
      createOpt.textContent = this.#text(
        '作为新资源包提交',
        'Submit as new package',
      );
      select.append(createOpt);
      for (const target of sub.targets) {
        const opt = document.createElement('option');
        opt.value = target.id;
        opt.textContent = this.#text(
          `更新已有包：${target.name}`,
          `Update existing: ${target.name}`,
        );
        select.append(opt);
      }
      select.value = sub.packageId;
      select.onchange = () => {
        sub.packageId = select.value;
      };
      targetWrap.append(select);
      box.append(targetWrap);
    }
    box.append(
      mkInput(
        this.#text('版本号', 'Version'),
        sub.version,
        (v) => (sub.version = v),
        '1.0.0',
      ),
      mkInput(
        this.#text('作者', 'Author'),
        sub.author,
        (v) => (sub.author = v),
        'Team / Name',
      ),
      mkInput(
        this.#text('许可证', 'License'),
        sub.license,
        (v) => (sub.license = v),
        'MIT',
      ),
      mkInput(
        this.#text('提交说明', 'Submission reason'),
        sub.reason,
        (v) => (sub.reason = v),
        this.#text('简述用途与变更', 'Describe purpose and changes'),
      ),
    );
    const actions = element('div', undefined, 'resource-actions');
    const submitBtn = this.#button(
      sub.busy
        ? sub.snapshotId
          ? this.#text('提交中…', 'Submitting…')
          : this.#text('读取清单中…', 'Reading manifest…')
        : this.#text('确认送审', 'Submit for review'),
      () => {
        void (async () => {
          if (!sub.snapshotId || sub.busy) return;
          if (!sub.version.trim() || !sub.author.trim() || !sub.reason.trim()) {
            sub.error = this.#text(
              '请填版本、作者和说明。',
              'Enter a version, author and reason.',
            );
            this.render();
            return;
          }
          sub.busy = true;
          sub.error = undefined;
          this.render();
          try {
            await this.desktop!.submitSnapshot(
              {
                snapshotId: sub.snapshotId,
                version: sub.version.trim(),
                license: sub.license.trim() || 'MIT',
                author: sub.author.trim(),
                reason: sub.reason.trim(),
                permissions: { tools: [], outboundHosts: [], dataAccess: [] },
                key: crypto.randomUUID().replaceAll('-', ''),
                ...(sub.packageId ? { packageId: sub.packageId } : {}),
              },
              this.#controller?.signal,
            );
            this.privateSubmit = undefined;
            this.#notice = this.#text('已提交审核。', 'Submitted for review.');
          } catch (error) {
            sub.error = resourceErrorMessage(error, !this.#zh);
          } finally {
            sub.busy = false;
            this.render();
          }
        })();
      },
      !sub.snapshotId || !!sub.busy || this.#actionsBlocked,
    );
    const cancelBtn = this.#button(this.#text('取消', 'Cancel'), () => {
      this.privateSubmit = undefined;
      this.render();
    });
    cancelBtn.className = 'secondary';
    actions.append(submitBtn, cancelBtn);
    box.append(actions);
    return box;
  }

  #myResourcePackageName(entry: MyResource): string | undefined {
    if (entry.source === 'local') return entry.item.name;
    const row = entry.row;
    if (row.nativeResourceId?.startsWith('plugin:')) {
      return row.nativeResourceId.slice('plugin:'.length);
    }
    const summary = this.#summaries.get(row.resource.identity.packageId);
    return summary?.manifest?.kind === 'plugin'
      ? summary.manifest.plugin.packageName
      : undefined;
  }

  #currentLocalPlugin(item: LocalResource) {
    const inventory = this.desktop?.nativeInventory;
    return (
      !this.desktop?.stale &&
      inventory?.localInventory?.plugins === 'available' &&
      !item.lastKnown &&
      !inventory.unknownPlugins?.includes(item.name)
    );
  }

  #appendMyPluginNativeActions(
    actions: HTMLElement,
    entry: Extract<MyResource, { source: 'local' }>,
  ) {
    const manager = this.context.nativePluginManager;
    if (!manager) return;
    const pkgName = entry.item.name;
    if (!pkgName || !this.#currentLocalPlugin(entry.item)) return;
    const busy = this.#mineNativeBusy.has(pkgName);
    const enabled = this.#myResourceIsEnabled(entry);
    const toggleBundle = this.#button(
      enabled ? this.#text('停用', 'Disable') : this.#text('启用', 'Enable'),
      () => {
        this.#mineNativeBusy.add(pkgName);
        this.render();
        void manager
          .setBundleEnabled(pkgName, !enabled)
          .then(() =>
            this.desktop?.refresh(undefined, undefined, true, {
              installationsOnly: true,
              view: this.#controller?.signal,
            }),
          )
          .catch(() => {
            this.#notice = this.#text(
              '切换本机插件状态失败。',
              'Failed to toggle native plugin.',
            );
          })
          .finally(() => {
            this.#mineNativeBusy.delete(pkgName);
            this.render();
          });
      },
      busy,
    );
    toggleBundle.className = 'secondary resource-card-action';
    if (!enabled) toggleBundle.classList.add('resource-accent');
    actions.append(toggleBundle);
    const source = entry.item.nativeSourceId;
    if (!validNativeSource(source)) return;
    const confirmingUninstall =
      this.#confirmUninstallPlugin?.name === pkgName &&
      this.#confirmUninstallPlugin.source === source;
    const uninstallBundle = this.#button(
      confirmingUninstall
        ? this.#text('确认卸载', 'Confirm uninstall')
        : this.#text('卸载', 'Uninstall'),
      () => {
        if (!confirmingUninstall) {
          this.#confirmUninstallPlugin = { name: pkgName, source };
          this.render();
          return;
        }
        this.#confirmUninstallPlugin = undefined;
        const view = this.#controller?.signal;
        this.#mineNativeBusy.add(pkgName);
        this.render();
        void manager
          .removeBundle(pkgName)
          .then(async () => {
            if (view?.aborted) return;
            const platformRow = entry.row;
            if (platformRow) {
              this.#pluginActionErrors.delete(
                platformRow.resource.identity.packageId,
              );
            }
            if (this.desktop && platformRow?.state === 'failed') {
              try {
                await this.desktop.runRepair('clear_stale_failures');
              } catch {
                // Best-effort cleanup of stale plugin failure diagnostics after uninstall.
              }
            }
            if (view?.aborted) return;
            await this.desktop?.refresh(undefined, undefined, true, {
              installationsOnly: true,
              view,
            });
            if (platformRow)
              this.desktop?.followPluginRemoval(platformRow, view);
          })
          .catch(() => {
            if (view?.aborted) return;
            this.#notice = this.#text(
              '卸载本机插件失败。',
              'Failed to uninstall native plugin.',
            );
          })
          .finally(() => {
            this.#mineNativeBusy.delete(pkgName);
            this.render();
          });
      },
      busy,
    );
    uninstallBundle.className = 'secondary resource-card-action';
    actions.append(uninstallBundle);
  }

  #appendMyPlatformSkillActions(
    actions: HTMLElement,
    row: Installation,
    enabled: boolean,
  ) {
    const { packageId, versionId } = row.resource.identity;
    const add = (
      action: 'install' | 'enable' | 'disable' | 'remove',
      zh: string,
      en: string,
      disabled = false,
    ) => {
      const button = this.#button(
        this.#text(zh, en),
        () => this.#action(packageId, versionId, action),
        disabled || this.#actionsBlocked || !this.#sharedAvailable,
      );
      button.className = 'secondary resource-card-action';
      if (action === 'enable' && !enabled)
        button.classList.add('resource-accent');
      actions.append(button);
    };
    if (row.localOnly || row.skillUnconfirmed) {
      add('install', '重新安装', 'Reinstall');
      if (row.localOnly || row.skillUnconfirmed !== 'missing') return;
    }
    // A portal install awaiting discovery is already selected. A second
    // enable cannot refresh the catalog. Keep recovery actions for failures.
    const settled =
      !row.skillUnconfirmed &&
      !row.activationRestart &&
      (row.state === 'applied' ||
        row.state === 'disabled' ||
        (row.state === 'pending_restart' && this.#portal && enabled));
    const required = row.resource.installationMode === 'required';
    if (!row.skillUnconfirmed && (!settled || !enabled))
      add('enable', '启用', 'Enable', !!row.activationRestart);
    if (!settled || enabled) add('disable', '停用', 'Disable', required);
    add('remove', '卸载', 'Remove', required);
  }

  render(focusPackageId?: string) {
    if (this.#controller?.signal.aborted) return;
    this.#gridResize?.disconnect();
    const marketList = !this.mine && !this.#selected;
    const listPending =
      this.#pending ||
      (marketList && !this.#packages.length && this.desktop?.loading === true);
    const detailScroll =
      this.root.querySelector('.resource-detail')?.scrollTop ?? 0;
    const rootNode = this.root.getRootNode();
    const active =
      typeof ShadowRoot !== 'undefined' && rootNode instanceof ShadowRoot
        ? rootNode.activeElement
        : document.activeElement;
    const searchFocused = !!this.#searchInput && active === this.#searchInput;
    // Keep list chrome mounted across result updates; syncResourceChrome refreshes
    // kind/count and toolbar menus without remounting search.
    const marketKey = marketList
      ? marketQueryKey(this.#marketQuery())
      : undefined;
    // Prefer restoring the focused control inside a card (detail/action). Card
    // remounts during install used to drop Tab focus on those buttons.
    let restoreFocusSelector: string | undefined;
    if (active instanceof HTMLElement) {
      const hostCard = active.closest<HTMLElement>('.resource-card');
      if (hostCard?.dataset.packageId) {
        focusPackageId ??= hostCard.dataset.packageId;
        if (active.classList.contains('resource-card-detail-btn'))
          restoreFocusSelector = '.resource-card-detail-btn';
        else if (active.classList.contains('resource-card-action'))
          restoreFocusSelector = '.resource-card-action';
      }
    }
    const scrollTop =
      marketKey === this.#renderedMarketKey
        ? (this.root.querySelector('.cards')?.scrollTop ?? 0)
        : (this.#pendingListScroll ?? 0);
    if (marketKey) this.#pendingListScroll = undefined;
    this.#renderedMarketKey = marketKey;
    const keepChrome =
      !this.#selected &&
      !!this.#chromeEl &&
      this.#chromeEl.parentElement === this.root;
    let preservedCards: Map<string, HTMLElement> | undefined;
    let marketCards: HTMLElement | null = null;
    if (keepChrome) {
      if (marketList)
        marketCards = this.root.querySelector<HTMLElement>('.cards');
      if (marketCards) {
        preservedCards = new Map();
        for (const child of Array.from(marketCards.children)) {
          if (child instanceof HTMLElement && child.dataset.packageId)
            preservedCards.set(child.dataset.packageId, child);
        }
      }
      while (this.#chromeEl!.nextSibling) this.#chromeEl!.nextSibling.remove();
      this.#syncResourceChrome();
    } else {
      this.#categories?.dispose();
      this.#categories = undefined;
      this.root.replaceChildren();
      this.#chromeEl = undefined;
      this.#marketCountEl = undefined;
      if (this.#selected) {
        this.#closeMarketMenu(false);
        this.#searchWrap = undefined;
        this.#searchInput = undefined;
      }
      if (marketList || this.mine) this.#resourceChrome();
      if (searchFocused && this.#searchInput) {
        this.#searchInput.focus();
        const start = this.#searchInput.selectionStart;
        const end = this.#searchInput.selectionEnd;
        if (start != null && end != null)
          this.#searchInput.setSelectionRange(start, end);
      }
    }
    this.#syncBusyState();
    const displayed = marketList ? this.#packages : [];
    this.#renderOperationNotice();
    if (
      this.desktop?.snapshot?.installations.cloudUnavailable &&
      !this.#compactMarketStatus
    )
      this.root.append(
        element(
          'p',
          this.#text(
            '平台离线，云端操作暂停。仅显示本机盘点和最近的平台记录。',
            'Cloud actions paused. Local inventory is visible, platform records are last known results.',
          ),
          'notice',
        ),
      );
    const message = this.#desktopError || this.#notice;
    if (
      this.#activeKinds().includes('skill') &&
      this.#sharedAvailable === false &&
      !(this.#compactMarketStatus && this.#sharedPlatformOffline) &&
      !this.#pending
    )
      this.root.append(
        element(
          'p',
          this.#sharedReason === 'platform_offline'
            ? this.#text(
                '平台离线，共享资源状态待联网确认。本机插件请前往 DSH 管理。',
                'The platform is offline. Refresh when online. Manage local plugins in DSH.',
              )
            : this.#sharedReason === 'local_storage_path'
              ? this.#text(
                  '共享目录须使用本机绝对路径，不支持短文件名、目录联接或符号链接。',
                  'Use an absolute local path without short names, junctions or symlinks.',
                )
              : this.#errorMessage(
                  new ResourceDiagnosticError('guardian_missing'),
                ),
          'notice',
        ),
      );
    if (this.#hostBusy && !this.#compactMarketStatus)
      this.root.append(
        element(
          'p',
          this.#errorMessage(new ResourceDiagnosticError('host_busy')),
          'notice',
        ),
      );
    else if (!this.#hostBusy && this.#pendingRestart)
      this.root.append(
        element(
          'p',
          this.#text(
            '共享目录正在被占用，请释放后刷新。仍失败请重启 DSH。',
            'Release the shared directory and refresh. If needed, restart DSH.',
          ),
          'notice',
        ),
      );
    if (this.#pending && !marketList && !this.desktop?.snapshot) {
      const loading = element(
        'p',
        this.#text('正在读取资源…', 'Loading resources…'),
        'muted',
      );
      loading.setAttribute('role', 'status');
      this.root.append(loading);
    }
    if (this.#doctorOpen && this.desktop) {
      this.root.append(this.#renderDoctorPanel());
    }
    this.#syncReadNotice();
    if (
      this.#confirmation &&
      !(this.#selected && this.#detailTab === 'versions')
    ) {
      const pending = this.#confirmation;
      const confirmBar = element('div', undefined, 'card resource-confirm-bar');
      confirmBar.append(
        element(
          'p',
          this.#notice ||
            this.#text(
              '名称或版本冲突，仍要安装此版本吗？',
              'Name or version conflict. Install this version anyway?',
            ),
          'notice',
        ),
      );
      const confirmActions = element('div', undefined, 'resource-actions');
      confirmActions.append(
        this.#button(
          this.#text('仍然安装此精确版本', 'Install this exact version anyway'),
          () =>
            this.#action(
              pending.packageId,
              pending.versionId,
              pending.action,
              pending.token,
              pending.key,
              pending.kind,
            ),
        ),
        Object.assign(
          this.#button(this.#text('取消', 'Cancel'), () => {
            this.#confirmation = undefined;
            this.#notice = '';
            this.render();
          }),
          { className: 'secondary' },
        ),
      );
      confirmBar.append(confirmActions);
      this.root.append(confirmBar);
    }
    if (this.#selected) {
      this.#renderMarketDetail(this.#selected);
      const detail = this.root.querySelector('.resource-detail');
      if (detail) detail.scrollTop = detailScroll;
      this.#syncPluginProgress();
    } else {
      const cards = marketCards ?? element('div', undefined, 'cards');
      cards.replaceChildren();
      const queryLower = this.#search.trim().toLowerCase();
      const rawMyResources = this.mine ? this.#myResources() : [];
      const statusFilteredMine =
        this.mine && this.#mineStatusFilter !== 'all'
          ? rawMyResources.filter((entry) => {
              if (this.#mineStatusFilter === 'private')
                return this.#myResourceIsPrivate(entry);
              const enabled = this.#myResourceIsEnabled(entry);
              return this.#mineStatusFilter === 'enabled' ? enabled : !enabled;
            })
          : rawMyResources;
      const myResources =
        this.mine && (queryLower || this.#activeTag)
          ? statusFilteredMine.filter((entry) => {
              const pack = this.#marketPackForMine(entry);
              const { title, description, tags } = this.#myResourceDisplay(
                entry,
                pack,
              );
              if (this.#activeTag && !tags.includes(this.#activeTag))
                return false;
              if (!queryLower) return true;
              const haystack = [
                title,
                description,
                entry.name,
                entry.source === 'local' ? (entry.item.description ?? '') : '',
                entry.row?.resource.identity.packageId ?? '',
                ...tags,
              ]
                .join(' ')
                .toLowerCase();
              return haystack.includes(queryLower);
            })
          : statusFilteredMine;
      if (this.mine) {
        if (this.#privateEditor)
          this.root.append(this.#renderPrivateSkillEditor());
        if (this.privateSubmit)
          this.root.append(this.#renderPrivateSkillSubmit());
      }
      const upgradablePlugins = !this.mine
        ? displayed.filter((pack) => {
            const targetId = installVersionId(pack);
            if (pack.kind !== 'plugin' || !targetId) return false;
            const row = this.#installation(pack.id);
            const upgrade = this.#pluginUpgrade(
              pack,
              row,
              targetId,
              this.#summaries.get(pack.id),
            );
            // Overwrite needs the per-card confirm; keep it out of Update all.
            return !!upgrade && upgrade.overwrite !== true;
          })
        : [];
      const filteredDisplayed = !this.mine
        ? displayed.filter((pack) => {
            if (this.#statusFilter === 'all') return true;
            const targetId = installVersionId(pack);
            if (!targetId && !canReadPackage(pack)) return false;
            const row = this.#installation(pack.id);
            if (this.#statusFilter === 'failed')
              return (
                row?.state === 'failed' ||
                row?.lastInstallFailed ||
                this.#pluginActionErrors.has(pack.id)
              );
            if (pack.kind === 'skill') {
              const status = this.#skillStatus(pack, row);
              return this.#statusFilter === 'upgradable'
                ? status.upgrade
                : status.installed;
            }
            if (this.#statusFilter === 'upgradable')
              return (
                !!targetId &&
                !!this.#pluginUpgrade(
                  pack,
                  row,
                  targetId,
                  this.#summaries.get(pack.id),
                )
              );
            const observed = this.#pluginObservation(
              pack,
              row,
              this.#summaries.get(pack.id),
            );
            if (
              observed?.state === 'installed' ||
              row?.state === 'pending_restart'
            )
              return true;
            return observed === undefined && row?.state === 'applied';
          })
        : displayed;
      if (this.mine) void this.#readMineVersions();
      const total = this.mine ? myResources.length : this.#total;
      const searching =
        this.mine &&
        !total &&
        (queryLower || this.#activeTag) &&
        this.#mineVersionRead?.signal.aborted === false;
      if (this.#marketCountEl)
        this.#marketCountEl.textContent = searching
          ? this.#text('正在读取资源…', 'Loading resources…')
          : this.#statusFilter === 'all'
            ? this.#text('共 ' + total + ' 个资源', total + ' resources')
            : this.#text(
                '本页 ' + filteredDisplayed.length + ' 个资源',
                filteredDisplayed.length + ' on this page',
              );
      if (
        this.#batchUpdate &&
        (this.#batchUpdate.running || this.#batchUpdate.done > 0)
      ) {
        const b = this.#batchUpdate;
        const bar = element('div', undefined, 'card resource-batch-bar');
        bar.append(
          element(
            'p',
            b.running
              ? this.#text(
                  `正在批量更新：${b.done}/${b.total}（成功 ${b.succeeded}，失败 ${b.failed.length}）…`,
                  `Updating ${b.done}/${b.total} (${b.succeeded} ok, ${b.failed.length} failed)…`,
                )
              : this.#text(
                  `批量更新完成：成功 ${b.succeeded}/${b.total}${b.failed.length ? `，失败 ${b.failed.length} 项（${b.failed.join('、')}）` : ''}`,
                  `Batch update finished: ${b.succeeded}/${b.total} succeeded${b.failed.length ? `, ${b.failed.length} failed (${b.failed.join(', ')})` : ''}`,
                ),
            'notice',
          ),
        );
        const barActions = element('div', undefined, 'resource-actions');
        if (b.running) {
          const stop = this.#button(
            this.#text('停止剩余更新', 'Stop remaining'),
            () => {
              b.cancelled = true;
              this.render();
            },
          );
          stop.className = 'secondary';
          barActions.append(stop);
        } else {
          const dismiss = this.#button(this.#text('关闭', 'Dismiss'), () => {
            this.#batchUpdate = undefined;
            this.render();
          });
          dismiss.className = 'secondary';
          barActions.append(dismiss);
        }
        bar.append(barActions);
        this.root.append(bar);
      }
      if (upgradablePlugins.length > 1 && this.desktop) {
        const running = this.#batchUpdate?.running === true;
        const updateAll = this.#button(
          running && this.#batchUpdate
            ? this.#text(
                `更新中 (${this.#batchUpdate.done}/${this.#batchUpdate.total})`,
                `Updating (${this.#batchUpdate.done}/${this.#batchUpdate.total})`,
              )
            : this.#text(
                `全部更新 (${upgradablePlugins.length})`,
                `Update all (${upgradablePlugins.length})`,
              ),
          () => {
            void (async () => {
              const state = {
                total: upgradablePlugins.length,
                done: 0,
                succeeded: 0,
                failed: [] as string[],
                cancelled: false,
                running: true,
              };
              this.#batchUpdate = state;
              this.render();
              for (const pack of upgradablePlugins) {
                if (state.cancelled) break;
                const targetId = installVersionId(pack);
                if (!targetId) continue;
                this.#failed = false;
                this.#pluginActionErrors.delete(pack.id);
                let threw = false;
                try {
                  const operation = this.#action(
                    pack.id,
                    targetId,
                    'install',
                    undefined,
                    crypto.randomUUID(),
                    'plugin',
                    true,
                  );
                  if (!operation) threw = true;
                  else await operation;
                } catch {
                  threw = true;
                } finally {
                  if (
                    threw ||
                    this.#failed ||
                    this.#pluginActionErrors.has(pack.id)
                  ) {
                    state.failed.push(marketTitle(pack, this.#locale));
                  } else {
                    state.succeeded++;
                  }
                  state.done++;
                  this.render();
                }
              }
              state.running = false;
              this.render();
            })();
          },
          this.#actionsBlocked || running,
        );
        updateAll.className = 'secondary market-update-all';
        this.#marketCountEl?.after(updateAll);
      }
      const localUnknown =
        this.mine &&
        this.desktop?.nativeInventory?.localInventory?.[
          this.kind === 'plugin' ? 'plugins' : 'skills'
        ] === 'unknown';
      if (localUnknown)
        this.root.append(
          element(
            'p',
            this.#text(
              '本机盘点暂不可用，不能据此判断未安装。',
              'Local inventory is unavailable. Installation unknown.',
            ),
            'notice',
          ),
        );
      this.root.append(cards);
      if (this.mine) {
        if (myResources.length) cards.setAttribute('role', 'list');
        for (const entry of myResources)
          cards.append(this.#myResourceCard(entry));
      } else {
        if (listPending && !displayed.length && !message) {
          const status = element(
            'span',
            this.#text('正在读取资源…', 'Loading resources…'),
            'sr-only',
          );
          status.setAttribute('role', 'status');
          cards.append(status);
          for (let i = 0; i < 3; i++) {
            const tile = element(
              'div',
              undefined,
              'card market-placeholder-card',
            );
            tile.setAttribute('aria-hidden', 'true');
            tile.append(element('span'), element('span'), element('span'));
            cards.append(tile);
          }
        }
        if (
          this.#packages.length &&
          !filteredDisplayed.length &&
          !listPending
        ) {
          const notice = element(
            'p',
            this.#text(
              this.#statusFilter === 'all'
                ? '没有符合条件的资源。'
                : '当前页没有符合该状态筛选的资源。',
              this.#statusFilter === 'all'
                ? 'No matching resources.'
                : 'No resources on this page match the current status filter.',
            ),
            'notice',
          );
          notice.setAttribute('role', 'status');
          cards.append(notice);
          if (this.#statusFilter !== 'all') {
            const reset = this.#button(
              this.#text('清除状态筛选', 'Clear status filter'),
              () => {
                this.#statusFilter = 'all';
                this.render();
              },
            );
            reset.className = 'secondary';
            cards.append(reset);
          }
        }
        for (const pack of filteredDisplayed) {
          const readable = canReadPackage(pack);
          const version = readable ? this.#summaries.get(pack.id) : undefined;
          const latestVersion = readable ? pack.latestVersion : undefined;
          const row = readable ? this.#installation(pack.id) : undefined;
          const card = element('article', undefined, 'card resource-card');
          card.dataset.packageId = pack.id;
          const locale = this.#locale;
          const { market, name } = pack;
          const title = marketTitle({ market, name, latestVersion }, locale);
          const lifecycle =
            !readable || (pack.enabled && pack.defaultVersionId)
              ? 'published'
              : (version?.state ?? latestVersion?.state ?? 'draft');
          const statuses =
            lifecycle === 'published' ? [] : [this.#status(lifecycle)];
          const kind = this.#resourceKind(pack);
          const mode =
            kind === 'skill'
              ? row?.resource.installationMode
              : this.#installMode(pack);
          if (mode === 'required')
            statuses.push(this.#text('必装', 'required'));
          else if (kind === 'skill' && mode === 'default')
            statuses.push(this.#text('默认安装', 'default'));
          const tags = readable
            ? this.#resourceTags(pack, version)
            : (market?.tags ?? []);
          const feedback = this.#appendResourceCardContent(
            card,
            title,
            kind,
            this.#packLabel(pack),
            version?.version ?? market?.version ?? latestVersion?.version,
            statuses,
            this.#marketIcon(pack, version, tags),
            marketSummary(
              {
                market,
                latestVersion: version?.manifest ?? latestVersion,
              },
              locale,
            ),
            tags,
            readable ? marketCategories(pack) : undefined,
          );
          this.#appendPlanNotice(feedback, pack);
          if (!readable) {
            card.setAttribute('aria-label', title);
            this.#restrictedFooter(card, pack);
            cards.append(card);
            if (focusPackageId === pack.id)
              card
                .querySelector<HTMLElement>('textarea,.resource-card-action')
                ?.focus({ preventScroll: true });
            continue;
          }
          card.tabIndex = this.#detailBlocked ? -1 : 0;
          if (this.#detailBlocked) card.setAttribute('aria-disabled', 'true');
          card.setAttribute(
            'aria-label',
            [title, ...statuses, this.#text('详情', 'Details')].join(' · '),
          );
          const openDetails = (event: Event) => {
            if ((event.target as HTMLElement).closest('button,a,input,details'))
              return;
            event.preventDefault();
            void this.#open(pack);
          };
          card.onclick = openDetails;
          card.onkeydown = (event) => {
            if (event.key === 'Enter' || event.key === ' ') openDetails(event);
          };
          this.#pluginFailure(feedback, row, pack.id, pack);
          if (
            kind === 'skill' &&
            this.#sharedAvailable === false &&
            !(this.#compactMarketStatus && this.#sharedPlatformOffline) &&
            !row
          )
            feedback.append(
              element(
                'p',
                this.#text('安装待配置', 'Setup required'),
                'resource-setup-hint',
              ),
            );
          if (kind === 'plugin') feedback.append(this.#progressSlot(pack.id));
          const skillProgress = this.#skillProgress(pack, row);
          if (skillProgress) feedback.append(skillProgress);
          card.append(this.#marketCardFooter(pack, row, version));
          card.dataset.cardKey = JSON.stringify([
            installVersionId(pack),
            pack.desktopPlan,
            pack.installAccess,
            row?.installationRevision,
            row?.state,
            row?.pluginFailure?.trace_id,
            row?.skillFailure?.reason,
            row?.pluginObservation?.state,
            row?.pluginObservation?.version,
            row?.activationRestart,
            row?.activationRestartRequestId,
            // Tracking flips Install→Installing; phase/attempt stay out so
            // syncPluginProgress can update the bar in place without remount.
            this.desktop?.isTrackingPlugin(pack.id) ?? false,
            this.desktop?.pluginOperation?.queued?.includes(pack.id) ?? false,
          ]);
          const prevCard = preservedCards?.get(pack.id);
          // Progress slots start hidden and sync mutates label/visibility; ignore
          // that subtree so like counts and disabled actions still remount.
          const mounted =
            prevCard &&
            prevCard.dataset.cardKey === card.dataset.cardKey &&
            this.#stableCardMarkup(prevCard) === this.#stableCardMarkup(card)
              ? prevCard
              : card;
          cards.append(mounted);
          if (pack.id === focusPackageId) {
            const control = restoreFocusSelector
              ? mounted.querySelector<HTMLElement>(restoreFocusSelector)
              : null;
            (control ?? mounted).focus({ preventScroll: true });
          }
        }
      }
      if (
        !(this.mine ? myResources : this.#packages).length &&
        !searching &&
        !localUnknown &&
        !listPending &&
        !message &&
        !(this.mine && this.desktop?.snapshot?.installations.cloudUnavailable)
      ) {
        const kindLabel =
          this.mine || this.#kindFilter !== 'all'
            ? this.#label
            : this.#text('资源', 'resource');
        this.root.append(
          element(
            'p',
            this.#activeCategory ||
              this.#activeTag ||
              queryLower ||
              (this.mine && this.#mineStatusFilter !== 'all')
              ? this.#text('没有符合条件的资源。', 'No matching resources.')
              : this.mine
                ? this.#text(
                    '暂无已安装的' + kindLabel + '。',
                    'No installed ' + kindLabel.toLowerCase() + 's.',
                  )
                : this.#text(
                    '暂无共享' + kindLabel + '。请联系管理员发布后刷新。',
                    'No shared ' +
                      kindLabel.toLowerCase() +
                      's. Ask an administrator to publish, then refresh.',
                  ),
            'notice',
          ),
        );
      }
      // Mine cards also mount plugin progress slots; sync must run there too or
      // idle installed cards keep a visible indeterminate bar forever.
      if (marketList || this.mine) this.#syncPluginProgress();
      this.#observeResourceGrid(cards);
      cards.scrollTop = scrollTop;
      if (marketList) {
        this.#marketPager();
      }
    }
  }
}
