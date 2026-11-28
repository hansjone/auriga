<script setup lang="ts">
defineProps<{
  title: string;
  actionLabel?: string;
  actionTo?: string;
}>();
</script>

<template>
  <section class="dashboard-section">
    <header class="dashboard-section__head">
      <h2>{{ title }}</h2>
      <RouterLink
        v-if="actionTo && actionLabel"
        class="dashboard-section__action"
        :to="actionTo"
      >
        {{ actionLabel }}
      </RouterLink>
    </header>
    <div class="dashboard-section__body">
      <slot />
    </div>
  </section>
</template>
