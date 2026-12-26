<script setup lang="ts">
/* global HTMLElement, PointerEvent, KeyboardEvent, Node */
import {
  computed,
  onBeforeUnmount,
  onMounted,
  provide,
  readonly,
  ref,
  watch,
} from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { BRAND_NAME, BrandMark, type Me } from '@auriga/shared';
import { apiClient, iamApi } from '../api';
import { useAdminI18n } from '../admin/messages';
import {
  navigation,
  navigationGroups,
  iconPaths,
  agentAccessKey,
} from '../admin/navigation';
import { adminEntryKey, resolveEntry } from '../admin/adminEntry';
import { refreshAccessKey } from '../admin/adminEntry';
import { adminApi } from '../admin/api';
import StepUpDialog from '../admin/StepUpDialog.vue';
import '../admin/resources.css';

const { t, locale } = useI18n();
const { t: adminT } = useAdminI18n();
const router = useRouter();
const route = useRoute();
const me = ref<Me | null>(null);
const signingOut = ref(false);
const membership = ref<Awaited<ReturnType<typeof adminApi.membership>>>();
const entry = computed(() => resolveEntry(membership.value));
provide(adminEntryKey, entry);
const agentAccess = computed(() => !!entry.value('/runtime/agents'));
const retry = ref(0);
const accessFailed = ref(false);
provide(agentAccessKey, readonly(agentAccess));

const THEME_KEY = 'auriga.admin.theme';
const SIDEBAR_KEY = 'auriga.admin.sidebarCollapsed';

function readStorage(key: string): string | null {
  try {
    return globalThis.localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeStorage(key: string, value: string) {
  try {
    globalThis.localStorage.setItem(key, value);
  } catch {
    /* storage unavailable */
  }
}

const dark = ref(
  (readStorage(THEME_KEY) ??
    document.documentElement.dataset.adminTheme ??
    'dark') !== 'light',
);
document.documentElement.dataset.adminTheme = dark.value ? 'dark' : 'light';

const collapsed = ref(readStorage(SIDEBAR_KEY) === '1');
const accountOpen = ref(false);
const logoutError = ref('');
const accountMenu = ref<HTMLElement | null>(null);
let alive = true;

onBeforeUnmount(() => {
  alive = false;
  document.removeEventListener('pointerdown', onDocPointer, true);
  document.removeEventListener('keydown', onDocKey);
});

const inSection = (path: string) =>
  route.path === path || route.path.startsWith(path + '/');

const visible = computed(() =>
  navigation
    .map((item) => {
      const children = item.children.filter(([path]) => entry.value(path));
      const first = children[0]?.[0] ?? item.path;
      return { ...item, children, target: entry.value(first) };
    })
    .filter((item) => item.target),
);
const active = computed(() =>
  visible.value.find(
    (item) =>
      item.path === route.path ||
      item.children.some(
        ([path]) =>
          inSection(path) ||
          (path === '/models/manage' && inSection('/models/pools')),
      ),
  ),
);
const groupedNavigation = computed(() =>
  navigationGroups
    .map((group) => ({
      key: group.key,
      items: visible.value.filter((item) =>
        group.items.some((key) => key === item.key),
      ),
    }))
    .filter((group) => group.items.length),
);
// Let detail pages validate their own record-specific permissions.
const currentPage = computed(() => route.path.replace(/\/$/, ''));
const restricted = computed(
  () =>
    navigation.some(
      (item) =>
        item.path === currentPage.value ||
        item.children.some(([path]) => path === currentPage.value),
    ) ||
    /^\/resources\/(plugins|skills)\/(review|published|distribution)$/.test(
      currentPage.value,
    ),
);
const denied = computed(
  () => restricted.value && !entry.value(currentPage.value),
);
onMounted(async () => {
  document.addEventListener('pointerdown', onDocPointer, true);
  document.addEventListener('keydown', onDocKey);
  try {
    const result = await iamApi.getMe();
    if (alive) me.value = result;
  } catch {
    if (alive)
      void router.replace({
        path: '/login',
        query: { returnTo: route.fullPath },
      });
  }
});

let generation = 0;
async function refreshAccess() {
  const id = ++generation;
  membership.value = undefined;
  accessFailed.value = false;
  try {
    const next = await adminApi.membership();
    if (!alive || id !== generation) throw new Error('stale');
    membership.value = next;
    return next;
  } catch (error) {
    if (alive && id === generation) accessFailed.value = true;
    throw error;
  }
}
provide(refreshAccessKey, refreshAccess);
watch(
  [me, currentPage, retry],
  async ([session, path]) => {
    generation++;
    membership.value = undefined;
    accessFailed.value = false;
    if (session?.session.audience !== 'admin' || path === '/overview') return;
    try {
      const next = await refreshAccess();
      if (
        !alive ||
        path !== currentPage.value ||
        membership.value === undefined
      )
        return;
      if (path !== '/resources/plugins' && path !== '/resources/skills') return;
      const destination = resolveEntry(next)(path);
      if (destination && destination !== path)
        void router.replace({
          path: destination,
          query: route.query,
          hash: route.hash,
        });
    } catch {
      // The layout exposes a retry without mounting a restricted page.
    }
  },
  { flush: 'sync' },
);
watch(
  () => route.fullPath,
  () => {
    accountOpen.value = false;
  },
);

function language() {
  locale.value = locale.value === 'en' ? 'zh-CN' : 'en';
  document.documentElement.lang = locale.value;
}

function theme() {
  dark.value = !dark.value;
  const value = dark.value ? 'dark' : 'light';
  document.documentElement.dataset.adminTheme = value;
  writeStorage(THEME_KEY, value);
}

function toggleSidebar() {
  collapsed.value = !collapsed.value;
  writeStorage(SIDEBAR_KEY, collapsed.value ? '1' : '0');
}

function toggleAccount() {
  accountOpen.value = !accountOpen.value;
}

function onDocPointer(event: PointerEvent) {
  if (!accountOpen.value || !accountMenu.value) return;
  if (!accountMenu.value.contains(event.target as Node))
    accountOpen.value = false;
}

function onDocKey(event: KeyboardEvent) {
  if (event.key === 'Escape') accountOpen.value = false;
}

const displayName = computed(() => me.value?.account.displayName || '');
const initial = computed(() =>
  displayName.value ? displayName.value.trim().charAt(0).toUpperCase() : '',
);
const avatarFailed = ref(false);
const avatarUrl = computed(() => {
  const url = me.value?.account.avatarUrl;
  return !avatarFailed.value && url && url.startsWith('https://') ? url : '';
});

async function logout() {
  accountOpen.value = false;
  signingOut.value = true;
  apiClient.invalidatePendingRequests();
  logoutError.value = '';
  try {
    await iamApi.logout();
    if (alive) void router.replace('/login');
  } catch {
    signingOut.value = false;
    if (alive) logoutError.value = adminT('failed');
  }
}
</script>

<template>
  <div
    class="admin-shell"
    :class="{ 'is-collapsed': collapsed }"
    :data-admin-theme="dark ? 'dark' : 'light'"
  >
    <aside class="admin-side">
      <div class="admin-brand-row">
        <RouterLink
          class="admin-brand"
          to="/overview"
          :title="collapsed ? BRAND_NAME : undefined"
        >
          <BrandMark :size="30" />
          <div class="admin-brand-text">
            <strong>{{ BRAND_NAME }}</strong>
            <small>{{ adminT('navConsole') }}</small>
          </div>
        </RouterLink>
        <button
          type="button"
          class="admin-icon-btn admin-collapse-btn"
          :title="collapsed ? adminT('navExpand') : adminT('navCollapse')"
          :aria-label="collapsed ? adminT('navExpand') : adminT('navCollapse')"
          :aria-expanded="!collapsed"
          @click="toggleSidebar"
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path v-if="collapsed" d="M9 6l6 6-6 6M4 4v16M14 4h6v16h-6" />
            <path v-else d="M15 6l-6 6 6 6M20 4v16M4 4h6v16H4" />
          </svg>
        </button>
      </div>

      <nav :aria-label="adminT('navConsole')" class="admin-nav">
        <div
          v-for="group in groupedNavigation"
          :key="group.key"
          class="admin-nav-section"
        >
          <p class="admin-nav-group">{{ adminT(group.key) }}</p>
          <RouterLink
            v-for="item in group.items"
            :key="item.path"
            :to="item.target!"
            class="admin-navlink"
            :aria-current="active?.key === item.key ? 'page' : undefined"
            :aria-label="adminT(item.key)"
            :title="collapsed ? adminT(item.key) : undefined"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path :d="iconPaths[item.icon]" />
            </svg>
            <span class="admin-navlink-label">{{ adminT(item.key) }}</span>
          </RouterLink>
        </div>
      </nav>

      <div class="admin-side-bottom">
        <RouterLink
          to="/about"
          class="admin-about-link"
          :title="collapsed ? adminT('about') : undefined"
          :aria-label="adminT('about')"
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="9" />
            <path d="M12 10v6M12 7.5h.01" />
          </svg>
          <span>{{ adminT('about') }}</span>
        </RouterLink>
      </div>
    </aside>

    <div class="admin-workspace">
      <header class="admin-top">
        <nav class="admin-crumb" :aria-label="adminT('navConsole')">
          <RouterLink to="/overview" class="admin-crumb-root">{{
            adminT('navConsole')
          }}</RouterLink>
          <svg
            class="admin-crumb-sep"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            aria-hidden="true"
          >
            <path d="M6 3.5 10.5 8 6 12.5" />
          </svg>
          <strong>{{ active ? adminT(active.key) : '' }}</strong>
        </nav>

        <div class="admin-top-actions">
          <button
            type="button"
            class="admin-icon-btn"
            :title="t('language')"
            :aria-label="t('language')"
            @click="language"
          >
            {{ locale === 'en' ? '中' : 'EN' }}
          </button>
          <button
            type="button"
            class="admin-icon-btn"
            :title="t('theme')"
            :aria-label="t('theme')"
            @click="theme"
          >
            <svg
              v-if="dark"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.6"
              stroke-linecap="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="4" />
              <path
                d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4"
              />
            </svg>
            <svg
              v-else
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.6"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z" />
            </svg>
          </button>

          <div ref="accountMenu" class="admin-account">
            <button
              type="button"
              class="admin-account-trigger"
              :aria-expanded="accountOpen"
              aria-haspopup="menu"
              :aria-label="displayName || adminT('accountMenu')"
              @click="toggleAccount"
            >
              <img
                v-if="avatarUrl"
                class="admin-avatar"
                :src="avatarUrl"
                alt=""
                referrerpolicy="no-referrer"
                @error="avatarFailed = true"
              />
              <span v-else class="admin-avatar" aria-hidden="true">{{
                initial || '·'
              }}</span>
              <svg
                class="admin-account-caret"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                stroke-width="1.5"
                aria-hidden="true"
              >
                <path d="M4 6l4 4 4-4" />
              </svg>
            </button>
            <div v-if="accountOpen" class="admin-account-menu" role="menu">
              <div class="admin-account-meta">
                <span class="admin-avatar" aria-hidden="true">{{
                  initial || '·'
                }}</span>
                <div>
                  <strong>{{ displayName || adminT('accountMenu') }}</strong>
                </div>
              </div>
              <button
                type="button"
                class="admin-account-item"
                role="menuitem"
                @click="logout"
              >
                {{ t('login.logout') }}
              </button>
            </div>
          </div>
        </div>
      </header>

      <main class="admin-main">
        <p v-if="logoutError" role="alert" class="resource-error">
          {{ logoutError }}
        </p>
        <nav
          v-if="
            active?.children.length &&
            active.path !== '/members' &&
            active.path !== '/resources' &&
            active.key !== 'navRuntime' &&
            active.path !== '/models/relay'
          "
          class="admin-subnav"
          :aria-label="adminT(active.key)"
        >
          <RouterLink
            v-for="[path, key] in active.children"
            :key="path"
            :to="path"
            :aria-current="inSection(path) ? 'page' : undefined"
            >{{ adminT(key) }}</RouterLink
          >
        </nav>
        <p
          v-if="accessFailed && currentPage !== '/overview'"
          role="alert"
          class="resource-error"
        >
          {{ adminT('failed') }}
          <button type="button" @click="retry++">{{ adminT('retry') }}</button>
        </p>
        <p v-if="denied && !membership && !accessFailed" role="status">
          {{ adminT('loading') }}
        </p>
        <p v-if="denied && membership" role="alert" class="resource-error">
          {{ adminT('forbidden') }}
          <RouterLink to="/overview">{{ adminT('navOverview') }}</RouterLink>
        </p>
        <router-view
          v-else-if="
            me && !denied && (!signingOut || route.path !== '/runtime/agents')
          "
        />
      </main>
    </div>
    <StepUpDialog :me="me" />
  </div>
</template>
