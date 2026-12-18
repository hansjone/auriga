<script setup lang="ts">
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
} from 'vue';
import { useI18n } from 'vue-i18n';
import { ElButton, ElInput } from 'element-plus';
import {
  isApiError,
  type CloudAgent,
  type Member,
  type WorkspaceComponents,
} from '@auriga/shared';
import { apiClient, orgApi } from '../api';
import { adminApi } from '../admin/api';
import { manageAgentsPermission } from '../admin/navigation';
import { useCursorList } from '../admin/useCursorList';
import { requestStepUp, withStepUp } from '../admin/stepUp';
import ActionConfirm from '../admin/ActionConfirm.vue';
import AdminDetailDrawer from '../admin/ui/AdminDetailDrawer.vue';
import AdminPagination from '../admin/ui/AdminPagination.vue';

const props = defineProps<{
  agent: CloudAgent;
  memberName?: string;
  canReadMembers: boolean;
}>();
const emit = defineEmits<{
  close: [];
  saved: [instanceId: string, accessVersion: string];
  invalidated: [reason: 'forbidden' | 'changed' | 'uncertain'];
}>();
const { t } = useI18n({
  useScope: 'local',
  messages: {
    'zh-CN': {
      title: '门户访问',
      current: '当前使用人',
      none: '未授权',
      exclusive: '个人独享',
      searchLabel: '按姓名或邮箱搜索有效账号',
      search: '搜索',
      previous: '上一页',
      next: '下一页',
      loading: '正在查找成员…',
      empty: '未找到有效账号。',
      readFailed: '无法读取成员，请重新搜索。',
      missing: '选择使用人需要 org.members.read 权限。',
      grant: '授权给所选成员',
      revoke: '撤销访问',
      grantConfirm:
        '仅允许 {member} 从门户进入“{agent}”。该成员使用自己的个人工作目录，此操作不删除文件。',
      reassignConfirm:
        '将“{agent}”改派给 {member}。原使用人将失去门户访问权限。保留原使用人的个人工作目录，不删除文件。新使用人在自己的 DSH 中看不到原使用人的工作区。',
      revokeConfirm:
        '撤销 {member} 对“{agent}”的门户访问权限。保留该成员的个人工作目录，不删除文件。',
      invalidMember: '该账号已变更或不可用，请重新搜索并选择有效账号。',
      verify: '需要在 10 分钟内完成二次验证，请重新确认操作。',
    },
    en: {
      title: 'Portal access',
      current: 'Current user',
      none: 'Unassigned',
      exclusive: 'Personal access',
      searchLabel: 'Search active accounts by name or email',
      search: 'Search',
      previous: 'Previous page',
      next: 'Next page',
      loading: 'Finding members…',
      empty: 'No active accounts found.',
      readFailed: 'Could not load members. Search again.',
      missing: 'Selecting a user requires org.members.read.',
      grant: 'Assign selected member',
      revoke: 'Revoke access',
      grantConfirm:
        'Give only {member} portal access to “{agent}”. They will use their own personal directory. No files will be deleted.',
      reassignConfirm:
        "Reassign “{agent}” to {member} and revoke the previous user's portal access. The previous user's personal directory and files are retained. The previous user's workspace won't appear in the new user's DSH.",
      revokeConfirm:
        "Revoke portal access to “{agent}” for {member}. The user's personal directory and files are retained.",
      invalidMember:
        'This account changed or is unavailable. Search again for an active account.',
      verify:
        'Verification within the last 10 minutes is required. Confirm the action again.',
    },
  },
});
const search = ref('');
const selected = ref('');
const pending = shallowRef<Member | null>();
const busy = ref(false);
const error = ref('');
const controller = new globalThis.AbortController();
const { signal } = controller;
const locked = computed(() => busy.value || pending.value !== undefined);
const members = useCursorList<Member>(
  async (cursor) => {
    const page = await orgApi.listMembers({
      status: 'active',
      q: search.value.trim() || undefined,
      limit: 20,
      cursor,
    });
    return {
      ...page,
      items: page.items.filter((row) => row.status === 'active'),
    };
  },
  () => 'readFailed',
);
const { items, loading, nextCursor, history, error: readError } = members;
const candidate = computed(() =>
  items.value.find(
    (row) => row.id === selected.value && row.id !== props.agent.memberId,
  ),
);
const currentUser = computed(() =>
  props.memberName
    ? props.memberName + ' (' + props.agent.memberId + ')'
    : props.agent.memberId || t('none'),
);
const message = computed(() => {
  const value = pending.value;
  if (value === undefined) return undefined;
  const action = !value
    ? 'revokeConfirm'
    : props.agent.memberId
      ? 'reassignConfirm'
      : 'grantConfirm';
  return t(action, {
    agent: props.agent.name,
    member: value
      ? value.displayName + ' (' + (value.email || value.id) + ')'
      : currentUser.value,
  });
});

function findMembers() {
  if (!props.canReadMembers || locked.value) return;
  members.clear();
  error.value = '';
  void members.load();
}
watch(search, () => members.clear());
watch(items, () => {
  selected.value = '';
});
onMounted(findMembers);
onBeforeUnmount(() => controller.abort());

async function confirm() {
  const member = pending.value;
  if (busy.value || member === undefined) return;
  busy.value = true;
  error.value = '';
  const agent = props.agent;
  pending.value = undefined;
  try {
    const { permissions } = await adminApi.membership();
    if (signal.aborted) return;
    if (!permissions.includes(manageAgentsPermission))
      return emit('invalidated', 'forbidden');
    if (member) {
      if (!permissions.includes('org.members.read'))
        return emit('invalidated', 'changed');
      const latest = await adminApi.member(member.id);
      if (signal.aborted) return;
      if (
        latest.id !== member.id ||
        latest.status !== 'active' ||
        latest.displayName !== member.displayName ||
        latest.email !== member.email
      ) {
        members.clear();
        error.value = 'invalidMember';
        return;
      }
    }
    const body: WorkspaceComponents['schemas']['CloudAccessChange'] = {
      memberId: member?.id ?? null,
      accessVersion: agent.accessVersion,
    };
    const result = await withStepUp(apiClient, requestStepUp).post<
      WorkspaceComponents['schemas']['CloudAccessVersion']
    >('/api/workspace/v1/admin/agents/' + agent.instanceId + '/access', body, {
      signal,
      cache: 'no-store',
    });
    if (signal.aborted) return;
    if (
      !result ||
      typeof result.accessVersion !== 'string' ||
      !/^[a-f0-9]{64}$/.test(result.accessVersion)
    )
      return emit('invalidated', 'uncertain');
    emit('saved', agent.instanceId, result.accessVersion);
  } catch (e) {
    if (signal.aborted) return;
    if (
      isApiError(e) &&
      e.status === 403 &&
      e.problem.code === 'iam.step_up_required'
    )
      error.value = 'verify';
    else if (isApiError(e) && (e.status === 401 || e.status === 403))
      emit('invalidated', 'forbidden');
    else if (isApiError(e) && (e.status === 412 || e.status === 404))
      emit('invalidated', 'changed');
    else emit('invalidated', 'uncertain');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <AdminDetailDrawer
    open
    :locked="locked"
    :title="t('title')"
    size="min(480px, 100%)"
    @close="emit('close')"
  >
    <section class="assignment">
      <h2>{{ agent.name }}</h2>
      <code>{{ agent.instanceId }}</code>
      <p>{{ t('current') }}</p>
      <strong>{{ currentUser }}</strong>
      <p v-if="error" role="alert">{{ t(error) }}</p>
      <h3>{{ t('exclusive') }}</h3>
      <p v-if="!canReadMembers">{{ t('missing') }}</p>
      <template v-else>
        <form @submit.prevent="findMembers">
          <ElInput
            v-model="search"
            :disabled="locked"
            :aria-label="t('searchLabel')"
            :placeholder="t('searchLabel')"
            clearable
          />
          <ElButton native-type="submit" :disabled="locked || loading">{{
            t('search')
          }}</ElButton>
        </form>
        <p v-if="loading" role="status">{{ t('loading') }}</p>
        <p v-else-if="readError" role="alert">{{ t(readError) }}</p>
        <p v-else-if="!items.length">{{ t('empty') }}</p>
        <label v-for="member in items" :key="member.id">
          <input
            v-model="selected"
            name="member"
            type="radio"
            data-agent-member
            :value="member.id"
            :disabled="locked || member.id === agent.memberId"
          />
          <span
            >{{ member.displayName
            }}<small>{{ member.email || member.id }}</small></span
          >
        </label>
        <AdminPagination
          :page="history.length + 1"
          :can-previous="!!history.length"
          :can-next="!!nextCursor"
          :show-page-size="false"
          hide-when-idle
          :loading="locked || loading"
          :previous-label="t('previous')"
          :next-label="t('next')"
          @previous="members.previous"
          @next="members.next"
        />
      </template>
    </section>
    <template #footer>
      <div class="access-actions">
        <ElButton
          v-if="agent.memberId"
          data-agent-revoke
          type="danger"
          plain
          :disabled="locked"
          @click="pending = null"
          >{{ t('revoke') }}</ElButton
        >
        <ElButton
          v-if="canReadMembers"
          data-agent-grant
          type="primary"
          :disabled="locked || !candidate"
          @click="pending = candidate"
          >{{ t('grant') }}</ElButton
        >
      </div>
    </template>
  </AdminDetailDrawer>
  <ActionConfirm
    :message="message"
    :busy="busy"
    @cancel="pending = undefined"
    @confirm="confirm"
  />
</template>

<style scoped>
.access-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 0.5rem;
}
.access-actions .el-button {
  margin: 0;
}
.assignment {
  overflow-wrap: anywhere;
}
h2,
h3 {
  font-size: var(--auriga-font-lg);
  margin: 0;
}
h3 {
  margin: 1.5rem 0 0.75rem;
}
code,
p,
small {
  font-size: var(--auriga-font-sm);
  color: var(--auriga-muted);
}
p {
  margin: 1rem 0 0.25rem;
}
form,
label {
  display: flex;
  align-items: center;
  gap: 0.6rem;
}
label {
  padding: 0.65rem 0;
  border-bottom: 1px solid var(--auriga-border);
  cursor: pointer;
}
input {
  accent-color: var(--auriga-accent);
}
small {
  display: block;
}
[role='alert'] {
  color: var(--auriga-danger);
}
</style>
