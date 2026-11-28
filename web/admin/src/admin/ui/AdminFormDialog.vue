<script setup lang="ts">
import { useSlots } from 'vue';
import AdminDialog from '../AdminDialog.vue';

withDefaults(
  defineProps<{
    open: boolean;
    title: string;
    width?: string;
    locked?: boolean;
    /** Use fixed footer + scrollable body for multi-step editors. */
    stepped?: boolean;
  }>(),
  { width: '480px', locked: false, stepped: false },
);
defineEmits<{ close: [] }>();
const slots = useSlots();
</script>

<template>
  <AdminDialog
    :open="open"
    :title="title"
    :width="width"
    :locked="locked"
    @close="$emit('close')"
  >
    <div
      class="admin-form-dialog"
      :class="{ 'admin-form-dialog--steps': stepped }"
    >
      <div class="admin-form-dialog__body">
        <slot />
      </div>
    </div>
    <template v-if="slots.footer" #footer>
      <div class="admin-form-dialog__footer">
        <slot name="footer" />
      </div>
    </template>
  </AdminDialog>
</template>
