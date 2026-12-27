<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElButton } from 'element-plus';
import { gatewayBase } from '../../admin/relayEndpoint';
import { securityApi } from '../../admin/securityApi';
import { relayApi } from '../../admin/relayApi';
import { useRelayI18n } from './relayMessages';
import { useRelayUi } from './relayUi';
import ModelsModuleShell from '../../admin/ui/ModelsModuleShell.vue';
import AdminAsyncState from '../../admin/ui/AdminAsyncState.vue';
import AdminRefreshIcon from '../../admin/ui/AdminRefreshIcon.vue';
import AdminTableToolbar from '../../admin/ui/AdminTableToolbar.vue';
import './modelUsage.css';

const { t } = useRelayI18n();
const ui = useRelayUi(t);
const counts = ref<{
  providers: [number, number];
  pools: [number, number];
  keys: [number, number];
  members: number;
}>();
const copied = ref(false);
const endpoint = ref<ReturnType<typeof gatewayBase>>();
const baseUrl = computed(() => endpoint.value?.url ?? '');
const copyFailed = ref(false);
async function readEndpoint() {
  if (!ui.can('org.policies.read')) return;
  try {
    return gatewayBase(await securityApi.entries());
  } catch {
    /* The member portal origin is optional for relay operators. */
  }
}
const { loading, error } = ui;
const asyncState = computed(() => {
  if (loading.value && !counts.value) return 'loading' as const;
  if (error.value && !counts.value) return 'error' as const;
  if (!counts.value) return 'empty' as const;
  return 'ready' as const;
});

async function load() {
  counts.value = undefined;
  copied.value = false;
  copyFailed.value = false;
  endpoint.value = undefined;
  const data = await ui.read('ai.providers.read', () =>
    Promise.all([
      relayApi.providers(ui.signal),
      relayApi.pools(ui.signal),
      relayApi.keys(ui.signal),
      readEndpoint(),
    ]),
  );
  if (data) {
    endpoint.value = data[3];
    counts.value = {
      providers: [
        data[0].items.filter((p) => p.configuration.enabled).length,
        data[0].items.length,
      ],
      pools: [
        data[1].items.filter((p) => p.enabled).length,
        data[1].items.length,
      ],
      keys: [
        data[2].items.filter((k) => k.source !== 'member' && k.active).length,
        data[2].items.filter((k) => k.source !== 'member').length,
      ],
      members: data[2].items.filter((k) => k.source === 'member').length,
    };
  }
}

async function copyBase() {
  if (!baseUrl.value) return;
  copyFailed.value = false;
  try {
    await globalThis.navigator.clipboard.writeText(baseUrl.value);
    copied.value = true;
  } catch {
    copied.value = false;
    copyFailed.value = true;
  }
}

onMounted(load);
</script>
<template>
  <ModelsModuleShell>
    <AdminTableToolbar>
      <template #filters>
        <p class="muted org-filter-hint" style="margin: 0">
          {{ t('scope') }}
        </p>
      </template>
      <template #actions>
        <RouterLink
          v-if="ui.can('ai.usage.admin')"
          class="relay-link"
          to="/models/usage"
          >{{ t('ledger.usage') }}</RouterLink
        >
        <ElButton :disabled="loading" @click="load">
          <AdminRefreshIcon />
          {{ t('refresh') }}
        </ElButton>
      </template>
    </AdminTableToolbar>

    <AdminAsyncState
      v-if="asyncState !== 'ready'"
      :state="asyncState === 'empty' ? 'loading' : asyncState"
      :message="error || ''"
      :retry-label="asyncState === 'error' ? t('refresh') : ''"
      @retry="load"
    />
    <template v-else-if="counts">
      <div class="relay-cards" role="list">
        <RouterLink
          to="/models/manage?panel=providers"
          class="relay-card"
          role="listitem"
        >
          <span>{{ t('providers') }}</span>
          <strong>{{ counts.providers[0] }}</strong>
          <small
            >{{ t('enabledCount') }} ·
            {{ t('ofTotal', { total: counts.providers[1] }) }}</small
          >
        </RouterLink>
        <RouterLink
          to="/models/manage?panel=pools"
          class="relay-card"
          role="listitem"
        >
          <span>{{ t('pools') }}</span>
          <strong>{{ counts.pools[0] }}</strong>
          <small
            >{{ t('enabledCount') }} ·
            {{ t('ofTotal', { total: counts.pools[1] }) }}</small
          >
        </RouterLink>
        <RouterLink to="/models/keys" class="relay-card" role="listitem">
          <span>{{ t('overviewKeys') }}</span>
          <strong>{{ counts.keys[0] }}</strong>
          <small
            >{{ t('activeExternalKeys') }} ·
            {{ t('ofTotal', { total: counts.keys[1] }) }} ·
            {{ t('memberKeyCount', { count: counts.members }) }}</small
          >
        </RouterLink>
      </div>

      <section class="relay-endpoint" aria-label="api">
        <h2>{{ t('endpoint') }}</h2>
        <div v-if="baseUrl" class="relay-endpoint__row">
          <code>{{ baseUrl }}</code>
          <ElButton size="small" @click="copyBase">{{
            copied ? t('copied') : t('copyEndpoint')
          }}</ElButton>
        </div>
        <p v-else-if="endpoint?.requiresHttps">
          {{ t('endpointRequiresHttps') }}
        </p>
        <p v-else>{{ t('endpointHint') }}</p>
        <p v-if="copyFailed" role="alert">{{ t('ledger.copyFailed') }}</p>
        <dl class="relay-endpoint__facts">
          <div>
            <dt>{{ t('endpointProtocol') }}</dt>
            <dd>{{ t('endpointProtocolValue') }}</dd>
          </div>
          <div>
            <dt>{{ t('endpointAuth') }}</dt>
            <dd>{{ t('endpointAuthValue') }}</dd>
          </div>
          <div>
            <dt>{{ t('endpointPaths') }}</dt>
            <dd>
              <code>GET /models</code> ·
              <code>POST /chat/completions</code>
            </dd>
          </div>
        </dl>
      </section>
    </template>
  </ModelsModuleShell>
</template>

<style scoped>
.relay-endpoint {
  margin-top: 24px;
  padding: 16px 18px;
  border: 1px solid var(--auriga-border);
  border-radius: 10px;
  background: var(--auriga-surface);
}
.relay-endpoint h2 {
  margin: 0 0 6px;
  font-size: 15px;
}
.relay-endpoint__row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-bottom: 14px;
}
.relay-endpoint__row code {
  flex: 1 1 16rem;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--auriga-field-bg, var(--admin-soft));
  overflow-wrap: anywhere;
}
.relay-endpoint__facts {
  display: grid;
  gap: 10px;
  margin: 0;
}
.relay-endpoint__facts div {
  display: grid;
  grid-template-columns: 7rem minmax(0, 1fr);
  gap: 8px 12px;
  font-size: 13px;
}
.relay-endpoint__facts dt {
  color: var(--auriga-muted);
}
.relay-endpoint__facts dd {
  margin: 0;
}
</style>
