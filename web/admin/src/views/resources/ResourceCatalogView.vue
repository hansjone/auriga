<script setup lang="ts">
/* global HTMLElement */
import {
  computed,
  nextTick,
  onBeforeUnmount,
  ref,
  shallowRef,
  watch,
} from 'vue';
import { useI18n } from 'vue-i18n';
import { isApiError, pickResourceText } from '@auriga/shared';
import { adminApi } from '../../admin/api';
import {
  resourceCatalogApi as api,
  catalogKey,
  catalogRevisionEtag,
  downloadCatalogArchive,
  type CatalogVersion,
  type CatalogReview,
  type CatalogPackage,
} from '../../admin/resourceCatalogApi';
import {
  publicationReady,
  publicationBlockers,
  riskOptions,
  textDiff,
  reviewStats,
} from '../../admin/resourceCatalogPolicy';
import {
  archivePreviewWithMeta,
  type PreviewFile,
} from '../../admin/resourceSkillPreview';
import type { CatalogKind } from '../../admin/resourceCatalogUpload';
import ResourceUploadPanel from './ResourceUploadPanel.vue';
import ResourceAssignments from './ResourceAssignments.vue';
import { filterCatalog } from '../../admin/resourceCatalogFilter';
import { catalogMessages } from '../../admin/resourceCatalogMessages';
import { resourceOperationError } from '../../admin/resourceOperationError';
import { strongEtag } from '../../admin/etag';
import { requestStepUp } from '../../admin/stepUp';
import ActionConfirm from '../../admin/ActionConfirm.vue';
import ReviewCategorySelector from './ReviewCategorySelector.vue';
import AdminDialog from '../../admin/AdminDialog.vue';
import AdminPagination from '../../admin/ui/AdminPagination.vue';
import AdminRefreshIcon from '../../admin/ui/AdminRefreshIcon.vue';
import AdminStatus from '../../admin/ui/AdminStatus.vue';
import AdminEmptyState from '../../admin/ui/AdminEmptyState.vue';
import AdminAsyncState from '../../admin/ui/AdminAsyncState.vue';
import ResourceNameCell from '../../admin/ui/ResourceNameCell.vue';
import ResourcePermissionView from '../../admin/ui/ResourcePermissionView.vue';
import { HintTrigger } from '@auriga/shared';
import {
  ElInput,
  ElSelect,
  ElOption,
  ElButton,
  ElTable,
  ElTableColumn,
  ElDropdown,
  ElDropdownMenu,
  ElDropdownItem,
} from 'element-plus';
import { useRouter } from 'vue-router';
import { navigatePage } from '../../admin/pageRecovery';
import '../../admin/resources.css';
import '../../admin/org-module.css';
import '../../admin/resource-module.css';
const props = defineProps<{
  phase: 'directory' | 'review' | 'published' | 'distribution';
  kind?: CatalogKind;
}>();
const kind = computed(() => props.kind ?? 'skill');
const router = useRouter();
const { t, locale } = useI18n({ useScope: 'local', messages: catalogMessages });
const phases = ['directory', 'review', 'published', 'distribution'] as const;
const phaseBase = () =>
  kind.value === 'skill' ? '/resources/skills' : '/resources/plugins';
function phaseTo(phase: (typeof phases)[number]) {
  return phase === 'directory' ? phaseBase() : `${phaseBase()}/${phase}`;
}
const categoryIds = ref<string[]>([]);
const decisionDialog = ref<
  | 'approve'
  | 'reject'
  | 'publish'
  | 'republish'
  | 'submit'
  | 'withdraw'
  | 'revoke'
  | null
>(null);
const member = shallowRef<Awaited<ReturnType<typeof adminApi.membership>>>();
const packages = shallowRef<CatalogPackage[]>([]),
  showArchived = ref(false),
  reviews = shallowRef<CatalogReview[]>([]),
  versions = shallowRef<CatalogVersion[]>([]);
const selected = shallowRef<CatalogVersion>(),
  review = shallowRef<CatalogReview>();
const detailPanel = ref<HTMLElement>();
const reviewEtag = ref<string | null>(null),
  versionEtag = ref<string | null>(null);
const loading = ref(false),
  busy = ref(false),
  error = ref(''),
  notice = ref(''),
  verifyNeeded = ref(false);
const total = ref<number>();
const next = ref<string>(),
  cursor = ref<string>(),
  history = ref<(string | undefined)[]>([]);
const activePackage = shallowRef<CatalogPackage>();
const versionNext = ref<string>(),
  versionCursor = ref<string>(),
  versionHistory = ref<(string | undefined)[]>([]),
  versionsLoading = ref(false);
const pid = ref('');
const reason = ref('');
const uploadLocked = ref(false);
const uploadOpen = ref(false);
const pageSize = ref(20);
const role = ref<'general' | 'security'>('general'),
  risk = ref<'r1' | 'r2' | 'r3'>('r1');
const files = shallowRef<PreviewFile[]>([]),
  previous = shallowRef<PreviewFile[]>([]),
  previousVersion = shallowRef<CatalogVersion>(),
  currentTruncated = ref(false),
  previousTruncated = ref(false),
  previewTruncated = computed(
    () => currentTruncated.value || previousTruncated.value,
  ),
  comparison = ref(''),
  previewError = ref('');
const upgradeTarget = shallowRef<{
  packageId: string;
  name: string;
  latestVersion?: string;
  expectedPackageName?: string;
  visibility: CatalogPackage['visibility'];
  groupIds: string[];
}>();
const pending = shallowRef<{
  label: string;
  run: () => Promise<unknown>;
  raisesRisk: boolean;
  at: number;
  started: boolean;
}>();
const confirming = ref(false);
const distributionLocked = ref(false);
const keyword = ref(''),
  statusFilter = ref('');
const applied = ref({ query: '', state: '' });
const filtering = computed(
  () => !!(applied.value.query || applied.value.state),
);
const statusOptions = computed(() =>
  props.phase === 'review'
    ? ['pending_review', 'approved']
    : props.phase === 'published'
      ? ['approved', 'published', 'deprecated', 'withdrawn']
      : [
          'draft',
          'pending_review',
          'approved',
          'rejected',
          'published',
          'deprecated',
          'withdrawn',
        ],
);
const resultPage = ref(1);
const pageIndex = computed(() =>
  filtering.value ? resultPage.value : history.value.length + 1,
);
const canNext = computed(() =>
  filtering.value
    ? resultPage.value * pageSize.value < listCount.value
    : !!next.value,
);
function pageRows<T>(rows: T[]) {
  if (!filtering.value) return rows;
  const offset = (resultPage.value - 1) * pageSize.value;
  return rows.slice(offset, offset + pageSize.value);
}
function turnPage(direction: 'next' | 'previous') {
  if (locked.value || loading.value) return;
  if (!filtering.value)
    return load(
      direction === 'next' ? next.value : history.value.at(-1),
      direction,
    );
  clearDetail();
  resultPage.value += direction === 'next' ? 1 : -1;
}
function resetFilters() {
  keyword.value = statusFilter.value = '';
  showArchived.value = false;
  applied.value = { query: '', state: '' };
  resultPage.value = 1;
}
function applyFilters(reset = false) {
  if (locked.value) return;
  if (reset) resetFilters();
  applied.value = {
    query: keyword.value.trim().toLowerCase(),
    state: statusFilter.value || '',
  };
  history.value = [];
  cursor.value = undefined;
  resultPage.value = 1;
  void load();
}
let epoch = 0,
  detailEpoch = 0,
  previewEpoch = 0,
  compareEpoch = 0,
  upgradeEpoch = 0,
  alive = true;
const locked = computed(
  () =>
    busy.value ||
    !!pending.value ||
    distributionLocked.value ||
    uploadLocked.value,
);
const can = (p: string) => member.value?.permissions.includes(p) ?? false;
const downloading = ref(false);
async function downloadArchive(version?: CatalogVersion) {
  if (!version || downloading.value) return;
  downloading.value = true;
  previewError.value = '';
  try {
    await downloadCatalogArchive(version);
    notice.value = t('downloadArchiveDone');
  } catch (e) {
    previewError.value =
      e instanceof Error && e.message === 'no_downloadable_artifact'
        ? t('downloadArchiveUnavailable')
        : failure(e);
  } finally {
    downloading.value = false;
  }
}
const listCount = computed(() => {
  if (props.phase === 'directory') return packages.value.length;
  if (props.phase === 'review') return reviews.value.length;
  if (props.phase === 'published') return versions.value.length;
  return 0;
});
const firstLoad = computed(
  () =>
    props.phase !== 'distribution' && loading.value && listCount.value === 0,
);
const phasePermission = (phase: typeof props.phase) =>
  phase === 'review'
    ? 'resource.versions.review'
    : phase === 'published'
      ? 'resource.versions.publish'
      : phase === 'distribution'
        ? 'resource.distributions.manage'
        : 'resource.packages.read';
const permission = computed(() => phasePermission(props.phase));
const visiblePhases = computed(() =>
  phases.filter((p) => can(phasePermission(p))),
);
const author = computed(() => {
  const id = review.value?.authorId ?? selected.value?.authorId;
  return !!id && id === member.value?.member.id;
});
// Publish-only users receive the approved version from the admin list, but
// cannot read review votes. Signing still checks the exact revision, digest,
// reviewers and their current qualifications on the server.
const approvalSnapshot = computed(
  () =>
    props.phase === 'published' &&
    selected.value?.state === 'approved' &&
    can('resource.versions.publish') &&
    !can('resource.versions.review') &&
    !review.value,
);
const ready = computed(() => {
  const id = member.value?.member.id;
  const v = selected.value;
  if (!id || !v || author.value || v.filesRetired) return false;
  if (review.value) return publicationReady(review.value, id);
  return (
    approvalSnapshot.value &&
    !!v.authorId?.trim() &&
    !!v.reviewId?.trim() &&
    /^sha256:[0-9a-f]{64}$/.test(v.digest) &&
    !!catalogRevisionEtag(v.revision)
  );
});
const publicationIssues = computed(() =>
  review.value
    ? publicationBlockers(review.value, member.value?.member.id ?? '')
    : [],
);
const reviewProgress = computed(() =>
  review.value ? reviewStats(review.value) : undefined,
);
const published = computed(() => selected.value?.state === 'published');
function progressLabel(r: CatalogReview) {
  const stats = reviewStats(r);
  return t(
    stats.secRequired ? 'reviewProgressSummary' : 'reviewProgressOptional',
    stats,
  );
}
function formatPerson(name?: string, department?: string, fallbackId?: string) {
  const label = name?.trim() || t('unknownSubmitter');
  const org = department?.trim() || '';
  // Never surface raw UUID in primary submitter labels.
  void fallbackId;
  return org ? `${label} · ${org}` : label;
}
function personPrimary(name?: string) {
  return name?.trim() || t('unknownSubmitter');
}
function personSecondary(department?: string) {
  return department?.trim() || undefined;
}
function goReviewWorkbench(r: CatalogReview) {
  if (locked.value) return;
  const base =
    kind.value === 'skill' ? '/resources/skills' : '/resources/plugins';
  void navigatePage(
    router.push({
      path: `${base}/reviews/${encodeURIComponent(r.reviewId)}`,
      query: {
        cursor: cursor.value || undefined,
        page: String(pageIndex.value),
      },
    }),
  );
}
const raisesRisk = computed(
  () => !!review.value && risk.value !== review.value.version.risk.level,
);
const riskAction = computed(() =>
  t('raiseRisk', { level: risk.value.toUpperCase() }),
);
function openDecisionDialog(
  kind:
    | 'approve'
    | 'reject'
    | 'publish'
    | 'republish'
    | 'submit'
    | 'withdraw'
    | 'revoke',
) {
  if (locked.value) return;
  reason.value = '';
  if (review.value)
    risk.value =
      riskOptions(review.value)[0] ?? review.value.version.risk.level;
  categoryIds.value = [];
  role.value = 'general';
  decisionDialog.value = kind;
}
function closeDecisionDialog() {
  if (locked.value) return;
  decisionDialog.value = null;
}
function confirmDecisionDialog() {
  const kind = decisionDialog.value;
  if (!reason.value.trim() || reason.value.length > 1024) return;
  if (
    !kind ||
    (kind === 'approve' && !raisesRisk.value && !categoryIds.value.length)
  )
    return;
  if (kind === 'approve' || kind === 'reject') decide(kind);
  else if (kind === 'publish') versionAction('publish');
  else if (kind === 'republish') versionAction('republish');
  else if (kind === 'submit') versionAction('submit');
  else if (kind === 'withdraw') versionAction('withdrawn');
  else if (kind === 'revoke') versionAction('malicious');
  decisionDialog.value = null;
}
const uniquePublicationIssues = computed(() => {
  const seen = new Set<string>();
  return publicationIssues.value.filter((issue) => {
    if (author.value && issue.code === 'author') return false;
    const key = `${issue.code}:${JSON.stringify(issue)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
});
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
    case 'malicious':
      return 'bad';
    default:
      return 'neutral';
  }
}
function packageDetailPath(packageId: string, versionId?: string) {
  const base =
    kind.value === 'skill'
      ? `/resources/skills/packages/${packageId}`
      : `/resources/plugins/packages/${packageId}`;
  return versionId ? { path: base, query: { version: versionId } } : base;
}
function goPackageDetail(p: CatalogPackage) {
  if (locked.value) return;
  void navigatePage(
    router.push(
      packageDetailPath(p.id, p.latestVersion?.versionId ?? undefined),
    ),
  );
}
function formatTime(iso?: string) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}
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
function cancelUpgrade() {
  ++upgradeEpoch;
  upgradeTarget.value = undefined;
  if (!uploadLocked.value) uploadOpen.value = false;
}
function openUpload() {
  if (locked.value || !can('resource.packages.upload')) return;
  cancelUpgrade();
  uploadOpen.value = true;
}
function closeUpload() {
  if (uploadLocked.value) return;
  uploadOpen.value = false;
  cancelUpgrade();
}
async function changePageSize(size: number) {
  if (size === pageSize.value || locked.value) return;
  pageSize.value = size;
  resultPage.value = 1;
  if (filtering.value) {
    clearDetail();
    return;
  }
  history.value = [];
  await load();
}
async function startUpgrade(p: CatalogPackage) {
  const reqEpoch = ++upgradeEpoch;
  let expectedPackageName: string | undefined;
  error.value = '';
  const knownVersionId = p.latestVersion?.versionId ?? p.defaultVersionId;
  if (p.kind === 'plugin') {
    try {
      if (knownVersionId) {
        const res = await api.version(p.id, knownVersionId);
        if (res.data.manifest.kind === 'plugin')
          expectedPackageName = res.data.manifest.plugin.packageName;
      } else {
        let vCursor: string | undefined;
        const vSeen = new Set<string>();
        let newest: CatalogVersion | undefined;
        do {
          const page = await api.versions(p.id, vCursor, pageSize.value);
          if (page.items.length) newest = page.items.at(-1);
          vCursor = page.nextCursor;
          if (vCursor && vSeen.has(vCursor)) break;
          if (vCursor) vSeen.add(vCursor);
        } while (vCursor);
        if (newest?.manifest.kind === 'plugin')
          expectedPackageName = newest.manifest.plugin.packageName;
      }
    } catch (err) {
      if (alive && reqEpoch === upgradeEpoch) error.value = failure(err);
      return;
    }
  }
  if (!alive || reqEpoch !== upgradeEpoch) return;
  upgradeTarget.value = {
    packageId: p.id,
    name: p.name,
    visibility: p.visibility,
    groupIds: [...p.groupIds],
    latestVersion: p.latestVersion?.version ?? p.market?.version,
    ...(expectedPackageName ? { expectedPackageName } : {}),
  };
  uploadOpen.value = true;
}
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
function failure(e: unknown) {
  if (isApiError(e) && e.problem.code === 'iam.step_up_required') {
    verifyNeeded.value = true;
    return resourceOperationError(e, t, t('stepup'));
  }
  return resourceOperationError(e, t);
}
function clearDetail() {
  decisionDialog.value = null;
  categoryIds.value = [];
  ++detailEpoch;
  ++previewEpoch;
  ++compareEpoch;
  selected.value = undefined;
  review.value = undefined;
  reviewEtag.value = null;
  versionEtag.value = null;
  files.value = [];
  previous.value = [];
  previousVersion.value = undefined;
  currentTruncated.value = false;
  previousTruncated.value = false;
  comparison.value = '';
  previewError.value = '';
}
async function load(target?: string, direction?: 'next' | 'previous') {
  if (locked.value) return;
  const e = ++epoch;
  clearDetail();
  loading.value = true;
  error.value = '';
  packages.value = [];
  activePackage.value = undefined;
  versionNext.value = undefined;
  versionHistory.value = [];
  reviews.value = [];
  versions.value = [];
  total.value = undefined;
  next.value = undefined;
  try {
    const m = await adminApi.membership();
    if (!alive || e !== epoch) return;
    member.value = m;
    if (!can(permission.value)) {
      error.value = t('forbidden');
      return;
    }
    if (props.phase === 'distribution') {
      cursor.value = target;
      return;
    }
    const limit = filtering.value ? 200 : pageSize.value;
    const read = (at?: string) =>
      props.phase === 'directory'
        ? api.packages(at, kind.value, limit, showArchived.value)
        : props.phase === 'review'
          ? api.reviews(at, kind.value, limit)
          : api.published(at, kind.value, limit);
    const page = filtering.value
      ? await filterCatalog(
          read,
          () => alive && e === epoch,
          applied.value.query,
          applied.value.state,
        )
      : await read(target);
    if (!page) return;
    if (!alive || e !== epoch) return;
    if (props.phase === 'directory')
      packages.value = (page.items as CatalogPackage[]).filter(
        (p) => p.kind === kind.value,
      );
    else if (props.phase === 'review')
      reviews.value = (page.items as CatalogReview[]).filter(
        (r) => r.version.kind === kind.value,
      );
    else
      versions.value = (page.items as CatalogVersion[]).filter(
        (v) => v.kind === kind.value,
      );
    total.value = filtering.value ? listCount.value : page.total;
    resultPage.value = Math.max(
      1,
      Math.min(resultPage.value, Math.ceil(listCount.value / pageSize.value)),
    );
    next.value = page.nextCursor;
    if (direction === 'next') history.value.push(cursor.value);
    if (direction === 'previous') history.value.pop();
    cursor.value = target;
  } catch (err) {
    if (alive && e === epoch) error.value = failure(err);
  } finally {
    if (alive && e === epoch) loading.value = false;
  }
}
async function openPackage(
  p: CatalogPackage,
  target?: string,
  direction?: 'next' | 'previous',
) {
  if (locked.value) return;
  clearDetail();
  const e = detailEpoch;
  pid.value = p.id;
  if (p.id !== activePackage.value?.id) {
    versionHistory.value = [];
    versionCursor.value = undefined;
  }
  activePackage.value = p;
  versionsLoading.value = true;
  try {
    const page = await api.versions(p.id, target);
    if (alive && e === detailEpoch) {
      versions.value = page.items.filter((v) => v.kind === kind.value);
      versionNext.value = page.nextCursor;
      if (direction === 'next') versionHistory.value.push(versionCursor.value);
      if (direction === 'previous') versionHistory.value.pop();
      versionCursor.value = target;
    }
  } catch (e) {
    if (alive) error.value = failure(e);
  } finally {
    if (alive) versionsLoading.value = false;
  }
}
async function resumeDraft(v: CatalogVersion) {
  await inspect(v);
  await nextTick();
  if (selected.value?.id === v.id)
    detailPanel.value?.scrollIntoView?.({ block: 'start' });
}
async function inspect(
  v: CatalogVersion,
  r?: CatalogReview,
  refreshed = false,
) {
  if (locked.value) return;
  clearDetail();
  const e = detailEpoch;
  error.value = '';
  reason.value = '';
  try {
    const reviewId =
      r?.reviewId ??
      (props.phase === 'published' &&
      v.state === 'approved' &&
      can('resource.versions.review')
        ? v.reviewId
        : undefined);
    const evidence = reviewId ? await api.review(reviewId) : undefined;
    // Unpublished member reads are intentionally author-only. Reviewers use
    // the authorized admin evidence; approved publication rows are snapshots.
    const version = evidence
      ? {
          data: evidence.data.version,
          etag: catalogRevisionEtag(evidence.data.version.revision),
        }
      : props.phase === 'published' &&
          (v.state === 'approved' ||
            refreshed ||
            !can('resource.packages.read'))
        ? { data: v, etag: catalogRevisionEtag(v.revision) }
        : await api.version(v.packageId, v.id);
    if (!alive || e !== detailEpoch) return;
    if (
      version.data.kind !== kind.value ||
      version.data.manifest.kind !== kind.value ||
      version.data.id !== v.id ||
      version.data.packageId !== v.packageId ||
      (evidence &&
        (evidence.data.reviewId !== reviewId ||
          version.data.revision !== v.revision ||
          version.data.digest !== v.digest))
    )
      throw new Error('Stale evidence');
    selected.value = version.data;
    versionEtag.value = version.etag;
    review.value = evidence?.data;
    reviewEtag.value = evidence?.etag ?? null;
    risk.value = riskOptions(
      evidence?.data ?? ({ version: version.data } as CatalogReview),
    )[0]!;
  } catch (err) {
    if (alive && e === detailEpoch) error.value = failure(err);
  }
}
function prepare(
  label: string,
  run: () => Promise<unknown>,
  raisesRisk = false,
) {
  if (locked.value) return;
  pending.value = { label, run, raisesRisk, at: Date.now(), started: false };
  confirming.value = true;
}
async function execute() {
  const intent = pending.value;
  if (!intent || busy.value) return;
  if (Date.now() - intent.at >= 86400000) {
    pending.value = undefined;
    confirming.value = false;
    clearDetail();
    error.value = t('expired');
    return;
  }
  busy.value = true;
  confirming.value = false;
  intent.started = true;
  notice.value = '';
  try {
    const result = await intent.run();
    if (!alive) return;
    pending.value = undefined;
    notice.value = t(
      intent.raisesRisk
        ? 'riskRaised'
        : props.phase === 'distribution'
          ? 'accepted'
          : 'saved',
    );
    busy.value = false;
    const refresh = epoch + 1;
    await load(cursor.value);
    if (!alive || epoch !== refresh) return;
    if (error.value) {
      notice.value = t('savedRefreshFailed');
      return;
    }
    if (!result || typeof result !== 'object') return;
    // Signed versions also have reviewId. Never treat their version string
    // as the embedded version object of a review.
    if ('manifest' in result) {
      const version = result as CatalogVersion;
      if (props.phase === 'published') {
        const current = versions.value.find(
          (v) =>
            v.id === version.id &&
            v.packageId === version.packageId &&
            v.revision === version.revision &&
            v.state === version.state &&
            v.digest === version.digest,
        );
        if (current) await inspect(current, undefined, true);
      } else await inspect(version);
    } else if ('reviewId' in result && 'version' in result) {
      const r = result as CatalogReview;
      if (can('resource.versions.review')) await inspect(r.version, r);
      else if (props.phase === 'directory') await inspect(r.version);
    } else if ('ownerId' in result && 'kind' in result)
      await openPackage(result as CatalogPackage);
    if (alive && epoch === refresh && error.value)
      notice.value = t('savedRefreshFailed');
  } catch (e) {
    if (!alive) return;
    error.value = failure(e);
    if (
      isApiError(e) &&
      e.status >= 400 &&
      e.status < 500 &&
      e.status !== 408 &&
      e.problem.code !== 'iam.step_up_required'
    ) {
      pending.value = undefined;
      clearDetail();
    }
  } finally {
    if (alive) busy.value = false;
  }
}
function decide(decision: 'approve' | 'reject') {
  const r = review.value,
    etag = reviewEtag.value,
    why = reason.value.trim();
  if (
    !r ||
    author.value ||
    !why ||
    !strongEtag(etag) ||
    !can('resource.versions.review') ||
    (role.value === 'security' && !can('resource.versions.security_review')) ||
    r.status !== 'pending' ||
    !riskOptions(r).includes(risk.value) ||
    (decision === 'reject' && raisesRisk.value)
  )
    return;
  const body = {
      decision,
      reason: why,
      role: role.value,
      riskLevel: risk.value,
      ...(decision === 'approve' && !raisesRisk.value
        ? { categoryIds: [...categoryIds.value] }
        : {}),
      versionRevision: r.version.revision,
      digest: r.version.digest,
    },
    key = catalogKey();
  prepare(
    `${raisesRisk.value ? riskAction.value : t(decision)} · ${r.version.manifest.name} ${r.version.version} · ${why}`,
    () => api.decide(r.reviewId, body, etag, key),
    raisesRisk.value,
  );
}
function versionAction(
  mode: 'submit' | 'publish' | 'republish' | 'withdrawn' | 'malicious',
) {
  const v = selected.value,
    etag = versionEtag.value,
    why = reason.value.trim();
  if (!v || !why || !strongEtag(etag)) return;
  if (mode === 'publish' && (!ready.value || !can('resource.versions.publish')))
    return;
  if (
    mode === 'republish' &&
    (!['deprecated', 'withdrawn'].includes(v.state) ||
      !can('resource.versions.publish'))
  )
    return;
  if (
    mode === 'submit' &&
    (!can('resource.versions.submit') || v.state !== 'draft')
  )
    return;
  if (
    (mode === 'withdrawn' || mode === 'malicious') &&
    !can('resource.versions.publish')
  )
    return;
  const key = catalogKey();
  prepare(
    `${t(mode === 'withdrawn' ? 'withdraw' : mode === 'malicious' ? 'revoke' : mode)} · ${v.manifest.name} ${v.version} · ${why}`,
    () =>
      mode === 'publish' || mode === 'republish'
        ? api.publish(v.packageId, v.id, why, etag, key)
        : mode === 'submit'
          ? api.submit(v.packageId, v.id, why, etag, key)
          : api.withdraw(v.packageId, v.id, mode, why, etag, key),
  );
}
async function preview(compare = false, targetVersionId?: string) {
  const v = selected.value;
  if (!v || locked.value) return;
  const e = detailEpoch;
  const reqEpoch = compare ? ++compareEpoch : ++previewEpoch;
  const isCurrent = () =>
    alive &&
    e === detailEpoch &&
    (compare ? reqEpoch === compareEpoch : reqEpoch === previewEpoch);
  previewError.value = '';
  try {
    if (compare && !files.value.length) {
      const currEpoch = ++previewEpoch;
      const currPayload = v.manifest.artifacts.find(
        (a) => a.role === 'payload',
      );
      if (currPayload) {
        const currResp = await api.artifact(v.packageId, v.id, currPayload.id);
        const currMeta = await archivePreviewWithMeta(
          currResp,
          v.kind === 'plugin' ? 'plugin' : 'skill',
        );
        if (alive && e === detailEpoch && currEpoch === previewEpoch) {
          files.value = currMeta.files;
          currentTruncated.value = currMeta.truncated;
        }
      }
    }
    const compareId = (targetVersionId ?? comparison.value).trim();
    const value = compare
      ? (await api.version(v.packageId, compareId)).data
      : v;
    if (
      !['skill', 'plugin'].includes(value.kind) ||
      value.kind !== v.kind ||
      value.packageId !== v.packageId
    )
      throw new Error('Invalid comparison');
    const payload = value.manifest.artifacts.find((a) => a.role === 'payload');
    if (!payload) throw new Error('Missing payload');
    const resp = await api.artifact(value.packageId, value.id, payload.id);
    const meta = await archivePreviewWithMeta(
      resp,
      value.kind === 'plugin' ? 'plugin' : 'skill',
    );
    const result = meta.files;
    const truncated = meta.truncated;
    if (isCurrent()) {
      if (compare) {
        previous.value = result;
        previousVersion.value = value;
        previousTruncated.value = truncated;
        comparison.value = compareId;
      } else {
        files.value = result;
        currentTruncated.value = truncated;
      }
    }
  } catch (err) {
    if (isCurrent())
      previewError.value = resourceOperationError(err, t, t('previewFailed'));
  }
}
async function verify() {
  try {
    await requestStepUp();
    verifyNeeded.value = false;
  } catch (e) {
    error.value = failure(e);
  }
}
watch(
  () => [props.phase, kind.value, router?.currentRoute.value.query.state],
  () => {
    ++upgradeEpoch;
    notice.value = '';
    upgradeTarget.value = undefined;
    resetFilters();
    const state = router?.currentRoute.value.query.state;
    if (typeof state === 'string' && statusOptions.value.includes(state)) {
      statusFilter.value = applied.value.state = state;
    }
    cursor.value = undefined;
    history.value = [];
    void load();
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  alive = false;
  ++epoch;
  ++detailEpoch;
  ++upgradeEpoch;
  pending.value = undefined;
});
</script>
<template>
  <section class="resource-page catalog-page">
    <p v-if="notice" role="status">{{ notice }}</p>
    <p v-if="error && can(permission)" role="alert">
      {{ error }}
    </p>
    <button v-if="verifyNeeded" @click="verify">{{ t('stepup') }}</button>
    <p v-if="pending?.started && !busy" role="status">
      {{ t('uncertain') }}
      <button @click="confirming = true">{{ t('retry') }}</button>
    </p>
    <template v-if="can(permission)">
      <AdminDialog
        :open="
          uploadOpen && phase === 'directory' && can('resource.packages.upload')
        "
        :title="
          t('uploadTitle', {
            kind: t(kind === 'plugin' ? 'plugin' : 'skill'),
          })
        "
        :locked="uploadLocked"
        width="min(760px, 94vw)"
        @close="closeUpload"
      >
        <ResourceUploadPanel
          :key="(upgradeTarget?.packageId || 'new') + kind"
          :kind="kind"
          :author="member?.member.displayName || ''"
          :can-submit="can('resource.versions.submit')"
          :disabled="busy || !!pending || loading"
          :upgrade-target="upgradeTarget"
          @locked="uploadLocked = $event"
          @cancel-upgrade="cancelUpgrade"
          @completed="
            closeUpload();
            load(cursor);
          "
          @resume-draft="
            closeUpload();
            resumeDraft($event);
          "
        />
      </AdminDialog>
      <header class="resource-phase-toolbar">
        <div class="resource-phase-toolbar__left">
          <div class="org-segmented" role="tablist" :aria-label="t(kind)">
            <RouterLink
              v-for="p in visiblePhases"
              :key="p"
              :to="phaseTo(p)"
              class="org-segmented__link"
              role="tab"
              :aria-selected="phase === p"
              :aria-current="phase === p ? 'page' : undefined"
            >
              {{ t(p === 'published' ? 'publishTab' : p) }}
            </RouterLink>
          </div>
          <HintTrigger :label="locale === 'en' ? 'Workflow notes' : '流程说明'">
            <p>{{ t(kind === 'plugin' ? 'pluginIntro' : 'skillIntro') }}</p>
            <p>{{ t(phase + 'Intro') }} {{ t('workflowIntro') }}</p>
          </HintTrigger>
        </div>
        <div
          v-if="phase !== 'distribution'"
          class="resource-phase-toolbar__actions"
        >
          <label
            v-if="phase === 'directory'"
            class="resource-attr"
            style="display: inline-flex; align-items: center; gap: 6px"
          >
            <input
              v-model="showArchived"
              type="checkbox"
              data-testid="catalog-show-archived"
              :disabled="loading || locked"
              @change="applyFilters()"
            />
            {{ t('showArchived') }}
          </label>
          <ElButton
            :disabled="loading || locked"
            :loading="loading && listCount > 0"
            @click="load(cursor)"
          >
            <AdminRefreshIcon v-if="!(loading && listCount > 0)" />
            {{ t('refresh') }}
          </ElButton>
          <ElButton
            v-if="phase === 'directory' && can('resource.packages.upload')"
            type="primary"
            :disabled="loading || locked"
            @click="openUpload"
          >
            <svg
              viewBox="0 0 16 16"
              width="14"
              height="14"
              aria-hidden="true"
              fill="none"
              style="margin-right: 6px"
            >
              <path
                d="M8 11.5V3.5M8 3.5 5 6.5M8 3.5l3 3M3 12.5h10"
                stroke="currentColor"
                stroke-width="1.4"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
            {{
              t('uploadAction', {
                kind: t(kind === 'plugin' ? 'plugin' : 'skill'),
              })
            }}
          </ElButton>
        </div>
      </header>

      <form
        v-if="phase !== 'distribution' && can(permission)"
        class="resource-catalog-filter"
        @submit.prevent="applyFilters()"
      >
        <ElInput
          v-model="keyword"
          clearable
          maxlength="200"
          :placeholder="t('catalogKeyword')"
          :aria-label="t('catalogKeyword')"
          :disabled="locked"
          @clear="applyFilters()"
        />
        <ElSelect
          v-model="statusFilter"
          clearable
          :placeholder="t('allStates')"
          :aria-label="t('status')"
          :disabled="locked"
          @change="applyFilters()"
        >
          <ElOption
            v-for="state in statusOptions"
            :key="state"
            :value="state"
            :label="t(state)"
          />
        </ElSelect>
        <ElButton
          native-type="submit"
          type="primary"
          :disabled="locked"
          :loading="loading && filtering"
          >{{ t('applyFilter') }}</ElButton
        >
        <ElButton :disabled="locked" @click="applyFilters(true)">{{
          t('resetFilter')
        }}</ElButton>
      </form>
      <ResourceAssignments
        v-if="phase === 'distribution'"
        :kind="kind"
        :member="member"
        :disabled="busy || !!pending || loading"
        @locked="distributionLocked = $event"
      />

      <AdminAsyncState v-else-if="firstLoad" state="loading" :rows="5" />
      <AdminAsyncState
        v-else-if="error && listCount === 0"
        state="error"
        :message="error"
        :retry-label="t('retryAction')"
        @retry="load()"
      />
      <div v-else-if="phase === 'directory'" class="resource-table-shell">
        <ElTable
          :data="pageRows(packages)"
          class="org-data-table"
          :empty-text="
            filtering
              ? t('noMatches')
              : t(kind === 'plugin' ? 'emptyPlugin' : 'emptySkill')
          "
        >
          <ElTableColumn :label="t('name')" min-width="260">
            <template #default="{ row }">
              <ResourceNameCell
                :kind="kind"
                :name="row.name"
                :description="
                  pickResourceText(row.latestVersion?.description, locale) ||
                  pickResourceText(row.market?.description, locale) ||
                  t(
                    row.latestVersion || row.market
                      ? 'noDescription'
                      : 'noVersion',
                  )
                "
                :disabled="locked"
                @open="goPackageDetail(row as CatalogPackage)"
              />
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('latestVersionCol')" min-width="150">
            <template #default="{ row }">
              <div class="resource-version-cell">
                <span class="resource-version-cell__ver">
                  {{
                    row.latestVersion ? `v${row.latestVersion.version}` : '—'
                  }}
                </span>
                <AdminStatus
                  v-if="row.latestVersion"
                  :label="t(row.latestVersion.state)"
                  :tone="stateTone(row.latestVersion.state)"
                />
              </div>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('publishedVersionCol')" width="120">
            <template #default="{ row }">
              <template
                v-if="
                  row.latestVersion?.publishedVersion || row.market?.version
                "
              >
                v{{
                  row.latestVersion?.publishedVersion || row.market?.version
                }}
              </template>
              <span v-else class="resource-attr">{{
                t('noPublishedVersion')
              }}</span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('submitter')" min-width="140">
            <template #default="{ row }">
              <div class="resource-version-cell">
                <span>{{
                  row.latestVersion || row.market
                    ? personPrimary(
                        row.latestVersion?.authorName ?? row.market?.authorName,
                      )
                    : '—'
                }}</span>
                <span
                  v-if="
                    personSecondary(
                      row.latestVersion?.authorDepartment ??
                        row.market?.authorDepartment,
                    )
                  "
                  class="resource-attr"
                  >{{
                    personSecondary(
                      row.latestVersion?.authorDepartment ??
                        row.market?.authorDepartment,
                    )
                  }}</span
                >
              </div>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('visibility')" width="100">
            <template #default="{ row }">
              <span class="resource-attr">{{ t(row.visibility) }}</span>
            </template>
          </ElTableColumn>
          <ElTableColumn
            :label="t('actionsCol')"
            width="88"
            align="right"
            class-name="org-col-nowrap"
          >
            <template #default="{ row }">
              <div class="resource-row-actions">
                <ElDropdown
                  v-if="
                    can('resource.packages.upload') &&
                    row.ownerId === member?.member.id
                  "
                  trigger="click"
                  @command="
                    (cmd: string) => {
                      if (cmd === 'upgrade')
                        startUpgrade(row as CatalogPackage);
                    }
                  "
                >
                  <ElButton
                    size="small"
                    text
                    data-testid="catalog-upgrade"
                    :disabled="locked"
                    :aria-label="t('moreActions')"
                  >
                    ···
                  </ElButton>
                  <template #dropdown>
                    <ElDropdownMenu>
                      <ElDropdownItem command="upgrade">{{
                        t('upgradeAction')
                      }}</ElDropdownItem>
                    </ElDropdownMenu>
                  </template>
                </ElDropdown>
              </div>
            </template>
          </ElTableColumn>
        </ElTable>
        <AdminPagination
          :loading="locked || loading"
          :can-previous="pageIndex > 1"
          :can-next="canNext"
          :total="total"
          :item-count="pageRows(packages).length"
          :page="pageIndex"
          :page-size="pageSize"
          :page-size-options="[10, 20, 50, 100]"
          :summary="
            t('pageItems', { count: String(pageRows(packages).length) })
          "
          :page-size-label="t('pageSize')"
          :page-label="t('pageNumber', { page: String(pageIndex) })"
          :previous-label="t('previous')"
          :next-label="t('next')"
          @previous="turnPage('previous')"
          @next="turnPage('next')"
          @update:page-size="changePageSize"
        />
      </div>

      <div v-else-if="phase === 'review'" class="resource-table-shell">
        <ElTable
          :data="pageRows(reviews)"
          class="org-data-table"
          :empty-text="
            loading || error
              ? ' '
              : filtering
                ? t('noMatches')
                : t('emptyReview')
          "
        >
          <ElTableColumn :label="t('name')" min-width="240">
            <template #default="{ row }">
              <ResourceNameCell
                :kind="kind"
                :name="row.version.manifest.name"
                :description="
                  pickResourceText(row.version.manifest.description, locale) ||
                  t('noDescription')
                "
                :disabled="locked"
                button-test-id="catalog-review"
                @open="goReviewWorkbench(row as CatalogReview)"
              />
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('version')" width="140">
            <template #default="{ row }">
              <div class="resource-version-cell">
                <span>v{{ row.version.version }}</span>
                <span
                  v-if="row.previousPublishedVersion"
                  class="catalog-badge catalog-badge-upgrade"
                >
                  {{
                    t('upgradeBadge', { version: row.previousPublishedVersion })
                  }}
                </span>
              </div>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('submitter')" min-width="150">
            <template #default="{ row }">
              <div class="resource-version-cell">
                <span>{{
                  personPrimary(row.authorName ?? row.version.authorName)
                }}</span>
                <span
                  v-if="
                    personSecondary(
                      row.authorDepartment ?? row.version.authorDepartment,
                    )
                  "
                  class="resource-attr"
                  >{{
                    personSecondary(
                      row.authorDepartment ?? row.version.authorDepartment,
                    )
                  }}</span
                >
                <span v-if="row.submittedAt" class="resource-attr">{{
                  formatTime(row.submittedAt)
                }}</span>
              </div>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('reviewProgress')" min-width="180">
            <template #default="{ row }">
              <div class="resource-version-cell">
                <span class="resource-attr">{{
                  row.version.risk.level.toUpperCase()
                }}</span>
                <span>{{ progressLabel(row as CatalogReview) }}</span>
              </div>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('status')" width="120">
            <template #default="{ row }">
              <AdminStatus
                :label="t(row.status)"
                :tone="
                  stateTone(
                    row.status === 'pending' ? 'pending_review' : row.status,
                  )
                "
              />
            </template>
          </ElTableColumn>
        </ElTable>
        <AdminPagination
          :loading="locked || loading"
          :can-previous="pageIndex > 1"
          :can-next="canNext"
          :total="total"
          :item-count="pageRows(reviews).length"
          :page="pageIndex"
          :page-size="pageSize"
          :page-size-options="[10, 20, 50, 100]"
          :summary="t('pageItems', { count: String(pageRows(reviews).length) })"
          :page-size-label="t('pageSize')"
          :page-label="t('pageNumber', { page: String(pageIndex) })"
          :previous-label="t('previous')"
          :next-label="t('next')"
          @previous="turnPage('previous')"
          @next="turnPage('next')"
          @update:page-size="changePageSize"
        />
      </div>

      <div v-else-if="phase === 'published'" class="resource-table-shell">
        <ElTable
          :data="pageRows(versions)"
          class="org-data-table"
          :empty-text="
            loading || error
              ? ' '
              : filtering
                ? t('noMatches')
                : t('emptyPublished')
          "
        >
          <ElTableColumn :label="t('name')" min-width="240">
            <template #default="{ row }">
              <ResourceNameCell
                :kind="kind"
                :name="row.manifest.name"
                :description="
                  pickResourceText(row.manifest.description, locale) ||
                  t('noDescription')
                "
                :disabled="locked"
                button-test-id="catalog-version"
                @open="inspect(row as CatalogVersion)"
              />
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('version')" width="110">
            <template #default="{ row }">v{{ row.version }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('status')" min-width="180">
            <template #default="{ row }">
              <AdminStatus
                :label="
                  t(row.state === 'approved' ? 'approvalForRelease' : row.state)
                "
                :tone="stateTone(row.state)"
              />
            </template>
          </ElTableColumn>
        </ElTable>
        <AdminPagination
          :loading="locked || loading"
          :can-previous="pageIndex > 1"
          :can-next="canNext"
          :total="total"
          :item-count="pageRows(versions).length"
          :page="pageIndex"
          :page-size="pageSize"
          :page-size-options="[10, 20, 50, 100]"
          :summary="
            t('pageItems', { count: String(pageRows(versions).length) })
          "
          :page-size-label="t('pageSize')"
          :page-label="t('pageNumber', { page: String(pageIndex) })"
          :previous-label="t('previous')"
          :next-label="t('next')"
          @previous="turnPage('previous')"
          @next="turnPage('next')"
          @update:page-size="changePageSize"
        />
      </div>

      <article
        v-if="selected && phase !== 'review' && phase !== 'distribution'"
        ref="detailPanel"
        class="resource-workbench"
      >
        <div class="resource-workbench__materials">
          <header class="resource-detail-head">
            <div class="resource-detail-head__main">
              <span class="resource-detail-head__icon" aria-hidden="true">
                <svg
                  v-if="selected.kind === 'plugin'"
                  viewBox="0 0 20 20"
                  fill="none"
                >
                  <rect
                    x="3.5"
                    y="3.5"
                    width="13"
                    height="13"
                    rx="2.5"
                    stroke="currentColor"
                    stroke-width="1.4"
                  />
                  <path
                    d="M7 10h6M10 7v6"
                    stroke="currentColor"
                    stroke-width="1.4"
                    stroke-linecap="round"
                  />
                </svg>
                <svg v-else viewBox="0 0 20 20" fill="none">
                  <path
                    d="M5 4.5h7.2L15.5 8v7.5A1.5 1.5 0 0 1 14 17H5A1.5 1.5 0 0 1 3.5 15.5v-10A1.5 1.5 0 0 1 5 4.5Z"
                    stroke="currentColor"
                    stroke-width="1.4"
                    stroke-linejoin="round"
                  />
                </svg>
              </span>
              <div>
                <h2 class="resource-detail-head__title">
                  {{ selected.manifest.name }} · v{{ selected.version }}
                </h2>
                <div class="resource-detail-head__badges">
                  <span class="resource-attr">{{ t(selected.kind) }}</span>
                  <AdminStatus
                    :label="t(selected.state)"
                    :tone="stateTone(selected.state)"
                  />
                  <span class="resource-attr">{{
                    selected.risk.level.toUpperCase()
                  }}</span>
                  <span
                    v-if="review?.previousPublishedVersion"
                    data-testid="catalog-upgrade-badge"
                    class="catalog-badge catalog-badge-upgrade"
                  >
                    {{
                      t('upgradeBadge', {
                        version: review.previousPublishedVersion,
                      })
                    }}
                  </span>
                </div>
                <p
                  class="resource-detail-head__desc"
                  data-testid="catalog-description"
                >
                  {{
                    pickResourceText(selected.manifest.description, locale) ||
                    t('noDescription')
                  }}
                </p>
              </div>
            </div>
          </header>

          <dl class="resource-meta-grid" data-testid="catalog-meta">
            <div>
              <dt>{{ t('submitter') }}</dt>
              <dd>
                {{
                  formatPerson(
                    review?.authorName ?? selected.authorName,
                    review?.authorDepartment ?? selected.authorDepartment,
                    review?.authorId ?? selected.authorId,
                  )
                }}
              </dd>
            </div>
            <div>
              <dt>{{ t(review ? 'submittedAt' : 'createdAt') }}</dt>
              <dd>
                {{
                  review
                    ? review.submittedAt
                      ? formatTime(review.submittedAt)
                      : t('unknownTime')
                    : formatTime(selected.createdAt)
                }}
              </dd>
            </div>
            <div>
              <dt>{{ t('license') }}</dt>
              <dd>{{ selected.manifest.license || '—' }}</dd>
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
              <dt>{{ t('dshRange') }}</dt>
              <dd>
                {{
                  selected.manifest.kind === 'plugin'
                    ? (selected.manifest.plugin?.dshVersionRange ?? '—')
                    : selected.manifest.kind === 'skill'
                      ? (selected.manifest.skill?.dshVersionRange ?? '—')
                      : '—'
                }}
              </dd>
            </div>
            <template
              v-if="
                selected.manifest.kind === 'plugin' ||
                selected.manifest.kind === 'skill'
              "
            >
              <template
                v-for="language in ['zh-CN', 'en'] as const"
                :key="language"
              >
                <div v-if="selected.manifest.localizedTags">
                  <dt>
                    {{
                      t(
                        language === 'zh-CN'
                          ? 'functionalTagsZh'
                          : 'functionalTagsEn',
                      )
                    }}
                  </dt>
                  <dd>
                    {{ selected.manifest.localizedTags[language].join(' · ') }}
                  </dd>
                </div>
                <div v-if="selected.manifest.usage" class="resource-usage">
                  <dt>{{ t(language === 'zh-CN' ? 'usageZh' : 'usageEn') }}</dt>
                  <dd>{{ selected.manifest.usage[language] }}</dd>
                </div>
              </template>
            </template>
            <div>
              <dt>{{ t('risk') }}</dt>
              <dd>{{ selected.risk.level.toUpperCase() }}</dd>
            </div>
            <div>
              <dt>{{ t('riskFloor') }}</dt>
              <dd>{{ selected.risk.minimumLevel.toUpperCase() }}</dd>
            </div>
            <div>
              <dt>{{ t('requiredReviewers') }}</dt>
              <dd>
                {{ selected.risk.requiredReviewers }} /
                {{ selected.risk.requiredSecurityReviewers }}
              </dd>
            </div>
          </dl>

          <section
            v-if="selected.changeNotes"
            class="resource-content-block"
            data-testid="catalog-notes"
          >
            <h3>{{ t('changeNotes') }}</h3>
            <p>{{ selected.changeNotes }}</p>
          </section>
          <section v-if="review?.submitReason" class="resource-content-block">
            <h3>{{ t('submitReason') }}</h3>
            <p>{{ review.submitReason }}</p>
          </section>

          <section class="resource-content-block">
            <h3>{{ t('permissions') }}</h3>
            <ResourcePermissionView
              :permissions="selected.manifest.permissions"
            />
          </section>

          <section class="resource-content-block">
            <h3>{{ t('fileList') }}</h3>
            <div class="resource-versions-toolbar">
              <ElButton
                data-testid="catalog-preview-btn"
                :disabled="locked"
                @click="preview()"
              >
                {{
                  t(selected.kind === 'skill' ? 'preview' : 'previewArchive')
                }}
              </ElButton>
              <ElButton
                v-if="
                  !selected.filesRetired &&
                  selected.manifest.artifacts.length > 0
                "
                data-testid="catalog-download-archive"
                :disabled="locked || downloading"
                :loading="downloading"
                @click="downloadArchive(selected)"
              >
                {{ t(downloading ? 'downloadingArchive' : 'downloadArchive') }}
              </ElButton>
              <ElButton
                v-if="review?.previousPublishedVersionId"
                data-testid="catalog-compare-previous"
                :disabled="locked"
                @click="preview(true, review.previousPublishedVersionId)"
              >
                {{
                  t('comparePrevious', {
                    version: review.previousPublishedVersion,
                  })
                }}
              </ElButton>
            </div>
            <p class="resource-attr">{{ t('previewNote') }}</p>
            <p
              v-if="previewTruncated"
              role="alert"
              data-testid="preview-truncated"
            >
              {{ t('previewTruncated') }}
            </p>
            <p v-if="previewError" role="alert">{{ previewError }}</p>
            <section v-for="f in files" :key="f.path">
              <h3>{{ f.path }}</h3>
              <pre data-testid="skill-text">{{ f.text }}</pre>
            </section>
            <details class="resource-compare-advanced">
              <summary>{{ t('compareAdvanced') }}</summary>
              <div class="resource-versions-toolbar">
                <input
                  v-model="comparison"
                  data-testid="catalog-compare-id"
                  :disabled="locked"
                  :placeholder="t('before')"
                />
                <ElButton
                  data-testid="catalog-compare"
                  :disabled="locked || !comparison.trim()"
                  @click="preview(true)"
                >
                  {{ t('compare') }}
                </ElButton>
              </div>
            </details>
            <section v-if="permissionChanges" class="catalog-permission-diff">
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
            <section v-if="previous.length">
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
          </section>

          <details class="resource-content-block">
            <summary>{{ t('advanced') }}</summary>
            <p v-if="review">{{ t('reviewId') }}: {{ review.reviewId }}</p>
            <p>{{ t('packageId') }}: {{ selected.packageId }}</p>
            <p>{{ t('versionId') }}: {{ selected.id }}</p>
            <RouterLink
              v-if="phase === 'published' && can('audit.events.read')"
              :to="{
                path: '/audit',
                query: { action: 'resource.version.publish', q: selected.id },
              }"
              >{{
                locale === 'en' ? 'Publication audit' : '发布审计'
              }}</RouterLink
            >
            <p>{{ t('digest') }}: {{ selected.digest }}</p>
            <h3>{{ t('manifest') }}</h3>
            <pre>{{ JSON.stringify(selected.manifest, null, 2) }}</pre>
          </details>

          <section v-if="review" class="resource-content-block">
            <AdminEmptyState
              v-if="!review.decisions.length"
              :message="t('noDecisionsYet')"
            />
            <ul v-else class="resource-decision-list">
              <li v-for="(d, index) in review.decisions" :key="index">
                <strong>{{
                  formatPerson(
                    d.reviewerName,
                    d.reviewerDepartment,
                    d.reviewerId,
                  )
                }}</strong>
                · {{ t(d.role) }} · {{ t(d.decision) }} · {{ d.reason }}
                <small>{{ formatTime(d.createdAt) }}</small>
              </li>
            </ul>
          </section>
        </div>

        <aside class="resource-workbench__panel">
          <h3>{{ t('reviewDecision') }}</h3>
          <AdminStatus
            :label="t(selected.state)"
            :tone="stateTone(selected.state)"
          />
          <div v-if="reviewProgress" class="resource-progress">
            <div class="resource-progress__row">
              <span>{{ t('independentReview') }}</span>
              <strong
                >{{ reviewProgress.actual }}/{{
                  reviewProgress.required
                }}</strong
              >
            </div>
            <div class="resource-progress__row">
              <span>{{ t('securityReview') }}</span>
              <strong v-if="reviewProgress.secRequired"
                >{{ reviewProgress.secActual }}/{{
                  reviewProgress.secRequired
                }}</strong
              >
              <strong v-else>{{
                t('optionalSecurity', { secActual: reviewProgress.secActual })
              }}</strong>
            </div>
          </div>
          <p class="resource-attr">
            {{ t('risk') }}: {{ selected.risk.level.toUpperCase() }} ·
            {{ t('riskFloor') }}:
            {{ selected.risk.minimumLevel.toUpperCase() }}
          </p>
          <p
            v-if="approvalSnapshot && !author"
            :class="ready ? 'resource-attr' : 'resource-blocker'"
            role="status"
          >
            {{ t(ready ? 'approvalSnapshot' : 'incompleteApproval') }}
          </p>
          <p v-if="author && !published" class="resource-blocker" role="status">
            {{ t('authorCannotAct') }}
          </p>
          <p
            v-for="issue in published ? [] : uniquePublicationIssues"
            :key="issue.code + JSON.stringify(issue)"
            class="resource-blocker"
            role="status"
          >
            {{ t(issue.code, issue) }}
          </p>
          <div class="resource-workbench__actions">
            <template
              v-if="
                review &&
                can('resource.versions.review') &&
                review.status === 'pending' &&
                !author
              "
            >
              <ElButton
                type="primary"
                data-testid="catalog-approve"
                :disabled="locked || !strongEtag(reviewEtag)"
                @click="openDecisionDialog('approve')"
              >
                {{ t('approve') }}
              </ElButton>
              <ElButton
                :disabled="locked || !strongEtag(reviewEtag)"
                @click="openDecisionDialog('reject')"
              >
                {{ t('reject') }}
              </ElButton>
            </template>

            <ElButton
              v-if="
                (review || approvalSnapshot) &&
                !published &&
                can('resource.versions.publish')
              "
              type="primary"
              data-testid="catalog-publish"
              :disabled="locked || !ready || !strongEtag(versionEtag)"
              @click="openDecisionDialog('publish')"
            >
              {{ t('publish') }}
            </ElButton>
            <ElButton
              v-if="
                selected.state === 'draft' && can('resource.versions.submit')
              "
              :disabled="locked || !strongEtag(versionEtag)"
              @click="openDecisionDialog('submit')"
            >
              {{ t('submit') }}
            </ElButton>
            <template
              v-if="
                ['published', 'deprecated', 'withdrawn'].includes(
                  selected.state,
                ) && can('resource.versions.publish')
              "
            >
              <template
                v-if="
                  ['deprecated', 'withdrawn'].includes(selected.state) &&
                  !author &&
                  selected.authorId !== member?.member.id &&
                  !selected.filesRetired
                "
              >
                <p class="resource-attr">{{ t('republishNote') }}</p>
                <ElButton
                  type="primary"
                  data-testid="catalog-republish"
                  :disabled="locked || !strongEtag(versionEtag)"
                  @click="openDecisionDialog('republish')"
                >
                  {{ t('republish') }}
                </ElButton>
              </template>
              <p class="resource-attr">{{ t('withdrawNote') }}</p>
              <ElButton
                v-if="selected.state !== 'withdrawn'"
                :disabled="locked || !strongEtag(versionEtag)"
                @click="openDecisionDialog('withdraw')"
              >
                {{ t('withdraw') }}
              </ElButton>
              <p class="resource-blocker">{{ t('revokeNote') }}</p>
              <ElButton
                type="danger"
                :disabled="locked || !strongEtag(versionEtag)"
                @click="openDecisionDialog('revoke')"
              >
                {{ t('revoke') }}
              </ElButton>
            </template>
          </div>
        </aside>
      </article>

      <AdminDialog
        :open="!!decisionDialog"
        :title="
          decisionDialog === 'approve'
            ? t('approve')
            : decisionDialog === 'reject'
              ? t('reject')
              : decisionDialog === 'publish'
                ? t('publish')
                : decisionDialog === 'republish'
                  ? t('republish')
                  : decisionDialog === 'submit'
                    ? t('submit')
                    : decisionDialog === 'withdraw'
                      ? t('withdraw')
                      : t('revoke')
        "
        :locked="locked"
        width="min(480px, 94vw)"
        @close="closeDecisionDialog"
      >
        <form
          class="resource-decision-form"
          @submit.prevent="confirmDecisionDialog"
        >
          <p
            v-if="decisionDialog === 'reject'"
            class="resource-attr"
            data-testid="author-rejection-notice"
          >
            {{ t('rejectionSharedWithAuthor') }}
          </p>
          <label>
            {{ t('reason') }}
            <input
              v-model="reason"
              data-testid="catalog-reason"
              maxlength="1024"
              required
            />
          </label>
          <ReviewCategorySelector
            v-if="decisionDialog === 'approve' && review && !raisesRisk"
            :key="review.reviewId"
            v-model="categoryIds"
            :package-id="review.version.packageId"
            :inherited="review.categoryIds"
          />
          <template
            v-if="
              (decisionDialog === 'approve' || decisionDialog === 'reject') &&
              review
            "
          >
            <label>
              {{ t('role') }}
              <select v-model="role" data-testid="catalog-role">
                <option value="general">{{ t('general') }}</option>
                <option
                  v-if="can('resource.versions.security_review')"
                  value="security"
                >
                  {{ t('security') }}
                </option>
              </select>
            </label>
            <label v-if="decisionDialog === 'approve'">
              {{ t('riskLevelField') }}
              <select v-model="risk" data-testid="catalog-risk">
                <option v-for="r in riskOptions(review)" :key="r" :value="r">
                  {{ r.toUpperCase() }}
                </option>
              </select>
            </label>
            <p
              v-if="decisionDialog === 'approve' && raisesRisk"
              class="resource-attr"
              role="status"
            >
              {{ t('raiseRiskHint') }}
            </p>
          </template>
          <div class="resource-workbench__actions">
            <ElButton @click="closeDecisionDialog">{{ t('cancel') }}</ElButton>
            <ElButton
              type="primary"
              native-type="submit"
              :disabled="
                decisionDialog === 'approve' &&
                !raisesRisk &&
                !categoryIds.length
              "
              >{{
                decisionDialog === 'approve'
                  ? raisesRisk
                    ? riskAction
                    : t('approve')
                  : decisionDialog === 'reject'
                    ? t('reject')
                    : decisionDialog === 'publish'
                      ? t('publish')
                      : decisionDialog === 'republish'
                        ? t('republish')
                        : decisionDialog === 'submit'
                          ? t('submit')
                          : decisionDialog === 'withdraw'
                            ? t('withdraw')
                            : t('revoke')
              }}</ElButton
            >
          </div>
        </form>
      </AdminDialog>
    </template>
    <AdminAsyncState v-else-if="error" state="forbidden" :message="error" />
    <ActionConfirm
      v-if="confirming"
      :message="pending?.label"
      :busy="busy"
      @confirm="execute"
      @cancel="
        confirming = false;
        !pending?.started && (pending = undefined);
      "
    />
  </section>
</template>
<style scoped>
.catalog-page :deep(.market-form fieldset),
.catalog-page :deep(.catalog-detail > fieldset) {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px 24px;
}
.catalog-page :deep(.market-form fieldset > label),
.catalog-page :deep(.catalog-detail > fieldset > label) {
  display: flex;
  margin: 0;
}
.catalog-page :deep(.market-form fieldset > button) {
  justify-self: start;
  align-self: end;
}
@media (max-width: 700px) {
  .catalog-page :deep(.market-form fieldset),
  .catalog-page :deep(.catalog-detail > fieldset) {
    grid-template-columns: 1fr;
  }
}

.catalog-badge {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 6px;
  font-size: 12px;
  border: 1px solid var(--auriga-border-strong);
  background: var(--auriga-field-bg);
  color: var(--auriga-text);
}
.catalog-badge-upgrade {
  border-color: var(--auriga-accent);
  color: var(--auriga-accent);
  background: var(--admin-blue-soft);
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
.resource-decision-form input,
.resource-decision-form select {
  font: inherit;
  color: var(--auriga-text);
  background: var(--auriga-field-bg);
  border: 1px solid var(--auriga-border-strong);
  border-radius: 6px;
  padding: 8px 10px;
  min-height: 36px;
}
.resource-compare-advanced {
  margin-top: 12px;
}
.resource-compare-advanced summary {
  cursor: pointer;
  color: var(--auriga-muted);
  font-size: 13px;
}
.catalog-page :deep([role='alert']) {
  color: var(--auriga-danger);
}
.catalog-page :deep(pre) {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 360px;
  overflow: auto;
  padding: 12px;
  background: var(--admin-soft);
  border-radius: 8px;
}
.resource-usage dd {
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
</style>
