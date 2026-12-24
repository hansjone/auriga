<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ElButton } from 'element-plus';
import { useI18n } from 'vue-i18n';
import { isApiError } from '@auriga/shared';
import {
  installApi,
  installPermission,
  maxInstallTargets,
  InstallAccessLost,
  type InstallActor,
  type InstallPolicy,
} from '../../admin/resourceInstallApi';
import { catalogMessages } from '../../admin/resourceCatalogMessages';
import { catalogRevisionEtag } from '../../admin/resourceCatalogApi';
import { resourceOperationError } from '../../admin/resourceOperationError';
import AdminDialog from '../../admin/AdminDialog.vue';
import AdminAsyncState from '../../admin/ui/AdminAsyncState.vue';
import InstallTargetPicker from './InstallTargetPicker.vue';

const props = defineProps<{ packageId: string; actor: InstallActor }>();
const { t } = useI18n({ useScope: 'local', messages: catalogMessages });
const policy = ref<InstallPolicy>();
const initial = ref('');
const busy = ref(false);
const error = ref('');
const stale = ref(false);
const saved = ref(false);
const confirmingEmpty = ref(false);
let controller = new globalThis.AbortController();
const allowed = computed(() =>
  props.actor.permissions.includes(installPermission),
);
const empty = computed(
  () =>
    policy.value?.scope === 'selected' &&
    !policy.value.groupIds.length &&
    !policy.value.memberIds.length,
);
// Directory rejection invalidates the draft, never the grants persisted on the server.
function directoryDenied() {
  controller.abort();
  confirmingEmpty.value = false;
  policy.value = undefined;
  initial.value = '';
  saved.value = false;
  busy.value = false;
  error.value = t('installDirectoryDenied');
}
watch(allowed, (canManage) => {
  if (!canManage) directoryDenied();
});
function validTargets(ids: string[]) {
  return (
    Array.isArray(ids) &&
    ids.length <= maxInstallTargets &&
    new Set(ids).size === ids.length &&
    ids.every((id) => typeof id === 'string' && id.trim())
  );
}
function accept(value: InstallPolicy) {
  if (
    value.packageId !== props.packageId ||
    !['tenant', 'members', 'selected'].includes(value.scope) ||
    !validTargets(value.groupIds) ||
    !validTargets(value.memberIds) ||
    typeof value.requestable !== 'boolean' ||
    (value.requiresRead !== undefined &&
      typeof value.requiresRead !== 'boolean') ||
    !catalogRevisionEtag(value.revision)
  ) {
    stale.value = true;
    error.value = t('installFailed');
    return;
  }
  policy.value = { ...value };
  initial.value = JSON.stringify(value);
}
const dirty = computed(() => JSON.stringify(policy.value) !== initial.value);
async function load() {
  if (busy.value || !allowed.value) return;
  if (controller.signal.aborted) controller = new globalThis.AbortController();
  const { signal } = controller;
  confirmingEmpty.value = false;
  busy.value = true;
  error.value = '';
  policy.value = undefined;
  saved.value = false;
  stale.value = false;
  try {
    const value = await installApi.policy(props.packageId);
    if (!signal.aborted) accept(value);
  } catch (e) {
    if (!signal.aborted) error.value = resourceOperationError(e, t);
  } finally {
    if (!signal.aborted) busy.value = false;
  }
}
function requestSave() {
  if (empty.value) confirmingEmpty.value = true;
  else void save();
}
async function save() {
  if (
    !policy.value ||
    !allowed.value ||
    busy.value ||
    stale.value ||
    (empty.value && !confirmingEmpty.value) ||
    !dirty.value
  )
    return;
  confirmingEmpty.value = false;
  const { signal } = controller;
  busy.value = true;
  error.value = '';
  saved.value = false;
  try {
    const result = await installApi.save(props.actor, policy.value, signal);
    if (signal.aborted) return;
    accept(result);
    saved.value = !error.value;
  } catch (e) {
    if (signal.aborted) return;
    if (
      e instanceof InstallAccessLost ||
      (isApiError(e) &&
        e.status === 403 &&
        e.problem.code !== 'iam.step_up_required')
    ) {
      policy.value = undefined;
      error.value = t('forbidden');
    } else {
      stale.value = isApiError(e) && [409, 412].includes(e.status);
      error.value = resourceOperationError(
        e,
        t,
        stale.value ? t('conflict') : undefined,
      );
    }
  } finally {
    if (!signal.aborted) busy.value = false;
  }
}
onMounted(load);
onBeforeUnmount(() => controller.abort());
</script>

<template>
  <section v-if="allowed" class="resource-content-block access">
    <div class="resource-phase-toolbar">
      <h3>{{ t('installPolicy') }}</h3>
      <RouterLink
        :to="{ path: '/resources/install-requests', query: { packageId } }"
        >{{ t('installForPackage') }}</RouterLink
      >
    </div>
    <AdminAsyncState v-if="!policy && busy" state="loading" />
    <AdminAsyncState
      v-else-if="!policy && error"
      state="error"
      :message="error"
      :retry-label="t('retryAction')"
      @retry="load"
    />
    <template v-else-if="policy">
      <fieldset :disabled="busy || stale || confirmingEmpty">
        <legend>{{ t('installScope') }}</legend>
        <div class="choices">
          <label
            ><input
              v-model="policy.scope"
              name="install-scope"
              type="radio"
              value="tenant"
            />{{
              t(policy.requiresRead ? 'installTenantWithRead' : 'installTenant')
            }}</label
          >
          <label
            ><input
              v-model="policy.scope"
              name="install-scope"
              type="radio"
              value="members"
            />{{ t('installMembers') }}</label
          >
          <label
            ><input
              v-model="policy.scope"
              name="install-scope"
              type="radio"
              value="selected"
            />{{ t('installSelected') }}</label
          >
        </div>
        <p v-if="policy.requiresRead" role="note">
          {{ t('installLegacyRead') }}
        </p>
        <p v-else>{{ t('installHint') }}</p>
        <div
          v-if="
            policy.scope !== 'tenant' ||
            policy.groupIds.length ||
            policy.memberIds.length
          "
          class="targets"
        >
          <InstallTargetPicker
            v-model="policy.groupIds"
            kind="groups"
            :permissions="actor.permissions"
            :locked="busy || stale || confirmingEmpty"
            @denied="directoryDenied"
          />
          <InstallTargetPicker
            v-model="policy.memberIds"
            kind="members"
            :permissions="actor.permissions"
            :locked="busy || stale || confirmingEmpty"
            @denied="directoryDenied"
          />
        </div>
        <p v-if="empty" role="status">
          {{ t('installEmpty') }}
          {{ policy.requestable ? t('installEmptyRequest') : '' }}
        </p>
        <template v-if="policy.scope !== 'tenant'">
          <label
            ><input
              v-model="policy.requestable"
              type="checkbox"
              name="requestable"
            />{{ t('installOthers') }}</label
          >
          <p v-if="!policy.requestable">{{ t('installReadOnly') }}</p>
        </template>
      </fieldset>
      <p v-if="error" role="alert" class="org-error">{{ error }}</p>
      <p v-if="saved && !dirty" class="org-notice" role="status">
        {{ t('installSaved') }}
      </p>
      <div>
        <ElButton
          type="primary"
          :loading="busy"
          :disabled="stale || !dirty || confirmingEmpty"
          @click="requestSave"
          >{{ t('installSave') }}</ElButton
        >
        <ElButton :disabled="busy || confirmingEmpty" @click="load">{{
          t('refresh')
        }}</ElButton>
      </div>
      <AdminDialog
        :open="confirmingEmpty && empty"
        :title="t('installEmptyConfirm')"
        width="min(460px, 94vw)"
        @close="confirmingEmpty = false"
      >
        <p>
          {{ t('installEmpty') }}
          {{
            t(policy.requestable ? 'installEmptyRequest' : 'installReadOnly')
          }}
        </p>
        <template #footer>
          <ElButton @click="confirmingEmpty = false">{{
            t('cancel')
          }}</ElButton>
          <ElButton type="danger" @click="save">{{
            t('installEmptyConfirm')
          }}</ElButton>
        </template>
      </AdminDialog>
    </template>
  </section>
</template>

<style scoped>
.access {
  font-size: var(--auriga-font-md);
}
fieldset {
  padding: 0;
  margin: 0 0 16px;
  min-width: 0;
  border: 0;
}
legend {
  font-weight: 600;
  padding: 0;
  margin-bottom: 10px;
}
.choices,
label {
  display: flex;
  align-items: center;
  gap: 6px;
}
.choices {
  flex-wrap: wrap;
  gap: 10px 22px;
}
.targets {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 310px), 1fr));
  gap: 22px;
  border-block: 1px solid var(--auriga-border);
  padding: 16px 0;
  margin: 16px 0;
}
fieldset p {
  margin-block: 10px;
  color: var(--auriga-muted);
  font-size: var(--auriga-font-sm);
  line-height: 1.6;
}
.access .org-error {
  color: var(--auriga-danger);
  margin-bottom: 10px;
}
a {
  color: var(--auriga-text);
  text-underline-offset: 4px;
}
</style>
