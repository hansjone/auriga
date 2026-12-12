<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { ElButton } from 'element-plus';
import { fileSize, type VersionCleanup } from './versionCleanup';

const props = defineProps<{
  model: VersionCleanup;
  id: string;
  desktop?: boolean;
}>();
const model = computed(() => props.model);
const item = computed(() => model.value.rows.get(props.id));
const { t, te } = useI18n({
  useScope: 'local',
  messages: {
    'zh-CN': {
      select: '选择 {version}',
      remove: '删除文件',
      retry: '重试清理',
      installs: '安装数 {n}',
      keep: '建议保留',
      blocked: '暂不可清理',
      pending: '清理中',
      cleaned: '已清理',
      failed: '清理失败',
      reason: {
        current: '当前发布版本',
        assignment: '分配策略仍在引用',
        installation: '仍有安装引用',
        ticket: '下载票据仍有效',
        grant: '节点授权仍有效',
        review: '审核流程仍在引用',
        unreleased: '未发布',
      },
    },
    en: {
      select: 'Select {version}',
      remove: 'Delete files',
      retry: 'Retry cleanup',
      installs: '{n} installations',
      keep: 'Recommended to keep',
      blocked: 'Cleanup blocked',
      pending: 'Cleanup pending',
      cleaned: 'Cleaned',
      failed: 'Cleanup failed',
      reason: {
        current: 'Current release',
        assignment: 'Assigned',
        installation: 'Installed',
        ticket: 'Active download ticket',
        grant: 'Active node grant',
        review: 'In use by a review',
        unreleased: 'Unreleased',
      },
    },
  },
});
</script>
<template>
  <div v-if="item" class="cleanup-cell">
    <input
      v-if="model.eligible(id)"
      v-model="model.selected"
      :disabled="
        model.locked ||
        (model.selected.length >= 100 && !model.selected.includes(id))
      "
      type="checkbox"
      :value="id"
      :aria-label="t('select', { version: item.label })"
      data-testid="cleanup-select"
    />
    <span v-if="!desktop && item.status !== 'cleaned'"
      >{{ fileSize(item.sizeBytes) }} ·
      {{ t('installs', { n: item.installationCount }) }}</span
    >
    <span v-if="item.status === 'blocked' && item.reasons.length">{{
      item.reasons
        .map((code) =>
          te('reason.' + code) ? t('reason.' + code) : t('blocked'),
        )
        .join(' · ')
    }}</span>
    <span v-else-if="item.status !== 'available'">{{ t(item.status) }}</span>
    <span v-if="item.keep && item.status === 'available'">{{ t('keep') }}</span>
    <ElButton
      v-if="model.eligible(id)"
      text
      size="small"
      type="danger"
      data-testid="cleanup-delete"
      :disabled="model.locked"
      @click="model.review([id])"
      >{{ t(item.status === 'failed' ? 'retry' : 'remove') }}</ElButton
    >
  </div>
</template>
<style scoped>
.cleanup-cell {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  color: var(--auriga-muted);
  font-size: 13px;
}
.cleanup-cell input {
  margin: 0;
}
</style>
