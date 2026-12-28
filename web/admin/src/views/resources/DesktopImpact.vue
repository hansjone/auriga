<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { ElButton } from 'element-plus';
import AdminCopyableId from '../../admin/ui/AdminCopyableId.vue';
import { desktopMessages } from './desktopMessages';
import { hasConflict, type Impact } from './desktopRules';
const props = defineProps<{ rows: Impact[]; expanded: boolean }>();
const { t, te, locale } = useI18n({
  useScope: 'local',
  messages: desktopMessages,
});
const page = ref(0);
const size = 10;
function needsReapproval(member: Impact) {
  return member.devices.some((d) => d.status === 'approval_required');
}

// A match can identify an unsupported client even when the capability
// flag is absent. Other match results do not imply support.
function autoInstall(device: Impact['devices'][number]) {
  if (device.status === 'unsupported' || device.supportsAutoInstall === false)
    return 'match_unsupported';
  return device.supportsAutoInstall === true ? 'autoSupported' : 'autoUnknown';
}

// Only current policy matches affect the preview. A previous run can
// report a conflict that has since been resolved.
const grouped = computed(() => {
  const conflicts: Impact[] = [];
  const reapprovals: Impact[] = [];
  const unsupported: Impact[] = [];
  const others: Impact[] = [];
  for (const member of props.rows) {
    if (hasConflict(member)) conflicts.push(member);
    else if (needsReapproval(member)) reapprovals.push(member);
    else if (member.devices.some((d) => autoInstall(d) === 'match_unsupported'))
      unsupported.push(member);
    else others.push(member);
  }
  return {
    rows: conflicts.concat(reapprovals, unsupported, others),
    conflicts: conflicts.length,
  };
});
const counts = computed(() => {
  const members = props.rows;
  const devices = members.flatMap((m) => m.devices);
  const capabilities = devices.map(autoInstall);
  return {
    covered: members.filter((m) => m.status !== 'outside').length,
    known: devices.length,
    // Outside members are skipped before the server looks up their devices.
    missingDetails: members.filter(
      (m) => m.status !== 'outside' && !m.devices.length,
    ).length,
    unsupportedDevices: capabilities.filter((c) => c === 'match_unsupported')
      .length,
    unknownCapability: capabilities.filter((c) => c === 'autoUnknown').length,
    denied: members.filter((m) => m.status === 'blocked').length,
    incompatibleCount: devices.filter((d) => d.status === 'incompatible')
      .length,
    reapprovalDevices: devices.filter((d) => d.status === 'approval_required')
      .length,
    blockedDevices: devices.filter((d) => d.status === 'blocked').length,
    conflicts: grouped.value.conflicts,
    optedOut: devices.filter((d) => d.status === 'opted_out').length,
    outsideCount: members.filter((m) => m.status === 'outside').length,
  };
});
function time(value?: string) {
  return value && Number.isFinite(Date.parse(value))
    ? new Date(value).toLocaleString(locale.value)
    : t('unknown');
}
</script>
<template>
  <p v-if="!rows.length">{{ t('noAudience') }}</p>
  <template v-else>
    <div class="counts">
      <span
        v-for="(n, key) in counts"
        :key="key"
        :class="{
          risk:
            n &&
            [
              'conflicts',
              'denied',
              'incompatibleCount',
              'unsupportedDevices',
              'blockedDevices',
              'reapprovalDevices',
            ].includes(key),
        }"
        >{{ t(key, { n }) }}</span
      >
    </div>
    <details
      :open="
        expanded ||
        counts.conflicts > 0 ||
        counts.reapprovalDevices > 0 ||
        counts.unsupportedDevices > 0
      "
    >
      <summary>{{ t('viewDevices') }}</summary>
      <article
        v-for="m in grouped.rows.slice(page * size, (page + 1) * size)"
        :key="m.memberId"
      >
        <strong :title="m.memberId">{{ m.name }}</strong> ·
        <strong v-if="hasConflict(m)" class="risk">{{
          t('match_conflict')
        }}</strong>
        <span
          v-if="m.status === 'allowed' && needsReapproval(m)"
          class="risk"
          >{{ t('memberReapproval') }}</span
        >
        <span v-else-if="m.status !== 'conflict'">{{
          t('match_' + m.status)
        }}</span>
        <span v-if="m.status === 'allowed' && !m.devices.length">
          · {{ t('noDeviceReport') }}</span
        >
        <dl v-for="d in m.devices" :key="d.clientId">
          <div>
            <dt>{{ t('device') }}</dt>
            <dd>
              {{ d.clientId }}<br />{{ t('seen') }} {{ time(d.lastSeenAt) }}
            </dd>
          </div>
          <div>
            <dt>{{ t('resolution') }}</dt>
            <dd>
              <template v-if="d.status !== 'unsupported'">
                <span :class="{ risk: d.status === 'approval_required' }">{{
                  t('match_' + d.status)
                }}</span
                ><br />
              </template>
              <span :class="{ risk: autoInstall(d) === 'match_unsupported' }">{{
                t(autoInstall(d))
              }}</span>
              <template
                v-if="
                  d.targetVersion ||
                  (d.status !== 'approval_required' &&
                    d.status !== 'unsupported')
                "
              >
                <br />{{ t('targetVersion') }} {{ d.targetVersion || '—' }}
              </template>
              <template
                v-if="d.status === 'approval_required' && d.approvalVersionId"
              >
                <br />{{ t('approvalVersionId') }}
                <AdminCopyableId
                  compact
                  :value="d.approvalVersionId"
                  :copy-label="t('copy')"
                  :copied-label="t('copied')"
                />
              </template>
            </dd>
          </div>
          <div data-testid="last-run">
            <dt>{{ t('lastRun') }}</dt>
            <dd v-if="d.lastRun">
              {{
                te('run_' + d.lastRun.status)
                  ? t('run_' + d.lastRun.status)
                  : t('run_unknown')
              }}
              {{ d.lastRun.version }}
              <template v-if="d.lastRun.enabled !== undefined">
                ·
                {{ t(d.lastRun.enabled ? 'state_enabled' : 'state_disabled') }}
              </template>
              <br />{{ time(d.lastRun.reportedAt) }}
            </dd>
            <dd v-else>{{ t('noRun') }}</dd>
          </div>
          <div data-testid="last-known">
            <dt>{{ t('reported') }}</dt>
            <dd>
              {{
                d.state
                  ? te('state_' + d.state)
                    ? t('state_' + d.state)
                    : d.state
                  : t('unknown')
              }}
              {{ d.version }}<br />{{ time(d.updatedAt) }}
            </dd>
          </div>
        </dl>
      </article>
      <footer v-if="rows.length > size">
        <ElButton size="small" :disabled="!page" @click="page--">{{
          t('previousPage')
        }}</ElButton>
        {{ t('pageNumber', { page: page + 1 }) }}
        <ElButton
          size="small"
          :disabled="(page + 1) * size >= rows.length"
          @click="page++"
          >{{ t('nextPage') }}</ElButton
        >
      </footer>
    </details>
  </template>
</template>
<style scoped>
.counts,
footer {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 16px;
  margin: 8px 0;
}
.risk {
  color: var(--auriga-danger);
}
summary {
  cursor: pointer;
  color: var(--auriga-focus);
}
article {
  container-type: inline-size;
  border-top: 1px solid var(--auriga-border);
  padding: 8px 0;
}
dl {
  display: grid;
  gap: 8px;
  grid-template-columns: minmax(0, 1fr);
  margin: 6px 0;
  background: var(--auriga-field-bg);
  padding: 8px;
}
@container (min-width: 340px) {
  dl {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@container (min-width: 660px) {
  dl {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}
dt {
  font-size: 12px;
  color: var(--auriga-muted);
}
dd {
  margin: 0;
  overflow-wrap: anywhere;
}
</style>
