<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  ElButton,
  ElDropdown,
  ElDropdownItem,
  ElDropdownMenu,
} from 'element-plus';
import { BrandMark, hasCloudAgents, isApiError, type Me } from '@auriga/shared';
import { iamApi, redirectToLogin } from '../api';
import {
  loginInfoText,
  watchLoginInfo,
} from '../../../shared/src/native-login/login-info';
import CloudAgentList from './CloudAgentList.vue';
import PlacementEntry from './PlacementEntry.vue';
import InstanceCard from '../components/InstanceCard.vue';
import { readPlacementConfig } from './placement-config';
import { placementMessages } from './placement-messages';
import DesktopDownload from '../components/DesktopDownload.vue';
import { portalMessages } from '../portal-messages';

const { t, locale } = useI18n();
const { t: portalT } = useI18n({
  useScope: 'local',
  messages: {
    'zh-CN': {
      ...portalMessages['zh-CN'],
      backToShared: placementMessages['zh-CN'].backToShared,
    },
    en: {
      ...portalMessages.en,
      backToShared: placementMessages.en.backToShared,
    },
  },
});
const me = ref<Me | null>(null);
const cloud = hasCloudAgents();
const signingOut = ref(false);
const logoutFailed = ref(false);
const sharedPlacementEnabled =
  !cloud && readPlacementConfig().sharedPlacementEnabled;
const personalFallback = ref(false);
const loginInfo = ref<Me['uacLoginInfo']>();
const department = computed(() => loginInfoText(loginInfo.value, locale.value));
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
  loadError.value = false;
  try {
    const value = await iamApi.getMe();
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
    <header class="topbar">
      <RouterLink class="brand" to="/" :aria-label="t('home.title')"
        ><BrandMark :size="28" />{{ t('brand') }}</RouterLink
      >
      <nav class="actions">
        <RouterLink class="security-link" to="/account/security">{{
          portalT('security')
        }}</RouterLink>
        <ElButton text @click="language">{{ t('language') }}</ElButton>
        <ElButton text @click="theme">{{ t('theme') }}</ElButton>
        <ElDropdown v-if="me">
          <ElButton text>{{ me.account.displayName }}</ElButton>
          <template #dropdown>
            <ElDropdownMenu>
              <ElDropdownItem @click="logout">{{
                t('login.logout')
              }}</ElDropdownItem>
            </ElDropdownMenu>
          </template>
        </ElDropdown>
      </nav>
    </header>
    <main class="content auriga-glass">
      <h1 v-if="!cloud">{{ t('home.title') }}</h1>
      <p v-if="logoutFailed" role="alert">{{ portalT('logoutFailed') }}</p>
      <p v-if="me && department" data-testid="uac-department">
        {{ department }}
      </p>
      <template v-if="me && !signingOut">
        <CloudAgentList v-if="cloud" />
        <PlacementEntry
          v-else-if="sharedPlacementEnabled && !personalFallback"
          @fallback="personalFallback = true"
        />
        <template v-else>
          <InstanceCard />
          <ElButton
            v-if="sharedPlacementEnabled"
            text
            data-testid="back-to-shared"
            @click="personalFallback = false"
            >{{ portalT('backToShared') }}</ElButton
          >
        </template>
      </template>
      <DesktopDownload v-if="me" :class="{ downloads: cloud }" />
      <p v-if="loadError" role="alert">{{ t('errors.unknown') }}</p>
      <ElButton v-if="loadError" @click="loadMe">{{
        t('login.retry')
      }}</ElButton>
    </main>
  </div>
</template>

<style scoped>
.shell {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  background:
    radial-gradient(70% 42% at 50% -6%, #0d2438 0%, rgba(13, 36, 56, 0) 68%),
    var(--auriga-bg);
}
.topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  padding: 0.7rem 1.5rem;
  border-bottom: 1px solid var(--auriga-border);
  background: rgba(7, 22, 36, 0.62);
  backdrop-filter: blur(16px) saturate(130%);
}
.shell.light {
  background: var(--auriga-bg);
}
.shell.light .topbar {
  background: var(--auriga-surface);
}
.brand {
  color: inherit;
  text-decoration: none;
  font-weight: 650;
  display: flex;
  align-items: center;
  gap: 10px;
  letter-spacing: -0.02em;
  font-size: 15px;
}
.actions {
  flex-wrap: wrap;
  display: flex;
  align-items: center;
  gap: 0.25rem;
}
.security-link {
  color: var(--auriga-muted);
  font-size: 14px;
  margin-right: 8px;
  text-decoration: none;
}
.security-link:hover {
  color: var(--auriga-text);
}
.content {
  margin: 1.75rem auto 2.5rem;
  width: min(720px, calc(100% - 2rem));
}
.content h1 {
  margin: 0 0 0.5rem;
  font-size: 1.5rem;
  font-weight: 600;
  letter-spacing: -0.03em;
  line-height: 1.3;
}
.content > p {
  margin: 0 0 1.25rem;
  color: var(--auriga-muted);
  font-size: 0.875rem;
}
.downloads {
  border-top: 1px solid var(--auriga-border);
  margin-top: 0.5rem;
  padding-top: 1.25rem;
}
.muted {
  color: var(--auriga-muted);
}
</style>
