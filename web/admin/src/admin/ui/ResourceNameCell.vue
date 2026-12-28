<script setup lang="ts">
defineProps<{
  kind: 'plugin' | 'skill';
  name: string;
  description?: string;
  disabled?: boolean;
  buttonTestId?: string;
}>();

const emit = defineEmits<{
  open: [];
}>();
</script>

<template>
  <div class="resource-name-cell">
    <span
      class="resource-name-cell__glyph"
      :data-kind="kind"
      aria-hidden="true"
    >
      <!-- Puzzle for plugins -->
      <svg v-if="kind === 'plugin'" viewBox="0 0 20 20" fill="none">
        <path
          d="M8.2 3.5h3.1c.4 0 .7.3.7.7v1.2c0 .8.7 1.4 1.5 1.4h.2c.7 0 1.3.6 1.3 1.3v.9c0 .7-.6 1.3-1.3 1.3h-.2c-.8 0-1.5.6-1.5 1.4v1.2c0 .4-.3.7-.7.7H8.2c-.4 0-.7-.3-.7-.7v-1.2c0-.8-.7-1.4-1.5-1.4h-.2C5.1 10.3 4.5 9.7 4.5 9v-.9c0-.7.6-1.3 1.3-1.3h.2c.8 0 1.5-.6 1.5-1.4V4.2c0-.4.3-.7.7-.7Z"
          stroke="currentColor"
          stroke-width="1.35"
          stroke-linejoin="round"
        />
      </svg>
      <!-- Sparkles for skills -->
      <svg v-else viewBox="0 0 20 20" fill="none">
        <path
          d="M10 3.2 10.9 7.1 14.8 8 10.9 8.9 10 12.8 9.1 8.9 5.2 8 9.1 7.1 10 3.2Z"
          stroke="currentColor"
          stroke-width="1.3"
          stroke-linejoin="round"
        />
        <path
          d="M14.5 11.2 15 13.2 17 13.7 15 14.2 14.5 16.2 14 14.2 12 13.7 14 13.2 14.5 11.2Z"
          stroke="currentColor"
          stroke-width="1.2"
          stroke-linejoin="round"
        />
      </svg>
    </span>
    <div class="resource-name-cell__text">
      <button
        type="button"
        class="resource-name-cell__name"
        :data-testid="buttonTestId ?? 'catalog-package'"
        :disabled="disabled"
        @click.stop="emit('open')"
      >
        {{ name }}
      </button>
      <span
        v-if="description"
        class="resource-name-cell__desc"
        :title="description"
        >{{ description }}</span
      >
    </div>
  </div>
</template>
