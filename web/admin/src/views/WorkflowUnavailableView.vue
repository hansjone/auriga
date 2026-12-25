<script setup lang="ts">
import { useAdminI18n } from '../admin/messages';
import '../admin/org-module.css';
const { t } = useAdminI18n();
</script>
<template>
  <section class="resource-page">
    <header class="resource-head">
      <h1>{{ t('navMissing') }}</h1>
    </header>
    <RouterLink to="/overview">{{ t('navOverview') }}</RouterLink>
  </section>
</template>
