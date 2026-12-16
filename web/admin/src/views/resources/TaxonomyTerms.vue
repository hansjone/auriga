<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { ElButton } from 'element-plus';
import { catalogMessages } from '../../admin/resourceCatalogMessages';
import { resourceOperationError } from '../../admin/resourceOperationError';
import {
  termLabel,
  tagKey,
  tagNames,
  type Category,
  type StandardTag,
  type TaxChange,
  type Taxonomy,
  type indexTerms,
} from '../../admin/resourceTaxonomy';
import AdminDialog from '../../admin/AdminDialog.vue';
import AdminPagination from '../../admin/ui/AdminPagination.vue';

const props = defineProps<{
  snapshot: Taxonomy;
  index: ReturnType<typeof indexTerms>;
  editable: boolean;
  busy: boolean;
  tags: boolean;
  save: (change: TaxChange) => Promise<boolean>;
}>();
defineEmits<{ view: [category: string, tag: string] }>();
const { t, locale } = useI18n({ useScope: 'local', messages: catalogMessages });
const query = ref('');
const page = ref(1);
const pageSize = ref(20);
const unknown = ref('');
const synonymFor = ref('');
const editor = ref<'edit' | 'merge'>();
const targetId = ref('');
const error = ref('');
const zh = ref('');
const en = ref('');
const icon = ref('');
const enabled = ref(true);
const sort = ref(0);
const aliases = ref('');
const source = ref<Category | StandardTag>();
const linked = computed(
  () => !!source.value && props.index.counts.has(source.value.id),
);
const terms = computed<(Category | StandardTag)[]>(() =>
  props.tags ? props.snapshot.tags : props.snapshot.categories,
);
const options = computed(() =>
  terms.value.filter(
    (item) =>
      item.id !== source.value?.id && (!('enabled' in item) || item.enabled),
  ),
);
const matches = computed(() =>
  terms.value.filter((item) =>
    ('aliases' in item ? tagNames(item) : [item.zh, item.en]).some((name) =>
      tagKey(name).includes(tagKey(query.value)),
    ),
  ),
);
const visible = computed(() =>
  matches.value.slice(
    (page.value - 1) * pageSize.value,
    page.value * pageSize.value,
  ),
);
watch([query, pageSize], () => {
  page.value = 1;
});
const dialogTitle = computed(() =>
  editor.value === 'merge'
    ? t('mergeTerm')
    : source.value
      ? t(props.tags ? 'editTag' : 'editCategory')
      : t(props.tags ? 'newTag' : 'newCategory'),
);
function edit(item?: Category | StandardTag, alias = '') {
  source.value = item;
  zh.value = item?.zh ?? alias;
  en.value = item?.en ?? alias;
  icon.value = item && 'icon' in item ? item.icon : '';
  sort.value =
    item && 'sort' in item
      ? item.sort
      : Math.min(
          2147483647,
          props.snapshot.categories.reduce((n, c) => Math.max(n, c.sort), 0) +
            10,
        );
  enabled.value = item && 'enabled' in item ? item.enabled : true;
  aliases.value =
    item && 'aliases' in item
      ? [...item.aliases, ...(alias ? [alias] : [])].join('\n')
      : '';
  error.value = '';
  editor.value = 'edit';
}
function merge(item: Category | StandardTag) {
  source.value = item;
  targetId.value = '';
  error.value = '';
  editor.value = 'merge';
}
async function submit() {
  if (!props.editable || props.busy || !editor.value) return;
  error.value = '';
  const id = source.value?.id;
  const name = {
    ...(id ? { id } : {}),
    zh: zh.value.trim(),
    en: en.value.trim() || zh.value.trim(),
  };
  let change: TaxChange;
  if (editor.value === 'merge') {
    if (!id || !targetId.value) return;
    change = {
      action: props.tags ? 'mergeTag' : 'mergeCategory',
      id,
      targetId: targetId.value,
    };
  } else if (props.tags) {
    const seen = new Set([tagKey(name.zh), tagKey(name.en)]);
    const extra: string[] = [];
    for (const term of aliases.value.split(/[,，\r\n]/)) {
      const key = tagKey(term);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      extra.push(term.trim());
    }
    if (extra.length > 32 || extra.some((a) => a.length > 32)) {
      error.value = t('tooMany');
      return;
    }
    for (const key of seen) {
      const other = props.index.byName.get(key);
      if (other && other.id !== id) {
        error.value = t('duplicateAlias');
        return;
      }
    }
    change = { action: 'saveTag', ...name, aliases: extra };
  } else {
    change = {
      action: 'saveCategory',
      ...name,
      icon: icon.value.trim(),
      sort: sort.value,
      enabled: enabled.value,
    };
  }
  try {
    if (await props.save(change)) {
      editor.value = undefined;
      unknown.value = '';
      synonymFor.value = '';
      page.value = Math.min(
        page.value,
        Math.max(1, Math.ceil(matches.value.length / pageSize.value)),
      );
    }
  } catch (e) {
    error.value = resourceOperationError(e, t);
  }
}
</script>
<template>
  <div v-if="tags && index.unknown.length" class="unknown">
    <strong>{{ t('unknown') }} · {{ index.unknown.length }}</strong>
    <p v-if="editable" class="tax-hint">{{ t('unknownHint') }}</p>
    <div class="tax-row">
      <select
        v-model="unknown"
        :aria-label="t('unknown')"
        data-testid="tax-unknown"
      >
        <option value="" disabled>{{ t('unknown') }}</option>
        <option v-for="name in index.unknown" :key="name" :value="name">
          {{ name }}
        </option>
      </select>
      <template v-if="editable">
        <ElButton :disabled="!unknown" @click="edit(undefined, unknown)">{{
          t('asNew')
        }}</ElButton>
        <select
          v-model="synonymFor"
          :aria-label="t('selectTag')"
          data-testid="tax-alias-for"
        >
          <option value="" disabled>{{ t('selectTag') }}</option>
          <option v-for="tag in snapshot.tags" :key="tag.id" :value="tag.id">
            {{ termLabel(tag, locale) }}
          </option>
        </select>
        <ElButton
          :disabled="!unknown || !synonymFor"
          data-testid="tax-add-alias"
          @click="
            edit(
              snapshot.tags.find((tag) => tag.id === synonymFor),
              unknown,
            )
          "
          >{{ t('addAlias') }}</ElButton
        >
      </template>
    </div>
  </div>
  <div class="tax-controls">
    <input
      v-model="query"
      type="search"
      :placeholder="t('termSearch')"
      :aria-label="t('termSearch')"
    />
    <ElButton
      v-if="editable"
      type="primary"
      data-testid="tax-new"
      @click="edit()"
      >{{ t(tags ? 'newTag' : 'newCategory') }}</ElButton
    >
  </div>
  <div class="tax-grid">
    <table>
      <thead>
        <tr>
          <th v-if="!tags">{{ t('sortOrder') }}</th>
          <th>{{ t('termName') }}</th>
          <template v-if="tags"
            ><th>{{ t('aliases') }}</th>
            <th>{{ t('usage') }}</th></template
          >
          <template v-else
            ><th>{{ t('plugin') }}</th>
            <th>{{ t('skill') }}</th>
            <th>{{ t('termState') }}</th></template
          >
          <th>{{ t('actionsTax') }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="item in visible" :key="item.id">
          <td v-if="'sort' in item">{{ item.sort }}</td>
          <td class="tax-name">
            <strong
              >{{ 'icon' in item ? item.icon : '' }}
              {{ termLabel(item, locale) }}</strong
            >
            <div class="tax-hint">
              {{ locale.startsWith('zh') ? item.en : item.zh }}
            </div>
          </td>
          <template v-if="'aliases' in item">
            <td class="tax-alias">{{ item.aliases.join(' · ') || '—' }}</td>
            <td>{{ index.usage.get(item.id) ?? 0 }}</td>
          </template>
          <template v-else>
            <td>{{ index.counts.get(item.id)?.plugin ?? 0 }}</td>
            <td>{{ index.counts.get(item.id)?.skill ?? 0 }}</td>
            <td>{{ t(item.enabled ? 'enabledTerm' : 'disabledTerm') }}</td>
          </template>
          <td>
            <div class="tax-row">
              <ElButton
                link
                type="primary"
                @click="$emit('view', tags ? '' : item.id, tags ? item.id : '')"
                >{{ t('usage') }}</ElButton
              >
              <template v-if="editable">
                <ElButton
                  link
                  type="primary"
                  data-testid="tax-edit"
                  @click="edit(item)"
                  >{{ t('editTerm') }}</ElButton
                >
                <ElButton
                  link
                  :disabled="terms.length < 2"
                  data-testid="tax-merge"
                  @click="merge(item)"
                  >{{ t('mergeTerm') }}</ElButton
                >
              </template>
            </div>
          </td>
        </tr>
      </tbody>
    </table>
    <p v-if="!visible.length" class="empty">{{ t('noneFound') }}</p>
    <AdminPagination
      v-model:page-size="pageSize"
      :total="matches.length"
      :page="page"
      :page-size-label="t('pageSize')"
      :previous-label="t('previous')"
      :next-label="t('next')"
      :summary="t('totalPackages', { count: matches.length })"
      :can-previous="page > 1"
      :can-next="page * pageSize < matches.length"
      @previous="page--"
      @next="page++"
    />
  </div>
  <AdminDialog
    :open="!!editor"
    :title="dialogTitle"
    width="min(510px,94vw)"
    :locked="busy"
    @close="editor = undefined"
  >
    <form class="tax-form" @submit.prevent="submit">
      <template v-if="editor === 'merge' && source">
        <p>{{ t('mergeWarning', { name: termLabel(source, locale) }) }}</p>
        <label
          >{{ t('destination')
          }}<select v-model="targetId" required>
            <option value="" disabled>{{ t('chooseDestination') }}</option>
            <option v-for="item in options" :key="item.id" :value="item.id">
              {{ termLabel(item, locale) }}
            </option>
          </select></label
        >
      </template>
      <template v-else>
        <label
          >{{ t('zhName')
          }}<input
            v-model="zh"
            required
            :maxlength="tags ? 32 : 64"
            data-testid="tax-zh"
        /></label>
        <label
          >{{ t('enName')
          }}<input
            v-model="en"
            :placeholder="zh"
            :maxlength="tags ? 32 : 64"
            data-testid="tax-en"
        /></label>
        <template v-if="!tags">
          <div class="pair">
            <label
              >{{ t('iconText')
              }}<input
                v-model="icon"
                :placeholder="t('iconHint')"
                maxlength="32"
            /></label>
            <label
              >{{ t('sortOrder')
              }}<input
                v-model.number="sort"
                type="number"
                min="0"
                max="2147483647"
                step="1"
                required
            /></label>
          </div>
          <label class="tax-toggle"
            ><input v-model="enabled" type="checkbox" :disabled="linked" />{{
              t('enabledTerm')
            }}</label
          >
          <small v-if="linked" class="tax-hint">{{ t('referenced') }}</small>
        </template>
        <label v-else
          >{{ t('aliases') }}<textarea v-model="aliases" rows="5" /><small
            class="tax-hint"
            >{{ t('aliasHint') }}</small
          ></label
        >
      </template>
      <p v-if="error" class="org-error" role="alert">{{ error }}</p>
      <div class="tax-row">
        <ElButton :disabled="busy" @click="editor = undefined">{{
          t('cancel')
        }}</ElButton>
        <ElButton
          native-type="submit"
          :loading="busy"
          :type="editor === 'merge' ? 'danger' : 'primary'"
          :disabled="editor === 'merge' ? !targetId : !zh.trim()"
          >{{ t(editor === 'merge' ? 'mergeTerm' : 'confirm') }}</ElButton
        >
      </div>
    </form>
  </AdminDialog>
</template>
<style scoped>
.unknown {
  background: var(--admin-soft);
  border-radius: 8px;
  padding: 14px;
}
.unknown select {
  padding: 7px 9px;
  border: 1px solid var(--auriga-border);
  border-radius: 6px;
  background: var(--auriga-surface);
  color: var(--auriga-text);
  max-width: 100%;
}
.pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}
.tax-form .tax-toggle {
  display: flex;
  align-items: center;
}
.empty {
  text-align: center;
}
</style>
