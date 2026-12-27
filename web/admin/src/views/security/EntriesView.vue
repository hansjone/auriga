<script setup lang="ts">
import {
  computed,
  inject,
  onMounted,
  onBeforeUnmount,
  ref,
  shallowRef,
} from 'vue';
import { routeLocationKey } from 'vue-router';
import EntryObservation from './EntryObservation.vue';
import { ElButton } from 'element-plus';
import { isApiError } from '@auriga/shared';
import { securityApi, type SecurityEntries } from '../../admin/securityApi';
import { relayEndpoint } from '../../admin/relayEndpoint';
import { adminApi } from '../../admin/api';
import { useAdminI18n } from '../../admin/messages';
import '../../admin/management.css';
const { t } = useAdminI18n();
const entries = shallowRef<SecurityEntries>();
const relay = computed(() =>
  relayEndpoint(entries.value?.relayPublicUrl, entries.value?.adminOrigin),
);
const loading = ref(false),
  error = ref('');
const route = inject(routeLocationKey, null);
const now = ref(Date.now());
let timer: ReturnType<typeof globalThis.setInterval> | undefined;
let alive = true;
onBeforeUnmount(() => {
  alive = false;
  globalThis.clearInterval(timer);
});
async function load() {
  if (loading.value) return;
  loading.value = true;
  error.value = '';
  entries.value = undefined;
  try {
    const membership = await adminApi.membership();
    if (!alive) return;
    if (!membership.permissions.includes('org.policies.read')) {
      error.value = t('forbidden');
      return;
    }
    const result = await securityApi.entries();
    if (alive) {
      now.value = Date.now();
      entries.value = result;
    }
  } catch (failure) {
    if (alive)
      error.value = t(
        isApiError(failure) && failure.status === 403
          ? 'forbidden'
          : 'unavailable',
      );
  } finally {
    if (alive) loading.value = false;
  }
}
onMounted(() => {
  void load();
  timer = globalThis.setInterval(() => {
    now.value = Date.now();
  }, 15000);
});
</script>
<template>
  <section class="management">
    <div class="head">
      <h1>{{ t('securityEntries') }}</h1>
      <ElButton :loading="loading" @click="load">{{ t('refresh') }}</ElButton>
    </div>
    <p v-if="error" role="alert" class="error">{{ error }}</p>
    <div v-if="entries" class="details">
      <h2>{{ t('securityConfigured') }}</h2>
      <p class="muted">{{ t('securityEntryHint') }}</p>
      <dl>
        <dt>{{ t('securityPortal') }}</dt>
        <dd>
          <EntryObservation
            :origin="entries.portalOrigin"
            :probe="entries.portalProbe"
            :now="now"
            :selected="route?.query.entry === 'portal'"
          />
        </dd>
        <dt>{{ t('securityAdmin') }}</dt>
        <dd>
          <EntryObservation
            :origin="entries.adminOrigin"
            :probe="entries.adminProbe"
            :now="now"
            :selected="route?.query.entry === 'admin'"
          />
        </dd>
        <dt>{{ t('securityTransport') }}</dt>
        <dd>
          {{
            entries.portalOrigin.startsWith('https:')
              ? t('securityHttps')
              : t('securityHttp')
          }}
          /
          {{
            entries.adminOrigin.startsWith('https:')
              ? t('securityHttps')
              : t('securityHttp')
          }}
        </dd>
        <dt>{{ t('securityInstances') }}</dt>
        <dd>
          {{
            entries.mode === 'ip' ? t('securityPath') : t('securitySubdomain')
          }}
          {{ entries.instanceParentDomain }}
        </dd>
      </dl>
      <h2>{{ t('securityRelay') }}</h2>
      <template v-if="relay?.url">
        <p class="muted">{{ t('securityRelayScope') }}</p>
        <code class="relay-address">{{ relay.url }}</code>
      </template>
      <p v-else-if="relay?.requiresHttps" class="muted">
        {{ t('securityRelayHttps') }}
      </p>
      <p v-else class="muted">{{ t('securityRelayHint') }}</p>
    </div>
  </section>
</template>

<style scoped>
.relay-address {
  display: block;
  padding: 10px 12px;
  background: var(--auriga-field-bg);
  border-radius: 8px;
  overflow-wrap: anywhere;
}
</style>
