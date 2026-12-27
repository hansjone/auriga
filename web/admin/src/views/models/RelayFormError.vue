<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
const props = defineProps<{ message: string }>();
const banner = ref<globalThis.HTMLElement>();
function reveal() {
  // The dialog body scrolls independently of its footer.
  banner.value?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
}
onMounted(reveal);
watch(() => props.message, reveal, { flush: 'post' });
</script>

<template>
  <span ref="banner" class="relay-form-error relay-wide" role="alert">{{
    message
  }}</span>
</template>

<style scoped>
.relay-form-error {
  display: block;
  margin: 8px 0;
  border-inline-start: 3px solid var(--el-color-danger);
  border-radius: 4px;
  padding: 8px 12px;
  color: var(--el-text-color-primary);
  background: var(--el-color-danger-light-9);
  font-size: 14px;
  line-height: 1.5;
  overflow-wrap: anywhere;
  scroll-margin-block: 12px;
}
</style>
