<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useAdminI18n } from '../admin/messages';
import { useOpsRuntime, staleReport } from '../admin/useOpsRuntime';
import { opsRuntimeApi } from '../admin/opsRuntimeApi';
import '../admin/management.css';
const { t } = useAdminI18n();
const {
  value: report,
  load,
  busy,
  error,
} = useOpsRuntime('ops.inventory.read', opsRuntimeApi.inventory, t);
const inventory = computed(() => report.value?.inventory);
// Vite includes the entry chunk hash even when a local build has no provenance.
const entry = globalThis.document
  .querySelector('script[type="module"][src^="/assets/index-"]')
  ?.getAttribute('src')
  ?.match(/^\/assets\/(index-[a-zA-Z0-9_-]+\.js)$/)?.[1];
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
        version: 'Admin console release',
        bundle: 'Admin entry bundle',
        services: 'Service image version labels at last report',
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
        version: '管理台发行版本',
        bundle: '管理台入口文件',
        services: '服务端镜像版本标签（最近上报）',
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
    <p v-if="entry">
      {{ labels.bundle }} · <code>{{ entry }}</code>
    </p>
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
    <h2>{{ labels.services }}</h2>
    <p v-if="busy">{{ labels.loading }}</p>
    <p v-else-if="error" role="status">{{ error }}</p>
    <div v-else-if="inventory?.items.length" class="details">
      <p>
        {{ inventory.reportedAt }}
        <strong v-if="staleReport(inventory.reportedAt, now)">{{
          labels.expired
        }}</strong>
      </p>
      <dl>
        <template v-for="item in inventory.items" :key="item.name"
          ><dt>{{ item.name }}</dt>
          <dd>{{ item.version || labels.unknown }}</dd></template
        >
      </dl>
    </div>
    <p v-else>{{ labels.missing }}</p>
  </section>
</template>
