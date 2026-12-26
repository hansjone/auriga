<script setup lang="ts">
import { computed, onMounted, onUnmounted, shallowRef, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { isApiError } from '@auriga/shared';
import { desktopDownloadApi } from '../api';
import type { components } from '../../../shared/src/generated/resource';
type Manifest = components['schemas']['DesktopManifest'];
const props = withDefaults(
  defineProps<{
    platform: Manifest['platform'];
    variant?: 'hero' | 'compact';
  }>(),
  { variant: 'hero' },
);
const platformName = computed(() =>
  props.platform === 'linux-x64' ? 'Linux x64' : 'Windows',
);
const { t, locale } = useI18n({
  useScope: 'local',
  messages: {
    'zh-CN': {
      download: '下载 {platform} 版',
      downloadBeta: '下载 {platform} 公测版',
      empty: '暂无可用版本',
      unavailable: '暂未开放下载',
      failed: '无法读取版本',
      retry: '重试',
      details: '版本与校验信息',
      copy: '复制校验值',
      copied: '已复制',
      copyFailed: '复制失败，请手动复制',
      loading: '正在读取版本…',
      validUntil: '自动更新清单有效至 {time}',
      expired: '自动更新清单已过期，仍可下载完整安装包。请联系管理员续签。',
      upgrade:
        '若旧版 Windows 客户端无法识别新版安装包，请先核对 SHA-256，再退出客户端，选择原安装目录覆盖安装，保留原数据目录。摘要不符时请勿安装。',
    },
    en: {
      download: 'Download for {platform}',
      downloadBeta: 'Download {platform} beta',
      empty: 'No release available',
      unavailable: 'Downloads unavailable',
      failed: 'Could not load release',
      retry: 'Retry',
      details: 'Release details',
      copy: 'Copy checksum',
      copied: 'Copied',
      copyFailed: 'Copy failed; select and copy manually',
      loading: 'Loading release…',
      validUntil: 'Update manifest valid until {time}',
      expired:
        'The update manifest has expired. You can still download the full installer. Ask an administrator to renew the manifest.',
      upgrade:
        'If an older Windows client cannot read the new installer, verify SHA-256, exit the client and reinstall in the existing installation folder. Keep your data directory. Do not install if the checksum differs.',
    },
  },
});
const release = shallowRef<Manifest>();
const error = ref<'' | 'empty' | 'unavailable' | 'failed'>('');
const copyStatus = ref<'' | 'copied' | 'copyFailed'>('');
const loading = ref(false);
const details = ref<globalThis.HTMLDetailsElement>();
const now = ref(Date.now());
let expiryTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
function clearExpiryTimer() {
  if (expiryTimer !== undefined) globalThis.clearTimeout(expiryTimer);
  expiryTimer = undefined;
}
function refreshExpiry() {
  clearExpiryTimer();
  now.value = Date.now();
  const expires = release.value?.notAfter;
  if (!details.value?.open || !expires) return;
  const remaining = Date.parse(expires) - now.value;
  if (remaining > 0) {
    // Manifests can outlive the maximum signed 32-bit timer delay.
    expiryTimer = globalThis.setTimeout(
      refreshExpiry,
      Math.min(remaining, 2_147_483_647),
    );
  }
}
function formatTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat(locale.value, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(date);
}
function closeDetails(event: globalThis.Event) {
  const node = details.value;
  if (!node?.open) return;
  if (event instanceof globalThis.KeyboardEvent) {
    if (event.key !== 'Escape') return;
    node.open = false;
    node.querySelector('summary')?.focus();
  } else if (
    event.target instanceof globalThis.Node &&
    !node.contains(event.target)
  ) {
    node.open = false;
  }
}
onMounted(() => {
  document.addEventListener('keydown', closeDetails);
  document.addEventListener('click', closeDetails);
  document.addEventListener('visibilitychange', refreshExpiry);
  globalThis.addEventListener('focus', refreshExpiry);
});
onUnmounted(() => {
  clearExpiryTimer();
  document.removeEventListener('visibilitychange', refreshExpiry);
  globalThis.removeEventListener('focus', refreshExpiry);
  document.removeEventListener('keydown', closeDetails);
  document.removeEventListener('click', closeDetails);
});
async function copyChecksum() {
  if (!release.value) return;
  try {
    await globalThis.navigator.clipboard.writeText(release.value.sha256);
    copyStatus.value = 'copied';
  } catch {
    copyStatus.value = 'copyFailed';
  }
}
async function load() {
  error.value = '';
  loading.value = true;
  async function request(channel: Manifest['channel']) {
    const candidate = await desktopDownloadApi.get<Manifest>(
      `/api/resource/v1/desktop/latest?platform=${props.platform}&channel=${channel}`,
      { credentials: 'omit' },
    );
    if (candidate.platform !== props.platform || candidate.channel !== channel)
      throw new Error('Unexpected desktop release');
    return candidate;
  }
  try {
    try {
      release.value = await request('stable');
    } catch (e) {
      if (!isApiError(e) || e.status !== 404) throw e;
      release.value = await request('beta');
    }
    refreshExpiry();
  } catch (e) {
    if (isApiError(e) && (e.status === 401 || e.status === 403)) {
      error.value = 'unavailable';
    } else {
      error.value = isApiError(e) && e.status === 404 ? 'empty' : 'failed';
    }
  } finally {
    loading.value = false;
  }
}
onMounted(load);
</script>

<template>
  <div
    class="platform-download"
    :class="`is-${variant}`"
    :data-platform="platform"
  >
    <div v-if="release" class="download-controls">
      <a
        class="download-button"
        :href="`/api/resource/v1/desktop/packages/${release.sequence}`"
      >
        <svg
          v-if="platform === 'win-x64'"
          class="download-icon"
          width="16"
          height="16"
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M2 3.2 7.4 2.4v5.1H2V3.2Zm6.4-.95L14 1.5v6H8.4V2.25ZM2 8.5h5.4v5.1L2 12.8V8.5Zm6.4 0H14v6l-5.6-.75V8.5Z"
            fill="currentColor"
          />
        </svg>
        <svg
          v-else
          class="download-icon"
          width="16"
          height="16"
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
        >
          <rect
            x="1.75"
            y="2.75"
            width="12.5"
            height="10.5"
            rx="2.25"
            stroke="currentColor"
            stroke-width="1.35"
          />
          <path
            d="m4.75 6.25 2 1.75-2 1.75M8.25 9.75h3"
            stroke="currentColor"
            stroke-width="1.35"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
        <span class="download-label">{{
          t(release.channel === 'beta' ? 'downloadBeta' : 'download', {
            platform: platformName,
          })
        }}</span>
      </a>
      <details ref="details" class="release-details" @toggle="refreshExpiry">
        <summary :aria-label="`${platformName} · ${t('details')}`">
          <svg
            class="chevron"
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="m4 6 4 4 4-4"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </summary>
        <div class="release-panel">
          <div class="panel-header">
            <strong>{{ platformName }} · {{ release.version }}</strong>
            <span class="panel-size"
              >{{ (release.sizeBytes / 1048576).toFixed(1) }} MiB</span
            >
          </div>
          <time :datetime="release.publishedAt">{{
            formatTime(release.publishedAt)
          }}</time>
          <p class="checksum">
            <span class="checksum-label">SHA-256</span>
            <code>{{ release.sha256 }}</code>
          </p>
          <div class="panel-actions">
            <button type="button" @click="copyChecksum">{{ t('copy') }}</button>
            <p v-if="copyStatus" class="copy-status" role="status">
              {{ t(copyStatus) }}
            </p>
          </div>
          <p v-if="release.notAfter" class="update-help">
            {{
              Date.parse(release.notAfter) <= now
                ? t('expired')
                : t('validUntil', { time: formatTime(release.notAfter) })
            }}
          </p>
          <p v-if="platform === 'win-x64'" class="update-help">
            {{ t('upgrade') }}
          </p>
        </div>
      </details>
    </div>
    <p v-if="loading" class="download-status" role="status">
      {{ platformName }} · {{ t('loading') }}
    </p>
    <div v-if="error" class="download-error">
      <p role="status">{{ platformName }} · {{ t(error) }}</p>
      <button
        v-if="error !== 'unavailable'"
        type="button"
        class="retry-btn"
        @click="load"
      >
        {{ t('retry') }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.platform-download {
  position: relative;
  text-align: center;
  font-size: 12.5px;
}
.platform-download:has(.release-details[open]) {
  z-index: 20;
}
.download-controls {
  display: inline-flex;
  position: relative;
  text-align: left;
  max-width: 100%;
  border-radius: 9px;
  transition:
    transform 0.18s ease,
    box-shadow 0.18s ease;
}

/* Hero unified obsidian-glass CTA */
.platform-download.is-hero .download-controls {
  box-shadow:
    0 12px 28px -12px rgba(0, 0, 0, 0.78),
    0 0 0 1px rgba(154, 196, 242, 0.06);
}
.platform-download.is-hero
  .download-controls:not(:has(.release-details[open])):hover {
  transform: translateY(-1px);
  box-shadow:
    0 16px 34px -12px rgba(37, 99, 235, 0.32),
    0 6px 16px -8px rgba(0, 0, 0, 0.72);
}
.download-button {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 9px 15px;
  background: linear-gradient(
    180deg,
    rgba(24, 38, 62, 0.86) 0%,
    rgba(13, 22, 38, 0.88) 100%
  );
  color: #f0f6fc;
  font-weight: 560;
  letter-spacing: -0.01em;
  text-decoration: none;
  border: 1px solid rgba(154, 194, 238, 0.26);
  border-right: 0;
  border-radius: 9px 0 0 9px;
  backdrop-filter: blur(16px);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.12);
  transition:
    background-color 0.18s ease,
    border-color 0.18s ease,
    filter 0.18s ease,
    color 0.18s ease;
}
.download-button:hover {
  filter: brightness(1.16);
  border-color: rgba(168, 210, 255, 0.45);
  color: #ffffff;
}
.download-icon {
  flex-shrink: 0;
  color: #93c5fd;
  opacity: 0.95;
}
.platform-download.is-hero .download-icon {
  width: 13.5px;
  height: 13.5px;
}
.download-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.release-details {
  display: flex;
}
.release-details summary {
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  list-style: none;
  cursor: pointer;
  padding: 9px 10px;
  background: linear-gradient(
    180deg,
    rgba(24, 38, 62, 0.86) 0%,
    rgba(13, 22, 38, 0.88) 100%
  );
  color: #a6c0dc;
  border: 1px solid rgba(154, 194, 238, 0.26);
  border-left: 1px solid rgba(154, 194, 238, 0.16);
  border-radius: 0 9px 9px 0;
  backdrop-filter: blur(16px);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.12);
  height: 100%;
  transition:
    filter 0.18s ease,
    border-color 0.18s ease,
    color 0.18s ease;
}
.release-details summary:hover {
  filter: brightness(1.16);
  border-color: rgba(168, 210, 255, 0.45);
  color: #f0f6fc;
}

.chevron {
  transition: transform 0.18s ease;
}
.release-details[open] .chevron {
  transform: rotate(180deg);
}
summary::-webkit-details-marker {
  display: none;
}

/* Compact variant inside signed-in portal */
.platform-download.is-compact {
  text-align: left;
}
.platform-download.is-compact .download-controls {
  display: flex;
}
.platform-download.is-compact .download-button {
  min-width: 0;
  flex: 1;
}
.platform-download.is-compact .download-button,
.platform-download.is-compact .release-details summary {
  padding: 9px 7px;
  background: transparent;
  color: var(--portal-link);
  border: none;
  backdrop-filter: none;
  box-shadow: none;
  font-size: 14px;
}
.platform-download.is-compact .download-icon {
  color: currentColor;
}
.platform-download.is-compact .download-button:hover,
.platform-download.is-compact .release-details summary:hover {
  background: var(--auriga-field-hover);
  filter: none;
  color: var(--auriga-text);
}
/* Release details popover */
.release-panel {
  position: absolute;
  max-height: min(65vh, 420px);
  overflow-y: auto;
  z-index: 15;
  top: calc(100% + 8px);
  left: 50%;
  transform: translateX(-50%);
  width: min(328px, calc(100vw - 48px));
  padding: 15px 16px;
  box-sizing: border-box;
  background: rgba(10, 17, 30, 0.98);
  backdrop-filter: blur(22px) saturate(140%);
  color: #e8f0f7;
  border: 1px solid rgba(154, 190, 232, 0.22);
  border-radius: 12px;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.08),
    0 22px 48px -14px rgba(0, 0, 0, 0.72);
  text-align: left;
}
.update-help {
  margin: 10px 0 0;
  line-height: 1.55;
  font-size: 12.5px;
  white-space: normal;
}
.platform-download.is-compact .release-panel {
  background: var(--el-bg-color-overlay);
  color: var(--auriga-text);
  border-color: var(--auriga-border-strong);
  box-shadow: 0 18px 40px -14px rgba(15, 36, 62, 0.18);

  left: auto;
  right: 0;
  transform: none;
}
.panel-header strong {
  overflow-wrap: anywhere;
}
.panel-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 4px;
}
.panel-size {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--auriga-muted, #97adc5);
  flex-shrink: 0;
}
time {
  display: block;
  color: var(--auriga-muted, #97adc5);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.checksum {
  margin: 12px 0;
}
.checksum-label {
  display: block;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  color: var(--auriga-muted, #97adc5);
}
code {
  display: block;
  overflow-wrap: anywhere;
  white-space: normal;
  margin-top: 6px;
  padding: 9px 11px;
  border-radius: 9px;
  background: rgba(4, 9, 18, 0.56);
  border: 1px solid rgba(154, 190, 232, 0.16);
  color: #d6e4f2;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11.5px;
  line-height: 1.5;
}
.platform-download.is-compact code {
  background: var(--auriga-field-bg);
  border-color: var(--auriga-border);
  color: var(--auriga-text);
}
.panel-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.copy-status {
  margin: 0;
  font-size: 12.5px;
  color: var(--auriga-muted, #97adc5);
}
button {
  border: 1px solid rgba(154, 190, 232, 0.28);
  color: #e8f0f7;
  background: rgba(24, 38, 62, 0.72);
  border-radius: 8px;
  padding: 6px 13px;
  cursor: pointer;
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  transition:
    border-color 0.16s ease,
    background-color 0.16s ease;
}
button:hover {
  border-color: rgba(164, 206, 252, 0.5);
  background: rgba(34, 54, 86, 0.85);
}
.platform-download.is-compact button {
  color: var(--auriga-text);
  background: var(--auriga-field-hover);
  border-color: var(--auriga-border-strong);
}
a:focus-visible,
summary:focus-visible,
button:focus-visible {
  outline: 2px solid var(--auriga-focus, #8fb9d6);
  outline-offset: 3px;
}

/* Loading & Error states */
.download-status,
.download-error {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 0;
  padding: 11px 16px;
  border-radius: 11px;
  border: 1px solid rgba(154, 190, 232, 0.18);
  background: rgba(12, 21, 36, 0.62);
  backdrop-filter: blur(12px);
  color: #97adc5;
  font-size: 13px;
  box-sizing: border-box;
}
.platform-download.is-compact .download-status,
.platform-download.is-compact .download-error {
  display: flex;
  width: 100%;
  background: transparent;
  border: none;
  padding: 6px;
  color: var(--auriga-muted);
  backdrop-filter: none;
}
.download-error p {
  margin: 0;
  min-width: 0;
}
.retry-btn {
  padding: 4px 10px;
  font-size: 12.5px;
  flex-shrink: 0;
}
@media (max-width: 760px) {
  .platform-download.is-compact .release-panel {
    left: 50%;
    right: auto;
    transform: translateX(-50%);
  }
}
</style>
