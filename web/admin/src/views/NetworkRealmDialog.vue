<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { ElButton, ElDialog } from 'element-plus';
import { isApiError } from '@auriga/shared';
import { adminApi } from '../admin/api';
import { devicesApi } from '../admin/devicesApi';
import { useAdminI18n } from '../admin/messages';
import AdminCopyableId from '../admin/ui/AdminCopyableId.vue';

const emit = defineEmits<{ close: [] }>();
const { t } = useAdminI18n();
const team = ref<{ name: string; id: string; member: string }>();
const state = ref<'checking' | 'ready' | 'preparing' | 'blocked' | 'done'>(
  'checking',
);
const realm = ref('');
const error = ref('');
let active = true;

function close() {
  active = false;
  emit('close');
}
onBeforeUnmount(() => {
  active = false;
});

async function checkTeam() {
  const { permissions, tenant, member } = await adminApi.membership();
  if (!active) return false;
  if (!permissions.includes('iam.network.manage')) {
    state.value = 'blocked';
    error.value = 'forbidden';
    return false;
  }
  if (
    !tenant?.id ||
    !member?.id ||
    (team.value &&
      (team.value.id !== tenant.id || team.value.member !== member.id))
  ) {
    state.value = 'blocked';
    error.value = 'networkRealmChanged';
    return false;
  }
  team.value = { name: tenant.displayName, id: tenant.id, member: member.id };
  return true;
}

function showError(e: unknown) {
  if (!active) return;
  const status = isApiError(e) ? e.status : 0;
  const forbidden = status === 401 || status === 403;
  state.value = forbidden || !team.value ? 'blocked' : 'ready';
  error.value = forbidden
    ? 'forbidden'
    : status === 429
      ? 'limited'
      : team.value
        ? 'networkRealmError'
        : 'failed';
}

onMounted(async () => {
  try {
    if ((await checkTeam()) && active) state.value = 'ready';
  } catch (e) {
    showError(e);
  }
});

async function prepare() {
  if (!active || state.value !== 'ready' || !team.value) return;
  state.value = 'preparing';
  error.value = '';
  try {
    if (!(await checkTeam()) || !active) return;
    const result = await devicesApi.prepareRealm(team.value.id);
    if (!active) return;
    realm.value = result.realm;
    state.value = 'done';
  } catch (e) {
    showError(e);
  }
}
</script>

<template>
  <ElDialog
    :model-value="true"
    :title="t('networkRealmTitle')"
    width="min(520px, 92vw)"
    :close-on-click-modal="false"
    @close="close"
  >
    <p v-if="state === 'checking'" role="status">
      {{ t('networkRealmChecking') }}
    </p>
    <template v-else-if="team && state !== 'blocked'">
      <p class="realm-team">
        {{ t('networkRealmTeam') }} · <strong>{{ team.name }}</strong>
      </p>
      <template v-if="state === 'done'">
        <dl class="realm-details">
          <dt>{{ t('networkRealmTenant') }}</dt>
          <dd>
            <AdminCopyableId
              :value="team.id"
              :copy-label="t('networkRealmCopyTenant')"
              :copied-label="t('devicesCopied')"
            />
          </dd>
          <dt>{{ t('networkRealmId') }}</dt>
          <dd>
            <AdminCopyableId
              :value="realm"
              :copy-label="t('networkRealmCopyId')"
              :copied-label="t('devicesCopied')"
            />
          </dd>
        </dl>
        <p role="status">{{ t('networkRealmNext') }}</p>
      </template>
      <template v-else>
        <p>{{ t('networkRealmIntro') }}</p>
        <p v-if="state === 'preparing'" role="status">
          {{ t('networkRealmPreparing') }}
        </p>
      </template>
    </template>
    <p v-if="error" role="alert">{{ t(error) }}</p>
    <template #footer>
      <ElButton @click="close">{{
        t(
          state === 'done'
            ? 'networkRealmDone'
            : state === 'ready'
              ? 'cancel'
              : 'networkRealmClose',
        )
      }}</ElButton>
      <ElButton
        v-if="state === 'ready' || state === 'preparing'"
        :loading="state === 'preparing'"
        :disabled="state !== 'ready'"
        type="primary"
        @click="prepare"
        >{{ t('networkRealmConfirm') }}</ElButton
      >
    </template>
  </ElDialog>
</template>

<style scoped>
.realm-team,
.realm-details :deep(code) {
  white-space: normal;
  overflow-wrap: anywhere;
}
.realm-details {
  display: grid;
  gap: 6px;
  margin-block: 16px;
}
.realm-details dt {
  font-weight: 600;
}
.realm-details dd {
  min-width: 0;
  margin: 0 0 8px;
}
</style>
