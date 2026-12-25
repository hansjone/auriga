<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { ElButton, ElInput } from 'element-plus';
import { isApiError } from '@auriga/shared';
import { adminApi } from '../../admin/api';
import {
  installApi,
  installPermission,
  InstallAccessLost,
  statuses,
  type InstallDecision,
  type InstallRequest,
  type InstallActor,
} from '../../admin/resourceInstallApi';
import { catalogMessages } from '../../admin/resourceCatalogMessages';
import { resourceOperationError } from '../../admin/resourceOperationError';
import ResourceModuleShell from '../../admin/ui/ResourceModuleShell.vue';
import AdminStatus from '../../admin/ui/AdminStatus.vue';
import AdminAsyncState from '../../admin/ui/AdminAsyncState.vue';
import AdminPagination from '../../admin/ui/AdminPagination.vue';
import AdminCopyableId from '../../admin/ui/AdminCopyableId.vue';
import AdminDialog from '../../admin/AdminDialog.vue';

const { t, locale } = useI18n({ useScope: 'local', messages: catalogMessages });
const route = useRoute();
const router = useRouter();
const actor = shallowRef<InstallActor>();
const status = ref<InstallRequest['status'] | ''>('pending');
const packageId = ref('');
const page = shallowRef<Awaited<ReturnType<typeof installApi.list>>>();
const history = ref<string[]>([]);
const loading = ref(false);
const busy = ref(false);
const error = ref('');
const notice = ref('');
const target = shallowRef<InstallRequest>();
const decision = ref<InstallDecision['decision']>('approve');
const reason = ref('');
const reasonLimit = 1024;
const reasonInvalid = computed(
  () => !reason.value.trim() || reason.value.length > reasonLimit,
);
const expiry = ref('');
const dialogError = ref('');
const expiryInvalid = computed(
  () =>
    decision.value === 'approve' &&
    !!expiry.value &&
    !(Date.parse(expiry.value) > Date.now()),
);
const actionLabel = computed(() =>
  t(
    { approve: 'installApprove', reject: 'reject', revoke: 'installRevoke' }[
      decision.value
    ],
  ),
);
const statusLabels = {
  pending: 'installPending',
  approved: 'installApproved',
  rejected: 'rejected',
  revoked: 'revoked',
  expired: 'installExpired',
};
const controller = new globalThis.AbortController();
let epoch = 0;
function date(iso: string) {
  return new Date(iso).toLocaleString(locale.value);
}
async function load(cursors: string[] = [], message = '') {
  const token = ++epoch;
  history.value = cursors;
  page.value = undefined;
  error.value = '';
  loading.value = true;
  notice.value = message;
  try {
    const current = await adminApi.membership();
    if (token !== epoch) return;
    if (!current.permissions.includes(installPermission)) {
      error.value = t('forbidden');
      return;
    }
    actor.value = current;
    const result = await installApi.list(
      status.value,
      typeof route.query.packageId === 'string' ? route.query.packageId : '',
      cursors.at(-1),
    );
    if (token === epoch) page.value = result;
  } catch (e) {
    if (token === epoch) error.value = resourceOperationError(e, t);
  } finally {
    if (token === epoch) loading.value = false;
  }
}
function filter() {
  const id = packageId.value.trim();
  if (id === (route.query.packageId ?? '')) void load();
  else void router.replace({ query: id ? { packageId: id } : {} });
}
function begin(row: InstallRequest, action: InstallDecision['decision']) {
  if (
    busy.value ||
    !actor.value?.member?.id ||
    row.accountId === actor.value.member.id
  )
    return;
  target.value = row;
  decision.value = action;
  dialogError.value = '';
  reason.value = '';
  expiry.value = '';
}
async function submit() {
  const row = target.value;
  const current = actor.value;
  if (
    !row ||
    !current ||
    !current.member?.id ||
    current.member.id === row.accountId ||
    busy.value ||
    reasonInvalid.value
  )
    return;
  const body: InstallDecision = {
    decision: decision.value,
    reason: reason.value.trim(),
  };
  if (body.decision === 'approve' && expiry.value) {
    const time = Date.parse(expiry.value);
    if (!(time > Date.now())) {
      dialogError.value = t('installFuture');
      return;
    }
    body.expiresAt = new Date(time).toISOString();
  }
  busy.value = true;
  dialogError.value = '';
  try {
    const result = await installApi.decide(
      current,
      row,
      body,
      controller.signal,
    );
    if (controller.signal.aborted) return;
    target.value = undefined;
    if (
      result.id !== row.id ||
      result.accountId !== row.accountId ||
      result.packageId !== row.packageId ||
      !statuses.includes(result.status)
    ) {
      page.value = undefined;
      error.value = t('installFailed');
      return;
    }
    await load(
      [],
      t('installDone', {
        name: result.displayName || result.accountId,
        package: result.packageName,
        status: t(statusLabels[result.status]),
      }),
    );
  } catch (e) {
    if (controller.signal.aborted) return;
    if (
      e instanceof InstallAccessLost ||
      (isApiError(e) &&
        [403, 409, 412].includes(e.status) &&
        e.problem.code !== 'iam.step_up_required')
    ) {
      page.value = undefined;
      target.value = undefined;
      error.value =
        e instanceof InstallAccessLost
          ? t('forbidden')
          : resourceOperationError(
              e,
              t,
              e.status === 403 ? t('forbidden') : t('conflict'),
            );
    } else dialogError.value = resourceOperationError(e, t);
  } finally {
    busy.value = false;
  }
}
watch(
  [() => route.query.packageId, () => route.query.status],
  ([id, requested], previous) => {
    if (requested === 'pending' && requested !== previous[1])
      status.value = 'pending';
    packageId.value = typeof id === 'string' ? id : '';
    target.value = undefined;
    void load();
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  ++epoch;
  controller.abort();
});
</script>
<template>
  <ResourceModuleShell>
    <section class="requests">
      <form class="resource-phase-toolbar" @submit.prevent="filter">
        <div class="resource-phase-toolbar__left">
          <select
            v-model="status"
            :aria-label="t('status')"
            :disabled="busy"
            @change="load()"
          >
            <option value="">{{ t('installAll') }}</option>
            <option v-for="s in statuses" :key="s" :value="s">
              {{ t(statusLabels[s]) }}
            </option>
          </select>
          <ElInput
            v-model="packageId"
            clearable
            :placeholder="t('installPackageId')"
            :aria-label="t('installPackageId')"
            :disabled="busy"
            @clear="filter"
          />
          <ElButton native-type="submit" :disabled="busy">{{
            t('installFilter')
          }}</ElButton>
        </div>
        <ElButton :disabled="busy || loading" @click="load()">{{
          t('refresh')
        }}</ElButton>
      </form>
      <p v-if="notice" role="status" class="org-notice">{{ notice }}</p>
      <AdminAsyncState v-if="loading" state="loading" />
      <AdminAsyncState
        v-else-if="error"
        state="error"
        :message="error"
        :retry-label="t('retryAction')"
        @retry="load()"
      />
      <div v-else-if="page" class="resource-table-shell">
        <table v-if="page.items.length" :aria-label="t('installRequests')">
          <thead>
            <tr>
              <th>{{ t('installApplicant') }}</th>
              <th>{{ t('installPackage') }}</th>
              <th>{{ t('installReason') }}</th>
              <th>{{ t('installDecision') }}</th>
              <th>{{ t('actionsCol') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in page.items" :key="row.id">
              <td>
                {{ row.displayName || row.accountId
                }}<small
                  ><AdminCopyableId
                    :value="row.accountId"
                    compact
                    :copy-label="t('copy')"
                    :copied-label="t('copied')"
                /></small>
              </td>
              <td>
                <RouterLink
                  :to="
                    '/resources/' +
                    (row.kind === 'plugin' ? 'plugins' : 'skills') +
                    '/packages/' +
                    encodeURIComponent(row.packageId)
                  "
                  >{{ row.packageName
                  }}{{ row.version ? ' · ' + row.version : '' }}</RouterLink
                >
                <small
                  >{{ t(row.kind) }} ·
                  <AdminCopyableId
                    :value="row.packageId"
                    compact
                    :copy-label="t('copy')"
                    :copied-label="t('copied')"
                /></small>
              </td>
              <td>
                <div class="reason">{{ row.reason }}</div>
                <small>{{ date(row.createdAt) }}</small>
              </td>
              <td>
                <AdminStatus
                  :label="t(statusLabels[row.status])"
                  :tone="
                    row.status === 'pending'
                      ? 'warn'
                      : row.status === 'approved'
                        ? 'ok'
                        : 'neutral'
                  "
                />
                <div v-if="row.decisionReason" class="reason">
                  {{ row.decisionReason }}
                </div>
                <small v-if="row.decidedBy"
                  >{{ t('installDecidedBy') }}
                  <AdminCopyableId
                    :value="row.decidedBy"
                    compact
                    :copy-label="t('copy')"
                    :copied-label="t('copied')"
                /></small>
                <small v-if="row.decidedAt">{{ date(row.decidedAt) }}</small>
                <small v-if="row.expiresAt">{{
                  t('installUntil', { time: date(row.expiresAt) })
                }}</small>
              </td>
              <td>
                <template
                  v-if="row.status === 'pending' || row.status === 'approved'"
                >
                  <small v-if="row.accountId === actor?.member?.id">{{
                    t('installOwn')
                  }}</small>
                  <template v-else-if="row.status === 'pending'">
                    <ElButton
                      type="primary"
                      size="small"
                      :disabled="busy"
                      @click="begin(row, 'approve')"
                      >{{ t('installApprove') }}</ElButton
                    >
                    <ElButton
                      size="small"
                      :disabled="busy"
                      @click="begin(row, 'reject')"
                      >{{ t('reject') }}</ElButton
                    >
                  </template>
                  <ElButton
                    v-else
                    type="danger"
                    plain
                    size="small"
                    :disabled="busy"
                    @click="begin(row, 'revoke')"
                    >{{ t('installRevoke') }}</ElButton
                  >
                </template>
              </td>
            </tr>
          </tbody>
        </table>
        <AdminAsyncState v-else state="empty" :message="t('installNone')" />
        <AdminPagination
          :show-page-size="false"
          :page="history.length + 1"
          :total="page.total"
          :can-previous="history.length > 0"
          :can-next="!!page.nextCursor"
          :previous-label="t('previous')"
          :next-label="t('next')"
          :loading="busy"
          @previous="load(history.slice(0, -1))"
          @next="page.nextCursor && load([...history, page.nextCursor])"
        />
      </div>
      <AdminDialog
        :open="!!target"
        :title="actionLabel"
        :locked="busy"
        width="min(500px,94vw)"
        @close="target = undefined"
      >
        <form
          v-if="target"
          class="resource-decision-form"
          @submit.prevent="submit"
        >
          <div>
            {{ target.displayName }} · {{ target.accountId }}<br />{{
              target.packageName
            }}
            <strong v-if="target.version"> · {{ target.version }}</strong> ·
            {{ target.packageId }}
          </div>
          <div class="reason">{{ target.reason }}</div>
          <p v-if="decision === 'revoke'">{{ t('installRevokeHint') }}</p>
          <label
            >{{ t('installDecideReason')
            }}<ElInput
              v-model="reason"
              type="textarea"
              :maxlength="reasonLimit"
              show-word-limit
              :rows="3"
              :disabled="busy"
          /></label>
          <label v-if="decision === 'approve'"
            >{{ t('installExpiry')
            }}<input v-model="expiry" type="datetime-local" :disabled="busy"
          /></label>
          <p v-if="expiryInvalid || dialogError" class="org-error" role="alert">
            {{ expiryInvalid ? t('installFuture') : dialogError }}
          </p>
          <div>
            <ElButton :disabled="busy" @click="target = undefined">{{
              t('cancel')
            }}</ElButton>
            <ElButton
              native-type="submit"
              :type="decision === 'approve' ? 'primary' : 'danger'"
              :loading="busy"
              :disabled="reasonInvalid || expiryInvalid"
              >{{ actionLabel }}</ElButton
            >
          </div>
        </form>
      </AdminDialog>
    </section>
  </ResourceModuleShell>
</template>
<style scoped>
.resource-decision-form,
.resource-decision-form label {
  display: grid;
  gap: 8px;
  min-width: 0;
}
.resource-decision-form {
  gap: 16px;
}
.resource-decision-form > div:last-child {
  text-align: right;
}
.requests {
  font-size: var(--auriga-font-md);
  overflow-wrap: anywhere;
}
.resource-phase-toolbar .el-input {
  width: min(24rem, 100%);
}
select,
input {
  color: inherit;
  background: var(--auriga-bg);
  border: 1px solid var(--auriga-border-strong);
  border-radius: 6px;
  font: inherit;
  padding: 6px 10px;
}
table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
  text-align: left;
}
th,
td {
  padding: 12px;
  vertical-align: top;
}
th,
small {
  color: var(--auriga-muted);
  font-size: var(--auriga-font-sm);
}
th:nth-child(3) {
  width: 24%;
}
th:last-child {
  width: 150px;
}
td {
  border-top: 1px solid var(--auriga-border);
}
small {
  display: block;
  margin-top: 5px;
}
a {
  color: inherit;
  text-underline-offset: 3px;
}
.reason {
  white-space: pre-wrap;
  max-height: 9rem;
  overflow: auto;
  line-height: 1.5;
}
@media (max-width: 1050px) {
  table,
  tbody,
  td {
    display: block;
  }
  thead {
    position: absolute;
    clip-path: inset(50%);
    width: 1px;
    height: 1px;
    overflow: hidden;
  }
  tr {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    border-top: 1px solid var(--auriga-border);
  }
  td {
    border: 0;
    padding: 8px 12px;
  }
  td:last-child {
    grid-column: 1/-1;
  }
}
@media (max-width: 600px) {
  tr {
    grid-template-columns: 1fr;
  }
}
</style>
