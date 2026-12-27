<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

const { t } = useI18n({
  useScope: 'local',
  messages: {
    'zh-CN': {
      copy: '复制',
      copied: '已复制',
      failed: '无法自动复制，请选中完整内容手动复制。',
    },
    en: {
      copy: 'Copy',
      copied: 'Copied',
      failed: 'Select the full value to copy it manually.',
    },
  },
});

const props = withDefaults(
  defineProps<{
    value: string;
    copyLabel?: string;
    copiedLabel?: string;
    /** Show abbreviated UUID-style values while keeping full value in title + copy. */
    compact?: boolean;
  }>(),
  { copyLabel: undefined, copiedLabel: undefined, compact: false },
);

const feedback = ref<'idle' | 'copied' | 'failed'>('idle');
let revision = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

const display = computed(() => {
  const value = props.value;
  if (feedback.value === 'failed' || !props.compact || value.length <= 18)
    return value;
  return `${value.slice(0, 8)}…${value.slice(-4)}`;
});

function clearFeedback() {
  revision++;
  if (timer !== undefined) globalThis.clearTimeout(timer);
  timer = undefined;
  feedback.value = 'idle';
}
watch(() => props.value, clearFeedback, { flush: 'sync' });
onBeforeUnmount(clearFeedback);
async function copy() {
  clearFeedback();
  const current = revision;
  try {
    await globalThis.navigator.clipboard.writeText(props.value);
    if (current !== revision) return;
    feedback.value = 'copied';
    timer = globalThis.setTimeout(clearFeedback, 1500);
  } catch {
    if (current === revision) feedback.value = 'failed';
  }
}
</script>

<template>
  <span
    class="admin-copyable-id"
    :class="{ 'admin-copyable-id--manual': feedback === 'failed' }"
  >
    <code :title="value">{{ display }}</code>
    <button
      type="button"
      class="admin-copyable-id__btn"
      :aria-label="copyLabel || t('copy')"
      @click="copy"
    >
      {{
        feedback === 'copied'
          ? copiedLabel || t('copied')
          : copyLabel || t('copy')
      }}
    </button>
    <span
      v-if="feedback === 'failed'"
      role="status"
      class="admin-copyable-id__hint"
      >{{ t('failed') }}</span
    >
  </span>
</template>
<style scoped>
.admin-copyable-id--manual {
  flex-wrap: wrap;
  white-space: normal;
}
.admin-copyable-id--manual code {
  overflow: visible;
  white-space: normal;
  overflow-wrap: anywhere;
  user-select: all;
}
.admin-copyable-id__hint {
  flex-basis: 100%;
  font-size: 12px;
  color: var(--auriga-muted);
  white-space: normal;
  overflow-wrap: anywhere;
}
</style>
