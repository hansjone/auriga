<script setup lang="ts">
import { ElConfigProvider } from 'element-plus';
import en from 'element-plus/es/locale/lang/en';
import zhCn from 'element-plus/es/locale/lang/zh-cn';
import { useI18n } from 'vue-i18n';

import {
  pageLoading,
  unavailablePage,
  canDismissPageError,
} from './admin/pageRecovery';

const { locale } = useI18n({ useScope: 'global' });
</script>

<template>
  <ElConfigProvider :locale="locale === 'en' ? en : zhCn">
    <div v-if="pageLoading" class="page-loading" role="status">
      {{ locale === 'en' ? 'Opening page…' : '正在打开页面…' }}
    </div>
    <aside v-else-if="unavailablePage" class="page-unavailable" role="alert">
      <span>{{
        locale === 'en'
          ? 'The page could not load. The site may have updated or the connection was interrupted. This tab will stay open.'
          : '页面加载失败，可能是站点已更新或网络中断。当前页面仍然保留。'
      }}</span>
      <a :href="unavailablePage" target="_blank" rel="noopener noreferrer">{{
        locale === 'en' ? 'Open in a new tab' : '在新标签页打开'
      }}</a>
      <button
        v-if="canDismissPageError"
        type="button"
        @click="unavailablePage = ''"
      >
        {{ locale === 'en' ? 'Dismiss' : '关闭提示' }}
      </button>
    </aside>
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

.page-loading {
  position: fixed;
  z-index: 3000;
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  padding: 7px 14px;
  font-size: var(--auriga-font-sm);
  background: var(--el-bg-color-overlay);
  color: var(--auriga-text);
  border: 1px solid var(--auriga-border);
  border-radius: var(--auriga-radius-sm);
  pointer-events: none;
}
.page-unavailable {
  position: fixed;
  z-index: 3000;
  inset-inline: 12px;
  top: 12px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 16px;
  max-width: 820px;
  margin: 0 auto;
  padding: 14px 16px;
  border: 1px solid var(--auriga-border);
  border-radius: 10px;
  background: var(--el-bg-color-overlay);
  color: var(--auriga-text);
  box-shadow: 0 4px 16px #0002;
  font-size: 14px;
}
.page-unavailable span {
  flex: 1 1 320px;
}
.page-unavailable a {
  color: var(--auriga-text);
  text-decoration: underline;
  text-underline-offset: 3px;
}
.page-unavailable button {
  cursor: pointer;
  border: 1px solid var(--auriga-border);
  border-radius: 6px;
  background: transparent;
  color: inherit;
  padding: 6px 10px;
}
</style>
