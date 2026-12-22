<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import {
  BrandMark,
  createApiClient,
  createIamApi,
  isApiError,
} from '@auriga/shared';
import { useI18n } from 'vue-i18n';
import { portalMessages } from '../portal-messages';
import { requirePortalSession } from '../portal-session';
import HomeView from './HomeView.vue';
import LandingView from './LandingView.vue';
const { t: globalT } = useI18n();
const { t } = useI18n({ useScope: 'local', messages: portalMessages });

// A public entry must not invoke the authenticated client's 401 redirect.
const session = createIamApi(createApiClient());
const state = ref<'loading' | 'guest' | 'member' | 'error'>('loading');
let active = true;
onUnmounted(() => {
  active = false;
});
async function load() {
  state.value = 'loading';
  try {
    requirePortalSession(await session.getMe());
    if (active) state.value = 'member';
  } catch (error) {
    if (active)
      state.value =
        isApiError(error) && error.status === 401 ? 'guest' : 'error';
  }
}
onMounted(load);
</script>

<template>
  <HomeView v-if="state === 'member'" />
  <LandingView v-else-if="state === 'guest'" />
  <section v-else class="entry-status auriga-glass" role="status">
    <BrandMark :size="36" class="entry-mark" />
    <template v-if="state === 'loading'">
      <span class="entry-spinner" aria-hidden="true" />
      <p class="entry-message">{{ t('entryLoading') }}</p>
    </template>
    <template v-else>
      <p class="entry-message">{{ t('entryError') }}</p>
      <div class="entry-actions">
        <button type="button" class="entry-retry" @click="load">
          {{ globalT('login.retry') }}
        </button>
        <a class="entry-login" href="/login">{{ globalT('login.title') }}</a>
      </div>
    </template>
  </section>
</template>

<style scoped>
.entry-status {
  width: min(368px, calc(100% - 2rem));
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 1rem;
  padding: 2.15rem 1.85rem;
  border-radius: 20px;
  border: 1px solid rgba(154, 190, 232, 0.16);
  background: rgba(10, 17, 30, 0.76);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.08),
    0 24px 56px -26px rgba(0, 0, 0, 0.72);
}
:global([data-theme='light']) .entry-status {
  border-color: rgba(30, 58, 95, 0.12);
  background: rgba(255, 255, 255, 0.86);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.95),
    0 18px 44px -26px rgba(15, 36, 62, 0.16);
}
.entry-mark {
  color: #9cc0dc;
}
.entry-spinner {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  border: 2px solid var(--auriga-border-strong);
  border-top-color: var(--auriga-accent-line);
  animation: spin 0.8s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
.entry-message {
  margin: 0;
  font-size: var(--auriga-font-md);
  color: var(--auriga-muted);
  line-height: 1.6;
}
.entry-actions {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.75rem;
  margin-top: 0.25rem;
}
.entry-retry,
.entry-login {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 36px;
  padding: 0 16px;
  border-radius: 9px;
  font: inherit;
  font-size: var(--auriga-font-sm);
  font-weight: 550;
  text-decoration: none;
  cursor: pointer;
  transition:
    filter 0.16s ease,
    border-color 0.16s ease,
    background-color 0.16s ease;
}
.entry-retry {
  border: 1px solid rgba(147, 197, 253, 0.32);
  background: linear-gradient(180deg, #3b82f6 0%, #2563eb 100%);
  color: #f8fbff;
}
.entry-retry:hover {
  filter: brightness(1.08);
}
.entry-login {
  border: 1px solid var(--auriga-border-strong);
  background: var(--auriga-field-bg);
  color: var(--auriga-text);
}
.entry-login:hover {
  border-color: var(--auriga-accent-line);
  background: var(--auriga-field-hover);
}
</style>
