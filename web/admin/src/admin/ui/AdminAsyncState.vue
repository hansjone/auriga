<script setup lang="ts">
/**
 * Minimal shared async chrome for first-load skeleton, empty, error and
 * forbidden. Refreshing keeps existing content — callers only pass `loading`
 * into action buttons / AdminPagination.
 *
 * ErrorState: optional title, business message, retry, and foldable technical.
 */
withDefaults(
  defineProps<{
    state: 'loading' | 'empty' | 'error' | 'forbidden' | 'ready';
    title?: string;
    message?: string;
    retryLabel?: string;
    technical?: string;
    technicalLabel?: string;
    rows?: number;
  }>(),
  {
    title: '',
    message: '',
    retryLabel: '',
    technical: '',
    technicalLabel: '',
    rows: 4,
  },
);

const emit = defineEmits<{ retry: [] }>();
</script>

<template>
  <div
    v-if="state === 'loading'"
    class="admin-async-state admin-async-state--loading"
    role="status"
    aria-busy="true"
  >
    <div
      v-for="n in rows"
      :key="n"
      class="admin-skeleton"
      :style="{ width: n === 1 ? '42%' : n === rows ? '58%' : '100%' }"
    />
  </div>
  <div
    v-else-if="state === 'error'"
    class="admin-async-state admin-async-state--error"
    role="alert"
  >
    <p v-if="title" class="admin-async-state__title">{{ title }}</p>
    <p>{{ message }}</p>
    <button
      v-if="retryLabel"
      type="button"
      class="admin-async-state__retry"
      @click="emit('retry')"
    >
      {{ retryLabel }}
    </button>
    <details v-if="technical" class="admin-async-state__tech">
      <summary>{{ technicalLabel || 'Technical details' }}</summary>
      {{ technical }}
    </details>
  </div>
  <div
    v-else-if="state === 'forbidden'"
    class="admin-async-state admin-async-state--forbidden"
    role="status"
  >
    <p v-if="title" class="admin-async-state__title">{{ title }}</p>
    <p>{{ message }}</p>
  </div>
  <p
    v-else-if="state === 'empty'"
    class="admin-async-state admin-async-state--empty admin-empty-state"
    role="status"
  >
    {{ message }}
  </p>
  <slot v-else />
</template>
