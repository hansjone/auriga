<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { routeLocationKey } from 'vue-router';
import { isApiError } from '@auriga/shared';
import { ElButton, ElInput } from 'element-plus';
import { useAdminI18n } from '../../admin/messages';
import { opsRuntimeApi } from '../../admin/opsRuntimeApi';
import { useOpsRuntime, staleReport } from '../../admin/useOpsRuntime';
import AdminCopyableId from '../../admin/ui/AdminCopyableId.vue';
import { localTime } from './backupLabels';
import OpsSetupHelp from './OpsSetupHelp.vue';
import '../../admin/management.css';
const { t, locale } = useAdminI18n();
async function readStatus() {
  try {
    return await opsRuntimeApi.inventory();
  } catch (error) {
    if (isApiError(error) && error.status === 404) return null;
    throw error;
  }
}
const {
  value: deployment,
  busy: opsBusy,
  error: opsError,
  setupRequired,
  load: loadOps,
} = useOpsRuntime('ops.inventory.read', readStatus, t);
const route = inject(routeLocationKey, undefined);
const now = ref(Date.now());
const inventory = computed(() => deployment.value?.inventory);
const stale = computed(() =>
  staleReport(inventory.value?.reportedAt ?? '', now.value),
);
const target = computed(() => route?.query.service);
const focus = computed(() =>
  inventory.value?.items?.find(
    (row) => target.value && row.healthRef === target.value,
  ),
);
const disk = computed(() => {
  const { freeMiB, minFreeMiB } = inventory.value ?? {};
  if (
    typeof freeMiB !== 'number' ||
    typeof minFreeMiB !== 'number' ||
    freeMiB < 0 ||
    minFreeMiB <= 0
  )
    return undefined;
  return { freeMiB, minFreeMiB, low: freeMiB < minFreeMiB };
});
function health(state: unknown, check: unknown) {
  if (stale.value) return t('opsExpired');
  if (typeof state !== 'string' || !state) return t('opsNoHealth');
  if (state !== 'running') return t('opsNotRunning');
  switch (check) {
    case 'healthy':
      return t('opsHealthy');
    case 'unhealthy':
      return t('opsUnhealthy');
    case 'starting':
      return t('opsStarting');
    default:
      return t('opsNoCheckResult');
  }
}
const filter = ref<
  | 'all'
  | 'running'
  | 'stopped'
  | 'healthy'
  | 'unchecked'
  | 'unhealthy'
  | 'starting'
>('all');
const query = ref('');
const rows = computed(() => inventory.value?.items || []);
const running = computed(() => rows.value.filter((x) => x.state === 'running'));
const checked = computed(() =>
  running.value.filter((x) =>
    ['healthy', 'unhealthy', 'starting'].includes(x.health || ''),
  ),
);
const starting = computed(() =>
  checked.value.filter((x) => x.health === 'starting'),
);
const healthy = computed(() =>
  checked.value.filter((x) => x.health === 'healthy'),
);
const unhealthy = computed(() =>
  checked.value.filter((x) => x.health === 'unhealthy'),
);
const groups = computed(
  () =>
    [
      {
        key: 'all',
        label: t('opsCountAll', { count: rows.value.length }),
        items: rows.value,
      },
      {
        key: 'running',
        label: t('opsCountRunning', { count: running.value.length }),
        items: running.value,
      },
      {
        key: 'healthy',
        label: t('opsCountChecked', {
          ok: healthy.value.length,
          total: checked.value.length,
        }),
        items: healthy.value,
      },
      {
        key: 'unhealthy',
        label: t('opsUnhealthy') + ' ' + unhealthy.value.length,
        items: unhealthy.value,
      },
      {
        key: 'starting',
        label: t('opsStarting') + ' ' + starting.value.length,
        items: starting.value,
      },
      {
        key: 'unchecked',
        label: t('opsCountUnchecked', {
          count: running.value.length - checked.value.length,
        }),
        items: running.value.filter((x) => !checked.value.includes(x)),
      },
      {
        key: 'stopped',
        label: t('opsCountStopped', {
          count: rows.value.length - running.value.length,
        }),
        items: rows.value.filter((x) => x.state !== 'running'),
      },
    ] as const,
);
const filtered = computed(() => {
  const search = query.value.trim().toLowerCase();
  const group = stale.value
    ? rows.value
    : groups.value.find((x) => x.key === filter.value)?.items || [];
  return group.filter(
    (x) =>
      !search ||
      [x.name, x.image, x.version, x.imageId].some((text) =>
        text?.toLowerCase().includes(search),
      ),
  );
});
function stateName(state: string) {
  switch (state) {
    case 'running':
      return t('opsStateRunning');
    case 'exited':
      return t('opsStateExited');
    case 'restarting':
      return t('opsStateRestarting');
    case 'paused':
      return t('opsStatePaused');
    default:
      return state || t('unknown');
  }
}
watch([target, stale], () => {
  query.value = '';
  filter.value = 'all';
});
let ticker: ReturnType<typeof globalThis.setInterval>;
onMounted(() => {
  void loadOps();
  ticker = globalThis.setInterval(() => {
    now.value = Date.now();
  }, 1000);
});
onBeforeUnmount(() => globalThis.clearInterval(ticker));
</script>
<template>
  <section class="management">
    <div class="head">
      <h1>{{ t('opsServiceStatus') }}</h1>
    </div>
    <section class="details">
      <div class="head">
        <h2>{{ t('opsActualImages') }}</h2>
        <ElButton :disabled="opsBusy" @click="loadOps">{{
          t('refresh')
        }}</ElButton>
      </div>
      <p v-if="opsError" role="alert" class="error">
        {{ opsError }}
      </p>
      <OpsSetupHelp v-if="setupRequired" kind="inventory" />
      <p v-if="!opsError" class="muted">{{ t('opsSnapshot') }}</p>
      <p v-if="opsBusy" role="status">{{ t('loading') }}</p>
      <p v-else-if="deployment === null" role="status">
        {{ t('opsReportUnavailable') }}
      </p>
      <p
        v-else-if="deployment && !deployment.inventory?.reportedAt"
        role="status"
      >
        {{ t('opsReportEmpty') }}
      </p>
      <template v-else-if="deployment">
        <p>
          {{ t('lastUpdated') }}:
          <time :title="inventory?.reportedAt">{{
            localTime(inventory?.reportedAt, locale)
          }}</time>
        </p>
        <p v-if="stale" role="status" class="error">
          {{ t('opsReportStale') }}
        </p>
        <p v-if="target" role="status">
          {{
            focus
              ? focus.name + ' · ' + health(focus.state, focus.health)
              : t('opsTargetMissing')
          }}
        </p>
        <p v-if="disk">
          {{ t('opsDisk') }} · {{ disk.freeMiB }} MiB / {{ t('opsThreshold') }}
          {{ disk.minFreeMiB }} MiB
          <strong v-if="stale">{{ t('opsExpired') }}</strong>
          <strong v-else-if="disk.low" class="error">{{
            t('opsLowSpace')
          }}</strong>
        </p>
        <div class="inventory-controls">
          <div
            v-if="!stale"
            role="group"
            :aria-label="t('opsServiceFilter')"
            class="inventory-tabs"
          >
            <ElButton
              v-for="group in groups"
              :key="group.key"
              :aria-pressed="group.key === filter"
              :type="group.key === filter ? 'primary' : 'default'"
              :plain="group.key === filter"
              @click="filter = group.key"
              >{{ group.label }}</ElButton
            >
          </div>
          <ElInput
            v-model="query"
            :aria-label="t('opsFindService')"
            :placeholder="t('opsFindService')"
            clearable
            class="inventory-search"
          />
        </div>
        <p v-if="!filtered.length" role="status">
          {{ t(rows.length ? 'opsNoMatch' : 'empty') }}
        </p>
        <ul v-else class="images">
          <li
            v-for="item in filtered"
            :key="item.name"
            :class="{ current: item === focus }"
            data-testid="inventory-item"
          >
            <div>
              <strong>{{ item.name }}</strong>
              <div class="muted">
                {{
                  item.version
                    ? t('version') + ' ' + item.version
                    : t('opsVersionAbsent')
                }}
              </div>
            </div>
            <div class="service-health">
              <span>{{ stateName(item.state) }}</span>
              <span
                :class="{
                  error:
                    !stale &&
                    item.state === 'running' &&
                    item.health === 'unhealthy',
                }"
                >{{ health(item.state, item.health) }}</span
              >
            </div>
            <div class="image-identity">
              <div
                v-if="item.image && item.image !== item.imageId"
                class="image-ref"
              >
                {{ t('runtimeImages') }} · <code>{{ item.image }}</code>
              </div>
              <div class="muted">{{ t('opsImageId') }}</div>
              <AdminCopyableId v-if="item.imageId" :value="item.imageId" />
              <span v-else>{{ t('unknown') }}</span>
            </div>
          </li>
        </ul>
      </template>
    </section>
  </section>
</template>
<style scoped>
.inventory-controls,
.inventory-tabs,
.service-health {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}
.inventory-controls {
  margin: 1rem 0;
  justify-content: space-between;
  gap: 0.85rem;
}
.inventory-search {
  width: min(100%, 19rem);
}
.inventory-tabs :deep(.el-button + .el-button) {
  margin-left: 0;
}
.images {
  list-style: none;
  margin: 0;
  padding: 0;
  container-type: inline-size;
}
.images li {
  display: grid;
  align-items: center;
  grid-template-columns: minmax(0, 1fr);
  border-top: 1px solid var(--auriga-border);
  gap: 0.5rem;
  padding: 1rem 0;
  overflow-wrap: anywhere;
}
.images .current {
  border-left: 3px solid var(--auriga-accent);
  padding-left: 0.75rem;
}
.images li > div {
  min-width: 0;
}
.images .muted {
  margin: 0.15rem 0;
  font-size: 0.85rem;
}
.images :deep(.admin-copyable-id) {
  max-width: 100%;
  min-width: 0;
}
.images :deep(code) {
  overflow-wrap: anywhere;
  white-space: normal;
}
.service-health span + span {
  border-inline-start: 1px solid var(--auriga-border);
  padding-inline-start: 0.5rem;
}
@container (min-width: 48rem) {
  .images li {
    grid-template-columns: minmax(0, 1fr) minmax(8rem, 0.55fr) minmax(0, 1.8fr);
    gap: 1rem;
  }
}
</style>
