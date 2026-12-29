import AdminDetailDrawer from '../src/admin/ui/AdminDetailDrawer.vue';
import GroupPicker from '../src/admin/ui/GroupPicker.vue';
import { apiClient } from '../src/api';
import { orgAdminApi } from '../src/admin/orgApi';
import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import { createAurigaI18n, ApiError } from '@auriga/shared';
import {
  resourceCatalogApi as api,
  type CatalogAssignment,
} from '../src/admin/resourceCatalogApi';
import { bindStepUp } from '../src/admin/stepUp';
import Assignments from '../src/views/resources/ResourceAssignments.vue';
const identity = {
  tenantId: 'tenant',
  kind: 'plugin' as const,
  packageId: 'p',
  versionId: 'v',
  version: '1.0.0',
  manifestDigest: 'sha256:' + 'a'.repeat(64),
};
const rule: CatalogAssignment = {
  id: 'rule',
  identity,
  scope: 'group',
  targetId: 'group',
  installationMode: 'required',
  revision: 4,
  active: true,
};
const views: ReturnType<typeof mount>[] = [];
const hosts: HTMLElement[] = [];
afterEach(() => {
  views.splice(0).forEach((v) => v.unmount());
  hosts.splice(0).forEach((host) => host.remove());
  vi.restoreAllMocks();
});
function setup(
  disabled = false,
  permissions: string[] = [],
  kind: 'plugin' | 'skill' = 'plugin',
  items: CatalogAssignment[] = [rule],
) {
  vi.spyOn(api, 'assignments').mockResolvedValue({ items });
  // jsdom can cache display:none on detached elements across a v-show toggle.
  const host = document.createElement('div');
  hosts.push(host);
  document.body.appendChild(host);
  const view = mount(Assignments, {
    attachTo: host,
    props: {
      disabled,
      kind,
      member: {
        member: { id: 'publisher' },
        tenant: { id: 'tenant' },
        permissions: ['resource.distributions.manage', ...permissions],
      } as never,
    },
    global: {
      plugins: [createAurigaI18n('zh-CN')],
      stubs: {
        ActionConfirm: {
          props: ['message'],
          template:
            '<button v-if="message" data-testid="confirm" @click="$emit(\'confirm\')">{{message}}</button>',
        },
      },
    },
  });
  views.push(view);
  return view;
}
it('creates exact scoped required/default/optional rules and keeps registration separate from application', async () => {
  const view = setup();
  vi.spyOn(api, 'get').mockResolvedValue({
    data: {
      id: 'p',
      tenantId: 'tenant',
      kind: 'plugin',
      enabled: true,
    } as never,
    etag: '"1"',
  });
  vi.spyOn(api, 'version').mockResolvedValue({
    data: {
      id: 'v',
      packageId: 'p',
      kind: 'plugin',
      state: 'published',
      version: '1.0.0',
      digest: identity.manifestDigest,
    } as never,
    etag: '"1"',
  });
  vi.spyOn(api, 'packages').mockResolvedValue({ items: [] });
  const assign = vi.spyOn(api, 'assign').mockResolvedValue(rule);
  await flushPromises();
  await view.get('[data-testid="assignment-create"]').trigger('click');
  await flushPromises();
  expect(
    view
      .findAll('[data-testid="assignment-scope"] option')
      .map((el) => el.attributes('value')),
  ).toEqual(['tenant', 'member', 'group']);
  const advanced = view.get('[data-testid="assignment-advanced"]');
  advanced.element.setAttribute('open', '');
  await advanced.trigger('toggle');
  await flushPromises();
  await view.get('[data-testid="assignment-package"]').setValue('p');
  await view.get('[data-testid="assignment-version"]').setValue('v');
  await view.get('[data-testid="assignment-scope"]').setValue('tenant');
  for (const mode of ['required', 'default', 'optional']) {
    await view.get(`[data-testid="assignment-mode-${mode}"] input`).setValue();
    await view.get('[data-testid="assignment-form"]').trigger('submit');
    await flushPromises();
    await view.get('[data-testid="confirm"]').trigger('click');
    await flushPromises();
    expect(assign).toHaveBeenLastCalledWith(
      { identity, scope: 'tenant', targetId: 'tenant', installationMode: mode },
      expect.any(String),
    );
    await view.get('[data-testid="assignment-create"]').trigger('click');
    await flushPromises();
    const again = view.get('[data-testid="assignment-advanced"]');
    again.element.setAttribute('open', '');
    await again.trigger('toggle');
    await flushPromises();
    await view.get('[data-testid="assignment-package"]').setValue('p');
    await view.get('[data-testid="assignment-version"]').setValue('v');
    await view.get('[data-testid="assignment-scope"]').setValue('tenant');
  }
});
it('loads rules after the parent finishes loading the main distribution page', async () => {
  const view = setup(true);
  await flushPromises();
  expect(api.assignments).not.toHaveBeenCalled();
  await view.setProps({ disabled: false });
  await flushPromises();
  expect(api.assignments).toHaveBeenCalledTimes(1);
  expect(api.assignments).toHaveBeenCalledWith(
    undefined,
    20,
    'plugin',
    undefined,
    undefined,
  );
  expect(view.get('[data-testid="assignment-detail"]').text()).toBe('p');
});
async function showRules(view: ReturnType<typeof setup>) {
  await flushPromises();
  const history = view.find('[data-testid="history-tab"]');
  if (history.exists()) {
    expect(view.get('.assignment-panel').isVisible()).toBe(false);
    await history.trigger('click');
    await flushPromises();
    expect(history.attributes('aria-pressed')).toBe('true');
  }
  expect(view.get('.assignment-panel').isVisible()).toBe(true);
}

function expectRecovery(view: ReturnType<typeof setup>) {
  expect(view.getComponent(AdminDetailDrawer).props('open')).toBe(false);
  expect(view.find('.assignment-detail-dl').exists()).toBe(false);
  expect(view.get('[data-testid="assignment-retry"]').isVisible()).toBe(true);
}

it.each(['skill', 'plugin'] as const)(
  'distinguishes %s releases for the same recipient before removal',
  async (kind) => {
    const items = ['1.0.0', '1.1.0'].map((version, index) => ({
      ...rule,
      id: 'rule-' + index,
      identity: { ...identity, kind, versionId: 'v' + index, version },
    }));
    vi.spyOn(orgAdminApi, 'group').mockRejectedValue(
      new Error('no group access'),
    );
    const view = setup(false, [], kind, items);
    const remove = vi
      .spyOn(api, 'removeAssignment')
      .mockRejectedValue(new Error('unexpected removal'));
    await showRules(view);
    const selected = view
      .findAll('tr')
      .find((row) => row.text().includes('v1.0.0'))!;
    await selected.get('[data-testid="assignment-detail"]').trigger('click');
    await flushPromises();
    await view.get('[data-testid="assignment-remove"]').trigger('click');
    const message = view.get('[data-testid="confirm"]').text();
    expect(message).toContain('v1.0.0');
    expect(message).not.toContain('v1.1.0');
    expect(message).toContain('group');
    expect(view.get('.assignment-detail-dl').text()).toContain('group');
    expect(remove).not.toHaveBeenCalled();
  },
);

it('shows the resolved group with its compact identifier and the selected version in both steps', async () => {
  const id = 'aaba1234-6133-4444-8777-e484af8015ff';
  const resolved = { ...rule, targetId: id };
  vi.spyOn(orgAdminApi, 'group').mockResolvedValue({
    id,
    name: 'Lab',
    source: 'manual',
    memberCount: 1,
    createdAt: '2026-01-01T00:00:00Z',
  });
  vi.spyOn(api, 'get').mockResolvedValue({
    data: { name: 'Demo' } as never,
    etag: null,
  });
  const view = setup(false, [], 'plugin', [resolved]);
  await showRules(view);
  await view.get('[data-testid="assignment-detail"]').trigger('click');
  await flushPromises();
  const detail = view.get('.assignment-detail-dl').text();
  expect(detail).toContain('v1.0.0');
  expect(detail).toContain('Lab (aaba1234…15ff)');
  await view.get('[data-testid="assignment-remove"]').trigger('click');
  const message = view.get('[data-testid="confirm"]').text();
  expect(message).toContain('Demo v1.0.0');
  expect(message).toContain('Lab (aaba1234…15ff)');
  expect(message).not.toContain(id);
});

it('uses the exact rule revision to remove, preserves retry fingerprint, then requires refresh on conflict', async () => {
  const view = setup();
  const remove = vi
    .spyOn(api, 'removeAssignment')
    .mockRejectedValueOnce(new Error('Network'))
    .mockRejectedValueOnce(
      new ApiError({
        title: 'Conflict',
        status: 412,
        code: 'common.precondition_failed',
      }),
    );
  await showRules(view);
  await view.get('[data-testid="assignment-detail"]').trigger('click');
  await flushPromises();
  expect(view.text()).toContain('group');
  await view.get('[data-testid="assignment-remove"]').trigger('click');
  await view.get('[data-testid="confirm"]').trigger('click');
  await flushPromises();
  expectRecovery(view);
  await view.get('[data-testid="assignment-retry"]').trigger('click');
  expect(view.get('[data-testid="confirm"]').text()).toContain('v1.0.0');
  await view.get('[data-testid="confirm"]').trigger('click');
  await flushPromises();
  expect(remove.mock.calls[0]!.slice(0, 2)).toEqual(['rule', '"4"']);
  expect(remove.mock.calls[0]).toEqual(remove.mock.calls[1]);
  expect(view.text()).toContain('数据已变化');
});

it.each(['skill', 'plugin'] as const)(
  'makes verification and retry reachable after a %s detail removal needs step-up, even after a 503',
  async (kind) => {
    const verify = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const unbind = bindStepUp(verify);
    try {
      const item = { ...rule, identity: { ...identity, kind } };
      const view = setup(false, [], kind, [item]);
      const remove = vi
        .spyOn(api, 'removeAssignment')
        .mockRejectedValueOnce(
          new ApiError({
            status: 403,
            code: 'iam.step_up_required',
            title: 'Verify',
          }),
        )
        .mockRejectedValueOnce(
          new ApiError({
            status: 503,
            code: 'common.unavailable',
            title: 'Unavailable',
          }),
        )
        .mockResolvedValueOnce({ ...item, active: false });
      await showRules(view);
      await view.get('[data-testid="assignment-detail"]').trigger('click');
      await flushPromises();
      expect(view.getComponent(AdminDetailDrawer).props('open')).toBe(true);
      await view.get('[data-testid="assignment-remove"]').trigger('click');
      const label = view.get('[data-testid="confirm"]').text();
      await view.get('[data-testid="confirm"]').trigger('click');
      await flushPromises();
      expectRecovery(view);
      const stepUp = view.get('[data-testid="assignment-verify"]');
      expect(stepUp.isVisible()).toBe(true);
      await stepUp.trigger('click');
      await flushPromises();
      expect(verify).toHaveBeenCalledTimes(1);
      expect(remove).toHaveBeenCalledTimes(1);
      expect(view.find('[data-testid="assignment-verify"]').exists()).toBe(
        false,
      );
      for (let pass = 1; pass <= 2; pass++) {
        expectRecovery(view);
        await view.get('[data-testid="assignment-retry"]').trigger('click');
        const confirm = view.get('[data-testid="confirm"]');
        expect(confirm.text()).toBe(label);
        expect(remove).toHaveBeenCalledTimes(pass);
        await confirm.trigger('click');
        await flushPromises();
        expect(remove.mock.calls[pass]).toEqual(remove.mock.calls[0]);
      }
      expect(remove).toHaveBeenCalledTimes(3);
      expect(view.find('[data-testid="assignment-retry"]').exists()).toBe(
        false,
      );
      expect(
        view.get('[data-testid="assignment-create"]').attributes('disabled'),
      ).toBeUndefined();
    } finally {
      unbind();
    }
  },
);

async function pickScope(
  scope: string,
  permissions = ['org.members.read', 'org.groups.read'],
) {
  vi.spyOn(api, 'packages').mockResolvedValue({ items: [] });
  vi.spyOn(api, 'get').mockResolvedValue({
    data: {
      id: 'p',
      tenantId: 'tenant',
      kind: 'plugin',
      enabled: true,
    } as never,
    etag: '"1"',
  });
  vi.spyOn(api, 'version').mockResolvedValue({
    data: {
      id: 'v',
      kind: 'plugin',
      packageId: 'p',
      state: 'published',
      version: identity.version,
      digest: identity.manifestDigest,
    } as never,
    etag: '"1"',
  });
  vi.spyOn(api, 'versions').mockResolvedValue({ items: [] });
  const view = setup(false, permissions);
  await flushPromises();
  await view.get('[data-testid="assignment-create"]').trigger('click');
  await flushPromises();
  await view.get('[data-testid="assignment-package"]').setValue('p');
  await view.get('[data-testid="assignment-version"]').setValue('v');
  await view.get('[data-testid="assignment-scope"]').setValue(scope);
  await flushPromises();
  return view;
}
it('assigns one member beyond the first 50 using the returned cursor', async () => {
  const people = Array.from({ length: 61 }, (_, i) => ({
    id: String(i + 1),
    displayName: 'Person ' + (i + 1),
    email: 'p' + (i + 1) + '@example.com',
    status: 'active' as const,
    memberType: 'member' as const,
    createdAt: '2026-01-01T00:00:00Z',
    groupIds: [],
    roleKeys: [],
  }));
  const list = vi
    .spyOn(orgAdminApi, 'members')
    .mockImplementation(async (cursor, limit = 20) => {
      const start = cursor ? Number(cursor.slice(1)) : 0;
      return {
        items: people.slice(start, start + limit),
        nextCursor:
          start + limit < people.length ? 'p' + (start + limit) : undefined,
        total: people.length,
      };
    });
  const assign = vi.spyOn(api, 'assign').mockResolvedValue(rule);
  const view = await pickScope('member');
  for (let i = 0; i < 3; i++) {
    await view
      .get('.member-picker button[aria-label="下一页"]')
      .trigger('click');
    await flushPromises();
  }
  expect(list.mock.calls.map((c) => c[0])).toEqual([
    undefined,
    'p20',
    'p40',
    'p60',
  ]);
  expect(view.get('.member-picker').text()).toContain('Person 61');
  await view.get('.member-picker input[type=radio]').setValue();
  await view.get('[data-testid="assignment-submit"]').trigger('click');
  await flushPromises();
  expect(view.get('[data-testid="confirm"]').text()).toContain(
    'Person 61 (61)',
  );
  await view.get('[data-testid="confirm"]').trigger('click');
  await flushPromises();
  expect(assign).toHaveBeenCalledWith(
    { identity, scope: 'member', targetId: '61', installationMode: 'optional' },
    expect.any(String),
  );
});
it('does not load member or group options without the corresponding read permission', async () => {
  const list = vi
    .spyOn(orgAdminApi, 'members')
    .mockResolvedValue({ items: [] });
  const groups = vi
    .spyOn(orgAdminApi, 'groups')
    .mockResolvedValue({ items: [] });
  const view = await pickScope('member', []);
  expect(list).not.toHaveBeenCalled();
  expect(view.text()).toContain('成员查看权限');
  await view.get('[data-testid="assignment-scope"]').setValue('group');
  expect(groups).not.toHaveBeenCalled();
  expect(view.text()).toContain('分组查看权限');
  expect(
    view.get('[data-testid="assignment-submit"]').attributes('disabled'),
  ).toBeDefined();
});
it.each([true, false])(
  'selects the exact group path and drops the target on read revocation (confirming=%s)',
  async (confirming) => {
    const parent = {
      id: 'a',
      name: 'Parent',
      source: 'manual' as const,
      memberCount: 0,
      createdAt: '2026-01-01T00:00:00Z',
    };
    vi.spyOn(orgAdminApi, 'groups').mockResolvedValue({
      items: [
        parent,
        { ...parent, id: 'b', name: 'Child', source: 'mapped', parentId: 'a' },
      ],
    });
    const view = await pickScope('group');
    const select = view
      .getComponent(GroupPicker)
      .getComponent({ name: 'ElSelect' });
    expect(
      select
        .findAllComponents({ name: 'ElOption' })
        .map((o) => o.props('label')),
    ).toContain('Parent / Child');
    select.vm.$emit('update:modelValue', 'b');
    await flushPromises();
    expect(
      (
        view.get('[data-testid="assignment-target"]')
          .element as HTMLInputElement
      ).value,
    ).toBe('b');
    expect(view.text()).toContain('直接成员');
    if (confirming) {
      await view.get('[data-testid=assignment-submit]').trigger('click');
      await flushPromises();
      expect(view.get('[data-testid=confirm]').text()).toContain(
        'Parent / Child (b)',
      );
    }
    await view.setProps({
      member: {
        ...view.props('member')!,
        permissions: ['resource.distributions.manage'],
      },
    });
    expect(view.text()).not.toContain('Parent / Child');
    expect(view.find('[data-testid=confirm]').exists()).toBe(false);
    if (confirming) return;
    expect(
      view.get('[data-testid="assignment-submit"]').attributes('disabled'),
    ).toBeDefined();
  },
);

it('debounces names, submits email on Enter without creating a rule, and ignores late results after clearing', async () => {
  let finish!: (page: Awaited<ReturnType<typeof orgAdminApi.members>>) => void;
  const list = vi
    .spyOn(orgAdminApi, 'members')
    .mockResolvedValue({ items: [] });
  const view = await pickScope('member');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const search = view.get('.member-picker input[aria-label="搜索成员"]');
    await search.setValue('A');
    await search.setValue('Alice');
    expect(list).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(400);
    expect(list).toHaveBeenLastCalledWith(undefined, 20, 'Alice');
    list.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await search.setValue(' a+b@example.com ');
    await search.trigger('keydown.enter');
    expect(list).toHaveBeenLastCalledWith(undefined, 20, 'a+b@example.com');
    await search.setValue('');
    await vi.advanceTimersByTimeAsync(400);
    expect(list).toHaveBeenCalledTimes(4);
    expect(list).toHaveBeenLastCalledWith(undefined, 20, undefined);
    finish({
      items: [
        {
          id: 'late',
          displayName: 'Stale',
          memberType: 'member',
          status: 'active',
          groupIds: [],
          roleKeys: [],
          createdAt: '2026-01-01T00:00:00Z',
        },
      ],
    });
    await flushPromises();
    expect(view.text()).not.toContain('Stale');
    expect(view.find('[data-testid="confirm"]').exists()).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it('restores selected group paths after a failed load and only emits explicitly selected groups', async () => {
  const root = {
    id: 'root',
    name: 'Root',
    source: 'manual' as const,
    memberCount: 2,
    createdAt: '2026-01-01T00:00:00Z',
  };
  vi.spyOn(orgAdminApi, 'groups')
    .mockRejectedValueOnce(new Error('Network'))
    .mockResolvedValue({
      items: [
        {
          ...root,
          id: 'child',
          name: 'Child',
          source: 'mapped',
          parentId: root.id,
        },
        root,
      ],
    });
  const picker = mount(GroupPicker, {
    props: { modelValue: ['child'], multiple: true },
    global: { plugins: [createAurigaI18n('en')] },
  });
  views.push(picker);
  await flushPromises();
  expect(picker.get('[role=alert]').text()).toContain('Reload options');
  await picker.get('[role=alert] button').trigger('click');
  await flushPromises();
  const select = picker.getComponent({ name: 'ElSelect' });
  expect(select.props('modelValue')).toEqual(['child']);
  expect(select.text()).toContain('Root / Child');
  expect(picker.text()).toContain('Only direct members');
  select.vm.$emit('update:modelValue', ['root']);
  expect(picker.emitted('update:modelValue')).toEqual([[['root']]]);
});
it('clears an unconfirmed member when directory access is revoked', async () => {
  vi.spyOn(orgAdminApi, 'members').mockResolvedValue({
    items: [
      {
        id: 'alice',
        displayName: 'Alice',
        status: 'active',
        memberType: 'member',
        roleKeys: [],
        groupIds: [],
        createdAt: '2026-01-01T00:00:00Z',
      },
    ],
  });
  const assign = vi.spyOn(api, 'assign').mockResolvedValue(rule);
  const view = await pickScope('member');
  await view.get('.member-picker input[type=radio]').setValue();
  await view.get('[data-testid="assignment-submit"]').trigger('click');
  await flushPromises();
  expect(view.find('[data-testid="confirm"]').exists()).toBe(true);
  await view.setProps({
    member: {
      ...view.props('member')!,
      permissions: ['resource.distributions.manage'],
    },
  });
  expect(view.find('[data-testid="confirm"]').exists()).toBe(false);
  expect(view.text()).not.toContain('Alice');
  expect(assign).not.toHaveBeenCalled();
});

it('keeps a failed check next to the draft and rechecks before confirmation', async () => {
  const assign = vi.spyOn(api, 'assign').mockResolvedValue(rule);
  const view = await pickScope('tenant');
  vi.mocked(api.version).mockRejectedValueOnce(new Error('private-fixture'));
  const submit = async () => {
    await view.get('[data-testid="assignment-form"]').trigger('submit');
    await flushPromises();
  };
  await submit();
  expect(view.get('.assignment-form-issue[role="alert"]').text()).toContain(
    '暂时无法核对资源和版本，请重试。',
  );
  expect(view.text()).not.toContain('private-fixture');
  expect(view.find('[data-testid="confirm"]').exists()).toBe(false);
  expect(view.findAll('[data-testid="assignment-package"]')).toHaveLength(1);
  expect(view.findAll('[data-testid="assignment-version"]')).toHaveLength(1);
  expect(view.text()).not.toContain('暂无可用插件');
  expect(view.text()).toContain('提交前将重新核对资源和版本');
  await view.get('[data-testid="assignment-mode-default"] input').setValue();
  expect(view.find('.assignment-form-issue').exists()).toBe(false);
  await submit();
  expect(api.version).toHaveBeenCalledTimes(2);
  expect(view.find('[data-testid="confirm"]').exists()).toBe(true);
  expect(assign).not.toHaveBeenCalled();
});
it.each([
  { name: 'disabled', pack: { enabled: false }, version: {} },
  { name: 'archived', pack: { archived: true }, version: {} },
  { name: 'cross-tenant', pack: { tenantId: 'other' }, version: {} },
  { name: 'different package', pack: {}, version: { packageId: 'another' } },
  { name: 'retired', pack: {}, version: { filesRetired: true } },
  { name: 'draft', pack: {}, version: { state: 'draft' } },
])(
  'blocks a $name resource or version even with manually entered IDs',
  async ({ pack, version }) => {
    const assign = vi.spyOn(api, 'assign').mockResolvedValue(rule);
    const view = await pickScope('tenant');
    vi.mocked(api.get).mockResolvedValueOnce({
      data: {
        id: 'p',
        tenantId: 'tenant',
        kind: 'plugin',
        enabled: true,
        ...pack,
      } as never,
      etag: null,
    });
    vi.mocked(api.version).mockResolvedValueOnce({
      data: {
        id: 'v',
        packageId: 'p',
        kind: 'plugin',
        state: 'published',
        version: identity.version,
        digest: identity.manifestDigest,
        ...version,
      } as never,
      etag: null,
    });
    await view.get('[data-testid="assignment-submit"]').trigger('click');
    await flushPromises();
    expect(view.get('.assignment-form-issue').text()).toContain(
      '资源或版本已不可用',
    );
    expect(view.find('[data-testid="confirm"]').exists()).toBe(false);
    expect(assign).not.toHaveBeenCalled();
  },
);
it.each([
  [403, '没有查看权限'],
  [404, '资源或版本已不可用'],
] as const)(
  'handles a %i read and invalidates the old version on package edit',
  async (status, feedback) => {
    const view = await pickScope('tenant');
    vi.mocked(api.version).mockRejectedValueOnce(
      new ApiError({
        status,
        code: 'resource.unavailable',
        title: 'private-fixture',
      }),
    );
    await view.get('[data-testid="assignment-form"]').trigger('submit');
    await flushPromises();
    expect(view.get('.assignment-form-issue').text()).toContain(feedback);
    expect(view.text()).not.toContain('private-fixture');
    await view.get('[data-testid="assignment-package"]').setValue('another');
    expect(view.find('.assignment-form-issue').exists()).toBe(false);
    expect(
      (
        view.get('[data-testid="assignment-version"]')
          .element as HTMLInputElement
      ).value,
    ).toBe('');
    expect(
      view.get('[data-testid="assignment-submit"]').attributes('disabled'),
    ).toBeDefined();
    expect(api.versions).not.toHaveBeenCalled();
  },
);
it('retains a cancelled verification and waits for explicit resubmission after success', async () => {
  const verify = vi
    .fn<() => Promise<void>>()
    .mockRejectedValueOnce(new Error('cancel'))
    .mockResolvedValueOnce(undefined);
  const unbind = bindStepUp(verify);
  try {
    const view = await pickScope('tenant');
    vi.mocked(api.version).mockRejectedValueOnce(
      new ApiError({
        status: 403,
        code: 'iam.step_up_required',
        title: 'Verify',
      }),
    );
    const submit = async () => {
      await view.get('[data-testid="assignment-submit"]').trigger('click');
      await flushPromises();
    };
    await submit();
    expect(view.get('.assignment-form-issue').text()).toContain(
      '请重新验证身份',
    );
    for (let n = 0; n < 2; n++) {
      await view.get('.assignment-form-issue button').trigger('click');
      await flushPromises();
    }
    expect(verify).toHaveBeenCalledTimes(2);
    expect(view.find('.assignment-form-issue').exists()).toBe(false);
    expect(api.version).toHaveBeenCalledTimes(1);
    expect(view.find('[data-testid="confirm"]').exists()).toBe(false);
    await submit();
    expect(api.version).toHaveBeenCalledTimes(2);
    expect(view.find('[data-testid="confirm"]').exists()).toBe(true);
  } finally {
    unbind();
  }
});

it.each(['skill', 'plugin'] as const)(
  'assigns a published %s using the visible picker and waits for confirmation',
  async (kind) => {
    vi.spyOn(apiClient, 'get').mockResolvedValue({ items: [], total: 0 });
    const pack = {
      id: 'p',
      name: 'Catalog sample',
      kind,
      tenantId: 'tenant',
      enabled: true,
    };
    const release = {
      id: 'v',
      kind,
      packageId: pack.id,
      state: 'published',
      version: identity.version,
      digest: identity.manifestDigest,
    };
    vi.spyOn(api, 'packages').mockResolvedValue({ items: [pack as never] });
    vi.spyOn(api, 'versions').mockResolvedValue({ items: [release as never] });
    vi.spyOn(api, 'get').mockResolvedValue({ data: pack as never, etag: null });
    vi.spyOn(api, 'version').mockResolvedValue({
      data: release as never,
      etag: null,
    });
    const assign = vi.spyOn(api, 'assign').mockResolvedValue(rule);
    const view = setup(false, [], kind);
    await flushPromises();
    const create = view.get('[data-testid="assignment-create"]');
    if (kind === 'plugin') {
      expect(create.isVisible()).toBe(false);
      await view.get('[data-testid="history-tab"]').trigger('click');
      await flushPromises();
    }
    expect(create.isVisible()).toBe(true);
    await create.trigger('click');
    await flushPromises();
    const advanced = view.get('[data-testid="assignment-advanced"]');
    expect(advanced.attributes('open')).toBeUndefined();
    const choose = async (field: 'package' | 'version', label: string) => {
      const input = view.get('[data-testid="assignment-' + field + '-select"]');
      expect(input.isVisible()).toBe(true);
      await input.get('.el-select__wrapper').trigger('click');
      await flushPromises();
      const id = input.get('[role="combobox"]').attributes('aria-controls');
      const list = document.getElementById(id!);
      const option = Array.from(
        list?.querySelectorAll<HTMLElement>('[role="option"]') ?? [],
      ).find((o) => o.textContent?.includes(label));
      expect(option).toBeDefined();
      option!.click();
      await flushPromises();
    };
    const submit = view.get('[data-testid="assignment-submit"]');
    expect(submit.attributes('disabled')).toBeDefined();
    await choose('package', pack.name);
    expect(api.versions).toHaveBeenCalledWith(pack.id, undefined, 50);
    expect(submit.attributes('disabled')).toBeDefined();
    await choose('version', release.version);
    expect(advanced.attributes('open')).toBeUndefined();
    expect(submit.attributes('disabled')).toBeUndefined();
    await submit.trigger('click');
    await flushPromises();
    expect(api.version).toHaveBeenCalledWith(pack.id, release.id);
    expect(assign).not.toHaveBeenCalled();
    await view.get('[data-testid="confirm"]').trigger('click');
    await flushPromises();
    expect(assign).toHaveBeenCalledOnce();
    expect(assign).toHaveBeenCalledWith(
      {
        identity: { ...identity, kind },
        scope: 'tenant',
        targetId: 'tenant',
        installationMode: 'optional',
      },
      expect.any(String),
    );
  },
);
