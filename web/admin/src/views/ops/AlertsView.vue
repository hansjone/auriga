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
  status = ref('');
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
async function show(row: OpsAlert) {
  if (loading.value || busy.value) return;
  detail.value = row;
  deliveries.value = [];
  const data = await ui.read('ops.alerts.read', () =>
    opsApi.deliveries(row.id, ui.signal),
  );
  if (detail.value?.id === row.id) deliveries.value = data?.items ?? [];
}
const pending = ref<{
  id: string;
  action: 'acknowledge' | 'silence' | 'unsilence';
}>();
const visible = computed(() =>
  items.value.filter(
    (r) =>
      (!severity.value || r.severity === severity.value) &&
      (!status.value || (status.value === 'resolved') === !!r.resolved_at),
  ),
);
watch(visible, (rows) => {
  if (detail.value && !rows.some((row) => row.id === detail.value?.id)) {
    detail.value = undefined;
    deliveries.value = [];
  }
});
async function load() {
  const data = await ui.read('ops.alerts.read', () => opsApi.alerts(ui.signal));
  items.value = data?.items ?? [];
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
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="notice" role="status">{{ notice }}</p>
    <p v-if="loading" role="status">{{ t('loading') }}</p>
    <div class="actions">
      <label
        >{{ t('severity') }}
        <select v-model="severity">
          <option value="">{{ t('all') }}</option>
          <option value="warning">{{ t('warning') }}</option>
          <option value="critical">{{ t('critical') }}</option>
        </select></label
      ><label
        >{{ t('status') }}
        <select v-model="status">
          <option value="">{{ t('all') }}</option>
          <option value="active">{{ t('active') }}</option>
          <option value="resolved">{{ t('resolved') }}</option>
        </select></label
      >
    </div>
    <table>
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
          <td>{{ t(row.source) }}</td>
          <td>
            <button :disabled="loading || busy" @click="show(row)">
              {{ subject(row) }}
            </button>
            <div v-if="origin(row)">
              <RouterLink :to="origin(row)!">{{
                t('sourceObject')
              }}</RouterLink>
            </div>
          </td>
          <td>{{ t(row.severity) }}</td>
          <td>
            {{ t(row.resolved_at ? 'resolved' : 'active') }}
            <div v-if="row.resolved_at">
              {{ t('resolvedAt') }} · {{ date(row.resolved_at) }}
            </div>
            <span v-if="row.acknowledged_at">{{ t('acknowledged') }}</span
            ><span v-if="!row.resolved_at && isSilent(row)"
              >{{ t('silenced') }} {{ date(row.silenced_until) }}</span
            >
          </td>
          <td>{{ date(row.first_seen) }}</td>
          <td>{{ date(row.last_seen) }}</td>
          <td v-if="!row.resolved_at">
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
                busy || loading || !!pending || !ui.can('ops.alerts.write')
              "
              @click="pending = { id: row.id, action: 'silence' }"
            >
              {{ t('silence') }}</button
            ><button
              v-if="isSilent(row)"
              :disabled="
                busy || loading || !!pending || !ui.can('ops.alerts.write')
              "
              @click="pending = { id: row.id, action: 'unsilence' }"
            >
              {{ t('unsilence') }}
            </button>
          </td>
          <td v-else>—</td>
        </tr>
      </tbody>
    </table>
    <p v-if="!loading && !error && !visible.length">{{ t('empty') }}</p>
    <p class="muted">{{ t('historyHint') }}</p>
    <AdminDialog
      :open="!!detail"
      :title="t('deliveryResults')"
      @close="detail = undefined"
    >
      <div v-if="detail" class="head">
        <strong>{{ subject(detail) }}</strong>
        <button :disabled="loading || busy" @click="show(detail)">
          {{ t('refreshDelivery') }}
        </button>
      </div>
      <p v-if="loading" role="status">{{ t('loading') }}</p>
      <p v-if="error" role="alert">{{ error }}</p>
      <table>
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
            <td>{{ delivery.channelName || delivery.channelId }}</td>
            <td>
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
            </td>
            <td>{{ delivery.attempts }}</td>
            <td>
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
      <p v-if="!loading && !error && !deliveries.length">{{ t('empty') }}</p>
    </AdminDialog>
    <ActionConfirm
      :message="pending ? t('confirmText') : undefined"
      :busy="busy"
      @confirm="confirm"
      @cancel="pending = undefined"
    />
  </section>
</template>
