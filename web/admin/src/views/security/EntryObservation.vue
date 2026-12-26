<script setup lang="ts">
import { computed } from 'vue';
import type { SecurityEntries } from '../../admin/securityApi';
import { useAdminI18n } from '../../admin/messages';
const { t } = useAdminI18n();
const props = defineProps<{
  probe?: SecurityEntries['portalProbe'];
  origin: string;
  now: number;
  selected: boolean;
}>();
const age = computed(
  () => props.now - Date.parse(props.probe?.checkedAt ?? ''),
);
const stale = computed(
  () => !Number.isFinite(age.value) || age.value > 300000 || age.value < -60000,
);
const expiry = computed(
  () => Date.parse(props.probe?.expiresAt ?? '') - props.now,
);
const certificate = computed(() => {
  if (props.probe?.state === 'certificate_expired') return 'expired';
  if (!Number.isFinite(expiry.value)) return 'unknown';
  if (expiry.value <= 0) return 'expired';
  return expiry.value <= 30 * 86400000 ? 'soon' : 'valid';
});
</script>
<template>
  <div class="observation" :class="{ selected }">
    <strong>{{ origin }}</strong>
    <span v-if="!probe">{{ t('entryProbe.missing') }}</span>
    <template v-else>
      <span :class="{ problem: stale || probe.state !== 'reachable' }">
        {{ t('entryProbe.' + (stale ? 'stale' : probe.state)) }}
        <template v-if="!stale && probe.httpStatus">
          · HTTP {{ probe.httpStatus }}</template
        >
      </span>
      <span
        v-if="
          origin.startsWith('https:') &&
          !stale &&
          probe.state !== 'certificate_expired'
        "
        :class="{ problem: certificate !== 'valid' }"
      >
        {{ t('entryCert.' + certificate) }}
        <template v-if="probe.expiresAt">
          · {{ new Date(probe.expiresAt).toLocaleString() }}</template
        >
      </span>
      <small v-if="Number.isFinite(age)"
        >{{ t('entryProbe.sample') }}
        {{ new Date(probe.checkedAt).toLocaleString() }}</small
      >
    </template>
  </div>
</template>
<style scoped>
.observation {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem 0.8rem;
  align-items: baseline;
  overflow-wrap: anywhere;
}
.observation small {
  color: var(--auriga-muted);
}
.selected {
  border-inline-start: 3px solid currentColor;
  padding-inline-start: 8px;
}
.problem {
  color: var(--el-color-danger);
  font-weight: 600;
}
</style>
