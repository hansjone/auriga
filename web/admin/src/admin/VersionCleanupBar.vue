<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { ElButton } from 'element-plus';
import AdminDialog from './AdminDialog.vue';
import { resourceOperationError } from './resourceOperationError';
import { fileSize, type VersionCleanup } from './versionCleanup';

const props = defineProps<{ model: VersionCleanup; desktop?: boolean }>();
const model = computed(() => props.model);
const { t } = useI18n({
  useScope: 'local',
  messages: {
    'zh-CN': {
      used: '占用 {size}',
      reclaimable: '可释放 {size}',
      filter: '仅看可清理',
      history: '显示已清理',
      refresh: '刷新清理状态',
      remove: '删除所选文件（{n}）',
      limit: '每次最多 100 项',
      empty: '本页没有符合条件的版本。',
      title: '删除历史版本文件？',
      desktopWarning:
        '所选版本将下架，无法再下载或用于回滚。发布记录会保留，已安装的客户端可继续使用。设备数按同平台、同版本的活跃设备上报估算。',
      keep: '建议每个平台和渠道至少保留最近两个版本。',
      catalogWarning:
        '所选版本将撤回，无法再下载或安装。发布历史和审计记录将保留。',
      estimate: '预计释放 {size}，仍被引用的共享文件会保留。',
      agree: '我已了解删除影响，确认文件无法恢复',
      cancel: '取消',
      confirm: '确认删除',
      conflict: '版本或引用已变更，请刷新清理状态并重新核对。',
      unconfirmed: '未确认清理结果，请刷新清理状态后再操作。',
      unavailable: '无法读取清理状态，请重试。',
      partial: '部分文件清理失败，请查看状态并重试。',
      submitted: '清理请求已提交，可刷新查看进度。',
      installs: '安装数 {n}',
      devices: '上报设备约 {n} 台',
      unknown: '设备数未知',
    },
    en: {
      used: 'Stored {size}',
      reclaimable: 'Reclaimable {size}',
      filter: 'Eligible only',
      history: 'Show cleaned',
      refresh: 'Refresh cleanup status',
      remove: 'Delete selected files ({n})',
      limit: 'Up to 100 at a time',
      empty: 'No matching versions on this page.',
      title: 'Delete historical version files?',
      desktopWarning:
        'These releases will be withdrawn and unavailable for download or rollback. Release records will remain and installed clients will keep working. Estimates count active devices reporting this platform and version.',
      keep: 'Keep the latest two releases for each platform and channel when possible.',
      catalogWarning:
        'These versions will be withdrawn and unavailable for download or installation. Release history and audit records will remain.',
      estimate:
        'Estimated space freed is {size}. Shared files still in use will remain.',
      agree: 'I understand the impact and that deletion is permanent',
      cancel: 'Cancel',
      confirm: 'Confirm deletion',
      conflict: 'Versions or references changed. Refresh and review again.',
      unconfirmed: 'Cleanup result unknown. Refresh before trying again.',
      unavailable: 'Cleanup status unavailable. Please retry.',
      partial: 'Some files could not be removed. Check their status and retry.',
      submitted: 'Cleanup submitted. Refresh to check progress.',
      installs: '{n} installations',
      devices: 'About {n} reporting devices',
      unknown: 'Device count unknown',
    },
  },
});
</script>
<template>
  <div class="cleanup-bar">
    <template v-if="model.preview">
      <strong>{{
        t('used', { size: fileSize(model.preview.totalBytes) })
      }}</strong>
      <span>{{
        t('reclaimable', { size: fileSize(model.preview.reclaimableBytes) })
      }}</span>
      <label
        ><input
          v-model="model.onlyAvailable"
          type="checkbox"
          :disabled="model.locked"
        />{{ t('filter') }}</label
      >
      <label v-if="model.hasCleaned"
        ><input
          v-model="model.showCleaned"
          type="checkbox"
          :disabled="model.locked || model.onlyAvailable"
        />{{ t('history') }}</label
      >
      <ElButton
        type="danger"
        plain
        data-testid="cleanup-batch"
        :disabled="model.locked || !model.selected.length"
        @click="model.review(model.selected)"
        >{{ t('remove', { n: model.selected.length }) }}</ElButton
      >
      <span v-if="model.selected.length >= 100">{{ t('limit') }}</span>
    </template>
    <ElButton
      :disabled="model.locked"
      data-testid="cleanup-refresh"
      @click="model.refresh"
      >{{ t('refresh') }}</ElButton
    >
    <span
      v-if="model.message"
      :role="model.message === 'submitted' ? 'status' : 'alert'"
      >{{ resourceOperationError(model.failure, t, t(model.message)) }}</span
    >
    <span
      v-if="
        model.preview &&
        model.rows.size &&
        ![...model.rows.keys()].some(model.visible)
      "
      >{{ t('empty') }}</span
    >
  </div>
  <AdminDialog
    width="min(640px, 94vw)"
    :open="!!model.reviewing.length"
    :title="t('title')"
    :locked="model.locked"
    @close="model.reset"
  >
    <div class="cleanup-dialog-body">
      <p>{{ t(desktop ? 'desktopWarning' : 'catalogWarning') }}</p>
      <ul class="cleanup-summary">
        <li v-for="item in model.reviewing" :key="item.id">
          {{ item.label }} · {{ fileSize(item.sizeBytes) }} ·
          {{
            desktop
              ? item.devices === undefined
                ? t('unknown')
                : t('devices', { n: item.devices })
              : t('installs', { n: item.installationCount })
          }}
        </li>
      </ul>
      <p v-if="desktop && model.reviewing.some((i) => i.keep)">
        {{ t('keep') }}
      </p>
      <p>
        <strong>{{ t('estimate', { size: fileSize(model.reclaim) }) }}</strong>
      </p>
      <label
        ><input
          v-model="model.accepted"
          type="checkbox"
          data-testid="cleanup-accept"
          :disabled="model.locked"
        />{{ t('agree') }}</label
      >
    </div>
    <template #footer>
      <div class="admin-form-dialog__footer">
        <ElButton :disabled="model.locked" @click="model.reset">{{
          t('cancel')
        }}</ElButton>
        <ElButton
          type="danger"
          data-testid="cleanup-confirm"
          :disabled="model.locked || !model.accepted"
          @click="model.submit"
          >{{ t('confirm') }}</ElButton
        >
      </div>
    </template>
  </AdminDialog>
</template>
<style scoped>
.cleanup-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 14px;
  font-size: 13px;
  margin: 12px 0;
}
.cleanup-bar label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.cleanup-bar [role='alert'] {
  color: var(--auriga-danger);
}
.cleanup-dialog-body {
  overflow: auto;
  min-height: 0;
}
.cleanup-summary {
  overflow: auto;
  max-height: 30vh;
  overflow-wrap: anywhere;
  line-height: 1.8;
}
</style>
