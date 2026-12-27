<script setup lang="ts">
import { RouterLink } from 'vue-router';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { opsApi, type OpsAlert, type OpsDelivery } from '../../admin/opsApi';
import { useEntry } from '../../admin/adminEntry';
import { useOpsI18n } from '../../admin/opsMessages';
import { useRelayUi } from '../models/relayUi';
import AdminDialog from '../../admin/AdminDialog.vue';
import ActionConfirm from '../../admin/ActionConfirm.vue';
import '../../admin/management.css';
import '../../admin/ops.css';
const { t } = useOpsI18n();
const ui = useRelayUi(t);
const entry = useEntry();
const { loading, busy, error, notice } = ui;
const items = ref<OpsAlert[]>([]),
  severity = ref(''),
  status = ref('all');
const detail = ref<OpsAlert>(),
  deliveries = ref<OpsDelivery[]>([]);
function subject(row: OpsAlert) {
  if (row.source === 'upstream_failed') {
    if (row.subject === 'runtime:report') return t('report');
    if (row.subject === 'entry:admin') return t('admin');
    if (row.subject === 'entry:portal') return t('portal');
    if (/^container:[a-f0-9]{24}$/.test(row.subject))
      return t('container') + ' · ' + row.subject.slice(10, 18);
  }
  if (row.source === 'credential_expiring') {
    if (row.subject === 'certificate:admin')
      return t('admin') + ' · ' + t('certificate');
    if (row.subject === 'certificate:portal')
      return t('portal') + ' · ' + t('certificate');
  }
  if (row.source === 'disk_low' && row.subject === 'backup:storage')
    return t('backupDisk');
  return row.subject;
}
function origin(row: OpsAlert) {
  const id = row.subject.split(':')[1] ?? '';
  if (
    row.source === 'iam_uac' &&
    ui.can('iam.providers.read') &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(row.subject)
  )
    return { path: '/providers', query: { provider: row.subject } };
  if (
    row.source === 'credential_expiring' &&
    ui.can('iam.credentials.read') &&
    /^credential:[a-f0-9]{24}$/.test(row.subject)
  )
    return { path: '/security/credentials', query: { credential: id } };
  if (
    ui.can('org.policies.read') &&
    ((row.source === 'credential_expiring' &&
      /^certificate:(portal|admin)$/.test(row.subject)) ||
      (row.source === 'upstream_failed' &&
        /^entry:(portal|admin)$/.test(row.subject)))
  )
    return { path: '/security/entries', query: { entry: id } };
  if (ui.can('ops.inventory.read') && entry.value('/ops/inventory')) {
    if (
      row.source === 'upstream_failed' &&
      /^container:[a-f0-9]{24}$/.test(row.subject)
    )
      return { path: '/ops/inventory', query: { service: id } };
    if (
      (row.source === 'upstream_failed' && row.subject === 'runtime:report') ||
      (row.source === 'disk_low' && row.subject === 'backup:storage')
    )
      return { path: '/ops/inventory' };
  }
  return undefined;
}
const deliveryError = ref('');
async function show(row: OpsAlert) {
  if (loading.value || busy.value) return;
  detail.value = row;
  deliveryError.value = '';
  deliveries.value = [];
  const data = await ui.read('ops.alerts.read', () =>
    opsApi.deliveries(row.id, ui.signal),
  );
  // Permission failures must remain on the page after the detail is closed.
  if (ui.can('ops.alerts.read') && error.value) {
    if (detail.value?.id === row.id) deliveryError.value = error.value;
    error.value = '';
  }
  if (detail.value?.id === row.id) deliveries.value = data?.items ?? [];
}
const pending = ref<{
  id: string;
  action: 'acknowledge' | 'silence' | 'unsilence';
}>();
const limit = ref<number>();
const byLevel = computed(() =>
  items.value.filter((r) => !severity.value || r.severity === severity.value),
);
const active = computed(() => byLevel.value.filter((r) => !r.resolved_at));
const resolved = computed(() => byLevel.value.filter((r) => !!r.resolved_at));
const counts = computed(() => ({
  all: byLevel.value.length,
  active: active.value.length,
  resolved: resolved.value.length,
}));
const visible = computed(() =>
  status.value === 'active'
    ? active.value
    : status.value === 'resolved'
      ? resolved.value
      : [...active.value, ...resolved.value],
);
function resetFilters() {
  severity.value = '';
  status.value = 'all';
}
const filters = ['all', 'active', 'resolved'] as const;
watch(visible, (rows) => {
  if (detail.value && !rows.some((row) => row.id === detail.value?.id)) {
    detail.value = undefined;
    deliveries.value = [];
  }
});
async function load() {
  const data = await ui.read('ops.alerts.read', () => opsApi.alerts(ui.signal));
  items.value = data?.items ?? [];
  limit.value = data?.limit;
}
const now = ref(Date.now());
let ticker: ReturnType<typeof globalThis.setInterval>;
onMounted(() => {
  void load();
  ticker = globalThis.setInterval(() => {
    now.value = Date.now();
  }, 1000);
});
onBeforeUnmount(() => globalThis.clearInterval(ticker));
const isSilent = (row: OpsAlert) =>
  row.silenced_until && Date.parse(row.silenced_until) > now.value;
function deliveryStatus(row: OpsDelivery) {
  if (row.status === 'failed' && row.attempts >= 5) return t('exhausted');
  if (row.status === 'pending' && row.attempts > 0) return t('retrying');
  return t(row.status);
}
watch(
  () => ui.can('ops.alerts.read'),
  (allowed) => {
    if (!allowed) {
      items.value = [];
      limit.value = undefined;
      detail.value = undefined;
      deliveries.value = [];
      pending.value = undefined;
    }
  },
);
async function confirm() {
  const p = pending.value;
  if (!p) return;
  await ui.write(
    'ops.alerts.write',
    () => opsApi.action(p.id, p.action, ui.signal),
    () => {},
    load,
  );
  pending.value = undefined;
}
const date = (v: string | null) => (v ? new Date(v).toLocaleString() : '');
</script>
<template>
  <section class="management ops-page">
    <header class="head">
      <h1>{{ t('alerts') }}</h1>
      <RouterLink
        v-if="ui.can('ops.notifications.read')"
        to="/ops/notifications"
        >{{ t('notifications') }}</RouterLink
      >
      <button :disabled="loading || busy" @click="load">
        {{ t('refresh') }}
      </button>
    </header>
    <p role="note" class="muted">{{ t('signalHint') }}</p>
    <p v-if="error && !detail" role="alert">{{ error }}</p>
    <p v-if="notice" role="status">{{ notice }}</p>
    <p v-if="loading" role="status">{{ t('loading') }}</p>
    <template v-if="limit !== undefined">
      <p class="muted alert-scope">
        {{ t('historyHint', { limit }) }}
        <strong v-if="limit > 0 && items.length >= limit">{{
          t('windowFull')
        }}</strong>
      </p>
      <div class="actions">
        <label
          >{{ t('severity') }}
          <select v-model="severity">
            <option value="">{{ t('all') }}</option>
            <option value="warning">{{ t('warning') }}</option>
            <option value="critical">{{ t('critical') }}</option>
          </select></label
        >
        <div class="alert-status" role="group" :aria-label="t('status')">
          <button
            v-for="filterStatus in filters"
            :key="filterStatus"
            type="button"
            :data-state="filterStatus"
            :aria-pressed="status === filterStatus"
            @click="status = filterStatus"
          >
            {{ t(filterStatus) }} <strong>{{ counts[filterStatus] }}</strong>
          </button>
        </div>
      </div>
      <p
        v-if="
          !loading &&
          !error &&
          !severity &&
          items.length &&
          !active.length &&
          status === 'all'
        "
        role="status"
        class="alert-scope"
      >
        {{ t('recoveredWindow', { total: items.length }) }}
      </p>
      <div v-if="visible.length" class="alert-list">
        <table class="alert-table" role="table">
          <thead>
            <tr>
              <th>{{ t('source') }}</th>
              <th>{{ t('subject') }}</th>
              <th>{{ t('severity') }}</th>
              <th>{{ t('status') }}</th>
              <th>{{ t('first') }}</th>
              <th>{{ t('last') }}</th>
              <th>{{ t('confirm') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in visible" :key="row.id">
              <td :data-label="t('source')">{{ t(row.source) }}</td>
              <td :data-label="t('subject')">
                <div>
                  <button :disabled="loading || busy" @click="show(row)">
                    {{ subject(row) }}
                  </button>
                  <div v-if="origin(row)">
                    <RouterLink :to="origin(row)!">{{
                      t('sourceObject')
                    }}</RouterLink>
                  </div>
                </div>
              </td>
              <td :data-label="t('severity')">{{ t(row.severity) }}</td>
              <td :data-label="t('status')">
                <div>
                  <span class="state" :class="{ active: !row.resolved_at }">{{
                    t(row.resolved_at ? 'resolved' : 'active')
                  }}</span>
                  <div v-if="row.resolved_at">
                    {{ t('resolvedAt') }} · {{ date(row.resolved_at) }}
                  </div>
                  <div v-if="row.acknowledged_at">{{ t('acknowledged') }}</div>
                  <div v-if="!row.resolved_at && isSilent(row)">
                    {{ t('silenced') }} {{ date(row.silenced_until) }}
                  </div>
                </div>
              </td>
              <td :data-label="t('first')">{{ date(row.first_seen) }}</td>
              <td :data-label="t('last')">{{ date(row.last_seen) }}</td>
              <td v-if="!row.resolved_at" :data-label="t('confirm')">
                <div class="alert-action">
                  <button
                    :disabled="
                      busy ||
                      loading ||
                      !!pending ||
                      !ui.can('ops.alerts.write') ||
                      !!row.acknowledged_at
                    "
                    @click="pending = { id: row.id, action: 'acknowledge' }"
                  >
                    {{ t('acknowledge') }}</button
                  ><button
                    :disabled="
                      busy ||
                      loading ||
                      !!pending ||
                      !ui.can('ops.alerts.write')
                    "
                    @click="pending = { id: row.id, action: 'silence' }"
                  >
                    {{ t('silence') }}</button
                  ><button
                    v-if="isSilent(row)"
                    :disabled="
                      busy ||
                      loading ||
                      !!pending ||
                      !ui.can('ops.alerts.write')
                    "
                    @click="pending = { id: row.id, action: 'unsilence' }"
                  >
                    {{ t('unsilence') }}
                  </button>
                </div>
              </td>
              <td v-else :data-label="t('confirm')">
                <span class="resolved-empty">—</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else-if="!loading && !error" role="status" class="actions">
        {{ t(items.length ? 'noAlertsMatch' : 'alertEmpty') }}
        <button
          v-if="severity || status !== 'all'"
          type="button"
          data-reset-alerts
          @click="resetFilters"
        >
          {{ t('resetAlerts') }}
        </button>
      </p>
    </template>
    <AdminDialog
      :open="!!detail"
      :title="t('deliveryResults')"
      width="760px"
      @close="detail = undefined"
    >
      <div v-if="detail" class="head delivery-head">
        <strong>{{ subject(detail) }}</strong>
        <button :disabled="loading || busy" @click="show(detail)">
          {{ t('refreshDelivery') }}
        </button>
      </div>
      <p v-if="loading" role="status">{{ t('loading') }}</p>
      <p v-if="deliveryError" role="alert">{{ deliveryError }}</p>
      <div v-if="deliveries.length" class="alert-list">
        <table
          class="alert-table"
          role="table"
          :aria-label="t('deliveryResults')"
        >
          <thead>
            <tr>
              <th>{{ t('name') }}</th>
              <th>{{ t('status') }}</th>
              <th>{{ t('attempts') }}</th>
              <th>{{ t('deliveryTime') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="delivery in deliveries" :key="delivery.id">
              <td :data-label="t('name')">
                {{ delivery.channelName || delivery.channelId }}
              </td>
              <td :data-label="t('status')">
                <div>
                  {{ deliveryStatus(delivery) }}
                  <div v-if="delivery.error === 'ops.delivery_failed'">
                    {{
                      t(
                        delivery.status === 'cancelled'
                          ? 'cancelledAfterFailure'
                          : 'deliveryFailure',
                      )
                    }}
                  </div>
                </div>
              </td>
              <td :data-label="t('attempts')">{{ delivery.attempts }}</td>
              <td :data-label="t('deliveryTime')">
                {{
                  date(
                    delivery.delivered_at ||
                      (delivery.status === 'pending'
                        ? (delivery.next_attempt_at ?? null)
                        : null),
                  )
                }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else-if="!loading && !deliveryError" role="status">
        {{ t('empty') }}
      </p>
    </AdminDialog>
    <ActionConfirm
      :message="pending ? t('confirmText') : undefined"
      :busy="busy"
      @confirm="confirm"
      @cancel="pending = undefined"
    />
  </section>
</template>
<style scoped>
.alert-status {
  display: flex;
  gap: 0.5rem;
  flex-wrap: wrap;
}
.alert-status button {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.5em;
  margin: 0;
  min-height: 2.25rem;
  font-size: var(--auriga-font-md);
}
.alert-status button + button {
  margin-left: 0;
}
.alert-status [aria-pressed='true'] {
  border-color: var(--auriga-accent);
  background: color-mix(
    in srgb,
    var(--auriga-accent) 10%,
    var(--auriga-field-bg)
  );
  box-shadow: inset 0 0 0 1px var(--auriga-accent);
}
.alert-status strong {
  font-variant-numeric: tabular-nums;
}
.alert-scope {
  font-size: var(--auriga-font-md);
  margin: 0.8rem 0 0.25rem;
}
.delivery-head strong,
.delivery-head button {
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
  white-space: normal;
}
.alert-list {
  container-type: inline-size;
}
.alert-table td {
  line-height: 1.6;
}
.alert-table .state {
  font-weight: 600;
}
.alert-table .active {
  color: var(--auriga-danger);
}
.alert-table .alert-action {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}
.alert-table .alert-action button {
  margin-left: 0;
  max-width: 100%;
  white-space: normal;
}
.alert-table button {
  overflow-wrap: anywhere;
  max-width: 100%;
}
@container (max-width: 670px) {
  .alert-table,
  .alert-table tbody,
  .alert-table tr {
    display: block;
  }
  .alert-table thead {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .alert-table tbody {
    display: grid;
    gap: 0.85rem;
  }
  .alert-table tr {
    min-width: 0;
    padding: 0.7rem 0.85rem;
    border: 1px solid var(--auriga-border);
    background: var(--auriga-surface);
    border-radius: var(--admin-radius, 8px);
  }
  .alert-table td {
    display: grid;
    grid-template-columns: minmax(0, 32%) minmax(0, 1fr);
    align-items: baseline;
    gap: 0.55rem;
    border: 0;
    padding: 0.3rem 0;
  }
  .alert-table td::before {
    content: attr(data-label);
    font-size: var(--auriga-font-md);
    color: var(--auriga-muted);
    overflow-wrap: anywhere;
  }
  .alert-table td:last-child {
    border-top: 1px solid var(--auriga-border);
    padding-top: 0.65rem;
    margin-top: 0.25rem;
  }
  .alert-table td:last-child:has(.resolved-empty) {
    display: none;
  }
  .alert-table div {
    min-width: 0;
    overflow-wrap: anywhere;
  }
}
@container (max-width: 280px) {
  .alert-table td {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 0.1rem;
  }
}
</style>
