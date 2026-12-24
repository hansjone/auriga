<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { ElButton } from 'element-plus';
import { desktopMessages } from './desktopMessages';
import { hasConflict, type Impact } from './desktopRules';
const props = defineProps<{ rows: Impact[]; expanded: boolean }>();
const { t, te, locale } = useI18n({
  useScope: 'local',
  messages: desktopMessages,
});
const page = ref(0);
const size = 10;
const counts = computed(() => {
  const members = props.rows;
  const devices = members.flatMap((m) => m.devices);
  return {
    covered: members.filter((m) => m.status !== 'outside').length,
    known: devices.length,
    unknownCount: members.filter((m) => !m.devices.length).length,
    denied: members.filter((m) => m.status === 'blocked').length,
    incompatibleCount: devices.filter((d) => d.status === 'incompatible')
      .length,
    blockedDevices: devices.filter((d) => d.status === 'blocked').length,
    conflicts: members.filter(hasConflict).length,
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
              'blockedDevices',
            ].includes(key),
        }"
        >{{ t(key, { n }) }}</span
      >
    </div>
    <details :open="expanded">
      <summary>{{ t('viewDevices') }}</summary>
      <article
        v-for="m in rows.slice(page * size, (page + 1) * size)"
        :key="m.memberId"
      >
        <strong :title="m.memberId">{{ m.name }}</strong> ·
        {{ t('match_' + m.status) }}
        <span v-if="!m.devices.length">
          · {{ t('device') }} {{ t('unknown') }}</span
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
              {{ t('match_' + d.status) }}<br />{{ t('targetVersion') }}
              {{ d.targetVersion || '—' }}
            </dd>
          </div>
          <div>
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
  border-top: 1px solid var(--auriga-border);
  padding: 8px 0;
}
dl {
  display: grid;
  gap: 8px;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 170px), 1fr));
  margin: 6px 0;
  background: var(--auriga-field-bg);
  padding: 8px;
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
