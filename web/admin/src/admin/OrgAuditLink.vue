<script setup lang="ts">
import { RouterLink } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { hasPermission } from './permissions';
const zh = {
  team: '团队修改记录',
  workspace: '策略修改记录',
  grant: '授权记录',
  revoke: '撤权记录',
  invitation: '邀请加入记录',
  member: '成员修改记录',
};
const en = {
  team: 'Team changes',
  workspace: 'Policy changes',
  grant: 'Role grants',
  revoke: 'Role revocations',
  invitation: 'Invitation redemptions',
  member: 'Member changes',
};
const actions = {
  team: 'org.tenant.update',
  workspace: 'org.policy.update',
  grant: 'org.role_binding.create',
  revoke: 'org.role_binding.delete',
  invitation: 'org.invitation.redeem',
  member: 'org.member.update',
};
defineProps<{
  permissions: readonly string[];
  kind: 'team' | 'workspace' | 'grant' | 'revoke' | 'invitation' | 'member';
}>();
const { t } = useI18n({ useScope: 'local', messages: { 'zh-CN': zh, en } });
</script>
<template>
  <RouterLink
    v-if="hasPermission(permissions, 'audit.events.read')"
    :to="{ path: '/audit', query: { action: actions[kind] } }"
    class="el-button is-link el-button--primary"
    >{{ t(kind) }}</RouterLink
  >
</template>
