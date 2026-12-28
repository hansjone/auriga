<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useAdminI18n } from '../admin/messages';
import { useOpsRuntime, staleReport } from '../admin/useOpsRuntime';
import { opsRuntimeApi } from '../admin/opsRuntimeApi';
import { ElButton } from 'element-plus';
import OpsSetupHelp from './ops/OpsSetupHelp.vue';
import AdminCopyableId from '../admin/ui/AdminCopyableId.vue';
import { localTime } from './ops/backupLabels';
import ConsoleBuild from './ConsoleBuild.vue';
import '../admin/management.css';
const { t } = useAdminI18n();
const {
  value: report,
  load,
  busy,
  setupRequired,
  error,
} = useOpsRuntime('ops.inventory.read', opsRuntimeApi.inventory, t);
const inventory = computed(() => report.value?.inventory);
const now = ref(Date.now());
let timer: number;
onMounted(() => {
  void load();
  timer = globalThis.window.setInterval(() => (now.value = Date.now()), 15000);
});
onBeforeUnmount(() => globalThis.window.clearInterval(timer));

const { locale } = useI18n();
const labels = computed(() =>
  locale.value === 'en'
    ? {
        title: 'About',
        reload: 'Refresh service versions',
        version: 'Admin console release',
        services: 'Service versions and image IDs at last report',
        missing: 'No service versions reported',
        expired: 'Report expired',
        unknown: 'Unknown',
        upstreamVersion: 'Upstream version',
        commit: 'Source commit',
        branch: 'Site branch',
        dirty: 'Uncommitted changes',
        siteChanges: 'Contains site changes',
        snapshotSha256: 'Source SHA-256',
        builtAt: 'Build time',
        yes: 'Yes',
        no: 'No',
        absent: 'This release has no recorded build provenance.',
        loading: 'Loading…',
      }
    : {
        title: '关于',
        reload: '重新读取服务版本',
        version: '管理台发行版本',
        services: '服务端版本和镜像摘要（最近上报）',
        missing: '尚无服务端版本上报',
        expired: '上报已过期',
        unknown: '未知',
        upstreamVersion: '上游版本',
        commit: '源码提交',
        branch: '现场分支',
        dirty: '工作区未提交改动',
        siteChanges: '含现场改动',
        snapshotSha256: '源码 SHA-256',
        builtAt: '构建时间',
        yes: '是',
        no: '否',
        absent: '当前发行尚未记录版本来源',
        loading: '加载中…',
      },
);
const fields = [
  'version',
  'upstreamVersion',
  'commit',
  'branch',
  'dirty',
  'siteChanges',
  'snapshotSha256',
  'builtAt',
] as const;
const source = ref<Record<string, string | boolean> | null>(null);
const loading = ref(true);
const controller = new globalThis.AbortController();
onBeforeUnmount(() => controller.abort());
onMounted(async () => {
  try {
    const response = await globalThis.fetch('/provenance.json', {
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!response.ok) return;
    const data: unknown = await response.json();
    if (!data || typeof data !== 'object') return;
    const record = data as Record<string, unknown>;
    if (
      !fields.every(
        (key) =>
          typeof record[key] ===
          (key === 'dirty' || key === 'siteChanges' ? 'boolean' : 'string'),
      )
    )
      return;
    source.value = record as Record<string, string | boolean>;
  } catch {
    source.value = null;
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <section class="management">
    <div class="head">
      <h1>{{ labels.title }}</h1>
    </div>
    <ConsoleBuild />
    <h2>{{ labels.version }}</h2>
    <p v-if="loading" role="status">{{ labels.loading }}</p>
    <div v-else-if="source" class="details">
      <dl>
        <template v-for="key in fields" :key="key">
          <dt>{{ labels[key] }}</dt>
          <dd>
            {{
              key === 'dirty' || key === 'siteChanges'
                ? source[key]
                  ? labels.yes
                  : labels.no
                : source[key] || '—'
            }}
          </dd>
        </template>
      </dl>
    </div>
    <p v-else role="status" class="muted">{{ labels.absent }}</p>
    <div class="head">
      <h2>{{ labels.services }}</h2>
      <ElButton :disabled="busy" @click="load">{{ labels.reload }}</ElButton>
    </div>
    <p v-if="busy">{{ labels.loading }}</p>
    <template v-else-if="error"
      ><p role="status">{{ error }}</p>
      <OpsSetupHelp v-if="setupRequired" kind="inventory"
    /></template>
    <div v-else-if="inventory?.items.length" class="details">
      <p>
        <time :title="inventory.reportedAt">{{
          localTime(inventory.reportedAt, locale)
        }}</time>
        <strong v-if="staleReport(inventory.reportedAt, now)">{{
          labels.expired
        }}</strong>
      </p>
      <dl>
        <template v-for="item in inventory.items" :key="item.name"
          ><dt>{{ item.name }}</dt>
          <dd class="image-version">
            <span>{{ item.version || t('opsVersionAbsent') }}</span>
            <AdminCopyableId
              v-if="
                !item.version && /^sha256:[a-f0-9]{64}$/i.test(item.imageId)
              "
              :value="item.imageId"
            /></dd
        ></template>
      </dl>
    </div>
    <p v-else>{{ labels.missing }}</p>
  </section>
</template>
<style scoped>
.image-version {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem 1rem;
  min-width: 0;
  overflow-wrap: anywhere;
}
.image-version :deep(.admin-copyable-id) {
  max-width: 100%;
  min-width: 0;
}
.image-version :deep(code) {
  overflow-wrap: anywhere;
  white-space: normal;
}
</style>
