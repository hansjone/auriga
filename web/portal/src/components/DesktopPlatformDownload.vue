<script setup lang="ts">
import { computed, onMounted, onUnmounted, shallowRef, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { isApiError } from '@auriga/shared';
import { apiClient } from '../api';
import type { components } from '../../../shared/src/generated/resource';
type Manifest = components['schemas']['DesktopManifest'];
const props = withDefaults(
  defineProps<{
    platform: Manifest['platform'];
    variant?: 'hero' | 'compact';
  }>(),
  { variant: 'hero' },
);
const isPrimaryHero = computed(
  () => props.variant === 'hero' && props.platform === 'win-x64',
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
      failed: '无法读取版本',
      retry: '重试',
      details: '版本与校验信息',
      copy: '复制校验值',
      copied: '已复制',
      copyFailed: '复制失败，请手动复制',
      loading: '正在读取版本…',
    },
    en: {
      download: 'Download for {platform}',
      downloadBeta: 'Download {platform} beta',
      empty: 'No release available',
      failed: 'Could not load release',
      retry: 'Retry',
      details: 'Release details',
      copy: 'Copy checksum',
      copied: 'Copied',
      copyFailed: 'Copy failed; select and copy manually',
      loading: 'Loading release…',
    },
  },
});
const release = shallowRef<Manifest>();
const error = ref<'' | 'empty' | 'failed'>('');
const copyStatus = ref<'' | 'copied' | 'copyFailed'>('');
const loading = ref(false);
const details = ref<globalThis.HTMLDetailsElement>();
const publishedAt = computed(() => {
  if (!release.value) return '';
  const date = new Date(release.value.publishedAt);
  return Number.isNaN(date.getTime())
    ? release.value.publishedAt
    : new Intl.DateTimeFormat(locale.value, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(date);
});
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
});
onUnmounted(() => {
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
    const candidate = await apiClient.get<Manifest>(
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
      if (props.platform !== 'linux-x64' || !isApiError(e) || e.status !== 404)
        throw e;
      release.value = await request('beta');
    }
  } catch (e) {
    error.value = isApiError(e) && e.status === 404 ? 'empty' : 'failed';
  } finally {
    loading.value = false;
  }
}
onMounted(load);
</script>

<template>
  <div
    class="platform-download"
    :class="[`is-${variant}`, { 'is-primary': isPrimaryHero }]"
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
        <span v-if="variant === 'compact'" class="version-tag">{{
          release.version
        }}</span>
      </a>
      <details ref="details" class="release-details">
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
          <time :datetime="release.publishedAt">{{ publishedAt }}</time>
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
        </div>
      </details>
    </div>
    <p v-if="loading" class="download-status" role="status">
      {{ platformName }} · {{ t('loading') }}
    </p>
    <div v-if="error" class="download-error">
      <p role="status">{{ platformName }} · {{ t(error) }}</p>
      <button type="button" class="retry-btn" @click="load">
        {{ t('retry') }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.platform-download {
  position: relative;
  text-align: center;
  font-size: 14px;
}
.platform-download:has(.release-details[open]) {
  z-index: 20;
}
.download-controls {
  display: inline-flex;
  position: relative;
  text-align: left;
  max-width: 100%;
  border-radius: 12px;
  transition:
    transform 0.18s ease,
    box-shadow 0.18s ease;
}

/* Hero secondary (glass button, e.g., Linux x64) */
.platform-download.is-hero .download-controls {
  box-shadow: 0 14px 32px -16px rgba(0, 0, 0, 0.72);
}
.platform-download.is-hero
  .download-controls:not(:has(.release-details[open])):hover {
  transform: translateY(-1px);
}
.download-button {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 13px 20px;
  background: rgba(13, 21, 36, 0.74);
  color: #e6effa;
  font-weight: 560;
  letter-spacing: -0.01em;
  text-decoration: none;
  border: 1px solid rgba(154, 190, 232, 0.22);
  border-right: 0;
  border-radius: 12px 0 0 12px;
  backdrop-filter: blur(16px);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
  transition:
    background-color 0.18s ease,
    border-color 0.18s ease,
    filter 0.18s ease,
    color 0.18s ease;
}
.download-button:hover {
  background: rgba(22, 35, 58, 0.86);
  border-color: rgba(164, 206, 252, 0.38);
}
.download-icon {
  flex-shrink: 0;
  opacity: 0.92;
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
  padding: 13px 14px;
  background: rgba(13, 21, 36, 0.74);
  color: #9cb6d4;
  border: 1px solid rgba(154, 190, 232, 0.22);
  border-left: 1px solid rgba(154, 190, 232, 0.14);
  border-radius: 0 12px 12px 0;
  backdrop-filter: blur(16px);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
  height: 100%;
  transition:
    background-color 0.18s ease,
    border-color 0.18s ease,
    color 0.18s ease;
}
.release-details summary:hover {
  background: rgba(22, 35, 58, 0.86);
  border-color: rgba(164, 206, 252, 0.38);
  color: #eef5fc;
}

/* Hero primary (high-contrast silver-white CTA for Windows) */
.platform-download.is-primary .download-controls {
  box-shadow:
    0 14px 36px -12px rgba(147, 197, 253, 0.32),
    0 4px 12px -4px rgba(0, 0, 0, 0.55);
}
.platform-download.is-primary .download-controls:hover {
  box-shadow:
    0 18px 42px -12px rgba(147, 197, 253, 0.44),
    0 6px 16px -4px rgba(0, 0, 0, 0.6);
}
.platform-download.is-primary .download-button {
  background: linear-gradient(180deg, #ffffff 0%, #e6eef8 100%);
  color: #08111e;
  font-weight: 620;
  border-color: rgba(255, 255, 255, 0.75);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.9);
}
.platform-download.is-primary .download-button:hover {
  background: linear-gradient(180deg, #ffffff 0%, #eef5fc 100%);
  border-color: #ffffff;
}
.platform-download.is-primary .release-details summary {
  background: linear-gradient(180deg, #f8fbff 0%, #dde8f5 100%);
  color: #1e334a;
  border-color: rgba(255, 255, 255, 0.75);
  border-left: 1px solid rgba(15, 23, 42, 0.12);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.9);
}
.platform-download.is-primary .release-details summary:hover {
  background: linear-gradient(180deg, #ffffff 0%, #e7f0fa 100%);
  color: #08111e;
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
  width: 100%;
  box-shadow: none;
}
.platform-download.is-compact .download-button {
  flex: 1;
  min-width: 0;
  padding: 11px 14px;
  background: var(--auriga-field-bg);
  color: var(--auriga-text);
  border: 1px solid var(--auriga-border);
  border-right: 0;
  border-radius: 10px 0 0 10px;
  backdrop-filter: none;
  box-shadow: none;
  font-size: 13.5px;
  font-weight: 550;
}
.platform-download.is-compact .download-button:hover {
  filter: none;
  background: var(--auriga-field-hover);
  border-color: var(--auriga-border-strong);
}
.platform-download.is-compact .download-icon {
  color: var(--auriga-accent-line);
}
.version-tag {
  margin-left: auto;
  padding: 1px 8px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  color: var(--auriga-muted);
  background: var(--auriga-field-hover);
  border: 1px solid var(--auriga-border);
  flex-shrink: 0;
}
.platform-download.is-compact .release-details summary {
  padding: 11px 12px;
  background: var(--auriga-field-bg);
  color: var(--auriga-muted);
  border: 1px solid var(--auriga-border);
  border-radius: 0 10px 10px 0;
  backdrop-filter: none;
  box-shadow: none;
}
.platform-download.is-compact .release-details summary:hover {
  filter: none;
  background: var(--auriga-field-hover);
  border-color: var(--auriga-border-strong);
  color: var(--auriga-text);
}

/* Release details popover */
.release-panel {
  position: absolute;
  z-index: 15;
  top: calc(100% + 10px);
  left: 50%;
  transform: translateX(-50%);
  width: min(368px, calc(100vw - 48px));
  padding: 18px 20px;
  box-sizing: border-box;
  background: rgba(10, 17, 30, 0.98);
  backdrop-filter: blur(22px) saturate(140%);
  color: #e8f0f7;
  border: 1px solid rgba(154, 190, 232, 0.22);
  border-radius: 14px;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.08),
    0 22px 48px -14px rgba(0, 0, 0, 0.72);
  text-align: left;
}
:global([data-theme='light']) .platform-download.is-compact .release-panel {
  background: rgba(255, 255, 255, 0.96);
  color: var(--auriga-text);
  border-color: var(--auriga-border-strong);
  box-shadow: 0 18px 40px -14px rgba(15, 36, 62, 0.18);
}
.platform-download.is-compact .release-panel {
  top: auto;
  bottom: calc(100% + 10px);
  left: auto;
  right: 0;
  transform: none;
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
:global([data-theme='light']) .platform-download.is-compact code {
  background: #f4f7fb;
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
:global([data-theme='light']) .platform-download.is-compact button {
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
  background: var(--auriga-field-bg);
  border-color: var(--auriga-border);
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
