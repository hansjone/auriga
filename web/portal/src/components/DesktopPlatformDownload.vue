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
    :class="`is-${variant}`"
    :data-platform="platform"
  >
    <div v-if="release" class="download-controls">
      <a
        class="download-button"
        :href="`/api/resource/v1/desktop/packages/${release.sequence}`"
      >
        <svg
          class="download-icon"
          width="17"
          height="17"
          viewBox="0 0 20 20"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M10 2.5v10.5m-4-4 4 4 4-4M3.5 14.5v3h13v-3"
            stroke="currentColor"
            stroke-width="1.6"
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
.download-controls {
  display: inline-flex;
  position: relative;
  text-align: left;
  max-width: 100%;
  border-radius: 10px;
  box-shadow: 0 12px 28px -12px rgba(2, 12, 24, 0.65);
  transition:
    transform 0.18s ease,
    box-shadow 0.18s ease;
}
.platform-download.is-hero .download-controls:hover {
  transform: translateY(-1px);
  box-shadow: 0 16px 32px -12px rgba(2, 12, 24, 0.75);
}
.download-button {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 15px 22px;
  background: linear-gradient(180deg, #d2e7f5 0%, #b5d7ec 100%);
  color: #092033;
  font-weight: 600;
  text-decoration: none;
  border-radius: 10px 0 0 10px;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.55);
  transition:
    filter 0.16s ease,
    background-color 0.16s ease,
    border-color 0.16s ease;
}
.download-button:hover {
  filter: brightness(1.04);
}
.download-icon {
  flex-shrink: 0;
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
  padding: 14px 16px;
  font-size: 18px;
  background: linear-gradient(180deg, #cbe3f3 0%, #b3d5eb 100%);
  color: #092033;
  border-left: 1px solid rgba(11, 34, 53, 0.18);
  border-radius: 0 10px 10px 0;
  height: 100%;
  transition: filter 0.16s ease;
}
.release-details summary:hover {
  filter: brightness(1.04);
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
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 500;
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
  width: min(360px, calc(100vw - 48px));
  padding: 18px 20px;
  box-sizing: border-box;
  background: var(--el-bg-color-overlay, #10283b);
  color: var(--auriga-text, #e8f0f7);
  border: 1px solid var(--auriga-border-strong, #365065);
  border-radius: 12px;
  box-shadow: 0 18px 36px -12px rgba(0, 0, 0, 0.48);
  text-align: left;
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
  color: var(--auriga-muted, #a9bfd0);
  flex-shrink: 0;
}
time {
  display: block;
  color: var(--auriga-muted, #a9bfd0);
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
  color: var(--auriga-muted, #a9bfd0);
}
code {
  display: block;
  overflow-wrap: anywhere;
  white-space: normal;
  margin-top: 6px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--auriga-field-bg, rgba(4, 12, 20, 0.45));
  border: 1px solid var(--auriga-border, rgba(150, 182, 208, 0.18));
  color: var(--auriga-text, #d8e5f0);
  font-size: 12px;
  line-height: 1.5;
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
  color: var(--auriga-muted, #a9bfd0);
}
button {
  border: 1px solid var(--auriga-border-strong, #51738e);
  color: var(--auriga-text, #e8f0f7);
  background: var(--auriga-field-hover, #193b55);
  border-radius: 7px;
  padding: 6px 12px;
  cursor: pointer;
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  transition:
    border-color 0.16s ease,
    background-color 0.16s ease;
}
button:hover {
  border-color: var(--auriga-accent-line, #8fb9d6);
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
  padding: 10px 14px;
  border-radius: 10px;
  border: 1px solid var(--auriga-border, rgba(150, 182, 208, 0.22));
  background: var(--auriga-field-bg, rgba(14, 30, 46, 0.42));
  color: var(--auriga-muted, #a9bfd0);
  font-size: 13px;
  box-sizing: border-box;
}
.platform-download.is-compact .download-status,
.platform-download.is-compact .download-error {
  display: flex;
  width: 100%;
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
