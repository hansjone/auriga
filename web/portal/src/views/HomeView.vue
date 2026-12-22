<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  ElButton,
  ElDropdown,
  ElDropdownItem,
  ElDropdownMenu,
} from 'element-plus';
import { BrandMark, isApiError, type Me } from '@auriga/shared';
import { iamApi, redirectToLogin } from '../api';
import {
  loginInfoText,
  watchLoginInfo,
} from '../../../shared/src/native-login/login-info';
import CloudAgentList from './CloudAgentList.vue';
import DesktopDownload from '../components/DesktopDownload.vue';
import AurigaBackdrop from '../components/AurigaBackdrop.vue';
import { portalMessages } from '../portal-messages';
import { requirePortalSession } from '../portal-session';

const { t, locale } = useI18n();
const { t: portalT } = useI18n({
  useScope: 'local',
  messages: portalMessages,
});
const me = ref<Me | null>(null);
const signingOut = ref(false);
const logoutFailed = ref(false);
const loginInfo = ref<Me['uacLoginInfo']>();
const department = computed(() => loginInfoText(loginInfo.value, locale.value));
const avatarInitial = computed(() => {
  const name = me.value?.account.displayName?.trim();
  return name ? [...name][0]!.toUpperCase() : 'A';
});
let infoMonitor: ReturnType<typeof watchLoginInfo> | undefined;
const light = ref(document.documentElement.dataset.theme === 'light');
const loadError = ref(false);
const loading = ref(false);
let active = true;
onBeforeUnmount(() => {
  active = false;
  infoMonitor?.dispose();
});

async function loadMe() {
  if (loading.value) return;
  loading.value = true;
  infoMonitor?.dispose();
  loginInfo.value = undefined;
  me.value = null;
  loadError.value = false;
  try {
    const value = requirePortalSession(await iamApi.getMe());
    if (active) {
      me.value = value;
      infoMonitor = watchLoginInfo(value, () => iamApi.getMe(), {
        onInfo: (info) => {
          loginInfo.value = info;
        },
        onIdentityChanged: () => {
          me.value = null;
          redirectToLogin();
        },
        onExpired: () => {
          me.value = null;
          redirectToLogin();
        },
      });
    }
  } catch (error) {
    if (!active) return;
    if (isApiError(error) && error.status === 401) {
      me.value = null;
      redirectToLogin();
    } else loadError.value = true;
  } finally {
    if (active) loading.value = false;
  }
}
onMounted(loadMe);

function language() {
  locale.value = locale.value === 'en' ? 'zh-CN' : 'en';
  document.documentElement.lang = locale.value;
}

function theme() {
  light.value = !light.value;
  document.documentElement.dataset.theme = light.value ? 'light' : 'dark';
}

async function logout() {
  if (signingOut.value) return;
  signingOut.value = true;
  logoutFailed.value = false;
  try {
    await iamApi.logout();
    infoMonitor?.dispose();
    loginInfo.value = undefined;
    me.value = null;
    redirectToLogin();
  } catch {
    signingOut.value = false;
    logoutFailed.value = true;
  }
}
</script>

<template>
  <div class="shell" :class="{ light }">
    <AurigaBackdrop :light="light" variant="workspace" />
    <header class="topbar">
      <div class="topbar-inner">
        <RouterLink class="brand" to="/" :aria-label="t('home.title')"
          ><BrandMark :size="28" /><span>{{ t('brand') }}</span></RouterLink
        >
        <nav class="actions">
          <RouterLink class="nav-link security-link" to="/account/security">{{
            portalT('security')
          }}</RouterLink>
          <span class="nav-divider" aria-hidden="true" />
          <ElButton class="nav-btn" text @click="language">{{
            t('language')
          }}</ElButton>
          <ElButton class="nav-btn" text @click="theme">{{
            t('theme')
          }}</ElButton>
          <ElDropdown v-if="me" trigger="click">
            <ElButton class="nav-btn user-trigger" text>
              <span class="user-avatar" aria-hidden="true">{{
                avatarInitial
              }}</span>
              <span class="user-name">{{ me.account.displayName }}</span>
              <svg
                class="user-chevron"
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="m4.5 6.5 3.5 3.5 3.5-3.5"
                  stroke="currentColor"
                  stroke-width="1.5"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              </svg>
            </ElButton>
            <template #dropdown>
              <ElDropdownMenu>
                <ElDropdownItem @click="logout">{{
                  t('login.logout')
                }}</ElDropdownItem>
              </ElDropdownMenu>
            </template>
          </ElDropdown>
        </nav>
      </div>
    </header>
    <main class="portal-main">
      <div v-if="logoutFailed" class="alert-banner" role="alert">
        {{ portalT('logoutFailed') }}
      </div>
      <div v-if="loadError" class="auriga-glass error-card">
        <p class="error-text" role="alert">{{ t('errors.unknown') }}</p>
        <ElButton type="primary" @click="loadMe">{{
          t('login.retry')
        }}</ElButton>
      </div>
      <template v-if="me">
        <div v-if="department" class="context-bar">
          <p class="department-pill" data-testid="uac-department">
            <svg
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M2.5 13.5h11M4 13.5V4.5l4-2 4 2v9M6.5 7h3M6.5 9.5h3"
                stroke="currentColor"
                stroke-width="1.3"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
            <span>{{ department }}</span>
          </p>
        </div>
        <section class="content auriga-glass agents-card">
          <CloudAgentList v-if="!signingOut" />
        </section>
        <section class="auriga-glass downloads-card">
          <header class="downloads-head">
            <div>
              <h2>{{ portalT('desktopTitle') }}</h2>
              <p>{{ portalT('desktopSubtitle') }}</p>
            </div>
          </header>
          <DesktopDownload class="downloads" variant="compact" />
        </section>
      </template>
    </main>
  </div>
</template>

<style scoped>
.shell {
  position: relative;
  isolation: isolate;
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  background: #04070e;
  --portal-row-bg: rgba(15, 24, 41, 0.56);
  --portal-row-hover: rgba(21, 34, 58, 0.74);
  --portal-row-border: rgba(154, 190, 232, 0.13);
  --portal-row-border-hover: rgba(154, 198, 244, 0.3);
  --portal-row-shadow-hover: 0 14px 30px -18px rgba(0, 0, 0, 0.58);
}
.shell.light {
  background: #f2f6fb;
  --portal-row-bg: #f6f9fd;
  --portal-row-hover: #ffffff;
  --portal-row-border: rgba(30, 58, 95, 0.11);
  --portal-row-border-hover: rgba(37, 99, 235, 0.28);
  --portal-row-shadow-hover: 0 12px 26px -18px rgba(15, 36, 62, 0.18);
}
.topbar {
  position: sticky;
  top: 0;
  z-index: 20;
  border-bottom: 1px solid rgba(148, 184, 224, 0.12);
  background: rgba(6, 11, 20, 0.72);
  backdrop-filter: blur(22px) saturate(150%);
}
.shell.light .topbar {
  border-bottom-color: rgba(30, 58, 95, 0.1);
  background: rgba(248, 251, 255, 0.8);
}
.topbar-inner {
  max-width: 1120px;
  margin: 0 auto;
  padding: 0.85rem 2rem;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 14px;
  box-sizing: border-box;
}
.brand {
  color: var(--auriga-text);
  text-decoration: none;
  font-weight: 650;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  letter-spacing: -0.02em;
  font-size: 15px;
  transition: opacity 0.16s ease;
}
.brand:hover {
  opacity: 0.88;
}
.actions {
  flex-wrap: wrap;
  display: flex;
  align-items: center;
  gap: 4px;
}
.nav-link,
.actions :deep(.nav-btn.el-button) {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 10px;
  margin: 0;
  border-radius: 8px;
  font-size: 13.5px;
  font-weight: 500;
  color: var(--auriga-muted);
  text-decoration: none;
  background: transparent;
  transition:
    color 0.16s ease,
    background-color 0.16s ease;
}
.nav-link:hover,
.actions :deep(.nav-btn.el-button:hover) {
  color: var(--auriga-text);
  background: var(--auriga-field-hover);
}
.nav-divider {
  width: 1px;
  height: 14px;
  margin: 0 4px;
  background: var(--auriga-border);
}
.actions :deep(.user-trigger.el-button) {
  padding-left: 6px;
  padding-right: 8px;
  color: var(--auriga-text);
}
.user-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: rgba(91, 147, 189, 0.22);
  border: 1px solid rgba(91, 147, 189, 0.35);
  color: var(--auriga-text);
  font-size: 11px;
  font-weight: 650;
  line-height: 1;
}
.shell.light .user-avatar {
  background: rgba(42, 101, 149, 0.12);
  border-color: rgba(42, 101, 149, 0.25);
  color: var(--auriga-accent);
}
.user-name {
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.user-chevron {
  opacity: 0.65;
  flex-shrink: 0;
}
.portal-main {
  position: relative;
  z-index: 1;
  width: min(960px, calc(100% - 2.5rem));
  margin: 2.75rem auto 4rem;
  display: flex;
  flex-direction: column;
  gap: 1.75rem;
}
.context-bar {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  padding: 0 0.25rem;
}
.department-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  margin: 0;
  padding: 6px 14px;
  border-radius: 999px;
  font-size: var(--auriga-font-xs);
  color: var(--auriga-muted);
  background: var(--auriga-surface);
  border: 1px solid var(--auriga-border);
  backdrop-filter: blur(12px);
}
.alert-banner {
  padding: 0.85rem 1.15rem;
  border-radius: var(--auriga-radius-sm);
  border: 1px solid rgba(224, 140, 140, 0.28);
  background: var(--auriga-danger-soft);
  color: var(--auriga-danger);
  font-size: var(--auriga-font-md);
}
.error-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  flex-wrap: wrap;
}
.error-text {
  margin: 0;
  color: var(--auriga-danger);
  font-size: var(--auriga-font-md);
}
.agents-card {
  padding: 2.25rem 2.25rem 2.1rem;
  border-radius: 20px;
  border: 1px solid rgba(154, 190, 232, 0.14);
  background: rgba(10, 17, 30, 0.72);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.08),
    0 24px 60px -30px rgba(0, 0, 0, 0.72);
  animation: cardReveal 0.45s cubic-bezier(0.22, 1, 0.36, 1) both;
}
.downloads-card {
  padding: 1.75rem 2.25rem 1.9rem;
  border-radius: 20px;
  border: 1px solid rgba(154, 190, 232, 0.12);
  background: rgba(10, 17, 30, 0.64);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.06),
    0 18px 48px -28px rgba(0, 0, 0, 0.64);
  animation: cardReveal 0.5s cubic-bezier(0.22, 1, 0.36, 1) 0.06s both;
}
.shell.light .agents-card,
.shell.light .downloads-card {
  border-color: rgba(30, 58, 95, 0.11);
  background: rgba(255, 255, 255, 0.84);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.95),
    0 18px 44px -26px rgba(15, 36, 62, 0.16);
}
@keyframes cardReveal {
  from {
    opacity: 0;
    transform: translateY(8px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .agents-card,
  .downloads-card {
    animation: none;
  }
}
.downloads-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
  margin-bottom: 1.25rem;
}
.downloads-head h2 {
  margin: 0;
  font-size: var(--auriga-font-lg);
  font-weight: 600;
  letter-spacing: -0.02em;
  color: var(--auriga-text);
}
.downloads-head p {
  margin: 0.35rem 0 0;
  font-size: var(--auriga-font-sm);
  color: var(--auriga-muted);
}
.downloads {
  margin: 0;
}
@media (max-width: 640px) {
  .topbar-inner {
    padding: 0.7rem 1rem;
  }
  .nav-divider {
    display: none;
  }
  .portal-main {
    width: calc(100% - 1.5rem);
    margin: 1.5rem auto 2.5rem;
    gap: 1.25rem;
  }
  .agents-card,
  .downloads-card {
    padding: 1.4rem 1.2rem;
  }
  .user-name {
    max-width: 110px;
  }
}
</style>
