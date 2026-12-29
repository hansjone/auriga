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
    <div class="portal-main">
      <div v-if="logoutFailed" class="alert-banner" role="alert">
        {{ portalT('logoutFailed') }}
      </div>
      <p v-if="loading && !me" class="loading-status" role="status">
        {{ portalT('entryLoading') }}
      </p>
      <div v-if="loadError" class="auriga-glass error-card">
        <p class="error-text" role="alert">{{ t('errors.unknown') }}</p>
        <ElButton type="primary" @click="loadMe">{{
          t('login.retry')
        }}</ElButton>
      </div>
      <CloudAgentList v-if="me && !signingOut">
        <DesktopDownload
          variant="compact"
          :aria-label="portalT('desktopTitle')"
        />
      </CloudAgentList>
    </div>
  </div>
</template>

<style scoped>
.shell {
  position: relative;
  isolation: isolate;
  min-height: 100vh;
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  background: #02142a;
  color: #f4f9ff;
  --auriga-text: #f4f9ff;
  --auriga-muted: #bfd3e8;
  --portal-row-bg: rgb(10 34 59 / 72%);
  --portal-row-border: rgb(167 215 250 / 23%);
  --portal-link: #9bf6e6;
  --portal-ready: #7bf2cf;
  --portal-personal: #a7d9ff;
  --portal-action: #72eddb;
  --portal-action-text: #07342e;
}
.shell::before {
  content: '';
  position: fixed;
  z-index: -1;
  inset: 0;
  background:
    linear-gradient(180deg, #010f23b3, transparent 22%),
    linear-gradient(90deg, #02132999, transparent 66%),
    url('./auriga-night.webp') 62% 54% / cover no-repeat;
}
.shell.light {
  --auriga-text: #102b40;
  --auriga-muted: #455f77;
  --portal-row-bg: rgb(244 250 255 / 92%);
  --portal-row-border: rgb(255 255 255 / 64%);
  --portal-link: #086861;
  --portal-ready: #08634f;
  --portal-personal: #1e5b8a;
  --portal-action: #08736a;
  --portal-action-text: #fff;
}
.topbar-inner,
.portal-main {
  width: min(86%, 1360px);
  margin-inline: auto;
  box-sizing: border-box;
}
.topbar-inner {
  padding-block: clamp(20px, 3.8vh, 42px);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}
.brand {
  color: inherit;
  text-decoration: none;
  font-weight: 650;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  letter-spacing: -0.02em;
  font-size: 19px;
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
  font-size: 14px;
  font-weight: 550;
  color: #d2e5f7;
  text-decoration: none;
  background: transparent;
  transition:
    color 0.16s ease,
    background-color 0.16s ease;
}
.actions :deep(.nav-btn.el-button:hover) {
  color: #fff;
  background: #ffffff1a;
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
  color: #f4f9ff;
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
  background: #174363b3;
  border: 1px solid #99d3f859;
  color: #f4f9ff;
  font-size: 14px;
  font-weight: 650;
  line-height: 1;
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
  flex: 1 0 auto;
  padding-block: 28px 20px;
  display: grid;
  gap: 20px;
  grid-template-columns: min(438px, 63%);
  padding-inline-start: min(3.44vw, 54px);
}
.portal-main:has(.agent-list:not(.solo)) {
  grid-template-columns: min(536px, 66%);
}
.portal-main:has(.alert-banner) {
  grid-template-rows: auto 1fr;
}
.error-card,
.loading-status {
  align-self: center;
}
.loading-status {
  margin: 0;
  color: #d2e5f7;
}
.alert-banner {
  padding: 0.85rem 1.15rem;
  border-radius: var(--auriga-radius-sm);
  border: 1px solid rgba(224, 140, 140, 0.28);
  background: var(--portal-row-bg);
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
@media (max-width: 810px) {
  .topbar-inner,
  .portal-main {
    width: 88%;
  }
  .portal-main {
    padding-inline-start: 0;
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
@media (max-aspect-ratio: 1/1), (max-width: 630px) and (min-height: 521px) {
  .shell::before {
    position: absolute;
    inset: auto 0 0;
    height: min(62vh, 66%);
    mask-image: linear-gradient(transparent, black 41%);
    background: url('./auriga-night.webp') 79% 54% / cover no-repeat;
  }
  .portal-main,
  .portal-main:has(.agent-list:not(.solo)) {
    grid-template-columns: 100%;
    width: min(88%, 470px);
    padding-inline-start: 0;
    flex: none;
    padding-block: clamp(18px, 7vh, 74px) 38vh;
  }
}
@media (max-width: 600px) {
  .user-name {
    display: none;
  }
  .brand {
    font-size: 16px;
    gap: 7px;
  }
}
@media (max-width: 355px) {
  .topbar-inner {
    width: 92%;
    gap: 2px;
  }
  .brand {
    font-size: 15px;
    gap: 5px;
  }
  .brand :deep(.auriga-mark) {
    width: 28px;
    height: 28px;
  }
  .actions :deep(.nav-btn.el-button) {
    padding-inline: 5px;
  }
  .user-chevron {
    display: none;
  }
}
@media (max-height: 520px) and (orientation: landscape) {
  .topbar-inner {
    padding-block: 8px;
  }
  .portal-main {
    padding-block: 8px 20px;
  }
}
</style>
