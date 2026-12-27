<script setup lang="ts">
import { ElConfigProvider } from 'element-plus';
import en from 'element-plus/es/locale/lang/en';
import zhCn from 'element-plus/es/locale/lang/zh-cn';
import { useI18n } from 'vue-i18n';

const { locale } = useI18n({ useScope: 'global' });
</script>

<template>
  <ElConfigProvider :locale="locale === 'en' ? en : zhCn">
    <main class="stage auriga-stage"><router-view /></main>
  </ElConfigProvider>
</template>

<style scoped>
.stage:has(.admin-shell) {
  display: block;
  min-height: 100vh;
  padding: 0;
  place-items: unset;
  background: none;
}
</style>
