<script setup lang="ts">
import { computed } from 'vue';

const props = withDefaults(
  defineProps<{
    name: string;
    secondary?: string;
    mono?: string;
    /** member | group | invite | role | server | boxes */
    kind?: 'member' | 'group' | 'invite' | 'role' | 'server' | 'boxes';
  }>(),
  { kind: 'member', secondary: undefined, mono: undefined },
);

const initial = computed(() => {
  const value = props.name.trim();
  return value ? value.slice(0, 1).toUpperCase() : '?';
});
</script>

<template>
  <div class="admin-entity-cell" :data-kind="kind">
    <span
      v-if="kind === 'member'"
      class="admin-entity-cell__avatar"
      aria-hidden="true"
      >{{ initial }}</span
    >
    <span
      v-else-if="kind === 'group'"
      class="admin-entity-cell__glyph admin-entity-cell__glyph--group"
      aria-hidden="true"
    >
      <svg viewBox="0 0 20 20" fill="none">
        <circle
          cx="7.5"
          cy="8"
          r="2.2"
          stroke="currentColor"
          stroke-width="1.4"
        />
        <circle
          cx="13"
          cy="8.5"
          r="1.8"
          stroke="currentColor"
          stroke-width="1.4"
        />
        <path
          d="M3.5 15c.4-2 2-3.2 4-3.2s3.6 1.2 4 3.2"
          stroke="currentColor"
          stroke-width="1.4"
          stroke-linecap="round"
        />
        <path
          d="M11.2 14.6c.35-1.4 1.5-2.3 2.9-2.3 1.1 0 2 .5 2.5 1.4"
          stroke="currentColor"
          stroke-width="1.4"
          stroke-linecap="round"
        />
      </svg>
    </span>
    <span
      v-else-if="kind === 'invite'"
      class="admin-entity-cell__glyph admin-entity-cell__glyph--invite"
      aria-hidden="true"
    >
      <svg viewBox="0 0 20 20" fill="none">
        <rect
          x="3"
          y="5"
          width="14"
          height="10"
          rx="2"
          stroke="currentColor"
          stroke-width="1.4"
        />
        <path
          d="m4 6.5 6 4.5 6-4.5"
          stroke="currentColor"
          stroke-width="1.4"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
    </span>
    <span
      v-else-if="kind === 'server'"
      class="admin-entity-cell__glyph admin-entity-cell__glyph--server"
      aria-hidden="true"
    >
      <svg viewBox="0 0 20 20" fill="none">
        <rect
          x="3.5"
          y="3"
          width="13"
          height="5.5"
          rx="1.2"
          stroke="currentColor"
          stroke-width="1.4"
        />
        <rect
          x="3.5"
          y="11.5"
          width="13"
          height="5.5"
          rx="1.2"
          stroke="currentColor"
          stroke-width="1.4"
        />
        <circle cx="6.5" cy="5.75" r="0.9" fill="currentColor" />
        <circle cx="6.5" cy="14.25" r="0.9" fill="currentColor" />
        <path
          d="M9 5.75h5.5M9 14.25h5.5"
          stroke="currentColor"
          stroke-width="1.4"
          stroke-linecap="round"
        />
      </svg>
    </span>
    <span
      v-else-if="kind === 'boxes'"
      class="admin-entity-cell__glyph admin-entity-cell__glyph--boxes"
      aria-hidden="true"
    >
      <svg viewBox="0 0 20 20" fill="none">
        <path
          d="M3.5 7.2 10 3.8l6.5 3.4v5.6L10 16.2 3.5 12.8V7.2Z"
          stroke="currentColor"
          stroke-width="1.35"
          stroke-linejoin="round"
        />
        <path
          d="M10 3.8v12.4M3.5 7.2 10 10.6l6.5-3.4"
          stroke="currentColor"
          stroke-width="1.35"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
    </span>
    <span
      v-else
      class="admin-entity-cell__glyph admin-entity-cell__glyph--role"
      aria-hidden="true"
    >
      <svg viewBox="0 0 20 20" fill="none">
        <path
          d="M10 2.5 15.5 5v4.2c0 3.7-2.4 6.3-5.5 7.8-3.1-1.5-5.5-4.1-5.5-7.8V5L10 2.5Z"
          stroke="currentColor"
          stroke-width="1.4"
          stroke-linejoin="round"
        />
      </svg>
    </span>
    <div class="admin-entity-cell__text">
      <span class="admin-entity-cell__name" :title="name">{{ name }}</span>
      <span
        v-if="secondary"
        class="admin-entity-cell__secondary"
        :title="secondary"
        >{{ secondary }}</span
      >
      <span v-if="mono" class="admin-entity-cell__mono" :title="mono">{{
        mono
      }}</span>
    </div>
  </div>
</template>
