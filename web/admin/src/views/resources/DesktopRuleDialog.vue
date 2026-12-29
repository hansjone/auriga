<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { isApiError } from '@auriga/shared';
import { ElButton } from 'element-plus';
import AdminFormDialog from '../../admin/ui/AdminFormDialog.vue';
import DistributionHint from '../../admin/ui/DistributionHint.vue';
import {
  resourceCatalogApi as api,
  catalogKey,
  type CatalogVersion,
} from '../../admin/resourceCatalogApi';
import { resourceOperationError } from '../../admin/resourceOperationError';
import { desktopMessages } from './desktopMessages';
import { collectPages, IncompletePreview } from '../../admin/catalogPages';
import {
  asDraft,
  audience,
  hasConflict,
  inspectRule,
  modes,
  retryable,
  saveRule,
  scopes,
  type Draft,
  type Impact,
  type Mode,
  type Rule,
  type RuleIssue,
  type Scope,
} from './desktopRules';
import DesktopImpact from './DesktopImpact.vue';
import DesktopRuleTarget from './DesktopRuleTarget.vue';

const props = defineProps<{
  tenant: { id: string; name: string };
  canGroup: boolean;
  permissions?: readonly string[];
  existing?: { rule: Rule; name: string; target: string; version: string };
  checkRule: (
    rule: Rule,
    signal: globalThis.AbortSignal,
  ) => Promise<RuleIssue | undefined>;
}>();
const emit = defineEmits<{
  close: [];
  changed: [];
  stale: [resetPage: boolean];
}>();
const { t } = useI18n({ useScope: 'local', messages: desktopMessages });
const controller = new globalThis.AbortController();
const signal = controller.signal;
const query = ref('');
const scope = ref<Scope>('tenant');
const target = ref(props.tenant);
const mode = ref<Mode>('optional');
const busy = ref(false);
const stale = ref(false);
const error = ref('');
const loading = ref(false);
const loadError = ref('');
type Selection = {
  id: string;
  name: string;
  chosen: boolean;
  policy: Draft['versionPolicy'];
  versionId: string;
  versions?: Pick<CatalogVersion, 'id' | 'version'>[];
  loading?: boolean;
  error?: string;
};
const choices = ref<Selection[]>([]);
const selected = computed(() => choices.value.filter((p) => p.chosen));
const filtered = computed(() =>
  choices.value.filter(
    (p) =>
      p.chosen ||
      p.name.toLowerCase().includes(query.value.trim().toLowerCase()),
  ),
);
const valid = computed(
  () =>
    target.value.id &&
    selected.value.length &&
    selected.value.every(
      (p) =>
        p.policy === 'latest_compatible' ||
        p.versions?.some((v) => v.id === p.versionId),
    ),
);
type Review = {
  rule: Draft;
  name: string;
  version: string;
  rows: Impact[];
  key: string;
  state: 'notSent' | 'registered' | 'uncertain' | 'rejected';
  error?: string;
};
const review = shallowRef<Review[]>([]);
const saving = ref(false);
const submitted = ref(false);
const conflict = computed(() =>
  review.value.some((p) => p.rows.some(hasConflict)),
);
const needsDesktopReport = computed(
  () =>
    props.existing?.rule.active &&
    review.value.some((item) =>
      item.rows.some((m) => m.status === 'allowed' && !m.devices.length),
    ),
);
const retry = computed(() =>
  review.value.some((p) => p.state === 'uncertain' || p.state === 'notSent'),
);
const subject = computed(() => props.existing?.target || target.value.name);
let createdAt = 0;

async function loadPackages() {
  loading.value = true;
  loadError.value = '';
  try {
    const packs = await collectPages(
      (cursor) => api.packages(cursor, 'plugin', 100),
      signal,
    );
    const unique = new Map(
      packs
        .filter(
          (p) =>
            p.kind === 'plugin' &&
            p.tenantId === props.tenant.id &&
            p.enabled &&
            !p.archived,
        )
        .map((p) => [p.id, p]),
    );
    choices.value = Array.from(unique.values(), (p) => ({
      id: p.id,
      name: p.name,
      chosen: false,
      policy: 'latest_compatible',
      versionId: '',
    }));
  } catch (e) {
    if (!signal.aborted) loadError.value = resourceOperationError(e, t);
  } finally {
    loading.value = false;
  }
}

function refreshVersions(p: Selection) {
  p.versions = undefined;
  p.versionId = '';
  void versions(p);
}
async function versions(p: Selection) {
  if (p.policy !== 'fixed' || p.versions || p.loading) return;
  p.loading = true;
  p.error = '';
  try {
    const items = await collectPages(
      (cursor) => api.versions(p.id, cursor, 100),
      signal,
    );
    p.versions = items
      .filter(
        (v) =>
          v.packageId === p.id &&
          v.kind === 'plugin' &&
          v.state === 'published' &&
          !v.filesRetired,
      )
      .map(({ id, version }) => ({ id, version }));
  } catch (e) {
    if (!signal.aborted) p.error = resourceOperationError(e, t);
  } finally {
    p.loading = false;
  }
}

function drafts() {
  if (props.existing)
    return [{ ...props.existing, rule: asDraft(props.existing.rule) }];
  return selected.value.map((p) => ({
    name: p.name,
    version:
      p.policy === 'fixed'
        ? p.versions?.find((v) => v.id === p.versionId)?.version || ''
        : '',
    rule: {
      packageId: p.id,
      scope: scope.value,
      targetId: target.value.id,
      installationMode: mode.value,
      versionPolicy: p.policy,
      ...(p.policy === 'fixed' ? { versionId: p.versionId } : {}),
    },
  }));
}

// A preview describes a draft. It cannot establish that the saved rule is still active.
async function staleRule() {
  if (!props.existing) return false;
  signal.throwIfAborted();
  const issue = await props.checkRule(props.existing.rule, signal);
  signal.throwIfAborted();
  if (!issue) return false;
  stale.value = true;
  error.value = t(issue);
  emit('stale', issue === 'pageExpired');
  return true;
}
async function preview() {
  if (busy.value || submitted.value || (!props.existing && !valid.value))
    return;
  busy.value = true;
  error.value = '';
  review.value = [];
  try {
    const rules = drafts();
    const names = await audience(rules[0]!.rule, subject.value, signal);
    const results: Review[] = [];
    for (const { name, version, rule } of rules) {
      let rows: Impact[];
      try {
        rows = await inspectRule(rule, names, signal);
      } catch (e) {
        // Archiving a package can make the preview disappear before the list check.
        // Keep the original preview error unless the list confirms a change.
        if (
          props.existing &&
          isApiError(e) &&
          e.status === 404 &&
          e.problem.code === 'common.not_found' &&
          (await staleRule().catch(() => false))
        )
          return;
        throw e;
      }
      results.push({
        name,
        version,
        rule,
        rows,
        key: catalogKey(),
        state: 'notSent',
      });
    }
    if (!(await staleRule()) && !signal.aborted) review.value = results;
  } catch (e) {
    if (!signal.aborted)
      error.value =
        e instanceof IncompletePreview
          ? t('incomplete')
          : resourceOperationError(e, t);
  } finally {
    busy.value = false;
  }
}
async function save() {
  if (
    props.existing ||
    busy.value ||
    !review.value.length ||
    conflict.value ||
    !retry.value
  )
    return;
  if (!submitted.value) createdAt = Date.now();
  submitted.value = true;
  busy.value = true;
  saving.value = true;
  try {
    for (const item of review.value) {
      if (signal.aborted) return;
      if (item.state !== 'uncertain' && item.state !== 'notSent') continue;
      if (Date.now() - createdAt >= 86400000) {
        item.error = t('expired');
        item.state = 'rejected';
        continue;
      }
      try {
        await saveRule(item.rule, item.key, signal);
        item.state = 'registered';
        item.error = '';
      } catch (e) {
        item.state = retryable(e) ? 'uncertain' : 'rejected';
        item.error = resourceOperationError(e, t);
        // A cancelled verification or an interrupted connection must not
        // trigger another write until the administrator explicitly resumes.
        if (!isApiError(e) || e.status === 403 || e.status === 401) break;
      }
    }
  } finally {
    review.value = [...review.value];
    busy.value = false;
    saving.value = false;
    if (!signal.aborted) emit('changed');
  }
}
onMounted(() => (props.existing ? preview() : loadPackages()));
onBeforeUnmount(() => controller.abort());
</script>
<template>
  <AdminFormDialog
    open
    stepped
    width="min(780px,94vw)"
    :title="
      t(
        existing
          ? 'statusTitle'
          : submitted
            ? 'results'
            : review.length
              ? 'impact'
              : 'createDesktop',
      )
    "
    :locked="saving"
    @close="!saving && emit('close')"
  >
    <div class="editor">
      <fieldset v-if="!existing" v-show="!review.length" :disabled="busy">
        <div class="fields">
          <label
            >{{ t('scope') }}
            <select v-model="scope" data-testid="desktop-scope">
              <option v-for="s in scopes" :key="s" :value="s">
                {{ t(s) }}
              </option>
            </select>
          </label>
          <DesktopRuleTarget
            v-model="target"
            :scope="scope"
            :tenant="tenant"
            :can-group="canGroup"
          />
        </div>
        <label
          >{{ t('mode') }}
          <select v-model="mode" data-testid="desktop-mode">
            <option v-for="m in modes" :key="m" :value="m">{{ t(m) }}</option>
          </select>
          <small>{{ t('hint_' + mode) }}</small>
        </label>
        <div class="fields">
          <strong
            >{{ t('pickPlugins') }} ·
            {{ t('selectedCount', { n: selected.length }) }}</strong
          >
          <input
            v-model="query"
            :disabled="!choices.length"
            type="search"
            :placeholder="t('searchPlugins')"
            :aria-label="t('searchPlugins')"
          />
        </div>
        <p v-if="loading">{{ t('loading') }}</p>
        <p v-else-if="loadError" role="alert">
          {{ loadError }}
          <ElButton @click="loadPackages">{{ t('retryAction') }}</ElButton>
        </p>
        <DistributionHint
          v-else-if="!choices.length"
          kind="plugin"
          :permissions="permissions"
          :disabled="busy"
          @refresh="loadPackages"
        />
        <p v-else-if="!filtered.length" role="status">
          {{ t('noPlugins') }}
          <ElButton native-type="button" size="small" @click="query = ''">{{
            t('clearPluginSearch')
          }}</ElButton>
        </p>
        <div v-else class="plugins">
          <div v-for="p in filtered" :key="p.id" class="plugin">
            <label class="check"
              ><input
                v-model="p.chosen"
                type="checkbox"
                :data-testid="'plugin-' + p.id"
              />{{ p.name }}</label
            >
            <template v-if="p.chosen">
              <select
                v-model="p.policy"
                :aria-label="p.name + ' ' + t('policy')"
                :data-testid="'policy-' + p.id"
                @change="versions(p)"
              >
                <option value="latest_compatible">
                  {{ t('latest_compatible') }}
                </option>
                <option value="fixed">{{ t('fixed') }}</option>
              </select>
              <template v-if="p.policy === 'fixed'">
                <span v-if="p.error" role="alert"
                  >{{ p.error
                  }}<ElButton @click="versions(p)">{{
                    t('retryAction')
                  }}</ElButton></span
                >
                <select
                  v-else
                  v-model="p.versionId"
                  :aria-label="p.name + ' ' + t('version')"
                  :data-testid="'version-' + p.id"
                  :disabled="!p.versions?.length"
                >
                  <option value="" disabled>
                    {{
                      t(
                        p.loading
                          ? 'loading'
                          : p.versions?.length
                            ? 'selectVersion'
                            : 'noPublishedVersion',
                      )
                    }}
                  </option>
                  <option v-for="v in p.versions" :key="v.id" :value="v.id">
                    {{ v.version }}
                  </option>
                </select>
                <DistributionHint
                  v-if="!p.error && !p.loading && p.versions?.length === 0"
                  kind="plugin"
                  :permissions="permissions"
                  versions
                  :disabled="busy"
                  @refresh="refreshVersions(p)"
                />
              </template>
            </template>
          </div>
        </div>
      </fieldset>
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-if="busy" role="status">{{ t('loading') }}</p>
      <template v-if="review.length">
        <strong
          >{{ t(review[0]!.rule.scope) }} · {{ subject }} ·
          {{ t(review[0]!.rule.installationMode) }}</strong
        >
        <p v-if="existing && !existing.rule.active">{{ t('inactiveHint') }}</p>
        <p>{{ t(existing ? 'statusHint' : 'explain') }}</p>
        <p v-if="needsDesktopReport">{{ t('desktopReportHint') }}</p>
        <p v-if="conflict && !existing" role="alert">{{ t('hasConflict') }}</p>
        <section v-for="item in review" :key="item.rule.packageId">
          <strong>{{ item.name }}</strong> · {{ t(item.rule.versionPolicy) }}
          {{ item.version }}
          <p v-if="submitted" role="status">
            {{ t(item.state) }}
            <span v-if="item.error" role="alert">{{ item.error }}</span>
          </p>
          <DesktopImpact v-else :rows="item.rows" :expanded="!!existing" />
        </section>
      </template>
    </div>
    <template #footer>
      <ElButton
        :disabled="saving"
        data-testid="desktop-close"
        @click="emit('close')"
        >{{ t(existing || submitted ? 'finish' : 'cancel') }}</ElButton
      >
      <template v-if="existing">
        <ElButton
          v-if="!stale"
          data-testid="desktop-status-refresh"
          :disabled="busy"
          @click="preview"
          >{{ t('refresh') }}</ElButton
        >
      </template>
      <ElButton
        v-else-if="!review.length"
        type="primary"
        :disabled="busy || !valid"
        data-testid="desktop-preview"
        @click="preview"
        >{{ t('impact') }}</ElButton
      >
      <template v-else-if="!submitted">
        <ElButton data-testid="desktop-edit" @click="review = []">{{
          t('editRules')
        }}</ElButton>
        <ElButton
          type="primary"
          :disabled="busy || conflict"
          data-testid="desktop-save"
          @click="save"
          >{{ t('saveRules', { n: review.length }) }}</ElButton
        >
      </template>
      <ElButton
        v-else-if="retry"
        type="primary"
        :disabled="busy"
        data-testid="desktop-retry"
        @click="save"
        >{{ t('retry') }}</ElButton
      >
    </template>
  </AdminFormDialog>
</template>
<style scoped>
.editor,
fieldset,
label {
  display: grid;
  min-width: 0;
  gap: 12px;
  overflow-wrap: anywhere;
  font-size: var(--auriga-font-sm);
}
fieldset,
p {
  border: 0;
  margin: 0;
  padding: 0;
}
label {
  gap: 5px;
}
small,
p {
  color: var(--auriga-muted);
  line-height: 1.5;
}
[role='alert'] {
  color: var(--auriga-danger);
}
.fields,
.plugin {
  display: grid;
  gap: 10px;
  align-items: center;
  grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
}
.plugins {
  max-height: 35vh;
  overflow: auto;
}
.plugin,
section {
  border-top: 1px solid var(--auriga-border);
  padding: 10px 0;
}
.plugin {
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 0.85fr);
}
.check {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
}
.check input {
  accent-color: var(--auriga-accent);
}
.editor :deep(select),
.editor :deep(input[type='search']) {
  width: 100%;
  min-width: 0;
  padding: 6px 8px;
  background: var(--auriga-field-bg);
  color: var(--auriga-text);
  border: 1px solid var(--auriga-border-strong);
  border-radius: 6px;
  font: inherit;
}
@media (max-width: 640px) {
  .fields,
  .plugin {
    grid-template-columns: 1fr;
  }
}
</style>
