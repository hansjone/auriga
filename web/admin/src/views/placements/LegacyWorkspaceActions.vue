<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { isApiError } from '@auriga/shared';
import { adminPlacementMessages } from './adminMessages';
import {
  intentKey,
  placementAdminApi,
  type LegacyAction,
  type LegacyArchiveStatus,
  type Plan,
  type PlanProgress,
} from './api';

const props = defineProps<{
  planId: string;
  source: Plan['members'][number];
  member: PlanProgress['members'][number];
  etag: string;
  canWrite: boolean;
  authorize: (write?: boolean) => Promise<boolean>;
}>();
const emit = defineEmits<{ refresh: [] }>();
const { t } = useI18n({ useScope: 'local', messages: adminPlacementMessages });
const paused = computed(
  () =>
    props.member.state === 'blocked' &&
    props.member.action === 'discard-sessions' &&
    props.member.failureCode === 'recovery-required',
);
const copy = ref<LegacyArchiveStatus['state']>();
const busy = ref(false),
  confirmed = ref(false),
  message = ref('');
const pending = shallowRef<{
  action: LegacyAction;
  key: string;
  etag: string;
}>();
const abort = new globalThis.AbortController();
onBeforeUnmount(() => abort.abort());

async function readCopy() {
  if (busy.value || !props.member.operationId) return;
  busy.value = true;
  message.value = '';
  try {
    if (!(await props.authorize())) return;
    const status = await placementAdminApi.archiveStatus(
      props.planId,
      props.member.operationId,
      abort.signal,
    );
    if (
      status.planId !== props.planId ||
      status.operationId !== props.member.operationId
    )
      throw new Error('shared.binding_mismatch');
    copy.value = status.state;
  } catch {
    copy.value = undefined;
    message.value = t('failed');
  } finally {
    busy.value = false;
  }
}
async function write(action: LegacyAction) {
  const operation = props.member.operationId;
  if (busy.value || !props.canWrite || !operation || !props.etag) return;
  if (pending.value && pending.value.action !== action) return;
  if (!pending.value && action === 'confirm-legacy-purge' && !confirmed.value)
    return;
  busy.value = true;
  message.value = '';
  try {
    if (!(await props.authorize(true))) return;
    pending.value ??= { action, key: intentKey(), etag: props.etag };
    const result = await placementAdminApi.legacyAction(
      props.planId,
      operation,
      action,
      props.source.legacyInstanceId,
      pending.value.etag,
      pending.value.key,
      abort.signal,
    );
    if (
      result.planId !== props.planId ||
      !result.members.some(
        (m) =>
          m.operationId === operation && m.memberId === props.member.memberId,
      )
    )
      throw new Error('shared.binding_mismatch');
    pending.value = undefined;
    confirmed.value = false;
    copy.value = undefined;
    message.value = t('registeredOnly');
    emit('refresh');
  } catch (e) {
    if (
      isApiError(e) &&
      e.status >= 400 &&
      e.status < 500 &&
      ![408, 429].includes(e.status)
    ) {
      pending.value = undefined;
      confirmed.value = false;
      message.value =
        action === 'confirm-legacy-purge' && e.status === 409
          ? t('entryEvidenceMissing')
          : t('reload');
      emit('refresh');
    } else {
      message.value = pending.value ? t('uncertain') : t('failed');
    }
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <section
    v-if="paused || member.legacyPurgeState || pending"
    :aria-label="t('legacyDisposition')"
  >
    <p v-if="member.legacyPurgeState">
      {{ t('purgeStates.' + member.legacyPurgeState) }}
    </p>
    <p v-if="copy">{{ t('copyStates.' + copy) }}</p>
    <button v-if="paused" type="button" :disabled="busy" @click="readCopy">
      {{ t('readCopy') }}
    </button>
    <template v-if="canWrite && etag">
      <button
        v-if="pending"
        type="button"
        :disabled="busy"
        @click="write(pending.action)"
      >
        {{ t('retry') }}
      </button>
      <template v-else-if="paused && !member.legacyPurgeState">
        <button type="button" :disabled="busy" @click="write('archive-copy')">
          {{ t('requestCopy') }}
        </button>
        <button
          v-if="source.targetMode === 'shared'"
          type="button"
          :disabled="busy"
          @click="write('fresh-shared')"
        >
          {{ t('prepareFresh') }}
        </button>
      </template>
      <template
        v-else-if="
          member.legacyPurgeState === 'awaiting-entry' ||
          (member.legacyPurgeState === 'failed' && member.state === 'preparing')
        "
      >
        <label
          ><input v-model="confirmed" type="checkbox" :disabled="busy" />{{
            t('purgeConsent', {
              instance: source.legacyInstanceName
                ? `${source.legacyInstanceName} (${source.legacyInstanceId})`
                : source.legacyInstanceId,
            })
          }}</label
        >
        <button
          type="button"
          :disabled="busy || !confirmed"
          @click="write('confirm-legacy-purge')"
        >
          {{ t('confirmPurge') }}
        </button>
      </template>
    </template>
    <p v-if="message" role="status">{{ message }}</p>
  </section>
</template>
