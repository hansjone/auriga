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
const emit = defineEmits<{ visible: []; empty: [] }>();
const platformName = computed(() =>
  props.platform === 'linux-x64' ? 'Linux x64' : 'Windows',
);
const { t, locale } = useI18n({
  useScope: 'local',
  messages: {
    'zh-CN': {
      download: '下载 {platform} 版',
      downloadBeta: '下载 {platform} 公测版',
      unavailable: '暂未开放下载',
      failed: '无法读取版本',
      retry: '重试',
      get: '下载',
      beta: '公测版',
      details: '版本与校验信息',
      published: '发布时间',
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
      unavailable: 'Downloads unavailable',
      failed: 'Could not load release',
      retry: 'Retry',
      get: 'Download',
      beta: 'Beta',
      details: 'Release details',
      published: 'Published',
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
const downloadLabel = computed(() =>
  t(release.value?.channel === 'beta' ? 'downloadBeta' : 'download', {
    platform: platformName.value,
  }),
);
const error = ref<'' | 'unavailable' | 'failed'>('');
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
  // Keep the initial check silent so an unpublished platform never flashes.
  loading.value = error.value === 'failed';
  error.value = '';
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
      if (isApiError(e) && e.status === 404) {
        emit('empty');
        return;
      }
      error.value = 'failed';
    }
  } finally {
    loading.value = false;
  }
  emit('visible');
}
onMounted(load);
</script>

<template>
  <div
    v-if="release || error || loading"
    class="platform-download"
    :class="`is-${variant}`"
    :data-platform="platform"
  >
    <div class="platform-icon" aria-hidden="true">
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
    </div>
    <template v-if="release">
      <details ref="details" class="release-details" @toggle="refreshExpiry">
        <summary :aria-label="`${platformName} · ${t('details')}`">
          <span class="platform-title">
            {{ platformName }}
            <span v-if="release.channel === 'beta'" class="beta">{{
              t('beta')
            }}</span>
          </span>
          <span class="version">
            {{ release.version }} ·
            {{ (release.sizeBytes / 1048576).toFixed(1) }} MiB
          </span>
          <span class="details-label">
            <span>{{ t('details') }}</span>
            <svg
              class="chevron"
              width="15"
              height="15"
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
          </span>
        </summary>
        <div class="release-panel">
          <span class="published">{{ t('published') }}</span>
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
      <a
        class="download-button"
        :aria-label="downloadLabel"
        :href="`/api/resource/v1/desktop/packages/${release.sequence}`"
      >
        <svg
          width="17"
          height="17"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path
            d="M12 3v12m-5-5 5 5 5-5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"
          />
        </svg>
        {{ variant === 'hero' ? downloadLabel : t('get') }}
      </a>
    </template>
    <template v-else>
      <p class="download-status" role="status">
        <strong class="platform-title">{{ platformName }}</strong>
        <span>{{ t(error || 'loading') }}</span>
      </p>
      <button
        v-if="error === 'failed'"
        type="button"
        class="retry-btn"
        :aria-label="`${platformName} · ${t('retry')}`"
        @click="load"
      >
        {{ t('retry') }}
      </button>
    </template>
  </div>
</template>

<style scoped>
.platform-download {
  --action-width: 100px;
  display: grid;
  grid-template-columns: 32px minmax(0, 1fr) var(--action-width);
  align-items: start;
  padding: 18px 24px;
  column-gap: 16px;
  font-size: 13px;
  line-height: 1.5;
}
.platform-download.is-hero {
  --action-width: 218px;
}
.platform-icon {
  display: grid;
  place-items: center;
  height: 46px;
  color: var(--auriga-muted);
}
.download-icon {
  width: 27px;
  height: 27px;
}
[data-platform='win-x64'] .download-icon {
  color: #579cf2;
}
.release-details {
  grid-column: 2 / -1;
  grid-row: 1;
}
summary {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  margin-right: calc(var(--action-width) + 24px);
  align-items: center;
  min-height: 46px;
  column-gap: 10px;
  list-style: none;
  cursor: pointer;
  border-radius: 5px;
}
summary::-webkit-details-marker {
  display: none;
}
.platform-title {
  font-weight: 600;
  color: var(--auriga-text);
  font-size: 16px;
}
.beta {
  margin-left: 4px;
  color: var(--portal-link);
  font-size: 13px;
}
.version {
  grid-column: 1;
  color: var(--auriga-muted);
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
}
.details-label {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  grid-column: 2;
  grid-row: 1 / 3;
  color: var(--auriga-muted);
}
summary:hover .details-label,
details[open] .details-label {
  color: var(--portal-link);
}
.release-details[open] .chevron {
  transform: rotate(180deg);
}
.release-panel {
  padding: 16px 18px;
  margin-top: 14px;
  background: var(--auriga-field-bg);
  border-radius: 10px;
  border: 1px solid var(--auriga-border);
  overflow-wrap: anywhere;
}
.update-help {
  margin: 10px 0 0;
  line-height: 1.65;
}
.published {
  margin-right: 8px;
}
.published,
time,
.copy-status,
.checksum-label {
  color: var(--auriga-muted);
}
.checksum {
  margin: 12px 0;
}
code {
  display: block;
  margin-top: 4px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 13px;
  user-select: all;
}
.panel-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.copy-status {
  margin: 0;
}
button,
.download-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 36px;
  padding: 0 12px;
  border: 1px solid var(--auriga-border-strong);
  color: var(--auriga-text);
  background: transparent;
  border-radius: 8px;
  cursor: pointer;
  font: inherit;
  font-weight: 500;
  text-decoration: none;
  box-sizing: border-box;
}
.retry-btn,
.download-button {
  grid-row: 1;
  grid-column: 3;
  margin-top: 4px;
  min-height: 38px;
}
.download-button {
  background: var(--auriga-field-hover);
  font-size: 14px;
}
.retry-btn {
  color: var(--auriga-muted);
  border-color: transparent;
  padding: 0 4px;
}
button:hover,
.download-button:hover {
  color: var(--portal-link);
  border-color: currentColor;
}
a:focus-visible,
summary:focus-visible,
button:focus-visible {
  outline: 2px solid var(--auriga-focus);
  outline-offset: 3px;
}
.download-status {
  display: grid;
  align-items: center;
  margin: 0;
  min-height: 46px;
  color: var(--auriga-muted);
}
.download-button svg {
  flex-shrink: 0;
}
.is-compact:lang(en) {
  --action-width: 116px;
}
@media (max-width: 760px) {
  .platform-download {
    padding: 14px 16px;
    column-gap: 10px;
    grid-template-columns: 24px minmax(0, 1fr) var(--action-width);
  }
  .details-label > span {
    display: none;
  }
  summary {
    margin-right: calc(var(--action-width) + 12px);
    column-gap: 4px;
  }
  .release-panel {
    margin-left: -34px;
  }
}
@media (max-width: 540px) {
  .platform-download {
    --action-width: 84px;
  }
  .platform-download.is-hero,
  .platform-download.is-compact:lang(en) {
    --action-width: 90px;
  }
  .is-compact:lang(en) .download-button {
    padding-inline: 4px;
  }
  .is-compact:lang(en) .download-button svg {
    display: none;
  }
  .is-hero .release-details {
    grid-column: 2 / -1;
  }
  .is-hero summary {
    margin-right: 0;
  }
  .is-hero .download-button {
    grid-column: 1 / -1;
    grid-row: 2;
    margin-top: 10px;
  }
}
</style>
