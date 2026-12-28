<script setup lang="ts">
/* global HTMLElement */
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute } from 'vue-router';
import { ElButton } from 'element-plus';
import { isApiError, pickResourceText } from '@auriga/shared';
import { adminApi } from '../../admin/api';
import {
  resourceCatalogApi as api,
  catalogKey,
  catalogRevisionEtag,
  downloadCatalogArchive,
  type CatalogReview,
  type CatalogVersion,
} from '../../admin/resourceCatalogApi';
import {
  publicationReady,
  publicationBlockers,
  riskOptions,
  reviewStats,
  textDiff,
} from '../../admin/resourceCatalogPolicy';
import {
  archivePreviewWithMeta,
  type PreviewFile,
} from '../../admin/resourceSkillPreview';
import { catalogMessages } from '../../admin/resourceCatalogMessages';
import { resourceOperationError } from '../../admin/resourceOperationError';
import { strongEtag } from '../../admin/etag';
import { requestStepUp } from '../../admin/stepUp';
import ActionConfirm from '../../admin/ActionConfirm.vue';
import ReviewCategorySelector from './ReviewCategorySelector.vue';
import AdminDialog from '../../admin/AdminDialog.vue';
import AdminStatus from '../../admin/ui/AdminStatus.vue';
import AdminEmptyState from '../../admin/ui/AdminEmptyState.vue';
import AdminAsyncState from '../../admin/ui/AdminAsyncState.vue';
import ResourcePermissionView from '../../admin/ui/ResourcePermissionView.vue';
import '../../admin/org-module.css';
import '../../admin/resource-module.css';

const props = defineProps<{
  kind: 'plugin' | 'skill';
  reviewId: string;
}>();

const route = useRoute();
const { t, locale } = useI18n({
  useScope: 'local',
  messages: catalogMessages,
});

const member = shallowRef<Awaited<ReturnType<typeof adminApi.membership>>>();
const review = shallowRef<CatalogReview>();
const selected = shallowRef<CatalogVersion>();
const reviewEtag = ref<string | null>(null);
const versionEtag = ref<string | null>(null);
const loading = ref(false);
const busy = ref(false);
const error = ref('');
const notice = ref('');
const verifyNeeded = ref(false);
const reason = ref('');
const role = ref<'general' | 'security'>('general');
const risk = ref<'r1' | 'r2' | 'r3'>('r1');
const categoryIds = ref<string[]>([]);
const decisionDialog = ref<
  'approve' | 'reject' | 'publish' | 'withdraw' | 'revoke' | null
>(null);
const files = shallowRef<PreviewFile[]>([]);
const previous = shallowRef<PreviewFile[]>([]);
const previousVersion = shallowRef<CatalogVersion>();
const previewError = ref('');
const downloading = ref(false);
const comparison = ref('');
const confirming = ref(false);
const pending = ref<{
  label: string;
  started?: boolean;
  run: () => Promise<unknown>;
  raisesRisk: boolean;
}>();
const actionLocked = computed(
  () => busy.value || !!pending.value || loading.value,
);
let alive = true;
let epoch = 0;

const listPath = computed(() => {
  const base =
    props.kind === 'skill'
      ? '/resources/skills/review'
      : '/resources/plugins/review';
  const query: Record<string, string> = {};
  if (typeof route.query.cursor === 'string' && route.query.cursor)
    query.cursor = route.query.cursor;
  if (typeof route.query.page === 'string' && route.query.page)
    query.page = route.query.page;
  return { path: base, query };
});

const author = computed(
  () => !!review.value && review.value.authorId === member.value?.member.id,
);
const ready = computed(
  () =>
    !!review.value &&
    publicationReady(review.value, member.value?.member.id ?? ''),
);
const publicationIssues = computed(() =>
  review.value
    ? publicationBlockers(review.value, member.value?.member.id ?? '')
    : [],
);
const uniquePublicationIssues = computed(() => {
  const seen = new Set<string>();
  return publicationIssues.value.filter((issue) => {
    if (author.value && issue.code === 'author') return false;
    const key = `${issue.code}:${issue.actual ?? ''}:${issue.required ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
});
const publishChecks = computed(() => {
  const issues = uniquePublicationIssues.value;
  const byCode = new Map(issues.map((i) => [i.code, i]));
  const rows: {
    code: string;
    ok: boolean;
    label: string;
  }[] = [
    {
      code: 'awaitingApproval',
      ok: !byCode.has('awaitingApproval'),
      label: byCode.has('awaitingApproval')
        ? t('awaitingApproval')
        : t('conditionAwaitingApprovalOk'),
    },
    {
      code: 'hasRejection',
      ok: !byCode.has('hasRejection'),
      label: byCode.has('hasRejection')
        ? t('hasRejection')
        : t('conditionRejectionOk'),
    },
  ];
  const reviewers = byCode.get('missingReviewers');
  rows.push({
    code: 'missingReviewers',
    ok: !reviewers,
    label: reviewers
      ? t('missingReviewers', reviewers)
      : t('conditionReviewersOk'),
  });
  const security = byCode.get('missingSecurity');
  rows.push({
    code: 'missingSecurity',
    ok: !security,
    label: security ? t('missingSecurity', security) : t('conditionSecurityOk'),
  });
  return rows;
});
const reviewProgress = computed(() =>
  review.value ? reviewStats(review.value) : undefined,
);
const published = computed(() => review.value?.version.state === 'published');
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

function can(permission: string) {
  return !!member.value?.permissions.includes(permission);
}
async function downloadArchive() {
  if (!selected.value || downloading.value) return;
  downloading.value = true;
  previewError.value = '';
  try {
    await downloadCatalogArchive(selected.value);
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
function failure(e: unknown) {
  if (isApiError(e) && e.problem.code === 'iam.step_up_required') {
    verifyNeeded.value = true;
    return resourceOperationError(e, t, t('stepup'));
  }
  return resourceOperationError(e, t);
}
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
function formatTime(iso?: string) {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}
function progressPct(actual: number, required: number) {
  if (required <= 0) return 100;
  return Math.min(100, Math.round((actual / required) * 100));
}

async function loadReview(refreshMembership = false) {
  const e = ++epoch;
  loading.value = true;
  error.value = '';
  // A completed write or conflict invalidates the old vote and signing controls
  // even when the replacement snapshot cannot be fetched.
  review.value = undefined;
  selected.value = undefined;
  reviewEtag.value = null;
  versionEtag.value = null;
  try {
    if (refreshMembership) {
      member.value = undefined;
      const current = await adminApi.membership();
      if (!alive || e !== epoch) return;
      member.value = current;
    }
    if (!can('resource.versions.review')) {
      error.value = t('forbidden');
      return;
    }
    const result = await api.review(props.reviewId);
    if (!alive || e !== epoch) return;
    if (result.data.version.kind !== props.kind) {
      error.value = t('forbidden');
      return;
    }
    review.value = result.data;
    selected.value = result.data.version;
    reviewEtag.value = result.etag;
    versionEtag.value = catalogRevisionEtag(result.data.version.revision);
    const options = riskOptions(result.data);
    if (options.length) risk.value = options[0];
  } catch (err) {
    if (alive && e === epoch) error.value = failure(err);
  } finally {
    if (alive && e === epoch) loading.value = false;
  }
}

async function preview(compare = false, baseId?: string) {
  const v = selected.value;
  const reviewId = props.reviewId;
  const e = epoch;
  if (!v) return;
  previewError.value = '';
  try {
    if (!files.value.length) {
      const payload = v.manifest.artifacts.find((a) => a.role === 'payload');
      if (!payload) throw new Error('missing');
      const resp = await api.artifact(v.packageId, v.id, payload.id);
      const meta = await archivePreviewWithMeta(
        resp,
        v.kind === 'plugin' ? 'plugin' : 'skill',
      );
      if (
        !alive ||
        e !== epoch ||
        props.reviewId !== reviewId ||
        selected.value?.id !== v.id
      )
        return;
      files.value = meta.files;
    }
    if (!compare) return;
    const id = (baseId || comparison.value).trim();
    if (!id) return;
    const base = (await api.version(v.packageId, id)).data;
    const payload = base.manifest.artifacts.find((a) => a.role === 'payload');
    if (!payload) throw new Error('missing');
    const resp = await api.artifact(base.packageId, base.id, payload.id);
    const meta = await archivePreviewWithMeta(
      resp,
      base.kind === 'plugin' ? 'plugin' : 'skill',
    );
    if (
      !alive ||
      e !== epoch ||
      props.reviewId !== reviewId ||
      selected.value?.id !== v.id
    )
      return;
    previous.value = meta.files;
    previousVersion.value = base;
  } catch (err) {
    if (alive && e === epoch && props.reviewId === reviewId)
      previewError.value = resourceOperationError(err, t, t('filesFailed'));
  }
}

function prepare(
  label: string,
  run: () => Promise<unknown>,
  raisesRisk = false,
) {
  pending.value = { label, run, raisesRisk };
  confirming.value = true;
}
async function execute() {
  const job = pending.value;
  if (!job || busy.value) return;
  busy.value = true;
  confirming.value = false;
  job.started = true;
  notice.value = '';
  try {
    await job.run();
    if (!alive || pending.value !== job) return;
    notice.value = t(job.raisesRisk ? 'riskRaised' : 'saved');
    pending.value = undefined;
    reason.value = '';
    await loadReview();
    if (alive && error.value) notice.value = t('savedRefreshFailed');
  } catch (e) {
    if (!alive || pending.value !== job) return;
    const message = failure(e);
    error.value = message;
    // A definite refusal can be corrected. Keep the original key for
    // step-up and unconfirmed writes (including a request timeout).
    if (
      isApiError(e) &&
      e.status >= 400 &&
      e.status < 500 &&
      e.status !== 408 &&
      e.problem.code !== 'iam.step_up_required'
    ) {
      pending.value = undefined;
      if ([401, 403, 409, 412].includes(e.status)) {
        const refreshing = epoch + 1;
        await loadReview(e.status === 401 || e.status === 403);
        if (alive && refreshing === epoch && !error.value)
          error.value = message;
      }
    }
  } finally {
    if (alive) busy.value = false;
  }
}
const raisesRisk = computed(
  () => !!review.value && risk.value !== review.value.version.risk.level,
);
const riskAction = computed(() =>
  t('raiseRisk', { level: risk.value.toUpperCase() }),
);
function openDecisionDialog(
  kind: 'approve' | 'reject' | 'publish' | 'withdraw' | 'revoke',
) {
  if (actionLocked.value) return;
  reason.value = '';
  if (review.value)
    risk.value =
      riskOptions(review.value)[0] ?? review.value.version.risk.level;
  categoryIds.value = [];
  role.value = 'general';
  decisionDialog.value = kind;
}
function closeDecisionDialog() {
  if (busy.value) return;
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
  decisionDialog.value = null;
  if (kind === 'approve' || kind === 'reject') decide(kind);
  else if (kind === 'publish') versionAction('publish');
  else if (kind === 'withdraw') versionAction('withdrawn');
  else versionAction('malicious');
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
  };
  const key = catalogKey();
  prepare(
    `${raisesRisk.value ? riskAction.value : t(decision)} · ${r.version.manifest.name} ${r.version.version} · ${why}`,
    () => api.decide(r.reviewId, body, etag, key),
    raisesRisk.value,
  );
}
function versionAction(mode: 'publish' | 'withdrawn' | 'malicious') {
  const v = selected.value,
    etag = versionEtag.value,
    why = reason.value.trim();
  if (!v || !why || !strongEtag(etag)) return;
  if (mode === 'publish' && (!ready.value || !can('resource.versions.publish')))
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
      mode === 'publish'
        ? api.publish(v.packageId, v.id, why, etag, key)
        : api.withdraw(v.packageId, v.id, mode, why, etag, key),
  );
}
async function verify() {
  try {
    await requestStepUp();
    verifyNeeded.value = false;
    if (pending.value) confirming.value = true;
  } catch (e) {
    error.value = failure(e);
  }
}

watch(
  () => [props.reviewId, props.kind] as const,
  async () => {
    ++epoch;
    decisionDialog.value = null;
    categoryIds.value = [];
    confirming.value = false;
    pending.value = undefined;
    reason.value = '';
    notice.value = '';
    review.value = undefined;
    selected.value = undefined;
    files.value = [];
    previous.value = [];
    previousVersion.value = undefined;
    previewError.value = '';
    verifyNeeded.value = false;
    await loadReview(true);
    const main = document.querySelector('.admin-main');
    if (main instanceof HTMLElement) main.scrollTop = 0;
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  alive = false;
  ++epoch;
});
</script>

<template>
  <section class="resource-detail-page org-module">
    <div class="resource-detail-page__crumb">
      <RouterLink class="resource-detail-page__back" :to="listPath">
        ← {{ t('backToReviewList') }}
      </RouterLink>
      <span class="resource-detail-page__crumb-sep">/</span>
      <span class="resource-attr">{{ t(kind) }}</span>
      <span v-if="selected" class="resource-detail-page__crumb-sep">/</span>
      <span v-if="selected">{{ selected.manifest.name }}</span>
    </div>

    <AdminAsyncState v-if="loading && !selected" state="loading" :rows="5" />
    <AdminAsyncState
      v-else-if="error && !selected"
      state="error"
      :message="error"
      :retry-label="t('retryAction')"
      @retry="loadReview(true)"
    />
    <p v-if="notice" role="status">{{ notice }}</p>
    <p v-if="error && selected" class="org-error" role="alert">{{ error }}</p>
    <button v-if="verifyNeeded" @click="verify">{{ t('stepup') }}</button>
    <p v-if="pending?.started && !busy" role="status">
      {{ t('uncertain') }}
      <button @click="confirming = true">{{ t('retry') }}</button>
    </p>

    <div v-if="selected && review" class="resource-workbench">
      <div class="resource-workbench__materials">
        <header class="resource-detail-head">
          <div class="resource-detail-head__row">
            <div class="resource-detail-head__main">
              <span class="resource-detail-head__icon" aria-hidden="true">
                <svg
                  v-if="selected.kind === 'plugin'"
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
                </svg>
              </span>
              <div>
                <h1 class="resource-detail-head__title">
                  {{ selected.manifest.name }} · v{{ selected.version }}
                </h1>
                <div class="resource-detail-head__badges">
                  <span class="resource-attr">{{ t(selected.kind) }}</span>
                  <AdminStatus
                    :label="t(selected.state)"
                    :tone="stateTone(selected.state)"
                  />
                  <span class="resource-attr">{{
                    selected.risk.level.toUpperCase()
                  }}</span>
                  <span class="resource-attr"
                    >{{ t('submitter') }} ·
                    {{
                      formatPerson(
                        review.authorName ?? selected.authorName,
                        review.authorDepartment ?? selected.authorDepartment,
                      )
                    }}</span
                  >
                </div>
              </div>
            </div>
          </div>
          <p class="resource-detail-head__desc">
            {{
              pickResourceText(selected.manifest.description, locale) ||
              t('noDescription')
            }}
          </p>
        </header>

        <section
          v-if="selected.changeNotes || review.submitReason"
          class="resource-content-block"
          data-testid="catalog-notes"
        >
          <h3>{{ t('versionNotes') }}</h3>
          <template v-if="selected.changeNotes">
            <p class="resource-field-label">{{ t('changeNotes') }}</p>
            <p>{{ selected.changeNotes }}</p>
          </template>
          <template v-if="review.submitReason">
            <p class="resource-field-label">{{ t('submitReason') }}</p>
            <p>{{ review.submitReason }}</p>
          </template>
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
              :disabled="busy"
              @click="preview()"
            >
              {{ t(selected.kind === 'skill' ? 'preview' : 'previewArchive') }}
            </ElButton>
            <ElButton
              v-if="
                !selected.filesRetired && selected.manifest.artifacts.length > 0
              "
              data-testid="catalog-download-archive"
              :disabled="busy || downloading"
              :loading="downloading"
              @click="downloadArchive"
            >
              {{ t(downloading ? 'downloadingArchive' : 'downloadArchive') }}
            </ElButton>
            <ElButton
              v-if="review.previousPublishedVersionId"
              data-testid="catalog-compare-previous"
              :disabled="busy"
              @click="preview(true, review.previousPublishedVersionId)"
            >
              {{
                t('comparePrevious', {
                  version: review.previousPublishedVersion,
                })
              }}
            </ElButton>
          </div>
          <p v-if="previewError" role="alert">{{ previewError }}</p>
          <section v-for="f in files" :key="f.path">
            <h4>{{ f.path }}</h4>
            <pre data-testid="skill-text">{{ f.text }}</pre>
          </section>
          <details class="resource-compare-advanced">
            <summary>{{ t('compareAdvanced') }}</summary>
            <div class="resource-versions-toolbar">
              <input
                v-model="comparison"
                data-testid="catalog-compare-id"
                :disabled="busy"
                :placeholder="t('before')"
              />
              <ElButton
                data-testid="catalog-compare"
                :disabled="busy || !comparison.trim()"
                @click="preview(true)"
              >
                {{ t('openCompare') }}
              </ElButton>
            </div>
          </details>
          <section v-if="permissionChanges">
            <h4>{{ t('permissionDiff') }}</h4>
            <p v-if="permissionChanges.unchanged">
              {{ t('permissionUnchanged') }}
            </p>
            <template v-else>
              <p v-if="permissionChanges.added.length">
                {{ t('permissionAdded') }}:
                {{ permissionChanges.added.join('；') }}
              </p>
              <p v-if="permissionChanges.removed.length">
                {{ t('permissionRemoved') }}:
                {{ permissionChanges.removed.join('；') }}
              </p>
            </template>
          </section>
          <section v-if="previous.length">
            <h4>{{ t('changes') }}</h4>
            <div v-for="f in changes" :key="f.path">
              <h5>{{ f.path }}</h5>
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
          <p>{{ t('reviewId') }}: {{ review.reviewId }}</p>
          <p>{{ t('packageId') }}: {{ selected.packageId }}</p>
          <p>{{ t('versionId') }}: {{ selected.id }}</p>
          <p>{{ t('digest') }}: {{ selected.digest }}</p>
          <h4>{{ t('rawManifest') }}</h4>
          <pre>{{ JSON.stringify(selected.manifest, null, 2) }}</pre>
        </details>

        <section class="resource-content-block">
          <AdminEmptyState
            v-if="!review.decisions.length"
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
        </section>
      </div>

      <aside class="resource-workbench__panel">
        <div class="resource-workbench__panel-head">
          <h3>{{ t('reviewDecision') }}</h3>
          <AdminStatus
            :label="t(selected.state)"
            :tone="stateTone(selected.state)"
          />
        </div>

        <div v-if="reviewProgress" class="resource-progress">
          <p class="resource-workbench__section-title">
            {{ t('reviewProgressTitle') }}
          </p>
          <div class="resource-progress__row">
            <span>{{ t('independentReview') }}</span>
            <strong
              >{{ reviewProgress.actual }}/{{ reviewProgress.required }}</strong
            >
          </div>
          <div class="resource-progress-bar" aria-hidden="true">
            <span
              :style="{
                width:
                  progressPct(reviewProgress.actual, reviewProgress.required) +
                  '%',
              }"
            />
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
          <div
            v-if="reviewProgress.secRequired"
            class="resource-progress-bar"
            aria-hidden="true"
          >
            <span
              :style="{
                width:
                  progressPct(
                    reviewProgress.secActual,
                    reviewProgress.secRequired,
                  ) + '%',
              }"
            />
          </div>
        </div>

        <div class="resource-risk-box" :title="t('effectiveReviewersHint')">
          <p class="resource-workbench__section-title">{{ t('riskInfo') }}</p>
          <div class="resource-risk-box__row">
            <span>{{ t('riskLevelField') }}</span>
            <strong>{{ selected.risk.level.toUpperCase() }}</strong>
          </div>
          <div class="resource-risk-box__row">
            <span>{{ t('riskFloorField') }}</span>
            <strong>{{ selected.risk.minimumLevel.toUpperCase() }}</strong>
          </div>
          <div class="resource-risk-box__row">
            <span>{{ t('riskSnapshotReviewers') }}</span>
            <strong
              >{{
                reviewProgress?.snapshotRequired ??
                selected.risk.requiredReviewers
              }}
              /
              {{
                reviewProgress?.snapshotSecurity ??
                selected.risk.requiredSecurityReviewers
              }}</strong
            >
          </div>
        </div>

        <template v-if="!published"
          ><div>
            <p class="resource-workbench__section-title">
              {{ t('reviewEligibility') }}
            </p>
            <div
              v-if="author || !can('resource.versions.review')"
              class="resource-lock-box"
              role="status"
            >
              {{ author ? t('authorCannotAct') : t('forbidden') }}
            </div>
            <p v-else class="resource-attr">
              {{ t('general')
              }}<template v-if="can('resource.versions.security_review')">
                / {{ t('security') }}</template
              >
            </p>
          </div>

          <div>
            <p class="resource-workbench__section-title">
              {{ t('publishConditions') }}
            </p>
            <ul class="resource-check-list" role="list">
              <li
                v-for="check in publishChecks"
                :key="check.code"
                class="resource-check-list__row"
                :class="
                  check.ok
                    ? 'resource-check-list__row--ok'
                    : 'resource-check-list__row--bad'
                "
              >
                <span>{{ check.label }}</span>
                <strong>{{
                  check.ok ? t('conditionOk') : t('conditionFail')
                }}</strong>
              </li>
            </ul>
          </div>

          <div class="resource-workbench__actions">
            <template
              v-if="
                can('resource.versions.review') &&
                review.status === 'pending' &&
                !author
              "
            >
              <ElButton
                type="primary"
                data-testid="catalog-approve"
                :disabled="actionLocked || !strongEtag(reviewEtag)"
                @click="openDecisionDialog('approve')"
              >
                {{ t('approve') }}
              </ElButton>
              <ElButton
                :disabled="actionLocked || !strongEtag(reviewEtag)"
                @click="openDecisionDialog('reject')"
              >
                {{ t('reject') }}
              </ElButton>
            </template>
            <ElButton
              v-if="can('resource.versions.publish')"
              :type="ready && !actionLocked ? 'primary' : 'default'"
              data-testid="catalog-publish"
              :disabled="actionLocked || !ready || !strongEtag(versionEtag)"
              @click="openDecisionDialog('publish')"
            >
              {{ t('publish') }}
            </ElButton>
          </div>
        </template>
      </aside>
    </div>

    <AdminDialog
      :open="!!decisionDialog"
      :title="
        decisionDialog === 'approve'
          ? t('approve')
          : decisionDialog === 'reject'
            ? t('reject')
            : decisionDialog === 'publish'
              ? t('publish')
              : decisionDialog === 'withdraw'
                ? t('withdraw')
                : t('revoke')
      "
      :locked="busy"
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
              decisionDialog === 'approve' && !raisesRisk && !categoryIds.length
            "
            >{{
              decisionDialog === 'approve' && raisesRisk
                ? riskAction
                : t('confirm')
            }}</ElButton
          >
        </div>
      </form>
    </AdminDialog>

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
.resource-detail-page :deep(pre) {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 320px;
  overflow: auto;
  padding: 12px;
  background: var(--admin-soft);
  border-radius: 8px;
  font-size: 12px;
}
</style>
