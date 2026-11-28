<script setup lang="ts">
import { computed } from 'vue';
import { ElButton } from 'element-plus';
import type { Node } from '../../admin/api';
import { retirementBlock } from './state';
import { useNodesI18n } from './messages';
import AdminDateTime from '../../admin/ui/AdminDateTime.vue';

const props = withDefaults(
  defineProps<{
    node: Node;
    canWrite: boolean;
    locked: boolean;
    /** Hide repeated capacity block when parent already shows structured metrics. */
    compact?: boolean;
    /** Only retirement / notices — metrics rendered by parent section. */
    actionsOnly?: boolean;
  }>(),
  { compact: false, actionsOnly: false },
);
const emit = defineEmits<{ retire: [] }>();
const { t } = useNodesI18n();
const block = computed(() => retirementBlock(props.node));
const metrics = computed(
  () =>
    [
      ['cpu', props.node.usage?.cpuMillisUsed, props.node.capacity.cpuMillis],
      ['memory', props.node.usage?.memoryMbUsed, props.node.capacity.memoryMb],
      ['disk', props.node.usage?.diskGbUsed, props.node.capacity.diskGb],
      [
        'slots',
        props.node.usage?.instancesTotal,
        props.node.capacity.maxInstances,
      ],
    ] as const,
);
function metric(value: number | null | undefined) {
  return typeof value === 'number' && Number.isFinite(value)
    ? String(value)
    : t('unknown');
}
</script>
<template>
  <section class="node-diagnostics">
    <template v-if="!actionsOnly">
      <p v-if="node.status === 'offline'" class="org-notice" role="status">
        {{ t('heartbeat') }}
      </p>
      <p v-if="!compact" class="muted">{{ t('stale') }}</p>
      <div class="node-metrics">
        <article v-for="[key, used, capacity] in metrics" :key="key">
          <h4>{{ t(key) }}</h4>
          <p>
            <span>{{ metric(used) }}</span>
            <span class="muted"> / {{ metric(capacity) }}</span>
          </p>
          <p
            v-if="
              typeof used === 'number' &&
              typeof capacity === 'number' &&
              used >= capacity
            "
            class="org-error"
          >
            {{ t('full') }}
          </p>
        </article>
      </div>
      <dl v-if="!compact" class="org-detail-dl">
        <dt>{{ t('version') }}</dt>
        <dd>{{ node.agentVersion || t('unknown') }}</dd>
        <dt>{{ t('lastSeen') }}</dt>
        <dd>
          <AdminDateTime v-if="node.lastSeenAt" :value="node.lastSeenAt" />
          <template v-else>{{ t('unknown') }}</template>
        </dd>
        <dt>{{ t('certificate') }}</dt>
        <dd>
          <AdminDateTime
            v-if="node.certificateExpiresAt"
            :value="node.certificateExpiresAt"
          />
          <template v-else>{{ t('unknown') }}</template>
        </dd>
      </dl>
      <p class="muted">{{ t('compatibility') }}</p>
      <p v-if="Math.abs(node.clockSkewMs ?? 0) > 5000" role="status">
        {{ t('clock') }}
      </p>
    </template>
    <p v-if="block" data-testid="retirement-reason">{{ t(block) }}</p>
    <ElButton
      v-if="canWrite"
      plain
      type="danger"
      :disabled="locked || !!block"
      @click="!block && !locked && emit('retire')"
      >{{ t('retire') }}</ElButton
    >
  </section>
</template>

<style scoped>
.node-metrics {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  margin: 0;
}
.node-metrics article {
  border: 1px solid var(--auriga-border);
  border-radius: 8px;
  padding: 10px 12px;
}
.node-metrics h4 {
  margin: 0 0 4px;
  font-size: 12px;
  font-weight: 500;
  color: var(--auriga-muted);
}
.node-metrics p {
  margin: 0;
  font-variant-numeric: tabular-nums;
}
</style>
