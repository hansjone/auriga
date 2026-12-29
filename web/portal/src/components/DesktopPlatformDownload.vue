<script setup lang="ts">
import { computed, onMounted, shallowRef, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { isApiError } from '@auriga/shared';
import { desktopDownloadApi } from '../api';
import type { components } from '../../../shared/src/generated/resource';
type Manifest = components['schemas']['DesktopManifest'];
const props = defineProps<{ platform: Manifest['platform'] }>();
const emit = defineEmits<{ visible: []; empty: [] }>();
const platformName = computed(() =>
  props.platform === 'linux-x64' ? 'Linux x64' : 'Windows',
);
const { t } = useI18n({
  useScope: 'local',
  messages: {
    'zh-CN': {
      download: '下载 {platform} 版',
      downloadBeta: '下载 {platform} 公测版',
      unavailable: '暂未开放下载',
      failed: '无法读取版本',
      retry: '重试',
      loading: '正在读取版本…',
    },
    en: {
      download: 'Download for {platform}',
      downloadBeta: 'Download {platform} beta',
      unavailable: 'Downloads unavailable',
      failed: 'Could not load release',
      retry: 'Retry',
      loading: 'Loading release…',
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
const loading = ref(false);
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
  } catch (e) {
    if (isApiError(e) && e.status === 404) {
      emit('empty');
      return;
    }
    error.value =
      isApiError(e) && (e.status === 401 || e.status === 403)
        ? 'unavailable'
        : 'failed';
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
    :data-platform="platform"
  >
    <a
      v-if="release"
      class="download-button"
      :title="`${release.version} · ${(release.sizeBytes / 1048576).toFixed(1)} MiB`"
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
      {{ downloadLabel }}
    </a>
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
.platform-download,
.download-status,
.download-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  font-size: 14px;
}
.download-icon {
  flex-shrink: 0;
  width: 17px;
  height: 17px;
  color: var(--portal-link);
}
.retry-btn,
.download-button {
  min-height: 40px;
  padding: 0 16px;
  border: 1px solid var(--auriga-border-strong);
  color: var(--auriga-text);
  background: var(--download-bg);
  border-radius: 9px;
  cursor: pointer;
  font-weight: 550;
  text-decoration: none;
  box-sizing: border-box;
}
.retry-btn:hover,
.download-button:hover {
  color: var(--portal-link);
  border-color: currentColor;
}
a:focus-visible,
button:focus-visible {
  outline: 2px solid var(--auriga-focus);
  outline-offset: 3px;
}
.download-status {
  margin: 0;
  font-size: 13px;
  color: var(--auriga-muted);
}
.retry-btn {
  padding: 0 10px;
  font: inherit;
}
</style>
