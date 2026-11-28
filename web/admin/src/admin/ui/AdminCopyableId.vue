<script setup lang="ts">
import { computed, ref } from 'vue';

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

const copied = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;

const display = computed(() => {
  const value = props.value;
  if (!props.compact || value.length <= 18) return value;
  return `${value.slice(0, 8)}…${value.slice(-4)}`;
});

async function copy() {
  try {
    await globalThis.navigator.clipboard.writeText(props.value);
    copied.value = true;
    if (timer) globalThis.clearTimeout(timer);
    timer = globalThis.setTimeout(() => {
      copied.value = false;
    }, 1500);
  } catch {
    /* clipboard may be denied; full value remains visible via title */
  }
}
</script>

<template>
  <span class="admin-copyable-id">
    <code :title="value">{{ display }}</code>
    <button
      type="button"
      class="admin-copyable-id__btn"
      :aria-label="copyLabel || 'Copy'"
      @click="copy"
    >
      {{ copied ? copiedLabel || 'Copied' : copyLabel || 'Copy' }}
    </button>
  </span>
</template>
