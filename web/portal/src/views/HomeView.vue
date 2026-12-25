<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref } from 'vue';
import { useRouter } from 'vue-router';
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
import { portalMessages } from '../portal-messages';
import { requirePortalSession } from '../portal-session';

const router = useRouter();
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
// Keep the full account label in the menu, including any appended staff number.
const shortName = computed(() => {
  const name = me.value?.account.displayName?.trim() ?? '';
  if (!me.value?.session.uacSessionBinding && !me.value?.uacLoginInfo)
    return name;
  return name.replace(/\s+\d+$/, '') || name;
});
const failedAvatar = ref('');
const avatarUrl = computed(() => {
  const url = me.value?.account.avatarUrl;
  return typeof url === 'string' &&
    url.slice(0, 8).toLowerCase() === 'https://' &&
    url !== failedAvatar.value
    ? url
    : '';
});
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
      // The avatar can arrive with a pending department lookup. Apply the
      // latest account only after watchLoginInfo has checked session ownership.
      let latest = value;
      infoMonitor = watchLoginInfo(
        value,
        async () => {
          latest = await iamApi.getMe();
          return latest;
        },
        {
          onInfo: (info) => {
            if (info && latest.uacLoginInfo === info) me.value = latest;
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
        },
      );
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
    <header class="topbar">
      <div class="topbar-inner">
        <RouterLink class="brand" to="/" :aria-label="t('home.title')"
          ><BrandMark :size="32" /><span>{{ t('brand') }}</span></RouterLink
        >
        <nav class="actions">
          <ElButton
            class="nav-btn"
            text
            :aria-label="t('language')"
            :title="t('language')"
            @click="language"
            >{{ locale === 'en' ? '中文' : 'EN' }}</ElButton
          >
          <ElButton
            class="nav-btn"
            text
            :aria-label="t('theme')"
            :title="t('theme')"
            @click="theme"
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-linecap="round"
              stroke-width="1.7"
              aria-hidden="true"
            >
              <path v-if="light" d="M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10Z" />
              <g v-else>
                <circle cx="12" cy="12" r="4" />
                <path
                  d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"
                />
              </g>
            </svg>
          </ElButton>
          <ElDropdown v-if="me" trigger="click" placement="bottom-end">
            <ElButton class="nav-btn user-trigger" text :aria-label="shortName">
              <img
                v-if="avatarUrl"
                :key="avatarUrl"
                :src="avatarUrl"
                class="user-avatar"
                alt=""
                referrerpolicy="no-referrer"
                @error="failedAvatar = avatarUrl"
              />
              <span v-else class="user-avatar" aria-hidden="true">{{
                avatarInitial
              }}</span>
              <span class="user-name">{{ shortName }}</span>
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
                <li role="presentation" class="account-info">
                  <strong>{{ me.account.displayName }}</strong>
                  <p v-if="department" data-testid="uac-department">
                    {{ department }}
                  </p>
                </li>
                <ElDropdownItem @click="router.push('/account/security')">{{
                  portalT('security')
                }}</ElDropdownItem>
                <ElDropdownItem :disabled="signingOut" @click="logout">{{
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
        <CloudAgentList v-if="!signingOut" />
        <section class="downloads-row">
          <h2>{{ portalT('desktopTitle') }}</h2>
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
  background:
    radial-gradient(ellipse at 65% 0, #132b46, transparent 55%), #080f1b;
  --auriga-text: #edf4fe;
  --auriga-muted: #acbfd7;
  --portal-row-bg: linear-gradient(110deg, #14263c, #101c2e);
  --portal-row-border: #314762;
  --portal-link: #98c4ff;
  --portal-ready: #68e2bf;
  --portal-personal: #8cc5eb;
}
.shell.light {
  background:
    radial-gradient(ellipse at 65% 0, #deecfa, transparent 55%), #f2f6fb;
  --auriga-text: #172d40;
  --auriga-muted: #526b80;
  --portal-row-bg: #fff;
  --portal-row-border: #cfdfed;
  --portal-link: #235f99;
  --portal-ready: #136b59;
  --portal-personal: #1e5b8a;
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
  font-size: 17px;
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
.actions :deep(.nav-btn.el-button) {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 40px;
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
.actions :deep(.nav-btn.el-button:hover) {
  color: var(--auriga-text);
  background: var(--auriga-field-hover);
}
.actions :deep(.user-trigger > span) {
  gap: 9px;
}
.account-info {
  box-sizing: border-box;
  width: min(270px, calc(100vw - 40px));
  padding: 10px 16px 14px;
  overflow-wrap: anywhere;
  color: var(--auriga-text);
  border-bottom: 1px solid var(--auriga-border);
}
.account-info p {
  margin: 6px 0 0;
  color: var(--auriga-muted);
  font-size: 13px;
  line-height: 1.6;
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
  width: 34px;
  height: 34px;
  box-sizing: border-box;
  object-fit: cover;
  border-radius: 50%;
  background: rgba(91, 147, 189, 0.22);
  border: 1px solid rgba(91, 147, 189, 0.35);
  color: var(--auriga-text);
  font-size: 14px;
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
  width: min(808px, 90%);
  margin: clamp(42px, 10vh, 100px) auto 3rem;
  display: flex;
  flex-direction: column;
  gap: 1.25rem;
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
.downloads-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  border-top: 1px solid var(--auriga-border);
  padding-top: 1rem;
  margin-top: 0.75rem;
}
.downloads-row h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  flex-shrink: 0;
  color: var(--auriga-text);
}
.downloads {
  min-width: 0;
}
@media (max-width: 760px) {
  .downloads-row {
    display: block;
  }
  .downloads-row h2 {
    margin-bottom: 0.5rem;
  }
  .topbar-inner {
    padding: 0.7rem 1rem;
    gap: 4px;
  }
  .actions {
    gap: 0;
  }
  .actions :deep(.nav-btn.el-button) {
    padding: 0 7px;
  }
  .user-name {
    max-width: 90px;
  }
}
@media (max-width: 520px) {
  .user-name {
    display: none;
  }
  .brand {
    font-size: 15px;
    gap: 6px;
  }
}
</style>
