<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { isApiError, mapProblemMessage } from '@auriga/shared';
import { orgApi } from '../api';

const { t } = useI18n();
const route = useRoute();
const router = useRouter();

const loading = ref(true);
const error = ref('');
const preview = ref<{
  valid: boolean;
  tenantName?: string;
  inviterName?: string;
} | null>(null);

const invitationText = computed(() => {
  const { tenantName, inviterName } = preview.value ?? {};
  const tenant = typeof tenantName === 'string' ? tenantName.trim() : '';
  const name = typeof inviterName === 'string' ? inviterName.trim() : '';
  if (!tenant) return t('invite.generic');
  return name
    ? t('invite.inviter', { name, tenant })
    : t('invite.tenantOnly', { tenant });
});

let previewedCode = '';
watch(
  () => route.params.code,
  async (code, _oldCode, onCleanup) => {
    let current = true;
    onCleanup(() => {
      current = false;
    });
    previewedCode = '';
    preview.value = null;
    error.value = '';
    loading.value = typeof code === 'string' && !!code;
    if (typeof code !== 'string' || !code) return;
    try {
      const result = await orgApi.previewInvitation(code);
      if (!current) return;
      preview.value = result;
      if (result.valid) previewedCode = code;
    } catch (e) {
      if (!current) return;
      error.value = isApiError(e)
        ? mapProblemMessage(e.problem, t)
        : t('errors.unknown');
    } finally {
      if (current) loading.value = false;
    }
  },
  { immediate: true },
);

function start() {
  if (!previewedCode || route.params.code !== previewedCode) return;
  void router.push({
    path: '/login',
    query: {
      invitation: previewedCode,
      returnTo: '/',
    },
  });
}
</script>

<template>
  <section class="invite-card auriga-glass">
    <p class="brand">{{ t('brand') }}</p>
    <h1>{{ t('invite.title') }}</h1>
    <p v-if="loading" class="muted">{{ t('login.loading') }}</p>
    <p v-else-if="error" class="error" role="alert">{{ error }}</p>
    <template v-else-if="preview?.valid">
      <p class="muted">{{ invitationText }}</p>
      <button type="button" class="primary" @click="start">
        {{ t('invite.start') }}
      </button>
    </template>
    <p v-else class="error">{{ t('invite.invalid') }}</p>
  </section>
</template>

<style scoped>
.invite-card {
  width: min(380px, 100%);
  text-align: center;
}
.brand {
  margin: 0 0 0.5rem;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  font-size: 0.75rem;
  color: var(--auriga-muted);
}
h1 {
  margin: 0 0 0.75rem;
  font-size: 1.25rem;
  font-weight: 600;
  letter-spacing: -0.02em;
  line-height: 1.3;
}
.muted {
  color: var(--auriga-muted);
  font-size: 0.875rem;
  line-height: 1.55;
}
.error {
  color: var(--auriga-danger);
  font-size: 0.875rem;
}
.primary {
  margin-top: 1rem;
  height: 2.5rem;
  padding: 0 1.15rem;
  border: 0;
  border-radius: 10px;
  background: var(--auriga-accent);
  color: #e8eef5;
  font: inherit;
  font-weight: 550;
  cursor: pointer;
}
.primary:hover {
  filter: brightness(1.06);
}
</style>
