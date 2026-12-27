<script setup lang="ts">
import { ElDrawer } from 'element-plus';

const props = withDefaults(
  defineProps<{
    open: boolean;
    title?: string;
    size?: string;
    locked?: boolean;
  }>(),
  { size: '640px', locked: false, title: '' },
);
const emit = defineEmits<{ close: [] }>();

function beforeClose(done: () => void) {
  if (props.locked) return;
  emit('close');
  done();
}
</script>

<template>
  <ElDrawer
    :model-value="open"
    :title="title"
    :size="size"
    style="max-width: 100%"
    class="admin-detail-drawer"
    :append-to-body="false"
    :close-on-click-modal="false"
    :close-on-press-escape="!locked"
    :show-close="!locked"
    :before-close="beforeClose"
    @update:model-value="(value) => !value && !locked && emit('close')"
  >
    <template v-if="$slots.header" #header>
      <slot name="header" />
    </template>
    <div class="admin-detail-drawer__body">
      <slot />
    </div>
    <template v-if="$slots.footer" #footer>
      <div class="admin-detail-drawer__footer">
        <slot name="footer" />
      </div>
    </template>
  </ElDrawer>
</template>
