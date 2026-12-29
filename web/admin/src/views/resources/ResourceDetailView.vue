<script setup lang="ts">
/* global HTMLElement */
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
} from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import {
  ElButton,
  ElSelect,
  ElOption,
  ElTable,
  ElTableColumn,
} from 'element-plus';
import { isApiError, pickResourceText } from '@auriga/shared';
import { adminApi } from '../../admin/api';
import {
  catalogKey,
  catalogRevisionEtag,
  downloadCatalogArchive,
  resourceCatalogApi as api,
  type CatalogLifecycleImpact,
  type CatalogPackage,
  type CatalogPackagePatch,
  type CatalogReview,
  type CatalogVersion,
} from '../../admin/resourceCatalogApi';
import { strongEtag } from '../../admin/etag';
import { requestStepUp } from '../../admin/stepUp';
import {
  archivePreviewWithMeta,
  type PreviewFile,
} from '../../admin/resourceSkillPreview';
import {
  textDiff,
  effectiveReviewQuorum,
} from '../../admin/resourceCatalogPolicy';
import { catalogMessages } from '../../admin/resourceCatalogMessages';
import { navigatePage } from '../../admin/pageRecovery';
import { resourceOperationError } from '../../admin/resourceOperationError';
import ResourcePermissionView from '../../admin/ui/ResourcePermissionView.vue';
import AdminStatus from '../../admin/ui/AdminStatus.vue';
import AdminCopyableId from '../../admin/ui/AdminCopyableId.vue';
import AdminPagination from '../../admin/ui/AdminPagination.vue';
import AdminRefreshIcon from '../../admin/ui/AdminRefreshIcon.vue';
import AdminEmptyState from '../../admin/ui/AdminEmptyState.vue';
import AdminAsyncState from '../../admin/ui/AdminAsyncState.vue';
import VersionCleanupBar from '../../admin/VersionCleanupBar.vue';
import VersionCleanupCell from '../../admin/VersionCleanupCell.vue';
import { useVersionCleanup } from '../../admin/versionCleanup';
import InstallPolicy from './InstallPolicy.vue';
import { installPermission } from '../../admin/resourceInstallApi';
import ResourcePurge from './ResourcePurge.vue';
import AdminDialog from '../../admin/AdminDialog.vue';
import '../../admin/org-module.css';
import '../../admin/resource-module.css';

const props = defineProps<{
  kind: 'plugin' | 'skill';
  packageId: string;
}>();

const route = useRoute();
const router = useRouter();
const { t, locale } = useI18n({
  useScope: 'local',
  messages: catalogMessages,
});

type Tab =
  'install' | 'overview' | 'versions' | 'permissions' | 'files' | 'review';
type FileState =
  'idle' | 'loading' | 'ready' | 'empty' | 'unavailable' | 'failed';

const tabs: { id: Tab; label: string }[] = [
  { id: 'overview', label: 'detailOverview' },
  { id: 'versions', label: 'detailVersions' },
  { id: 'permissions', label: 'detailPermissions' },
  { id: 'files', label: 'detailFiles' },
  { id: 'review', label: 'detailReview' },
];

const member = shallowRef<Awaited<ReturnType<typeof adminApi.membership>>>();
const pack = shallowRef<CatalogPackage>();
const versions = shallowRef<CatalogVersion[]>([]);
const selected = shallowRef<CatalogVersion>();
const versionMismatch = computed(() => {
  const id = route.query.version;
  return (
    typeof id === 'string' &&
    !!id &&
    !!selected.value &&
    selected.value.id !== id
  );
});
const review = shallowRef<CatalogReview>();
const authorFeedback = shallowRef<{
  version: CatalogVersion;
  reason: string;
}>();
function ownsRejectedVersion(v?: CatalogVersion): v is CatalogVersion {
  return (
    !!v &&
    v.state === 'rejected' &&
    !!v.reviewId &&
    !!v.authorId &&
    v.authorId === member.value?.member.id &&
    v.packageId === props.packageId &&
    v.packageId === pack.value?.id &&
    v.kind === props.kind
  );
}
const rejectionText = computed(() => {
  const v = selected.value;
  if (!ownsRejectedVersion(v)) return '';
  if (authorFeedback.value?.version !== v) return t('readingRejection');
  return authorFeedback.value.reason || t('rejectionUnavailable');
});
const files = shallowRef<PreviewFile[]>([]);
const previous = shallowRef<PreviewFile[]>([]);
const previousVersion = shallowRef<CatalogVersion>();
const tab = ref<Tab>('overview');
const loading = ref(false);
const versionsLoading = ref(false);
const previewLoading = ref(false);
const fileState = ref<FileState>('idle');
const error = ref('');
const previewError = ref('');
const pageSize = ref(20);
const total = ref<number>();
const next = ref<string>();
const cursor = ref<string>();
const history = ref<(string | undefined)[]>([]);
const compareOpen = ref(false);
const compareError = ref('');
const compareBaseId = ref('');
const compareTargetId = ref('');
const advancedCompare = ref(false);
const selectedFilePath = ref('');
const submitOpen = ref(false);
const submitReason = ref('');
const submitBusy = ref(false);
const notice = ref('');
const lifecycleBusy = ref(false);
const pendingLifecycle = ref<(() => Promise<void>) | undefined>(undefined);
const impactData = shallowRef<CatalogLifecycleImpact>();
const impactLoading = ref(false);
const impactError = ref('');

const editPkgOpen = ref(false);
const editEnabled = ref(false);
const editDefaultVersionId = ref<string>('');

const deletePkgOpen = ref(false);
const removed = ref(false);
const archivePkgOpen = ref(false);
const archiveReason = ref('');
const archiveCascade = ref(true);

const versionAction = ref<
  'delete' | 'cancel' | 'deprecate' | 'withdraw' | null
>(null);
const actionVersion = shallowRef<CatalogVersion>();
const actionReason = ref('');
const withdrawMode = ref<'withdrawn' | 'malicious'>('withdrawn');
const withdrawFallbackId = ref<string>('');
let alive = true;
let packageEpoch = 0;
// The same view can be reused across packages, including A → B → A.
// A completed write still applies on the server, but only its own view may
// update the UI or start a follow-up read.
function trackPackage() {
  const entry = packageEpoch;
  return () => alive && entry === packageEpoch;
}

let loadEpoch = 0;
let versionEpoch = 0;
// Resolve a catalog deep link until the first successful list read for this
// package. A later refresh must not chase a version that has since been deleted.
let initialVersionPage = true;
let previewEpoch = 0;

const catalogPath = computed(() =>
  props.kind === 'skill' ? '/resources/skills' : '/resources/plugins',
);

const pageIndex = computed(() => history.value.length + 1);

const selectedFile = computed(
  () =>
    files.value.find((f) => f.path === selectedFilePath.value) ??
    files.value[0],
);

const comparableVersions = computed(() =>
  versions.value.filter(
    (v) =>
      v.id !== selected.value?.id && !v.filesRetired && !cleanup.removed(v.id),
  ),
);

const permissionChanges = computed(() => {
  if (!selected.value || !previousVersion.value) return undefined;
  const curr = selected.value.manifest.permissions;
  const prev = previousVersion.value.manifest.permissions;
  const diffList = (a: string[], b: string[]) => ({
    added: b.filter((x) => !a.includes(x)),
    removed: a.filter((x) => !b.includes(x)),
  });
  const tools = diffList(prev.tools, curr.tools);
  const hosts = diffList(prev.outboundHosts, curr.outboundHosts);
  const data = diffList(prev.dataAccess, curr.dataAccess);
  const added = [
    ...tools.added.map((x) => `${t('permissionTools')}: ${x}`),
    ...hosts.added.map((x) => `${t('permissionHosts')}: ${x}`),
    ...data.added.map((x) => t(x)),
  ];
  const removed = [
    ...tools.removed.map((x) => `${t('permissionTools')}: ${x}`),
    ...hosts.removed.map((x) => `${t('permissionHosts')}: ${x}`),
    ...data.removed.map((x) => t(x)),
  ];
  return { added, removed, unchanged: !added.length && !removed.length };
});

const changes = computed(() =>
  [
    ...new Set([
      ...previous.value.map((f) => f.path),
      ...files.value.map((f) => f.path),
    ]),
  ].map((path) => {
    const prevFile = previous.value.find((f) => f.path === path);
    const currFile = files.value.find((f) => f.path === path);
    const lines = textDiff(prevFile?.text ?? '', currFile?.text ?? '');
    if (
      !lines.some((l) => l.changed) &&
      (prevFile?.truncated || currFile?.truncated) &&
      (prevFile?.contentHash !== currFile?.contentHash ||
        prevFile?.sizeBytes !== currFile?.sizeBytes)
    ) {
      return {
        path,
        lines: [
          {
            line: 0,
            before: `[截断预览外内容已变更 · 旧版 ${prevFile?.sizeBytes ?? 0} bytes · hash ${prevFile?.contentHash ?? '-'}]`,
            after: `[截断预览外内容已变更 · 新版 ${currFile?.sizeBytes ?? 0} bytes · hash ${currFile?.contentHash ?? '-'}]`,
            changed: true,
          },
        ],
      };
    }
    return { path, lines };
  }),
);

function stateTone(state?: string): 'ok' | 'warn' | 'bad' | 'neutral' {
  switch (state) {
    case 'published':
    case 'approved':
      return 'ok';
    case 'pending_review':
    case 'deprecated':
      return 'warn';
    case 'rejected':
    case 'withdrawn':
      return 'bad';
    default:
      return 'neutral';
  }
}

function formatPerson(name?: string, department?: string) {
  const label = name?.trim() || t('unknownSubmitter');
  const org = department?.trim() || '';
  return org ? `${label} · ${org}` : label;
}

const overviewQuorum = computed(() =>
  selected.value ? effectiveReviewQuorum(selected.value) : undefined,
);

function formatTime(iso?: string) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

function dash(value?: string | null) {
  const text = value?.trim();
  return text ? text : '—';
}

const verifyNeeded = ref(false);
const pendingSubmit = ref<{
  packageId: string;
  versionId: string;
  reason: string;
  etag: string;
  key: string;
}>();

function failure(e: unknown) {
  if (isApiError(e) && e.problem.code === 'iam.step_up_required') {
    verifyNeeded.value = true;
    return resourceOperationError(e, t, t('stepup'));
  }
  return resourceOperationError(e, t);
}

function can(permission: string) {
  return !!member.value?.permissions.includes(permission);
}

const downloadingVersionId = ref('');

async function downloadArchive(version?: CatalogVersion) {
  if (!version || downloadingVersionId.value) return;
  const active = trackPackage();
  downloadingVersionId.value = version.id;
  error.value = '';
  try {
    await downloadCatalogArchive(version);
    if (active()) notice.value = t('downloadArchiveDone');
  } catch (e) {
    if (!active()) return;
    error.value =
      e instanceof Error && e.message === 'no_downloadable_artifact'
        ? t('downloadArchiveUnavailable')
        : failure(e);
  } finally {
    if (active()) downloadingVersionId.value = '';
  }
}

function scrollMainTop() {
  const main = document.querySelector('.admin-main');
  if (main instanceof HTMLElement) main.scrollTop = 0;
}

function setTab(nextTab: Tab) {
  tab.value = nextTab;
}

async function loadPackage() {
  const e = ++loadEpoch;
  loading.value = true;
  error.value = '';
  try {
    if (!member.value) {
      const current = await adminApi.membership();
      if (!alive || e !== loadEpoch) return;
      member.value = current;
    }
    const result = await api.get(props.packageId);
    if (!alive || e !== loadEpoch) return;
    if (result.data.kind !== props.kind || result.data.id !== props.packageId) {
      error.value = t('forbidden');
      pack.value = undefined;
      return;
    }
    pack.value = result.data;
  } catch (err) {
    if (alive && e === loadEpoch) {
      error.value = failure(err);
      pack.value = undefined;
    }
    return;
  } finally {
    if (alive && e === loadEpoch) loading.value = false;
  }
  await loadVersions(cursor.value);
}

async function loadVersions(target?: string, direction?: 'next' | 'previous') {
  const e = ++versionEpoch;
  total.value = undefined;
  versionsLoading.value = true;
  try {
    const queryVersion =
      typeof route.query.version === 'string' ? route.query.version : '';
    const packageId = props.packageId;
    const size = pageSize.value;
    let page = await api.versions(packageId, target, size);
    if (!alive || e !== versionEpoch) return;
    let trail = history.value.slice();
    if (direction === 'next') trail.push(cursor.value);
    if (direction === 'previous') trail.pop();
    if (target && !page.items.length) {
      // An empty cursor page invalidates the previous details immediately,
      // including while the first page is loading or if that request fails.
      versions.value = [];
      clearVersionSelection();
      cursor.value = undefined;
      next.value = undefined;
      history.value = [];
      page = await api.versions(packageId, undefined, size);
      if (!alive || e !== versionEpoch) return;
      target = undefined;
      trail = [];
    }
    if (
      initialVersionPage &&
      !direction &&
      !target &&
      queryVersion &&
      !selected.value
    ) {
      // Catalog and installation request links may name a version on a later page.
      // Use only server cursors. Commit the trail atomically once the link is resolved.
      let candidate = page;
      const visited = new Set<string>();
      const path: (string | undefined)[] = [];
      let position: string | undefined;
      let seen = 0;
      while (candidate.items.length) {
        if (
          candidate.items.some(
            (v) => v.kind === props.kind && v.id === queryVersion,
          )
        ) {
          page = candidate;
          target = position;
          trail = path;
          break;
        }
        const after = candidate.nextCursor;
        seen += candidate.items.length;
        if (
          !after ||
          visited.has(after) ||
          (page.total !== undefined && seen >= page.total)
        )
          break;
        visited.add(after);
        path.push(position);
        position = after;
        candidate = await api.versions(packageId, after, size);
        if (!alive || e !== versionEpoch) return;
      }
    }
    initialVersionPage = false;
    versions.value = page.items.filter((v) => v.kind === props.kind);
    total.value = page.total;
    next.value = page.nextCursor;
    history.value = trail;
    cursor.value = target;
    const match =
      versions.value.find((v) => v.id === queryVersion) ??
      versions.value.find((v) => v.id === selected.value?.id) ??
      versions.value[0];
    if (match) await selectVersion(match, false);
    else clearVersionSelection();
  } catch (err) {
    if (alive && e === versionEpoch) error.value = failure(err);
  } finally {
    if (alive && e === versionEpoch) versionsLoading.value = false;
  }
}

let selectionEpoch = 0;
function clearVersionSelection() {
  ++selectionEpoch;
  ++previewEpoch;
  selected.value = undefined;
  authorFeedback.value = undefined;
  review.value = undefined;
  files.value = [];
  previous.value = [];
  previousVersion.value = undefined;
  previewLoading.value = false;
  previewError.value = '';
  fileState.value = 'idle';
  selectedFilePath.value = '';
  compareOpen.value = false;
  compareError.value = '';
  compareBaseId.value = '';
  compareTargetId.value = '';
  versionAction.value = null;
  actionVersion.value = undefined;
  pendingLifecycle.value = undefined;
  clearSubmitIntent();
  submitOpen.value = false;
  submitReason.value = '';
}

async function selectVersion(v: CatalogVersion, syncQuery = true) {
  clearVersionSelection();
  const choice = selectionEpoch;
  selected.value = v;
  compareTargetId.value = v.id;
  if (syncQuery) {
    await router.replace({
      path: route.path,
      query: { ...route.query, version: v.id },
    });
  }
  if (!alive || choice !== selectionEpoch || selected.value !== v) return;
  if (ownsRejectedVersion(v)) {
    let reason = '';
    try {
      const { data } = await api.version(v.packageId, v.id);
      if (
        data.id === v.id &&
        data.packageId === v.packageId &&
        data.kind === v.kind &&
        data.authorId === v.authorId &&
        data.state === 'rejected' &&
        data.reviewId === v.reviewId &&
        data.revision === v.revision &&
        data.digest === v.digest &&
        typeof data.authorRejectionReason === 'string'
      ) {
        reason = data.authorRejectionReason.trim();
      }
    } catch {
      // The submitted files remain available even if feedback cannot be refreshed.
    }
    if (
      !alive ||
      choice !== selectionEpoch ||
      selected.value !== v ||
      !ownsRejectedVersion(v)
    )
      return;
    authorFeedback.value = { version: v, reason };
  }
  if (v.reviewId && can('resource.versions.review')) {
    try {
      const result = await api.review(v.reviewId);
      if (
        alive &&
        choice === selectionEpoch &&
        selected.value === v &&
        result.data.reviewId === v.reviewId &&
        result.data.version.id === v.id &&
        result.data.version.packageId === v.packageId &&
        result.data.version.digest === v.digest &&
        result.data.version.revision === v.revision
      )
        review.value = result.data;
    } catch {
      // Keep the version readable. The review panel offers a refresh.
    }
  }
  return choice;
}

async function submitVersionRow(v: CatalogVersion) {
  const choice = await selectVersion(v);
  if (
    alive &&
    choice === selectionEpoch &&
    selected.value === v &&
    !submitOpen.value &&
    !lifecycleBusy.value
  )
    openSubmit();
}

function onVersionSelect(id: string | number | boolean | object | undefined) {
  const value = String(id ?? '');
  const nextVersion = versions.value.find((v) => v.id === value);
  if (nextVersion) void selectVersion(nextVersion);
}

function refreshDetail() {
  void loadPackage();
}

function canSubmitVersion(v?: CatalogVersion) {
  const author = member.value?.member.id;
  return (
    !!author &&
    !!v &&
    v.authorId === author &&
    v.packageId === props.packageId &&
    v.packageId === pack.value?.id &&
    !pack.value.archived &&
    !v.filesRetired &&
    (v.state === 'draft' || v.state === 'rejected') &&
    !!catalogRevisionEtag(v.revision) &&
    can('resource.versions.submit')
  );
}
const canSubmitSelected = computed(() => canSubmitVersion(selected.value));
const submitLabel = computed(() =>
  t(selected.value?.state === 'rejected' ? 'resubmit' : 'submit'),
);

const isPublisher = computed(() => can('resource.versions.publish'));
const cleanup = useVersionCleanup(
  () =>
    isPublisher.value &&
    pack.value?.id === props.packageId &&
    versions.value.length
      ? `/api/resource/v1/admin/catalog/packages/${encodeURIComponent(props.packageId)}/cleanup`
      : '',
  () => versions.value,
  () =>
    versions.value.map((v) => ({
      id: v.id,
      label: `${pack.value?.name} · v${v.version}`,
    })),
  () =>
    loading.value ||
    versionsLoading.value ||
    lifecycleBusy.value ||
    submitBusy.value ||
    previewLoading.value ||
    !!downloadingVersionId.value,
  () => {
    compareBaseId.value = '';
    refreshDetail();
  },
);
const visibleVersions = computed(() =>
  versions.value.filter((v) => cleanup.visible(v.id)),
);
const isOwner = computed(
  () =>
    !!pack.value &&
    !!member.value &&
    pack.value.ownerId === member.value.member.id,
);
const canInstallManage = computed(
  () =>
    pack.value?.id === props.packageId &&
    pack.value.kind === props.kind &&
    !pack.value.archived &&
    can(installPermission),
);
const canEditPackage = computed(
  () => !!pack.value && !pack.value.archived && isPublisher.value,
);
const canDeletePackage = computed(
  () =>
    !!pack.value &&
    !pack.value.archived &&
    !isPublisher.value &&
    pack.value.id === props.packageId &&
    !pack.value.defaultVersionId &&
    !versions.value.some((v) =>
      [
        'pending_review',
        'approved',
        'published',
        'deprecated',
        'withdrawn',
      ].includes(v.state),
    ) &&
    isOwner.value &&
    can('resource.packages.upload'),
);
const canArchivePackage = computed(
  () => !!pack.value && !pack.value.archived && isPublisher.value,
);
const publishedVersions = computed(() =>
  versions.value.filter((v) => v.state === 'published'),
);
const fallbackCandidates = computed(() =>
  publishedVersions.value.filter((v) => v.id !== actionVersion.value?.id),
);

function canDeleteVersion(v: CatalogVersion) {
  if (!pack.value || pack.value.archived) return false;
  if (v.state !== 'draft' && v.state !== 'rejected') return false;
  return (
    isPublisher.value ||
    (v.authorId === member.value?.member.id && can('resource.packages.upload'))
  );
}

function canCancelSubmission(v: CatalogVersion) {
  if (!pack.value || pack.value.archived) return false;
  return (
    v.state === 'pending_review' &&
    v.authorId === member.value?.member.id &&
    can('resource.versions.submit')
  );
}

async function loadImpact(versionId?: string) {
  if (!pack.value) return;
  const active = trackPackage();
  impactData.value = undefined;
  impactLoading.value = true;
  impactError.value = '';
  try {
    const impact = await api.impact(pack.value.id, versionId);
    if (active()) impactData.value = impact;
  } catch (e) {
    if (active())
      impactError.value = resourceOperationError(e, t, t('impactUnavailable'));
  } finally {
    if (active()) impactLoading.value = false;
  }
}

async function runLifecycle(fn: () => Promise<void>) {
  const active = trackPackage();
  lifecycleBusy.value = true;
  notice.value = '';
  error.value = '';
  try {
    await fn();
    if (!active()) return;
    pendingLifecycle.value = undefined;
    verifyNeeded.value = false;
  } catch (e) {
    if (!active()) return;
    error.value = failure(e);
    if (isApiError(e) && e.problem.code === 'iam.step_up_required') {
      pendingLifecycle.value = fn;
    } else {
      pendingLifecycle.value = undefined;
    }
  } finally {
    if (active()) lifecycleBusy.value = false;
  }
}

function openEditPackage() {
  if (!pack.value || !canEditPackage.value) return;
  editEnabled.value = pack.value.enabled;
  editDefaultVersionId.value = pack.value.defaultVersionId ?? '';
  error.value = '';
  editPkgOpen.value = true;
}

async function confirmEditPackage() {
  const p = pack.value;
  const etag = p ? catalogRevisionEtag(p.revision) : null;
  if (!p || !etag || lifecycleBusy.value) return;
  const patch: CatalogPackagePatch = {};
  if (isPublisher.value) {
    if (editEnabled.value !== p.enabled) patch.enabled = editEnabled.value;
    const nextDef = editDefaultVersionId.value || null;
    if (nextDef !== p.defaultVersionId) patch.defaultVersionId = nextDef;
  }
  if (!Object.keys(patch).length) {
    editPkgOpen.value = false;
    return;
  }
  const key = catalogKey();
  const active = trackPackage();
  await runLifecycle(async () => {
    const updated = await api.updatePackage(p.id, patch, etag, key);
    if (!active()) return;
    pack.value = updated;
    editPkgOpen.value = false;
    notice.value = t('packageUpdated');
  });
}

async function setAsDefaultVersion(v: CatalogVersion) {
  const p = pack.value;
  const etag = p ? catalogRevisionEtag(p.revision) : null;
  if (!p || !etag || !isPublisher.value || lifecycleBusy.value) return;
  const key = catalogKey();
  const active = trackPackage();
  await runLifecycle(async () => {
    const updated = await api.updatePackage(
      p.id,
      { defaultVersionId: v.id, enabled: true },
      etag,
      key,
    );
    if (!active()) return;
    pack.value = updated;
    notice.value = t('defaultVersionUpdated');
  });
}

function packageRemoved() {
  if (!alive || removed.value) return;
  // The write has finished. Even a failed or cancelled route change must
  // leave only a link to the catalog, never a retry of the write.
  removed.value = true;
  deletePkgOpen.value = false;
  ++loadEpoch;
  ++versionEpoch;
  pack.value = undefined;
  clearVersionSelection();
  void navigatePage(router.replace(catalogPath.value));
}

async function confirmDeletePackage() {
  const p = pack.value;
  const etag = p ? catalogRevisionEtag(p.revision) : null;
  if (!p || !etag || lifecycleBusy.value) return;
  const key = catalogKey();
  const active = trackPackage();
  await runLifecycle(async () => {
    if (!canDeletePackage.value || pack.value?.id !== p.id) return;
    await api.deletePackage(p.id, etag, key);
    if (active()) packageRemoved();
  });
}

function openArchivePackage() {
  if (!pack.value || !canArchivePackage.value) return;
  archiveReason.value = '';
  archiveCascade.value = true;
  error.value = '';
  archivePkgOpen.value = true;
  void loadImpact();
}

async function confirmArchivePackage() {
  const p = pack.value;
  const etag = p ? catalogRevisionEtag(p.revision) : null;
  const reason = archiveReason.value.trim();
  if (!p || !etag || !reason || lifecycleBusy.value) return;
  const key = catalogKey();
  const active = trackPackage();
  await runLifecycle(async () => {
    const updated = await api.archivePackage(
      p.id,
      { reason, cascade: archiveCascade.value },
      etag,
      key,
    );
    if (!active()) return;
    pack.value = updated;
    archivePkgOpen.value = false;
    notice.value = t('packageArchived');
    await loadVersions(cursor.value);
  });
}

function openVersionAction(
  kindAction: 'delete' | 'cancel' | 'deprecate' | 'withdraw',
  v: CatalogVersion,
) {
  actionVersion.value = v;
  versionAction.value = kindAction;
  actionReason.value = '';
  withdrawMode.value = 'withdrawn';
  withdrawFallbackId.value = '';
  error.value = '';
  if (kindAction === 'withdraw') void loadImpact(v.id);
}

function closeVersionAction() {
  if (lifecycleBusy.value) return;
  versionAction.value = null;
  actionVersion.value = undefined;
}

async function confirmVersionAction() {
  const v = actionVersion.value;
  const p = pack.value;
  const act = versionAction.value;
  const etag = v ? catalogRevisionEtag(v.revision) : null;
  if (!v || !p || !act || !etag || lifecycleBusy.value) return;
  const reason = actionReason.value.trim();
  if (act !== 'delete' && !reason) return;
  const key = catalogKey();
  const active = trackPackage();
  await runLifecycle(async () => {
    if (act === 'delete') {
      await api.deleteVersion(p.id, v.id, etag, key);
      if (!active()) return;
      versionAction.value = null;
      notice.value = t('versionDeleted');
      if (selected.value?.id === v.id) selected.value = undefined;
      await loadPackage();
    } else if (act === 'cancel') {
      await api.cancelSubmission(p.id, v.id, reason, etag, key);
      if (!active()) return;
      versionAction.value = null;
      notice.value = t('submissionCancelled');
      await loadVersions(cursor.value);
    } else if (act === 'deprecate') {
      await api.deprecate(p.id, v.id, reason, etag, key);
      if (!active()) return;
      versionAction.value = null;
      notice.value = t('versionDeprecated');
      await loadVersions(cursor.value);
    } else if (act === 'withdraw') {
      const fb =
        withdrawMode.value === 'withdrawn' &&
        p.defaultVersionId === v.id &&
        withdrawFallbackId.value
          ? withdrawFallbackId.value
          : undefined;
      await api.withdraw(p.id, v.id, withdrawMode.value, reason, etag, key, fb);
      if (!active()) return;
      versionAction.value = null;
      notice.value = t('saved');
      await loadPackage();
    }
  });
}

function clearSubmitIntent() {
  pendingSubmit.value = undefined;
  verifyNeeded.value = false;
}

function openSubmit() {
  if (!canSubmitSelected.value || submitBusy.value) return;
  clearSubmitIntent();
  submitReason.value = '';
  notice.value = '';
  error.value = '';
  submitOpen.value = true;
}

function closeSubmit() {
  if (submitBusy.value) return;
  clearSubmitIntent();
  submitOpen.value = false;
}

async function runSubmit(intent: {
  packageId: string;
  versionId: string;
  reason: string;
  etag: string;
  key: string;
}) {
  const current = selected.value;
  if (
    !submitOpen.value ||
    submitBusy.value ||
    !current ||
    !canSubmitVersion(current) ||
    current.packageId !== intent.packageId ||
    current.id !== intent.versionId ||
    catalogRevisionEtag(current.revision) !== intent.etag
  )
    return;
  const active = trackPackage();
  submitBusy.value = true;
  notice.value = '';
  error.value = '';
  try {
    const accepted = await api.submit(
      intent.packageId,
      intent.versionId,
      intent.reason,
      intent.etag,
      intent.key,
    );
    if (!active() || props.packageId !== intent.packageId) return;
    clearSubmitIntent();
    submitOpen.value = false;
    notice.value = t('reviewSubmitted');
    const nextVersion = accepted.version;
    if (
      nextVersion.packageId === current.packageId &&
      nextVersion.id === current.id &&
      nextVersion.kind === current.kind &&
      nextVersion.digest === current.digest &&
      nextVersion.state === 'pending_review' &&
      nextVersion.revision > current.revision
    ) {
      versions.value = versions.value.map((v) =>
        v.id === current.id ? nextVersion : v,
      );
      if (selected.value?.id === current.id) {
        selected.value = nextVersion;
        review.value = undefined;
      }
    }
    await loadVersions(cursor.value);
    if (active() && props.packageId === intent.packageId && error.value)
      notice.value = t('savedRefreshFailed');
  } catch (e) {
    if (!active() || props.packageId !== intent.packageId) return;
    error.value = failure(e);
    if (isApiError(e) && e.problem.code === 'iam.step_up_required') {
      pendingSubmit.value = intent;
    } else if (
      isApiError(e) &&
      e.status < 500 &&
      e.problem.code !== 'iam.step_up_required'
    ) {
      pendingSubmit.value = undefined;
    }
  } finally {
    if (active()) submitBusy.value = false;
  }
}

async function confirmSubmit() {
  const v = selected.value;
  const why = submitReason.value.trim();
  const etag = v ? catalogRevisionEtag(v.revision) : null;
  if (!v || !why || !etag || !strongEtag(etag) || submitBusy.value) return;
  if (!canSubmitVersion(v)) return;
  await runSubmit({
    packageId: v.packageId,
    versionId: v.id,
    reason: why,
    etag,
    key: catalogKey(),
  });
}

async function verify() {
  const active = trackPackage();
  try {
    await requestStepUp();
    if (!active()) return;
    verifyNeeded.value = false;
    const intent = pendingSubmit.value;
    if (intent) {
      await runSubmit(intent);
      return;
    }
    const nextAction = pendingLifecycle.value;
    if (nextAction) await runLifecycle(nextAction);
  } catch (e) {
    if (active()) error.value = failure(e);
  }
}

async function changePageSize(size: number) {
  if (size === pageSize.value || versionsLoading.value) return;
  pageSize.value = size;
  history.value = [];
  await loadVersions();
}

async function loadFiles() {
  const v = selected.value;
  if (!v || !['skill', 'plugin'].includes(v.kind)) return;
  if (v.filesRetired || cleanup.removed(v.id)) {
    fileState.value = 'unavailable';
    previewError.value = t('filesUnavailable');
    return;
  }
  const e = ++previewEpoch;
  previewLoading.value = true;
  previewError.value = '';
  fileState.value = 'loading';
  try {
    const payload = v.manifest.artifacts.find((a) => a.role === 'payload');
    if (!payload) {
      fileState.value = 'unavailable';
      previewError.value = t('filesUnavailable');
      return;
    }
    const resp = await api.artifact(v.packageId, v.id, payload.id);
    const meta = await archivePreviewWithMeta(
      resp,
      v.kind === 'plugin' ? 'plugin' : 'skill',
    );
    if (!alive || e !== previewEpoch || selected.value?.id !== v.id) return;
    files.value = meta.files;
    selectedFilePath.value = meta.files[0]?.path ?? '';
    fileState.value = meta.files.length ? 'ready' : 'empty';
  } catch (err) {
    if (alive && e === previewEpoch) {
      previewError.value = resourceOperationError(err, t, t('filesFailed'));
      fileState.value = 'failed';
    }
  } finally {
    if (alive && e === previewEpoch) previewLoading.value = false;
  }
}

function openCompare() {
  compareError.value = '';
  compareTargetId.value = selected.value?.id ?? '';
  if (!compareBaseId.value && comparableVersions.value[0]) {
    compareBaseId.value = comparableVersions.value[0].id;
  }
  compareOpen.value = true;
}

async function runCompare() {
  const v = selected.value;
  const baseId = compareBaseId.value.trim();
  if (
    !v ||
    !baseId ||
    v.filesRetired ||
    cleanup.removed(v.id) ||
    cleanup.removed(baseId)
  )
    return;
  const e = ++previewEpoch;
  previewLoading.value = true;
  compareError.value = '';
  try {
    if (!files.value.length) {
      const payload = v.manifest.artifacts.find((a) => a.role === 'payload');
      if (!payload) throw new Error('Missing payload');
      const resp = await api.artifact(v.packageId, v.id, payload.id);
      const meta = await archivePreviewWithMeta(
        resp,
        v.kind === 'plugin' ? 'plugin' : 'skill',
      );
      if (alive && e === previewEpoch && selected.value?.id === v.id) {
        files.value = meta.files;
        selectedFilePath.value = meta.files[0]?.path ?? '';
        fileState.value = meta.files.length ? 'ready' : 'empty';
      }
    }
    const base = (await api.version(v.packageId, baseId)).data;
    if (base.packageId !== v.packageId || base.kind !== v.kind)
      throw new Error('Invalid comparison');
    const payload = base.manifest.artifacts.find((a) => a.role === 'payload');
    if (!payload) throw new Error('Missing payload');
    const resp = await api.artifact(base.packageId, base.id, payload.id);
    const meta = await archivePreviewWithMeta(
      resp,
      base.kind === 'plugin' ? 'plugin' : 'skill',
    );
    if (!alive || e !== previewEpoch || selected.value?.id !== v.id) return;
    previous.value = meta.files;
    previousVersion.value = base;
    compareOpen.value = false;
    tab.value = 'files';
  } catch (err) {
    if (alive && e === previewEpoch)
      compareError.value = resourceOperationError(err, t, t('filesFailed'));
  } finally {
    if (alive && e === previewEpoch) previewLoading.value = false;
  }
}

async function copyText(value: string) {
  try {
    await globalThis.navigator.clipboard.writeText(value);
  } catch {
    /* clipboard may be denied */
  }
}

function dshRange(v: CatalogVersion) {
  if (v.manifest.kind === 'plugin')
    return dash(v.manifest.plugin?.dshVersionRange);
  if (v.manifest.kind === 'skill')
    return dash(v.manifest.skill?.dshVersionRange);
  return '—';
}

watch(
  () => [props.packageId, props.kind] as const,
  async () => {
    removed.value = false;
    initialVersionPage = true;
    deletePkgOpen.value = false;
    editPkgOpen.value = false;
    archivePkgOpen.value = false;
    // A late response cannot reset a loader after its epoch has expired.
    ++packageEpoch;
    const active = trackPackage();
    ++versionEpoch;
    lifecycleBusy.value = false;
    submitBusy.value = false;
    downloadingVersionId.value = '';
    impactLoading.value = false;
    impactError.value = '';
    impactData.value = undefined;
    versionsLoading.value = false;
    pack.value = undefined;
    member.value = undefined;
    error.value = '';
    next.value = undefined;
    total.value = undefined;
    clearVersionSelection();
    notice.value = '';
    versions.value = [];
    history.value = [];
    cursor.value = undefined;
    tab.value = 'overview';
    await loadPackage();
    await nextTick();
    if (active()) scrollMainTop();
  },
  { immediate: true },
);

onMounted(() => {
  scrollMainTop();
});

onBeforeUnmount(() => {
  alive = false;
  ++loadEpoch;
  ++versionEpoch;
  ++previewEpoch;
});
</script>

<template>
  <section v-if="removed" class="resource-detail-page org-module">
    <p role="status">{{ t('packageDeleted') }}</p>
    <RouterLink class="resource-detail-page__back" :to="catalogPath">
      ← {{ t('backToCatalog') }}
    </RouterLink>
  </section>
  <section v-else class="resource-detail-page org-module">
    <div class="resource-detail-page__crumb">
      <RouterLink class="resource-detail-page__back" :to="catalogPath">
        ← {{ t('backToCatalog') }}
      </RouterLink>
      <span class="resource-detail-page__crumb-sep">/</span>
      <span class="resource-attr">{{ t(kind) }}</span>
      <span v-if="pack" class="resource-detail-page__crumb-sep">/</span>
      <span v-if="pack">{{ pack.name }}</span>
    </div>

    <AdminAsyncState
      v-if="(loading && !pack) || (pack && versionsLoading && !selected)"
      state="loading"
      :rows="5"
    />
    <AdminAsyncState
      v-else-if="error && !pack"
      state="error"
      :message="error"
      :retry-label="t('retryAction')"
      @retry="refreshDetail"
    />
    <p v-else-if="error && !submitOpen" class="org-error" role="alert">
      {{ error }}
    </p>

    <p
      v-if="pack && !versionsLoading && versionMismatch"
      class="org-notice"
      role="status"
    >
      {{ t('linkedVersionMismatch') }}
    </p>
    <template v-if="pack && !selected && !versionsLoading">
      <header class="resource-detail-head">
        <div class="resource-detail-head__row">
          <div class="resource-detail-head__main">
            <div>
              <h1 class="resource-detail-head__title">{{ pack.name }}</h1>
              <div class="resource-detail-head__badges">
                <span class="resource-attr">{{ t(pack.kind) }}</span>
                <AdminStatus
                  v-if="pack.archived"
                  :label="t('archived')"
                  tone="neutral"
                />
              </div>
            </div>
          </div>
          <div class="resource-detail-head__side">
            <ElButton
              v-if="canEditPackage"
              data-testid="detail-edit-package"
              :disabled="lifecycleBusy"
              @click="openEditPackage"
            >
              {{ t('editPackage') }}
            </ElButton>
            <ResourcePurge
              v-if="isPublisher && pack.id === packageId && pack.kind === kind"
              :key="packageId"
              :pack="pack"
              :disabled="cleanup.locked"
              @deleted="packageRemoved"
            />
            <ElButton
              v-else-if="canDeletePackage"
              type="danger"
              plain
              data-testid="detail-delete-package"
              :disabled="lifecycleBusy"
              @click="deletePkgOpen = true"
            >
              {{ t('deletePackage') }}
            </ElButton>
            <ElButton
              :disabled="loading || lifecycleBusy"
              :loading="loading"
              @click="refreshDetail"
            >
              <AdminRefreshIcon v-if="!loading" />
              {{ t('refresh') }}
            </ElButton>
          </div>
        </div>
        <p v-if="notice" class="org-notice" role="status">{{ notice }}</p>
      </header>
      <ElButton
        v-if="canInstallManage && tab !== 'install'"
        @click="setTab('install')"
        >{{ t('installPolicy') }}</ElButton
      >
      <InstallPolicy
        v-if="tab === 'install' && canInstallManage && member"
        :key="packageId"
        :package-id="packageId"
        :actor="member"
      />
    </template>

    <template v-if="pack && selected">
      <header class="resource-detail-head">
        <div class="resource-detail-head__row">
          <div class="resource-detail-head__main">
            <span class="resource-detail-head__icon" aria-hidden="true">
              <svg
                v-if="pack.kind === 'plugin'"
                viewBox="0 0 20 20"
                fill="none"
              >
                <path
                  d="M8.2 3.5h3.1c.4 0 .7.3.7.7v1.2c0 .8.7 1.4 1.5 1.4h.2c.7 0 1.3.6 1.3 1.3v.9c0 .7-.6 1.3-1.3 1.3h-.2c-.8 0-1.5.6-1.5 1.4v1.2c0 .4-.3.7-.7.7H8.2c-.4 0-.7-.3-.7-.7v-1.2c0-.8-.7-1.4-1.5-1.4h-.2C5.1 10.3 4.5 9.7 4.5 9v-.9c0-.7.6-1.3 1.3-1.3h.2c.8 0 1.5-.6 1.5-1.4V4.2c0-.4.3-.7.7-.7Z"
                  stroke="currentColor"
                  stroke-width="1.35"
                  stroke-linejoin="round"
                />
              </svg>
              <svg v-else viewBox="0 0 20 20" fill="none">
                <path
                  d="M10 3.2 10.9 7.1 14.8 8 10.9 8.9 10 12.8 9.1 8.9 5.2 8 9.1 7.1 10 3.2Z"
                  stroke="currentColor"
                  stroke-width="1.3"
                  stroke-linejoin="round"
                />
                <path
                  d="M14.5 11.2 15 13.2 17 13.7 15 14.2 14.5 16.2 14 14.2 12 13.7 14 13.2 14.5 11.2Z"
                  stroke="currentColor"
                  stroke-width="1.2"
                  stroke-linejoin="round"
                />
              </svg>
            </span>
            <div>
              <h1 class="resource-detail-head__title">{{ pack.name }}</h1>
              <div class="resource-detail-head__badges">
                <span class="resource-attr">{{ t(pack.kind) }}</span>
                <AdminStatus
                  v-if="pack.archived"
                  :label="t('archived')"
                  tone="neutral"
                />
                <AdminStatus
                  :label="t(selected.state)"
                  :tone="stateTone(selected.state)"
                />
                <span v-if="selected.risk" class="resource-attr">{{
                  selected.risk.level.toUpperCase()
                }}</span>
              </div>
            </div>
          </div>
          <div class="resource-detail-head__side">
            <div class="resource-detail-head__version">
              <ElSelect
                id="resource-version-select"
                :model-value="selected.id"
                data-testid="resource-version-select"
                :aria-label="t('selectVersion')"
                @update:model-value="onVersionSelect"
              >
                <ElOption
                  v-for="v in versions"
                  :key="v.id"
                  :label="`v${v.version}`"
                  :value="v.id"
                >
                  <span>v{{ v.version }}</span>
                  <span class="resource-attr"> · {{ t(v.state) }}</span>
                </ElOption>
              </ElSelect>
            </div>
            <ElButton
              v-if="
                !selected.filesRetired &&
                selected.manifest.artifacts.length > 0 &&
                !cleanup.removed(selected.id)
              "
              data-testid="detail-download-archive"
              :disabled="!!downloadingVersionId"
              :loading="downloadingVersionId === selected.id"
              @click="downloadArchive(selected)"
            >
              {{
                t(
                  downloadingVersionId === selected.id
                    ? 'downloadingArchive'
                    : 'downloadArchive',
                )
              }}
            </ElButton>
            <ElButton
              v-if="canSubmitSelected"
              type="primary"
              data-testid="detail-submit"
              :disabled="submitBusy || !catalogRevisionEtag(selected.revision)"
              @click="openSubmit"
            >
              {{ submitLabel }}
            </ElButton>
            <ElButton
              v-if="canEditPackage"
              data-testid="detail-edit-package"
              :disabled="lifecycleBusy || submitBusy"
              @click="openEditPackage"
            >
              {{ t('editPackage') }}
            </ElButton>
            <ResourcePurge
              v-if="isPublisher && pack.id === packageId && pack.kind === kind"
              :key="packageId"
              :pack="pack"
              :disabled="cleanup.locked"
              @deleted="packageRemoved"
            />
            <ElButton
              v-else-if="canDeletePackage"
              type="danger"
              plain
              data-testid="detail-delete-package"
              :disabled="lifecycleBusy || submitBusy"
              @click="deletePkgOpen = true"
            >
              {{ t('deletePackage') }}
            </ElButton>
            <ElButton
              v-if="canArchivePackage"
              type="warning"
              plain
              data-testid="detail-archive-package"
              :disabled="lifecycleBusy || submitBusy"
              @click="openArchivePackage"
            >
              {{ t('archivePackage') }}
            </ElButton>
            <ElButton
              :disabled="loading || versionsLoading || submitBusy"
              :loading="loading || versionsLoading"
              @click="refreshDetail"
            >
              <AdminRefreshIcon
                v-if="!(loading || versionsLoading)"
                :class="{
                  'org-btn-icon--spin': loading || versionsLoading,
                }"
              />
              {{ t('refresh') }}
            </ElButton>
          </div>
        </div>
        <p v-if="notice" class="org-notice" role="status">{{ notice }}</p>
        <p class="resource-detail-head__desc">
          {{
            pickResourceText(selected.manifest.description, locale) ||
            pickResourceText(pack.latestVersion?.description, locale) ||
            pickResourceText(pack.market?.description, locale) ||
            t('noDescription')
          }}
        </p>
      </header>

      <nav class="resource-detail-tabs" role="tablist">
        <button
          v-for="item in tabs.filter(
            (item) => item.id !== 'review' || can('resource.versions.review'),
          )"
          :key="item.id"
          type="button"
          role="tab"
          :aria-selected="tab === item.id"
          @click="setTab(item.id)"
        >
          {{ t(item.label) }}
        </button>
        <button
          v-if="canInstallManage"
          type="button"
          role="tab"
          :aria-selected="tab === 'install'"
          @click="setTab('install')"
        >
          {{ t('installPolicy') }}
        </button>
      </nav>
      <InstallPolicy
        v-if="tab === 'install' && canInstallManage && member"
        :key="packageId"
        :package-id="packageId"
        :actor="member"
      />

      <section v-show="tab === 'overview'" class="resource-detail-panel">
        <section
          v-if="rejectionText"
          class="resource-content-block"
          data-testid="author-rejection"
        >
          <h3>{{ t('currentRejection') }}</h3>
          <p class="rejection-text">{{ rejectionText }}</p>
        </section>
        <section class="resource-content-block">
          <h3>{{ t('basicInfo') }}</h3>
          <dl
            class="resource-meta-grid resource-meta-grid--plain"
            data-testid="catalog-meta"
          >
            <div>
              <dt>{{ t('submitter') }}</dt>
              <dd>
                {{
                  formatPerson(
                    review?.authorName ?? selected.authorName,
                    review?.authorDepartment ?? selected.authorDepartment,
                  )
                }}
              </dd>
            </div>
            <div>
              <dt>{{ t('createdAt') }}</dt>
              <dd>{{ formatTime(selected.createdAt) }}</dd>
            </div>
            <div>
              <dt>{{ t('license') }}</dt>
              <dd>{{ dash(selected.manifest.license) }}</dd>
            </div>
            <div>
              <dt>{{ t('dshRange') }}</dt>
              <dd>{{ dshRange(selected) }}</dd>
            </div>
            <div
              v-if="
                selected.manifest.kind === 'plugin' &&
                selected.manifest.artifacts[0]
              "
            >
              <dt>{{ t('pluginPlatform') }}</dt>
              <dd>{{ t('platform_' + selected.manifest.artifacts[0].os) }}</dd>
            </div>
            <div>
              <dt>{{ t('legacyVisibility') }}</dt>
              <dd>{{ t(pack.visibility) }}</dd>
            </div>
            <div>
              <dt>{{ t('riskLevelField') }}</dt>
              <dd>
                {{ selected.risk ? selected.risk.level.toUpperCase() : '—' }}
              </dd>
            </div>
            <div>
              <dt>{{ t('riskFloorField') }}</dt>
              <dd>
                {{
                  selected.risk ? selected.risk.minimumLevel.toUpperCase() : '—'
                }}
              </dd>
            </div>
            <div>
              <dt>{{ t('riskSnapshotReviewers') }}</dt>
              <dd>
                {{
                  selected.risk
                    ? `${selected.risk.requiredReviewers} / ${selected.risk.requiredSecurityReviewers}`
                    : '—'
                }}
              </dd>
            </div>
            <div v-if="overviewQuorum?.elevated">
              <dt :title="t('effectiveReviewersHint')">
                {{ t('effectiveReviewers') }}
              </dt>
              <dd>
                {{ overviewQuorum.required }} / {{ overviewQuorum.security }}
              </dd>
            </div>
            <div
              v-if="
                selected.manifest.kind === 'plugin' &&
                selected.manifest.plugin?.packageName
              "
            >
              <dt>{{ t('npmName') }}</dt>
              <dd>{{ selected.manifest.plugin.packageName }}</dd>
            </div>
          </dl>
        </section>

        <section
          v-if="selected.changeNotes || review?.submitReason"
          class="resource-content-block"
        >
          <h3>{{ t('versionNotes') }}</h3>
          <template v-if="selected.changeNotes">
            <p class="resource-field-label">{{ t('changeNotes') }}</p>
            <p>{{ selected.changeNotes }}</p>
          </template>
          <template v-if="review?.submitReason">
            <p class="resource-field-label">{{ t('submitReason') }}</p>
            <p>{{ review.submitReason }}</p>
          </template>
        </section>

        <details class="resource-content-block">
          <summary>{{ t('advancedIds') }}</summary>
          <dl class="resource-meta-grid resource-meta-grid--plain">
            <div>
              <dt>{{ t('packageId') }}</dt>
              <dd>
                <AdminCopyableId
                  :value="pack.id"
                  compact
                  :copy-label="t('copy')"
                  :copied-label="t('copied')"
                />
              </dd>
            </div>
            <div>
              <dt>{{ t('versionId') }}</dt>
              <dd>
                <AdminCopyableId
                  :value="selected.id"
                  compact
                  :copy-label="t('copy')"
                  :copied-label="t('copied')"
                />
              </dd>
            </div>
            <div>
              <dt>SHA-256</dt>
              <dd>
                <AdminCopyableId
                  :value="selected.digest"
                  compact
                  :copy-label="t('copy')"
                  :copied-label="t('copied')"
                />
              </dd>
            </div>
          </dl>
          <details style="margin-top: 12px">
            <summary>{{ t('rawManifest') }}</summary>
            <pre>{{ JSON.stringify(selected.manifest, null, 2) }}</pre>
          </details>
        </details>
      </section>

      <section v-show="tab === 'versions'" class="resource-detail-panel">
        <div class="resource-versions-toolbar">
          <ElButton
            :disabled="
              comparableVersions.length < 1 ||
              selected.filesRetired ||
              cleanup.removed(selected.id)
            "
            :title="
              comparableVersions.length < 1 ? t('noCompareVersions') : undefined
            "
            @click="openCompare"
          >
            {{ t('openCompare') }}
          </ElButton>
          <span v-if="comparableVersions.length < 1" class="resource-attr">{{
            t('noCompareVersions')
          }}</span>
        </div>
        <VersionCleanupBar v-if="isPublisher" :model="cleanup" />
        <div class="resource-table-shell">
          <ElTable
            :data="visibleVersions"
            class="org-data-table"
            table-layout="fixed"
          >
            <ElTableColumn :label="t('version')" min-width="150">
              <template #default="{ row }">
                <span>v{{ row.version }}</span>
                <span
                  v-if="row.id === selected.id"
                  class="resource-current-tag"
                  >{{ t('currentVersion') }}</span
                >
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('status')" width="110">
              <template #default="{ row }">
                <AdminStatus
                  :label="t(row.state)"
                  :tone="stateTone(row.state)"
                />
              </template>
            </ElTableColumn>
            <ElTableColumn
              v-if="cleanup.preview"
              :label="t('cleanupFiles')"
              min-width="240"
            >
              <template #default="{ row }"
                ><VersionCleanupCell :id="row.id" :model="cleanup"
              /></template>
            </ElTableColumn>
            <ElTableColumn :label="t('createdAt')" min-width="155">
              <template #default="{ row }">{{
                formatTime(row.createdAt)
              }}</template>
            </ElTableColumn>
            <ElTableColumn :label="t('actionsCol')" width="340" align="right">
              <template #default="{ row }">
                <ElButton
                  size="small"
                  text
                  :disabled="row.id === selected.id"
                  @click="selectVersion(row as CatalogVersion)"
                >
                  {{ t('select') }}
                </ElButton>
                <ElButton
                  v-if="
                    !row.filesRetired &&
                    (row as CatalogVersion).manifest.artifacts.length > 0 &&
                    !cleanup.removed(row.id)
                  "
                  size="small"
                  text
                  data-testid="detail-version-download-archive"
                  :disabled="!!downloadingVersionId"
                  :loading="downloadingVersionId === row.id"
                  @click="downloadArchive(row as CatalogVersion)"
                >
                  {{
                    t(
                      downloadingVersionId === row.id
                        ? 'downloadingArchive'
                        : 'downloadArchive',
                    )
                  }}
                </ElButton>
                <ElButton
                  v-if="canSubmitVersion(row as CatalogVersion)"
                  size="small"
                  text
                  type="primary"
                  :disabled="submitBusy || lifecycleBusy"
                  @click="submitVersionRow(row as CatalogVersion)"
                >
                  {{ t(row.state === 'rejected' ? 'resubmit' : 'submit') }}
                </ElButton>
                <ElButton
                  v-if="canCancelSubmission(row as CatalogVersion)"
                  size="small"
                  text
                  type="warning"
                  data-testid="detail-cancel-submission"
                  :disabled="lifecycleBusy"
                  @click="openVersionAction('cancel', row as CatalogVersion)"
                >
                  {{ t('cancelSubmission') }}
                </ElButton>
                <ElButton
                  v-if="canDeleteVersion(row as CatalogVersion)"
                  size="small"
                  text
                  type="danger"
                  data-testid="detail-delete-version"
                  :disabled="lifecycleBusy"
                  @click="openVersionAction('delete', row as CatalogVersion)"
                >
                  {{ t('deleteVersion') }}
                </ElButton>
                <ElButton
                  v-if="
                    !pack.archived &&
                    row.state === 'published' &&
                    isPublisher &&
                    pack.defaultVersionId !== row.id
                  "
                  size="small"
                  text
                  type="primary"
                  data-testid="detail-set-default"
                  :disabled="lifecycleBusy"
                  @click="setAsDefaultVersion(row as CatalogVersion)"
                >
                  {{ t('setAsDefault') }}
                </ElButton>
                <ElButton
                  v-if="
                    !pack.archived && row.state === 'published' && isPublisher
                  "
                  size="small"
                  text
                  type="warning"
                  data-testid="detail-deprecate-version"
                  :disabled="lifecycleBusy"
                  @click="openVersionAction('deprecate', row as CatalogVersion)"
                >
                  {{ t('deprecateVersion') }}
                </ElButton>
                <ElButton
                  v-if="
                    !pack.archived &&
                    (row.state === 'published' || row.state === 'deprecated') &&
                    isPublisher
                  "
                  size="small"
                  text
                  type="danger"
                  data-testid="detail-withdraw-version"
                  :disabled="lifecycleBusy"
                  @click="openVersionAction('withdraw', row as CatalogVersion)"
                >
                  {{ t('withdraw') }}
                </ElButton>
              </template>
            </ElTableColumn>
          </ElTable>
          <AdminPagination
            :loading="versionsLoading"
            :can-previous="!!history.length"
            :can-next="!!next"
            :total="total"
            :item-count="versions.length"
            :page="pageIndex"
            :page-size="pageSize"
            :page-size-options="[10, 20, 50, 100]"
            :summary="t('pageItems', { count: String(versions.length) })"
            :page-size-label="t('pageSize')"
            :page-label="t('pageNumber', { page: String(pageIndex) })"
            :previous-label="t('previous')"
            :next-label="t('next')"
            @previous="loadVersions(history.at(-1), 'previous')"
            @next="loadVersions(next, 'next')"
            @update:page-size="changePageSize"
          />
        </div>
      </section>

      <section v-show="tab === 'permissions'" class="resource-detail-panel">
        <div class="resource-content-block">
          <ResourcePermissionView
            :permissions="selected.manifest.permissions"
          />
        </div>
        <section v-if="permissionChanges" class="resource-content-block">
          <h3>{{ t('permissionDiff') }}</h3>
          <p v-if="permissionChanges.unchanged">
            {{ t('permissionUnchanged') }}
          </p>
          <template v-else>
            <p v-if="permissionChanges.added.length">
              <strong>{{ t('permissionAdded') }}:</strong>
              {{ permissionChanges.added.join('；') }}
            </p>
            <p v-if="permissionChanges.removed.length">
              <strong>{{ t('permissionRemoved') }}:</strong>
              {{ permissionChanges.removed.join('；') }}
            </p>
          </template>
        </section>
      </section>

      <section v-show="tab === 'files'" class="resource-detail-panel">
        <div class="resource-content-block">
          <p class="resource-attr">{{ t('previewSafetyNote') }}</p>
          <div class="resource-versions-toolbar" style="margin-top: 10px">
            <ElButton
              type="primary"
              :disabled="previewLoading"
              data-testid="catalog-preview-btn"
              @click="loadFiles"
            >
              {{ t(selected.kind === 'skill' ? 'preview' : 'previewArchive') }}
            </ElButton>
            <ElButton
              v-if="fileState === 'failed'"
              :disabled="previewLoading"
              @click="loadFiles"
            >
              {{ t('retryPreview') }}
            </ElButton>
          </div>

          <p v-if="fileState === 'idle'" class="resource-attr">
            {{ t('filesNotLoaded') }}
          </p>
          <p v-else-if="fileState === 'loading'" role="status">
            {{ t('filesLoading') }}
          </p>
          <p v-else-if="fileState === 'empty'" class="resource-attr">
            {{ t('filesEmpty') }}
          </p>
          <p v-else-if="fileState === 'unavailable'" role="alert">
            {{ t('filesUnavailable') }}
          </p>
          <p v-else-if="fileState === 'failed'" role="alert">
            {{ previewError || t('filesFailed') }}
          </p>

          <div
            v-if="fileState === 'ready' && files.length"
            class="resource-files"
          >
            <aside class="resource-files__tree">
              <button
                v-for="f in files"
                :key="f.path"
                type="button"
                class="resource-files__item"
                :aria-current="
                  selectedFile?.path === f.path ? 'true' : undefined
                "
                @click="selectedFilePath = f.path"
              >
                {{ f.path }}
              </button>
            </aside>
            <div v-if="selectedFile" class="resource-files__pane">
              <div
                class="resource-versions-toolbar"
                style="justify-content: space-between; margin-bottom: 8px"
              >
                <span class="resource-attr"
                  >{{ t('selectedFile') }}: {{ selectedFile.path }}</span
                >
                <ElButton size="small" @click="copyText(selectedFile.text)">
                  {{ t('copyPath') }}
                </ElButton>
              </div>
              <pre data-testid="skill-text">{{ selectedFile.text }}</pre>
            </div>
          </div>

          <section v-if="previous.length" style="margin-top: 16px">
            <h3>{{ t('changes') }}</h3>
            <div v-for="f in changes" :key="f.path">
              <h4>{{ f.path }}</h4>
              <pre
                v-for="line in f.lines.filter((l) => l.changed).slice(0, 200)"
                :key="line.line"
                >{{ line.line }} − {{ line.before }}
{{ line.line }} + {{ line.after }}</pre>
            </div>
          </section>
        </div>
      </section>

      <section
        v-if="can('resource.versions.review')"
        v-show="tab === 'review'"
        class="resource-detail-panel"
      >
        <div class="resource-content-block">
          <AdminAsyncState
            v-if="selected.reviewId && !review"
            :state="versionsLoading ? 'loading' : 'error'"
            :message="t('reviewUnavailable')"
            :retry-label="t('retryAction')"
            @retry="refreshDetail"
          />
          <AdminEmptyState
            v-else-if="!review || !review.decisions.length"
            :message="t('noDecisionsYet')"
          />
          <ul v-else class="resource-decision-list">
            <li v-for="(d, index) in review.decisions" :key="index">
              <strong>{{
                formatPerson(d.reviewerName, d.reviewerDepartment)
              }}</strong>
              · {{ t(d.role) }} · {{ t(d.decision) }} · {{ d.reason }}
              <small>{{ formatTime(d.createdAt) }}</small>
            </li>
          </ul>
        </div>
      </section>
    </template>

    <AdminDialog
      :open="submitOpen"
      :title="submitLabel"
      :locked="submitBusy"
      width="min(480px, 94vw)"
      @close="closeSubmit"
    >
      <form class="resource-decision-form" @submit.prevent="confirmSubmit">
        <strong v-if="selected"
          >{{ selected.manifest.name }} · v{{ selected.version }}</strong
        >
        <div v-if="rejectionText" data-testid="resubmit-rejection">
          <strong>{{ t('currentRejection') }}</strong>
          <p class="rejection-text">{{ rejectionText }}</p>
        </div>
        <p v-if="selected?.state === 'rejected'" class="resource-attr">
          {{ t('resubmitHint') }}
        </p>
        <label>
          {{ t('submitReason') }}
          <textarea
            v-model="submitReason"
            rows="4"
            required
            maxlength="500"
            data-testid="detail-submit-reason"
            :disabled="verifyNeeded || submitBusy"
            :placeholder="t('submitReasonPlaceholder')"
          />
        </label>
        <p v-if="error" class="org-error" role="alert">{{ error }}</p>
        <p v-if="verifyNeeded" class="org-notice" role="status">
          {{ t('stepup') }}
        </p>
        <div class="resource-workbench__actions">
          <ElButton :disabled="submitBusy" @click="closeSubmit">{{
            t('cancel')
          }}</ElButton>
          <ElButton
            v-if="verifyNeeded"
            type="primary"
            data-testid="detail-stepup"
            :loading="submitBusy"
            @click="verify"
          >
            {{ t('stepup') }}
          </ElButton>
          <ElButton
            v-else
            type="primary"
            native-type="submit"
            data-testid="detail-submit-confirm"
            :loading="submitBusy"
            :disabled="!submitReason.trim()"
          >
            {{ submitLabel }}
          </ElButton>
        </div>
      </form>
    </AdminDialog>

    <AdminDialog
      :open="editPkgOpen"
      :title="t('editPackageTitle')"
      :locked="lifecycleBusy"
      width="min(520px, 94vw)"
      @close="editPkgOpen = false"
    >
      <div class="resource-decision-form">
        <p v-if="error" class="org-error" role="alert">{{ error }}</p>
        <p v-if="verifyNeeded" class="resource-blocker">
          <ElButton size="small" @click="verify">{{ t('stepup') }}</ElButton>
        </p>
        <template v-if="isPublisher">
          <label
            class="resource-attr"
            style="flex-direction: row; align-items: center"
          >
            <input
              v-model="editEnabled"
              type="checkbox"
              data-testid="edit-pkg-enabled"
            />
            {{ t('packageEnabled') }}
          </label>
          <label>
            {{ t('defaultVersion') }}
            <ElSelect
              v-model="editDefaultVersionId"
              data-testid="edit-pkg-default-version"
            >
              <ElOption :label="t('noDefaultVersion')" value="" />
              <ElOption
                v-for="v in publishedVersions"
                :key="'def-' + v.id"
                :label="`v${v.version}`"
                :value="v.id"
              />
            </ElSelect>
          </label>
        </template>
        <div class="resource-workbench__actions">
          <ElButton :disabled="lifecycleBusy" @click="editPkgOpen = false">
            {{ t('cancel') }}
          </ElButton>
          <ElButton
            type="primary"
            data-testid="edit-pkg-confirm"
            :loading="lifecycleBusy"
            @click="confirmEditPackage"
          >
            {{ t('confirm') }}
          </ElButton>
        </div>
      </div>
    </AdminDialog>

    <AdminDialog
      :open="deletePkgOpen"
      :title="t('deletePackage')"
      :locked="lifecycleBusy"
      width="min(480px, 94vw)"
      @close="deletePkgOpen = false"
    >
      <div class="resource-decision-form">
        <p v-if="error" class="org-error" role="alert">{{ error }}</p>
        <p v-if="verifyNeeded" class="resource-blocker">
          <ElButton size="small" @click="verify">{{ t('stepup') }}</ElButton>
        </p>
        <p>{{ t('deletePackageConfirm') }}</p>
        <div class="resource-workbench__actions">
          <ElButton :disabled="lifecycleBusy" @click="deletePkgOpen = false">
            {{ t('cancel') }}
          </ElButton>
          <ElButton
            type="danger"
            data-testid="delete-pkg-confirm"
            :loading="lifecycleBusy"
            @click="confirmDeletePackage"
          >
            {{ t('deletePackage') }}
          </ElButton>
        </div>
      </div>
    </AdminDialog>

    <AdminDialog
      :open="archivePkgOpen"
      :title="t('archivePackageTitle')"
      :locked="lifecycleBusy"
      width="min(540px, 94vw)"
      @close="archivePkgOpen = false"
    >
      <div class="resource-decision-form">
        <p v-if="error" class="org-error" role="alert">{{ error }}</p>
        <p v-if="verifyNeeded" class="resource-blocker">
          <ElButton size="small" @click="verify">{{ t('stepup') }}</ElButton>
        </p>
        <p class="resource-attr">{{ t('archiveConfirmNote') }}</p>
        <p v-if="impactLoading" class="resource-attr">
          {{ t('impactLoading') }}
        </p>
        <p
          v-else-if="impactData"
          class="resource-blocker"
          data-testid="archive-impact"
        >
          {{
            t('impactSummary', {
              published: String(impactData.publishedVersionCount),
              assignments: String(impactData.assignmentCount),
              required: String(impactData.requiredAssignmentCount),
              defaultMode: String(impactData.defaultAssignmentCount),
              optional: String(impactData.optionalAssignmentCount),
              installations: String(impactData.installationCount),
            })
          }}
        </p>
        <p v-else-if="impactError" class="resource-attr" role="alert">
          {{ impactError }}
        </p>
        <label>
          {{ t('reason') }}
          <textarea
            v-model="archiveReason"
            rows="3"
            maxlength="1024"
            data-testid="archive-reason"
            :placeholder="t('archiveReasonPlaceholder')"
          />
        </label>
        <label
          class="resource-attr"
          style="flex-direction: row; align-items: center"
        >
          <input
            v-model="archiveCascade"
            type="checkbox"
            data-testid="archive-cascade"
          />
          {{ t('archiveCascadeLabel') }}
        </label>
        <div class="resource-workbench__actions">
          <ElButton :disabled="lifecycleBusy" @click="archivePkgOpen = false">
            {{ t('cancel') }}
          </ElButton>
          <ElButton
            type="warning"
            data-testid="archive-pkg-confirm"
            :loading="lifecycleBusy"
            :disabled="!archiveReason.trim()"
            @click="confirmArchivePackage"
          >
            {{ t('archivePackage') }}
          </ElButton>
        </div>
      </div>
    </AdminDialog>

    <AdminDialog
      :open="!!versionAction && !!actionVersion"
      :title="
        versionAction === 'delete'
          ? t('deleteVersion')
          : versionAction === 'cancel'
            ? t('cancelSubmission')
            : versionAction === 'deprecate'
              ? t('deprecateVersion')
              : t('withdraw')
      "
      :locked="lifecycleBusy"
      width="min(540px, 94vw)"
      @close="closeVersionAction"
    >
      <div v-if="actionVersion" class="resource-decision-form">
        <p v-if="error" class="org-error" role="alert">{{ error }}</p>
        <p v-if="verifyNeeded" class="resource-blocker">
          <ElButton size="small" @click="verify">{{ t('stepup') }}</ElButton>
        </p>
        <p v-if="versionAction === 'delete'">
          {{ t('deleteVersionConfirm', { version: actionVersion.version }) }}
        </p>
        <template v-else>
          <template v-if="versionAction === 'withdraw'">
            <p class="resource-attr">{{ t('withdrawNote') }}</p>
            <p v-if="impactLoading" class="resource-attr">
              {{ t('impactLoading') }}
            </p>
            <p
              v-else-if="impactData"
              class="resource-blocker"
              data-testid="withdraw-impact"
            >
              {{
                t('impactSummary', {
                  published: String(impactData.publishedVersionCount),
                  assignments: String(impactData.assignmentCount),
                  required: String(impactData.requiredAssignmentCount),
                  defaultMode: String(impactData.defaultAssignmentCount),
                  optional: String(impactData.optionalAssignmentCount),
                  installations: String(impactData.installationCount),
                })
              }}
            </p>
            <p v-else-if="impactError" class="resource-attr" role="alert">
              {{ impactError }}
            </p>
            <label>
              {{ t('mode') }}
              <ElSelect v-model="withdrawMode" data-testid="withdraw-mode">
                <ElOption :label="t('withdrawn')" value="withdrawn" />
                <ElOption :label="t('malicious')" value="malicious" />
              </ElSelect>
            </label>
            <label
              v-if="
                withdrawMode === 'withdrawn' &&
                pack?.defaultVersionId === actionVersion.id &&
                fallbackCandidates.length > 0
              "
            >
              {{ t('fallbackVersionLabel') }}
              <ElSelect
                v-model="withdrawFallbackId"
                data-testid="withdraw-fallback"
              >
                <ElOption :label="t('fallbackVersionNone')" value="" />
                <ElOption
                  v-for="cand in fallbackCandidates"
                  :key="'fb-' + cand.id"
                  :label="`v${cand.version}`"
                  :value="cand.id"
                />
              </ElSelect>
            </label>
          </template>
          <label>
            {{ t('reason') }}
            <textarea
              v-model="actionReason"
              rows="3"
              maxlength="1024"
              data-testid="version-action-reason"
              :placeholder="
                versionAction === 'cancel'
                  ? t('cancelSubmissionPlaceholder')
                  : versionAction === 'deprecate'
                    ? t('deprecateReasonPlaceholder')
                    : t('reason')
              "
            />
          </label>
        </template>
        <div class="resource-workbench__actions">
          <ElButton :disabled="lifecycleBusy" @click="closeVersionAction">
            {{ t('cancel') }}
          </ElButton>
          <ElButton
            :type="
              versionAction === 'delete' || versionAction === 'withdraw'
                ? 'danger'
                : 'warning'
            "
            data-testid="version-action-confirm"
            :loading="lifecycleBusy"
            :disabled="versionAction !== 'delete' && !actionReason.trim()"
            @click="confirmVersionAction"
          >
            {{ t('confirm') }}
          </ElButton>
        </div>
      </div>
    </AdminDialog>

    <AdminDialog
      :open="compareOpen"
      :title="t('openCompare')"
      width="min(520px, 94vw)"
      @close="compareOpen = false"
    >
      <div class="resource-decision-form">
        <p v-if="compareError" class="org-error" role="alert">
          {{ compareError }}
        </p>
        <p v-if="!comparableVersions.length" class="resource-blocker">
          {{ t('noCompareVersions') }}
        </p>
        <template v-else>
          <label>
            {{ t('compareBase') }}
            <ElSelect
              v-model="compareBaseId"
              data-testid="compare-base"
              filterable
            >
              <ElOption
                v-for="v in comparableVersions"
                :key="'b-' + v.id"
                :label="`v${v.version} · ${t(v.state)}`"
                :value="v.id"
              />
            </ElSelect>
          </label>
          <label>
            {{ t('compareTarget') }}
            <ElSelect
              v-model="compareTargetId"
              data-testid="compare-target"
              disabled
            >
              <ElOption
                v-for="v in versions"
                :key="'t-' + v.id"
                :label="`v${v.version} · ${t(v.state)}`"
                :value="v.id"
              />
            </ElSelect>
          </label>
          <label class="resource-attr">
            <input v-model="advancedCompare" type="checkbox" />
            {{ t('compareAdvanced') }}
          </label>
          <input
            v-if="advancedCompare"
            v-model="compareBaseId"
            data-testid="catalog-compare-id"
            :placeholder="t('before')"
          />
          <div class="resource-workbench__actions">
            <ElButton @click="compareOpen = false">{{ t('cancel') }}</ElButton>
            <ElButton
              type="primary"
              :disabled="!compareBaseId || previewLoading"
              @click="runCompare"
            >
              {{ t('openCompare') }}
            </ElButton>
          </div>
        </template>
      </div>
    </AdminDialog>
  </section>
</template>

<style scoped>
.rejection-text {
  margin: 6px 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.resource-detail-page :deep(pre) {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 360px;
  overflow: auto;
  padding: 12px;
  background: var(--admin-soft);
  border-radius: 8px;
  font-size: 12px;
}
.resource-decision-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.resource-decision-form label {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 13px;
  color: var(--auriga-muted);
}
.resource-decision-form .el-select {
  width: 100%;
}
</style>
