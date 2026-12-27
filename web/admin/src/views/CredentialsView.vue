<script setup lang="ts">
import {
  computed,
  watch,
  inject,
  onMounted,
  onBeforeUnmount,
  ref,
  shallowRef,
} from 'vue';
import { ElButton, ElTable, ElTableColumn } from 'element-plus';
import { routeLocationKey } from 'vue-router';
import { sha256 } from '../admin/resourceHash';
import { isApiError } from '@auriga/shared';
import {
  credentialsApi,
  type Credential,
  type CredentialGap,
} from '../admin/credentialsApi';
import { useEntry } from '../admin/adminEntry';
import { adminApi } from '../admin/api';
import { useAdminI18n } from '../admin/messages';
import '../admin/management.css';
const { t, te } = useAdminI18n();
const route = inject(routeLocationKey, null);
const entry = useEntry();
const canViewKeys = ref(false);
const target = computed(() => {
  const id = route?.query.credential;
  return typeof id === 'string' && /^[0-9a-f]{24}$/.test(id) ? id : '';
});
const rows = shallowRef<Credential[]>([]);
const matches = shallowRef<Credential[]>([]);
const visibleRows = computed(() => (target.value ? matches.value : rows.value));
const locating = ref(false);
watch([rows, target], async ([items, key], _, onCleanup) => {
  let active = true;
  onCleanup(() => {
    active = false;
  });
  matches.value = [];
  locating.value = !!key && !!items.length;
  if (!locating.value) return;
  try {
    const found: Credential[] = [];
    for (const row of items) {
      const digest = await sha256(
        new globalThis.Blob([
          row.type + '\n' + (row.source ?? '') + '\n' + row.id,
        ]),
      );
      if (!active) return;
      if (digest.slice(0, 24) === key) found.push(row);
    }
    matches.value = found;
  } catch {
    if (active) error.value = t('failed');
  } finally {
    if (active) locating.value = false;
  }
});
function validity(row: Credential) {
  if (row.status === 'revoked') return 'revoked';
  if (row.type === 'signing' && !row.source && row.expiresAt)
    return row.status === 'expired' ? 'retainedUntil' : 'retaining';
  if (row.status === 'expired') return 'expired';
  if (!Number.isFinite(Date.parse(row.expiresAt ?? ''))) return 'missing';
  return row.expiringSoon ? 'soon' : 'known';
}
const type = ref(''),
  status = ref(''),
  soon = ref(false);
const loading = ref(false),
  allowed = ref(false);
const filtered = computed(() => !!type.value || !!status.value || soon.value);
function clearFilters() {
  if (loading.value) return;
  type.value = '';
  status.value = '';
  soon.value = false;
}
const gaps = shallowRef<CredentialGap[]>([]);
const error = ref('');
let alive = true;
onBeforeUnmount(() => {
  alive = false;
});
function failure(e: unknown) {
  return isApiError(e) && e.status === 403 ? t('forbidden') : t('failed');
}
function typeName(value: string) {
  const labels: Record<string, string> = {
    signing: 'credentialSigning',
    service: 'credentialService',
    keyset: 'credentialKeyset',
  };
  return t(labels[value] ?? 'credentialUnknown');
}
function sourceName(value: string) {
  if (value.startsWith('service:'))
    return t('credentialService') + ' ' + value.slice(8);
  const key = 'credentialSources.' + value;
  return te(key) ? t(key) : value;
}
async function load() {
  if (loading.value) return;
  loading.value = true;
  error.value = '';
  rows.value = [];
  gaps.value = [];
  allowed.value = false;
  canViewKeys.value = false;
  try {
    const membership = await adminApi.membership();
    if (!alive) return;
    if (!membership.permissions.includes('iam.credentials.read')) {
      error.value = t('forbidden');
      return;
    }
    const result = await credentialsApi.list(
      type.value,
      status.value,
      soon.value,
    );
    if (!alive) return;
    allowed.value = true;
    canViewKeys.value = membership.permissions.includes('ai.providers.read');
    rows.value = result.items;
    gaps.value = result.sourceGaps ?? [];
  } catch (e) {
    if (alive) error.value = failure(e);
  } finally {
    if (alive) loading.value = false;
  }
}
onMounted(load);
watch([type, status, soon], load);
</script>
<template>
  <section class="management credentials">
    <header class="head">
      <h1>{{ t('credentialTitle') }}</h1>
      <RouterLink
        v-if="canViewKeys && entry('/models/keys') === '/models/keys'"
        to="/models/keys"
        >{{ t('credentialRelay') }}</RouterLink
      >
    </header>
    <p v-if="allowed" class="muted">{{ t('credentialWindow') }}</p>
    <div class="label-row">
      <label
        >{{ t('credentialType') }}
        <select v-model="type" name="credentialType" :disabled="loading">
          <option value="">{{ t('credentialAll') }}</option>
          <option value="signing">{{ t('credentialSigning') }}</option>
          <option value="service">{{ t('credentialService') }}</option>
          <option value="keyset">{{ t('credentialKeyset') }}</option>
        </select></label
      >
      <label
        >{{ t('credentialStatus') }}
        <select v-model="status" name="credentialStatus" :disabled="loading">
          <option value="">{{ t('credentialAll') }}</option>
          <option
            v-for="value in [
              'active',
              'revoked',
              'expired',
              'next',
              'retiring',
            ]"
            :key="value"
            :value="value"
          >
            {{ t(`credentialStates.${value}`) }}
          </option>
        </select></label
      >
      <label
        ><input
          v-model="soon"
          type="checkbox"
          name="expiringSoon"
          :disabled="loading"
        />{{ t('credentialSoon') }}</label
      >
      <ElButton
        v-if="filtered"
        data-testid="credential-clear"
        :disabled="loading"
        @click="clearFilters"
        >{{ t('credentialClearFilters') }}</ElButton
      >
      <ElButton data-testid="refresh" :disabled="loading" @click="load">{{
        t('refresh')
      }}</ElButton>
    </div>
    <p v-if="error" role="alert" class="error">{{ error }}</p>
    <p v-if="loading || locating" role="status">{{ t('loading') }}</p>
    <template v-if="allowed">
      <p v-if="target" class="muted">
        {{ t('credentialTarget') }} ·
        <RouterLink to="/security/credentials">{{
          t('credentialAll')
        }}</RouterLink>
      </p>
      <ElTable
        v-if="!locating"
        :data="visibleRows"
        :empty-text="t(target ? 'credentialTargetMissing' : 'credentialEmpty')"
      >
        <ElTableColumn :label="t('credentialType')" width="140"
          ><template #default="{ row }">{{
            typeName(row.type)
          }}</template></ElTableColumn
        >
        <ElTableColumn :label="t('credentialSource')" min-width="160"
          ><template #default="{ row }">{{
            row.source ? sourceName(row.source) : typeName(row.type)
          }}</template></ElTableColumn
        >
        <ElTableColumn :label="t('credentialValidity')" min-width="145"
          ><template #default="{ row }"
            ><span
              :class="{
                error: ['expired', 'soon'].includes(
                  validity(row as Credential),
                ),
              }"
              >{{ t('validityLabels.' + validity(row as Credential)) }}</span
            ></template
          ></ElTableColumn
        >
        <ElTableColumn prop="id" :label="t('credentialId')" min-width="260" />
        <ElTableColumn :label="t('credentialVersion')" width="100"
          ><template #default="{ row }">{{
            row.versionLabel ?? row.id
          }}</template></ElTableColumn
        >
        <ElTableColumn :label="t('credentialStatus')" width="120"
          ><template #default="{ row }">
            {{ row.status ? t(`credentialStates.${row.status}`) : '' }}
          </template></ElTableColumn
        >
        <ElTableColumn :label="t('credentialIssued')" min-width="180"
          ><template #default="{ row }">{{
            row.issuedAt ?? t('credentialUnknown')
          }}</template></ElTableColumn
        >
        <ElTableColumn :label="t('credentialExpiry')" min-width="180"
          ><template #default="{ row }">{{
            row.expiresAt ?? t('credentialUnknown')
          }}</template></ElTableColumn
        >
      </ElTable>
      <p
        v-if="
          visibleRows.some((row) =>
            ['identity-header', 'panel-manifest', 'network-keyset'].includes(
              row.source ?? '',
            ),
          )
        "
        class="muted"
      >
        {{ t('credentialUnverifiedNote') }}
      </p>
      <aside v-if="gaps.length" class="muted" data-testid="source-gaps">
        <h2>{{ t('credentialGap') }}</h2>
        <p v-if="gaps.some((g) => g.reason === 'not_configured')">
          {{ t('credentialSourceNote') }}
        </p>
        <p v-for="gap in gaps" :key="gap.source + gap.reason">
          {{ sourceName(gap.source) }}:
          {{ t('credentialReasons.' + gap.reason) }}
        </p>
      </aside>
    </template>
  </section>
</template>
<style scoped>
.credentials select {
  color: var(--auriga-text);
  background: var(--auriga-surface);
  border: 1px solid var(--auriga-border);
  border-radius: 6px;
  padding: 6px;
}
.credentials .label-row {
  margin-bottom: 1.25rem;
}
</style>
