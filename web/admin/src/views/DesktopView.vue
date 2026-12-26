<script setup lang="ts">
/* global File, Blob, Event, HTMLInputElement, TextEncoder, btoa, atob */
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
} from 'vue';
import { isApiError } from '@auriga/shared';
import { useAdminI18n } from '../admin/messages';
import ActionConfirm from '../admin/ActionConfirm.vue';
import { adminApi } from '../admin/api';
import { sha256 } from '../admin/resourceHash';
import {
  checkPublicPackage,
  onlineManifestMatches,
  packagePath,
  sameManifest,
  type PackageCheck,
} from '../admin/desktopDownload';
import { devicesApi, type AdminDevice } from '../admin/devicesApi';
import {
  platformDisplay,
  platforms,
  registeredTarget,
} from '../admin/desktopPlatform';
import VersionCleanupBar from '../admin/VersionCleanupBar.vue';
import VersionCleanupCell from '../admin/VersionCleanupCell.vue';
import AdminStatus from '../admin/ui/AdminStatus.vue';
import AdminDateTime from '../admin/ui/AdminDateTime.vue';
import { useVersionCleanup } from '../admin/versionCleanup';
import { apiClient } from '../api';
import type { components } from '../../../shared/src/generated/resource';

type Ledger = components['schemas']['DesktopReleaseLedger'];
type Manifest = components['schemas']['DesktopManifest'];
type Preflight = components['schemas']['DesktopReleasePreflight'];
const { t, locale, mergeLocaleMessage } = useAdminI18n();
mergeLocaleMessage('zh-CN', {
  confirmWithdrawal:
    '确认下架“{release}”吗？此操作只停用该序号的下载，其他序号仍可能提供同一安装包。已安装的客户端不会自动回退。',
  ledgerUnavailable:
    '未找到客户端发布服务。请检查平台是否已启用发布目录、发布公钥和发布租户，并核对资源服务路由。设备上报可单独查看。',
  targetDevices: '同渠道设备 {count}',
  targetFailures: '目标版本失败 {count}',
  currentFailure: '目标版本失败或回退',
  recentFailure: '最近尝试失败或回退',
  historicalFailure: '历史记录',
  channelTarget: '渠道目标',
  clearDeviceFilters: '清除筛选',
  reportedVersion: '上报版本',
  registeredVersion: '登记版本',
  reportTime: '最近上报',
  deviceScope:
    '仅对比已知平台和渠道的上报版本，不代表已命中灰度。目标版本失败指最近尝试该版本失败或回退，且上报版本仍不同。上报不含尝试时的渠道和发行序号。',
  versionMatches: '版本一致',
  versionDiffers: '版本不同',
  checkArchive: '核验在线安装包',
  archiveChecking: '正在核验 {percent}%',
  archiveResuming: '下载中断，正在续传。已核验 {percent}%',
  publishUploading:
    '正在上传 {version} 的安装包并等待发布回执。请保持页面打开，无需重复提交。',
  publishVerifying: '已收到发布回执，正在核对公开清单和发行台账。',
  publishReconciling: '未能确认发布结果，正在回查发行台账。请勿重复提交。',
  archiveMatched: '清单、大小和 SHA-256 一致',
  archiveChanged: '公开版本已变化，请刷新台账后再核验。',
  archiveSizeMismatch: '安装包大小不一致，请核对文件和下载服务。',
  archiveHashMismatch: '安装包摘要不一致，请暂停分发并检查发布文件。',
  archiveUnavailable: '无法读取公开发行，请检查下载服务或刷新台账。',
  archiveDownload: '下载完整安装包',
  archiveLegacy:
    '旧版 Windows 客户端无法识别新版包时，请先核对摘要，再退出客户端并覆盖安装。保留原数据目录。',
});
mergeLocaleMessage('en', {
  confirmWithdrawal:
    'Withdraw {release}? This stops downloads for only this release number. Other releases may still offer the same installer. Installed clients will not roll back automatically.',
  ledgerUnavailable:
    'Desktop release service not found. Check the release directory, public key, publisher tenant and resource route. Device reports are available separately.',
  targetDevices: 'Channel devices {count}',
  targetFailures: 'Target failures {count}',
  currentFailure: 'Failed or rolled back at target version',
  recentFailure: 'Last attempt failed or rolled back',
  historicalFailure: 'History',
  channelTarget: 'Channel target',
  clearDeviceFilters: 'Clear filters',
  reportedVersion: 'Reported version',
  registeredVersion: 'Registered version',
  reportTime: 'Last report',
  deviceScope:
    'Versions are compared for known platforms and channels, regardless of rollout eligibility. Target failures are failed or rolled-back last attempts at that version with a different reported version. Attempt channel and release sequence are unavailable.',
  versionMatches: 'Version matches',
  versionDiffers: 'Version differs',
  checkArchive: 'Verify online installer',
  archiveChecking: 'Verifying {percent}%',
  archiveResuming: 'Download interrupted. Resuming at {percent}% verified.',
  publishUploading:
    'Uploading the {version} installer and waiting for publication. Keep this page open and submit only once.',
  publishVerifying:
    'Release accepted. Checking the public manifest and the release ledger.',
  publishReconciling:
    'Publication is unconfirmed. Checking the release ledger. Do not resubmit.',
  archiveMatched: 'Manifest, size and SHA-256 match',
  archiveChanged:
    'The public version changed. Refresh the ledger and try again.',
  archiveSizeMismatch:
    'Installer size mismatch. Check the file and download service.',
  archiveHashMismatch:
    'Installer checksum mismatch. Pause distribution and check the published file.',
  archiveUnavailable:
    'Cannot read the public release. Check the download service or refresh the ledger.',
  archiveDownload: 'Download full installer',
  archiveLegacy:
    'If an older Windows client cannot read the new package, verify the checksum, exit the client and reinstall in the existing folder. Keep the data directory.',
});
const ledger = shallowRef<Ledger>();
const allowed = ref(false);
const loading = ref(true);
const busy = ref(false);
const publishing = ref<'upload' | 'verify' | 'reconcile'>();
const withdrawal = shallowRef<Manifest>();
const checking = ref(false);
const loadError = ref('');
const actionError = ref('');
const notice = ref('');
const selfCheck = ref('');
const checkedRelease = shallowRef<Manifest>();
const checkProgress = ref(0);
const resuming = ref(false);
const checkResult = ref<PackageCheck>();
const onlineRequest = shallowRef<globalThis.AbortController>();
function clearOnlineCheck() {
  onlineRequest.value?.abort();
  onlineRequest.value = undefined;
  checkedRelease.value = undefined;
  checkResult.value = undefined;
  checkProgress.value = 0;
  resuming.value = false;
}
onBeforeUnmount(clearOnlineCheck);
async function verifyOnline(release: Manifest) {
  if (
    onlineRequest.value ||
    loading.value ||
    busy.value ||
    checking.value ||
    !isCurrentRelease(release)
  )
    return;
  clearOnlineCheck();
  selfCheck.value = '';
  const request = new globalThis.AbortController();
  onlineRequest.value = request;
  checkedRelease.value = release;
  const result = await checkPublicPackage(
    release,
    request.signal,
    (p) => {
      // The hash helper rounds chunk progress. Completion also needs the final manifest check.
      if (onlineRequest.value === request)
        checkProgress.value = Math.min(p, 99);
    },
    (active) => {
      if (onlineRequest.value === request) resuming.value = active;
    },
  );
  if (onlineRequest.value !== request) return;
  onlineRequest.value = undefined;
  checkResult.value = result;
}
const manifest = shallowRef<File>();
const archive = shallowRef<File>();
const preview = shallowRef<Manifest>();
const validationError = ref('');
const validated = ref(false);
const confirmed = ref(false);
const progress = ref(0);
const deviceAllowed = ref(false);
const devices = shallowRef<AdminDevice[]>();
const deviceError = ref('');
let selection = 0;
let manifestText = '';
const base = '/api/resource/v1/admin/desktop/releases';
const channels = ['stable', 'beta'] as const;
const desktopTargets = Object.keys(platforms) as Manifest['platform'][];
function currentRelease(
  platform: Manifest['platform'],
  channel: Manifest['channel'],
) {
  const state = ledger.value;
  const current =
    state?.platforms?.[platform] ??
    (platform === 'win-x64' ? state?.channels : undefined);
  const release = current?.[channel];
  return release?.platform === platform && release.channel === channel
    ? release
    : undefined;
}
const channelList = computed(() =>
  desktopTargets.flatMap((platform) =>
    channels.map((channel) => ({
      platform,
      channel,
      release: currentRelease(platform, channel),
    })),
  ),
);
const items = computed(() =>
  [...(ledger.value?.items ?? [])].sort(
    (a, b) => b.manifest.sequence - a.manifest.sequence,
  ),
);
const distribution = computed(() => {
  const counts = new Map<string, number>();
  for (const device of devices.value ?? []) {
    if (device.status !== 'active') continue;
    const version =
      device.desktopReport?.clientVersion?.trim() ||
      device.clientVersion?.trim() ||
      '';
    counts.set(version, (counts.get(version) ?? 0) + 1);
  }
  return [...counts].sort(([a], [b]) => a.localeCompare(b));
});
type Platform = Manifest['platform'];

function releaseLabel(m: Manifest) {
  return [
    platforms[m.platform],
    t(m.channel === 'beta' ? 'desktopBeta' : 'desktopStable'),
    m.version,
    '#' + m.sequence,
  ].join(' · ');
}
function desktopPlatform(device: AdminDevice) {
  return device.desktopReport?.platform ?? device.platform;
}
const cleanup = useVersionCleanup(
  () => (allowed.value && items.value.length ? base + '/cleanup' : ''),
  () => ledger.value,
  (lookup) => {
    const counts = new Map<string, number>();
    const unknown = new Set<string>();
    for (const device of devices.value ?? []) {
      if (device.status !== 'active') continue;
      const version =
        device.desktopReport?.clientVersion || device.clientVersion?.trim();
      if (!version) continue;
      const target = registeredTarget(desktopPlatform(device) ?? '');
      if (!target) {
        unknown.add(version);
        continue;
      }
      const key = target + '/' + version;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const recent = new Map<string, number>();
    return items.value.map(({ manifest: m }) => {
      const id = String(m.sequence);
      const group = m.platform + '/' + m.channel;
      const status = lookup.get(id)?.status;
      if (status === 'available' || status === 'blocked')
        recent.set(group, (recent.get(group) ?? 0) + 1);
      return {
        id,
        label: releaseLabel(m),
        keep: (recent.get(group) ?? 0) <= 2,
        devices:
          devices.value && !unknown.has(m.version)
            ? (counts.get(m.platform + '/' + m.version) ?? 0)
            : undefined,
      };
    });
  },
  () => busy.value || loading.value || checking.value,
  () => {
    void refresh();
  },
);
const visibleItems = computed(() =>
  items.value.filter((item) => cleanup.visible(String(item.manifest.sequence))),
);
const ledgerPlatform = ref<'' | Platform>('');
const ledgerChannel = ref<'' | Manifest['channel']>('');
const ledgerStatus = ref<'' | 'active' | 'withdrawn'>('');
const ledgerQuery = ref('');
const ledgerPage = ref(1);
const LEDGER_PAGE_SIZE = 10;
function isCurrentRelease(m: Manifest) {
  return currentRelease(m.platform, m.channel)?.sequence === m.sequence;
}
const filteredLedgerItems = computed(() => {
  const q = ledgerQuery.value.trim().toLowerCase();
  return visibleItems.value.filter((item) => {
    const m = item.manifest;
    if (ledgerPlatform.value && m.platform !== ledgerPlatform.value)
      return false;
    if (ledgerChannel.value && m.channel !== ledgerChannel.value) return false;
    const withdrawn = item.withdrawn || cleanup.removed(String(m.sequence));
    if (ledgerStatus.value === 'active' && withdrawn) return false;
    if (ledgerStatus.value === 'withdrawn' && !withdrawn) return false;
    if (q) {
      const hay = `${m.version} #${m.sequence} ${m.notes ?? ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
});
const ledgerPageCount = computed(() =>
  Math.max(1, Math.ceil(filteredLedgerItems.value.length / LEDGER_PAGE_SIZE)),
);
const pagedLedgerItems = computed(() => {
  const start = (ledgerPage.value - 1) * LEDGER_PAGE_SIZE;
  return filteredLedgerItems.value.slice(start, start + LEDGER_PAGE_SIZE);
});
watch(
  [ledgerPlatform, ledgerChannel, ledgerStatus, ledgerQuery, ledgerPageCount],
  () => {
    if (ledgerPage.value > ledgerPageCount.value)
      ledgerPage.value = ledgerPageCount.value;
  },
);
watch(
  [
    ledgerPlatform,
    ledgerChannel,
    ledgerStatus,
    ledgerQuery,
    () => cleanup.onlyAvailable,
    () => cleanup.showCleaned,
  ],
  () => {
    ledgerPage.value = 1;
  },
);

const UNREPORTED_VERSION = '__unreported__';
const deviceQuery = ref('');
const deviceVersionFilter = ref('');
const deviceStateFilter = ref<
  | ''
  | 'updated'
  | 'pending'
  | 'failed'
  | 'currentFailure'
  | 'unknown'
  | 'unreported'
>('');
const devicePage = ref(1);
const DEVICE_PAGE_SIZE = 10;
interface DeviceDetailRow {
  key: string;
  member: string;
  name: string;
  platform: string;
  version: string;
  channel?: Manifest['channel'];
  state: 'updated' | 'pending' | 'unknown' | 'unreported';
  target?: Manifest;
  online: AdminDevice['online'];
  failure?: 'failed' | 'rolled_back';
  currentFailure: boolean;
  tone: 'ok' | 'warn' | 'bad' | 'neutral';
  stateLabel: string;
  failureHint: string;
  reportedAt?: string;
}
const activeDeviceRows = computed<DeviceDetailRow[]>(() => {
  const rows: DeviceDetailRow[] = [];
  let idx = 0;
  for (const device of devices.value ?? []) {
    if (device.status !== 'active') continue;
    const report = device.desktopReport;
    const version =
      report?.clientVersion?.trim() || device.clientVersion?.trim() || '';
    const platform = registeredTarget(desktopPlatform(device) ?? '');
    const target =
      platform && report ? currentRelease(platform, report.channel) : undefined;
    const state = !report
      ? 'unreported'
      : !target || !report.clientVersion?.trim()
        ? 'unknown'
        : report.clientVersion.trim() === target.version
          ? 'updated'
          : 'pending';
    const attempt = report?.lastUpdate;
    const failure =
      attempt?.result === 'failed' || attempt?.result === 'rolled_back'
        ? attempt.result
        : undefined;
    const currentFailure =
      !!failure &&
      state === 'pending' &&
      attempt?.targetVersion === target?.version;
    const failureHint = failure
      ? [
          currentFailure ? '' : t('historicalFailure'),
          t(
            failure === 'rolled_back'
              ? 'desktopDeviceStatusRolledBack'
              : 'desktopDeviceStatusFailed',
          ),
          attempt?.targetVersion
            ? t('desktopDeviceTargetHint', { version: attempt.targetVersion })
            : '',
          attempt?.stage,
          attempt?.reasonCode,
        ]
          .filter(Boolean)
          .join(' · ')
      : '';
    const stateLabel = t(
      {
        updated: 'versionMatches',
        pending: 'versionDiffers',
        unknown: 'desktopDeviceStatusUnknown',
        unreported: 'desktopDeviceStatusUnreported',
      }[state],
    );
    rows.push({
      key: device.id || `${device.accountId || 'dev'}-${idx++}`,
      member: device.memberName || device.accountId || '—',
      name: device.name || 'DSH',
      platform: platformDisplay(desktopPlatform(device)),
      version,
      channel: report?.channel,
      state,
      tone: currentFailure
        ? 'bad'
        : state === 'updated'
          ? 'ok'
          : state === 'pending'
            ? 'warn'
            : 'neutral',
      stateLabel,
      target,
      online: device.online,
      failure,
      currentFailure,
      failureHint,
      reportedAt: report?.reportedAt,
    });
  }
  const rank: Record<DeviceDetailRow['state'], number> = {
    pending: 2,
    unknown: 3,
    unreported: 4,
    updated: 5,
  };
  return rows.sort(
    (a, b) =>
      Number(b.currentFailure) - Number(a.currentFailure) ||
      rank[a.state] - rank[b.state] ||
      a.member.localeCompare(b.member),
  );
});
const deviceVersionOptions = computed(() =>
  distribution.value.map(([version]) => version).filter(Boolean),
);
const scope = shallowRef<Manifest>();
const details = ref<globalThis.HTMLElement>();
function matchesRelease(row: DeviceDetailRow, release: Manifest) {
  return (
    row.target?.platform === release.platform &&
    row.target.channel === release.channel &&
    row.target.sequence === release.sequence
  );
}
const targetCounts = computed(() => {
  const counts = new Map<Manifest, { devices: number; failures: number }>();
  for (const row of activeDeviceRows.value) {
    if (!row.target) continue;
    const entry = counts.get(row.target) ?? { devices: 0, failures: 0 };
    entry.devices++;
    if (row.currentFailure) entry.failures++;
    counts.set(row.target, entry);
  }
  return counts;
});
function filterDevices(release?: Manifest, failures = false) {
  scope.value = release;
  deviceStateFilter.value = failures ? 'currentFailure' : '';
  deviceQuery.value = deviceVersionFilter.value = '';
  devicePage.value = 1;
  if (release)
    void nextTick(() => {
      details.value?.focus({ preventScroll: true });
      details.value?.scrollIntoView?.({ block: 'start' });
    });
}
watch(ledger, () => {
  if (scope.value && !isCurrentRelease(scope.value)) filterDevices();
});
const filteredDeviceRows = computed(() => {
  const q = deviceQuery.value.trim().toLowerCase();
  return activeDeviceRows.value.filter((row) => {
    if (scope.value && !matchesRelease(row, scope.value)) return false;
    if (q) {
      const hay = `${row.member} ${row.name} ${row.version}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (deviceVersionFilter.value) {
      if (deviceVersionFilter.value === UNREPORTED_VERSION) {
        if (row.version) return false;
      } else if (row.version !== deviceVersionFilter.value) {
        return false;
      }
    }
    if (deviceStateFilter.value) {
      if (deviceStateFilter.value === 'failed') {
        if (!row.failure) return false;
      } else if (deviceStateFilter.value === 'currentFailure') {
        if (!row.currentFailure) return false;
      } else if (row.state !== deviceStateFilter.value) {
        return false;
      }
    }
    return true;
  });
});
const devicePageCount = computed(() =>
  Math.max(1, Math.ceil(filteredDeviceRows.value.length / DEVICE_PAGE_SIZE)),
);
const pagedDeviceRows = computed(() => {
  const start = (devicePage.value - 1) * DEVICE_PAGE_SIZE;
  return filteredDeviceRows.value.slice(start, start + DEVICE_PAGE_SIZE);
});
function toggleVersionFilter(version: string) {
  const target = version || UNREPORTED_VERSION;
  deviceVersionFilter.value =
    deviceVersionFilter.value === target ? '' : target;
  devicePage.value = 1;
}
watch([deviceQuery, deviceVersionFilter, deviceStateFilter], () => {
  devicePage.value = 1;
});
watch(devicePageCount, () => {
  if (devicePage.value > devicePageCount.value)
    devicePage.value = devicePageCount.value;
});
const updateSummary = computed(() => {
  const result = {
    reported: 0,
    updated: 0,
    pending: 0,
    unknown: 0,
    unreported: 0,
    failed: 0,
    rolledBack: 0,
  };
  for (const row of activeDeviceRows.value) {
    result[row.state]++;
    if (row.state !== 'unreported') result.reported++;
    if (row.failure) result.failed++;
    if (row.failure === 'rolled_back') result.rolledBack++;
  }
  return result;
});
function reason(error: unknown) {
  if (!isApiError(error)) return t('desktopServiceError');
  let key = 'desktopRequestError';
  if (error.problem.code === 'iam.step_up_required')
    key = 'desktopStepUpRequired';
  else if (error.status === 401) key = 'desktopLoginRequired';
  else if (error.status === 403) key = 'forbidden';
  else if (error.status >= 500) key = 'desktopServiceError';
  else if (error.problem.code === 'common.conflict')
    key = 'desktopPolicyConflict';
  else if (error.problem.code === 'common.validation_failed')
    key = 'desktopSignatureInvalid';
  return `${t(key)} (${error.status} / ${error.problem.code})`;
}
let pendingRelease: Manifest | undefined;
function resetValidation() {
  if (pendingRelease) {
    pendingRelease = undefined;
    actionError.value = '';
  }
  selection++;
  validated.value = false;
  confirmed.value = false;
  preview.value = undefined;
  validationError.value = '';
  progress.value = 0;
}
function selected(event: Event, kind: 'manifest' | 'archive') {
  resetValidation();
  const file = (event.target as HTMLInputElement).files?.[0];
  if (kind === 'manifest') manifest.value = file;
  else archive.value = file;
}

async function validate() {
  const json = manifest.value;
  const file = archive.value;
  const state = ledger.value;
  if (!json || !file || !state || checking.value || busy.value) return;
  resetValidation();
  const current = selection;
  checking.value = true;
  try {
    if (!json.size || json.size > 32768 || !file.size || file.size > 4294967296)
      throw new Error(t('desktopFilesInvalid'));
    const text = await json.text();
    if (new TextEncoder().encode(text).length > 32768)
      throw new Error(t('desktopFilesInvalid'));
    const value: Manifest = JSON.parse(text);
    if (
      !value ||
      ![1, 2].includes(value.schema) ||
      value.product !== 'Auriga Desktop' ||
      (value.platform !== 'win-x64' && value.platform !== 'linux-x64') ||
      !channels.includes(value.channel) ||
      !Number.isSafeInteger(value.sequence) ||
      value.sequence <= (state.highestSequence ?? 0) ||
      typeof value.version !== 'string' ||
      !value.version ||
      typeof value.minimumVersion !== 'string' ||
      !value.minimumVersion ||
      !Number.isSafeInteger(value.sizeBytes) ||
      value.sizeBytes < 1 ||
      value.sizeBytes > 4294967296 ||
      !value.signature ||
      value.signature.alg !== 'Ed25519' ||
      value.signature.kid !== 'auriga-desktop-release-1' ||
      !/^[a-f0-9]{64}$/.test(value.sha256) ||
      (value.schema === 2 &&
        (!Number.isInteger(value.rolloutPercentage) ||
          value.rolloutPercentage! < 0 ||
          value.rolloutPercentage! > 100))
    )
      throw new Error(t('desktopManifestInvalid'));
    if (
      !file.name
        .toLowerCase()
        .endsWith(value.platform === 'linux-x64' ? '.tar.gz' : '.exe')
    )
      throw new Error(
        t('desktopPackageFormat', { platform: platforms[value.platform] }),
      );
    preview.value = value;
    if (file.size !== value.sizeBytes)
      throw new Error(t('desktopSizeMismatch'));
    const digest = await sha256(file, (percentage) => {
      progress.value = percentage;
    });
    if (digest !== value.sha256) throw new Error(t('desktopHashMismatch'));
    if (!state.publicKeySpki || !state.publicKeyFingerprint)
      throw new Error(t('desktopKeyMissing'));
    const keyBytes = Uint8Array.from(atob(state.publicKeySpki), (character) =>
      character.charCodeAt(0),
    );
    if ((await sha256(new Blob([keyBytes]))) !== state.publicKeyFingerprint)
      throw new Error(t('desktopKeyMismatch'));
    // Server preflight uses the exact selected JSON bytes and the registered Ed25519 key.
    // It handles strict JSON/signature/policy checks before uploading the package on HTTP too.
    const result = await apiClient.request<Preflight>(`${base}/preflight`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: text,
    });
    if (result.publicKeyFingerprint !== state.publicKeyFingerprint)
      throw new Error(t('desktopKeyMismatch'));
    if (current !== selection) return;
    manifestText = text;
    validated.value = true;
  } catch (error) {
    if (current === selection)
      validationError.value = isApiError(error)
        ? reason(error)
        : error instanceof SyntaxError
          ? t('desktopManifestInvalid')
          : error instanceof Error
            ? error.message
            : t('desktopFilesInvalid');
  } finally {
    checking.value = false;
  }
}
async function loadLedger() {
  withdrawal.value = undefined;
  clearOnlineCheck();
  loading.value = true;
  loadError.value = '';
  validated.value = false;
  confirmed.value = false;
  try {
    ledger.value = await apiClient.get<Ledger>(base, { cache: 'no-store' });
    // A timed-out upload can finish after the first read. Recheck on refresh.
    const pending = pendingRelease;
    if (
      pending &&
      ledger.value.items?.some(
        (item) =>
          item.withdrawn === false && sameManifest(item.manifest, pending),
      )
    ) {
      pendingRelease = undefined;
      actionError.value = '';
      notice.value = t('desktopPublishedVerified');
    }
  } catch (error) {
    ledger.value = undefined;
    loadError.value =
      isApiError(error) && error.status === 404
        ? t('ledgerUnavailable')
        : reason(error);
    throw error;
  } finally {
    loading.value = false;
  }
}
async function loadDevices() {
  if (!deviceAllowed.value) return;
  deviceError.value = '';
  try {
    devices.value = (await devicesApi.list()).items;
  } catch (error) {
    devices.value = undefined;
    deviceError.value = reason(error);
  }
}
async function refresh() {
  selfCheck.value = '';
  await Promise.allSettled([loadLedger(), loadDevices()]);
}
async function withdraw() {
  const target = withdrawal.value;
  if (!target || busy.value || checking.value || loading.value) return;
  if (
    !allowed.value ||
    cleanup.removed(String(target.sequence)) ||
    !items.value.some((item) => item.manifest === target && !item.withdrawn)
  ) {
    withdrawal.value = undefined;
    return;
  }
  clearOnlineCheck();
  pendingRelease = undefined;
  busy.value = true;
  actionError.value = '';
  notice.value = '';
  selfCheck.value = '';
  try {
    await apiClient.delete(`${base}/${target.sequence}`);
    notice.value = t('desktopWithdrawCompleted');
    try {
      await loadLedger();
    } catch {
      notice.value = t('desktopWithdrawCompletedRefreshFailed');
    }
  } catch (error) {
    actionError.value = reason(error);
  } finally {
    withdrawal.value = undefined;
    busy.value = false;
  }
}
async function publish() {
  if (
    !validated.value ||
    !confirmed.value ||
    !archive.value ||
    !preview.value ||
    busy.value ||
    checking.value
  )
    return;
  clearOnlineCheck();
  const release = preview.value;
  const file = archive.value;
  const bytes = new TextEncoder().encode(manifestText);
  const header = btoa(
    Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''),
  )
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
  busy.value = true;
  actionError.value = '';
  notice.value = '';
  selfCheck.value = '';
  publishing.value = 'upload';
  try {
    await apiClient.request(base, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Desktop-Manifest': header,
      },
      body: file,
    });
    validated.value = false;
    confirmed.value = false;
    publishing.value = 'verify';
    notice.value = t('desktopPublished');
    try {
      selfCheck.value = (await onlineManifestMatches(release))
        ? t('desktopLatestPassed')
        : `${t('desktopLatestFailed')} ${t('archiveChanged')}`;
    } catch (error) {
      selfCheck.value = `${t('desktopLatestFailed')} ${t('archiveUnavailable')}`;
      if (isApiError(error)) selfCheck.value += ` (${error.status})`;
    }
    try {
      await loadLedger();
    } catch {
      notice.value = t('desktopPublishedRefreshFailed');
    }
  } catch (error) {
    if (
      isApiError(error) &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408
    ) {
      actionError.value = reason(error);
      return;
    }
    // The upload may have committed before the proxy lost its response.
    publishing.value = 'reconcile';
    pendingRelease = release;
    try {
      await loadLedger();
      if (!pendingRelease) return;
    } catch {
      // loadLedger already reports the read failure.
    }
    actionError.value = t('desktopPublishUnknown');
    if (isApiError(error))
      actionError.value += ` (${error.status} / ${error.problem.code})`;
  } finally {
    publishing.value = undefined;
    busy.value = false;
  }
}
onMounted(async () => {
  try {
    const permissions = (await adminApi.membership()).permissions;
    allowed.value = permissions.includes('resource.versions.publish');
    deviceAllowed.value = permissions.includes('iam.network.manage');
    if (allowed.value) await refresh();
  } catch (error) {
    loadError.value = reason(error);
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <section class="desktop-console" :aria-busy="loading || busy">
    <header class="page-head">
      <div>
        <h1>{{ t('desktopTitle') }}</h1>
        <p class="muted">{{ t('desktopIntro') }}</p>
      </div>
      <button
        v-if="allowed"
        type="button"
        class="btn-secondary"
        :disabled="loading || busy || checking"
        @click="refresh"
      >
        {{ t('refresh') }}
      </button>
    </header>
    <p v-if="loading" class="status-banner">{{ t('loading') }}</p>
    <p v-if="loadError" class="error-banner" role="alert">{{ loadError }}</p>
    <p
      v-if="!loading && !loadError && !allowed"
      class="error-banner"
      role="alert"
    >
      {{ t('forbidden') }}
    </p>
    <template v-if="allowed">
      <p v-if="actionError" class="error-banner" role="alert">
        {{ actionError }}
      </p>
      <p v-if="notice" class="notice-banner" role="status">{{ notice }}</p>
      <p v-if="selfCheck" class="notice-banner" role="status">
        {{ selfCheck }}
      </p>

      <!-- 1. 渠道当前生效版本 -->
      <section
        v-if="ledger"
        class="panel-section"
        aria-labelledby="channel-title"
      >
        <div class="section-head">
          <h2 id="channel-title">{{ t('desktopChannels') }}</h2>
        </div>
        <div class="channels">
          <article
            v-for="{ platform, channel, release } in channelList"
            :key="`${platform}-${channel}`"
            class="channel"
            :class="{ 'channel--empty': !release }"
          >
            <div class="channel-head">
              <h3>
                {{ platforms[platform] }} ·
                {{ t(channel === 'beta' ? 'desktopBeta' : 'desktopStable') }}
              </h3>
              <span
                class="pill"
                :class="channel === 'beta' ? 'pill--warn' : 'pill--accent'"
              >
                {{ t(channel === 'beta' ? 'desktopBeta' : 'desktopStable') }}
              </span>
            </div>
            <template v-if="release">
              <p class="version">
                {{ release.version }}
                <small>#{{ release.sequence }}</small>
              </p>
              <p class="channel-policy">
                {{
                  t('desktopPolicySummary', {
                    channel: t(
                      channel === 'beta' ? 'desktopBeta' : 'desktopStable',
                    ),
                    minimumVersion: release.minimumVersion,
                    percentage: release.rolloutPercentage ?? 100,
                  })
                }}
              </p>
              <p v-if="release.rollbackFrom" class="channel-meta">
                {{
                  t('desktopRollbackSource', {
                    version: release.rollbackFrom,
                  })
                }}
              </p>
              <p class="muted channel-meta">
                {{ t('desktopExpires') }}
                <AdminDateTime :value="release.notAfter" :locale="locale" />
              </p>
              <p
                v-if="Date.parse(release.notAfter) <= Date.now()"
                class="error channel-meta"
              >
                {{ t('desktopExpired') }}
              </p>
              <div class="archive-check">
                <template v-if="onlineRequest && checkedRelease === release">
                  <span class="channel-meta" role="status">{{
                    t(resuming ? 'archiveResuming' : 'archiveChecking', {
                      percent: checkProgress,
                    })
                  }}</span>
                  <button
                    type="button"
                    class="btn-sm"
                    data-test="cancel-archive-check"
                    @click="clearOnlineCheck"
                  >
                    {{ t('cancel') }}
                  </button>
                </template>
                <button
                  v-else
                  type="button"
                  class="btn-sm"
                  :disabled="!!onlineRequest || loading || busy || checking"
                  :data-test="'check-archive-' + platform + '-' + channel"
                  @click="verifyOnline(release)"
                >
                  {{ t('checkArchive') }} ·
                  {{ (release.sizeBytes / 1048576).toFixed(1) }} MiB
                </button>
              </div>
              <template v-if="checkedRelease === release && checkResult">
                <template v-if="checkResult === 'archiveMatched'">
                  <p class="channel-meta" role="status">{{ t(checkResult) }}</p>
                  <code class="archive-digest">{{ release.sha256 }}</code>
                  <a
                    class="archive-download"
                    :href="packagePath(release)"
                    download
                    rel="noreferrer"
                    >{{ t('archiveDownload') }}</a
                  >
                  <p v-if="platform === 'win-x64'" class="muted channel-meta">
                    {{ t('archiveLegacy') }}
                  </p>
                </template>
                <p v-else class="error channel-meta" role="alert">
                  {{ t(checkResult) }}
                </p>
              </template>
              <div v-if="devices" class="filter-bar">
                <button
                  type="button"
                  class="btn-sm"
                  :data-test="'channel-devices-' + platform + '-' + channel"
                  :disabled="!targetCounts.get(release)?.devices"
                  @click="filterDevices(release)"
                >
                  {{
                    t('targetDevices', {
                      count: targetCounts.get(release)?.devices ?? 0,
                    })
                  }}
                </button>
                <button
                  type="button"
                  class="btn-sm"
                  :data-test="'channel-failures-' + platform + '-' + channel"
                  :disabled="!targetCounts.get(release)?.failures"
                  @click="filterDevices(release, true)"
                >
                  {{
                    t('targetFailures', {
                      count: targetCounts.get(release)?.failures ?? 0,
                    })
                  }}
                </button>
              </div>
            </template>
            <p v-else class="muted channel-empty">{{ t('desktopNoActive') }}</p>
          </article>
        </div>
      </section>

      <!-- 2. 设备版本分布与终端明细 -->
      <section
        data-test="devices"
        class="panel-card"
        aria-labelledby="devices-title"
      >
        <div class="section-head">
          <div>
            <h2 id="devices-title">{{ t('desktopDevices') }}</h2>
            <p class="muted section-sub">{{ t('desktopDeviceSource') }}</p>
          </div>
          <span v-if="devices" class="count-badge">
            {{
              t('desktopDeviceDetailCount', {
                total: activeDeviceRows.length,
              })
            }}
          </span>
        </div>
        <p v-if="!deviceAllowed" class="muted">
          {{ t('desktopDevicePermission') }}
        </p>
        <p v-else-if="deviceError" class="error" role="alert">
          {{ deviceError }}
        </p>
        <template v-else-if="devices">
          <p v-if="!updateSummary.reported" class="muted">
            {{ t('desktopNoReports') }}
          </p>
          <template v-else>
            <dl class="kpi-grid" data-test="update-summary">
              <div class="kpi-card kpi-card--ok">
                <dt>{{ t('versionMatches') }}</dt>
                <dd data-test="updated">
                  {{
                    t('desktopDeviceCount', { count: updateSummary.updated })
                  }}
                </dd>
              </div>
              <div class="kpi-card kpi-card--warn">
                <dt>{{ t('versionDiffers') }}</dt>
                <dd data-test="pending">
                  {{
                    t('desktopDeviceCount', { count: updateSummary.pending })
                  }}
                </dd>
              </div>
              <div class="kpi-card">
                <dt>{{ t('desktopUnknownTarget') }}</dt>
                <dd data-test="unknown">
                  {{
                    t('desktopDeviceCount', { count: updateSummary.unknown })
                  }}
                </dd>
              </div>
              <div class="kpi-card kpi-card--bad">
                <dt>{{ t('desktopFailedDevices') }}</dt>
                <dd data-test="failed">
                  {{ t('desktopDeviceCount', { count: updateSummary.failed }) }}
                </dd>
              </div>
              <div class="kpi-card kpi-card--bad">
                <dt>{{ t('desktopRolledBackDevices') }}</dt>
                <dd data-test="rolled-back">
                  {{
                    t('desktopDeviceCount', {
                      count: updateSummary.rolledBack,
                    })
                  }}
                </dd>
              </div>
            </dl>
            <p class="muted section-help">{{ t('deviceScope') }}</p>
          </template>

          <div class="distribution-bar">
            <p data-test="unreported" class="unreported-note">
              {{
                t('desktopUnreportedDevices', {
                  count: updateSummary.unreported,
                })
              }}
            </p>
            <span v-if="distribution.length" class="muted distribution-hint">
              {{ t('desktopDistributionHint') }}
            </span>
          </div>

          <dl v-if="distribution.length" class="distribution">
            <div
              v-for="[version, count] in distribution"
              :key="version"
              class="dist-chip"
              :class="{
                'dist-chip--active':
                  deviceVersionFilter === (version || UNREPORTED_VERSION),
              }"
              role="button"
              tabindex="0"
              :aria-pressed="
                deviceVersionFilter === (version || UNREPORTED_VERSION)
              "
              @click="toggleVersionFilter(version)"
              @keyup.enter="toggleVersionFilter(version)"
              @keydown.space.prevent="toggleVersionFilter(version)"
            >
              <dt>{{ version || t('desktopUnreported') }}</dt>
              <dd>{{ t('desktopDeviceCount', { count }) }}</dd>
            </div>
          </dl>

          <p
            v-if="deviceAllowed && devices && !updateSummary.reported"
            class="muted"
          >
            {{ t('desktopFailureReports') }}
          </p>

          <!-- 终端版本明细表 -->
          <div
            v-if="activeDeviceRows.length"
            ref="details"
            class="device-details"
            tabindex="-1"
            data-test="device-details"
          >
            <div class="subsection-head">
              <h3>
                {{ t('desktopDeviceDetails') }} ·
                {{ filteredDeviceRows.length }}
                <span v-if="scope" class="pill pill--accent"
                  >{{ platforms[scope.platform] }} ·
                  {{
                    t(
                      scope.channel === 'beta'
                        ? 'desktopBeta'
                        : 'desktopStable',
                    )
                  }}
                  · {{ scope.version }} #{{ scope.sequence }}</span
                >
              </h3>
              <div class="filter-bar">
                <input
                  v-model="deviceQuery"
                  type="search"
                  class="filter-input"
                  :placeholder="t('desktopDeviceSearch')"
                  :aria-label="t('desktopDeviceSearch')"
                />
                <select
                  v-model="deviceVersionFilter"
                  class="filter-select"
                  :aria-label="t('desktopDeviceColumnVersion')"
                >
                  <option value="">{{ t('desktopAllVersions') }}</option>
                  <option :value="UNREPORTED_VERSION">
                    {{ t('desktopUnreported') }}
                  </option>
                  <option
                    v-for="ver in deviceVersionOptions"
                    :key="ver"
                    :value="ver"
                  >
                    {{ ver }}
                  </option>
                </select>
                <select
                  v-model="deviceStateFilter"
                  class="filter-select"
                  :aria-label="t('desktopDeviceColumnState')"
                >
                  <option value="">{{ t('desktopAllStatuses') }}</option>
                  <option value="updated">
                    {{ t('versionMatches') }}
                  </option>
                  <option value="pending">
                    {{ t('versionDiffers') }}
                  </option>
                  <option value="currentFailure">
                    {{ t('currentFailure') }}
                  </option>
                  <option value="failed">
                    {{ t('recentFailure') }}
                  </option>
                  <option value="unknown">
                    {{ t('desktopDeviceStatusUnknown') }}
                  </option>
                  <option value="unreported">
                    {{ t('desktopDeviceStatusUnreported') }}
                  </option>
                </select>
                <button
                  type="button"
                  class="btn-sm"
                  data-test="clear-device-filters"
                  @click="filterDevices()"
                >
                  {{ t('clearDeviceFilters') }}
                </button>
              </div>
            </div>

            <div class="table-wrap">
              <table class="detail-table">
                <thead>
                  <tr>
                    <th>{{ t('desktopDeviceColumnMember') }}</th>
                    <th>{{ t('desktopDeviceColumnName') }}</th>
                    <th>{{ t('desktopDeviceColumnPlatform') }}</th>
                    <th>{{ t('devicesOnline') }}</th>
                    <th>{{ t('reportedVersion') }}</th>
                    <th>{{ t('channelTarget') }}</th>
                    <th>{{ t('desktopDeviceColumnChannel') }}</th>
                    <th>{{ t('desktopDeviceColumnState') }}</th>
                    <th>{{ t('reportTime') }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-if="!pagedDeviceRows.length">
                    <td colspan="9" class="empty-cell muted">
                      {{ t('desktopDeviceDetailEmpty') }}
                    </td>
                  </tr>
                  <tr
                    v-for="row in pagedDeviceRows"
                    :key="row.key"
                    data-test="device-detail-row"
                  >
                    <td class="cell-strong">{{ row.member }}</td>
                    <td>{{ row.name }}</td>
                    <td class="muted">{{ row.platform }}</td>
                    <td>
                      {{
                        t(
                          row.online === 'online'
                            ? 'devicesOnlineValue'
                            : row.online === 'offline'
                              ? 'devicesOfflineValue'
                              : 'devicesStateUnknown',
                        )
                      }}
                    </td>
                    <td>
                      <code v-if="row.version" class="version-code">{{
                        row.version
                      }}</code>
                      <span v-else class="muted">{{
                        t('desktopUnreported')
                      }}</span>
                      <small v-if="row.version && row.state === 'unreported'">{{
                        t('registeredVersion')
                      }}</small>
                    </td>
                    <td>{{ row.target?.version ?? '—' }}</td>
                    <td>
                      <span
                        v-if="row.channel"
                        class="pill"
                        :class="
                          row.channel === 'beta' ? 'pill--warn' : 'pill--accent'
                        "
                      >
                        {{
                          t(
                            row.channel === 'beta'
                              ? 'desktopBeta'
                              : 'desktopStable',
                          )
                        }}
                      </span>
                      <span v-else class="muted">—</span>
                    </td>
                    <td>
                      <AdminStatus :label="row.stateLabel" :tone="row.tone" />
                      <div
                        v-if="row.failureHint"
                        :class="row.currentFailure ? 'failure-hint' : 'muted'"
                      >
                        {{ row.failureHint }}
                      </div>
                    </td>
                    <td class="muted cell-nowrap">
                      <AdminDateTime
                        v-if="row.reportedAt"
                        :value="row.reportedAt"
                        :locale="locale"
                      />
                      <template v-else>—</template>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div v-if="devicePageCount > 1" class="pager">
              <span class="muted">
                {{
                  t('desktopPageInfo', {
                    page: devicePage,
                    total: devicePageCount,
                  })
                }}
              </span>
              <div class="pager-actions">
                <button
                  type="button"
                  class="btn-secondary btn-sm"
                  :disabled="devicePage <= 1"
                  @click="devicePage--"
                >
                  {{ t('desktopPagePrev') }}
                </button>
                <button
                  type="button"
                  class="btn-secondary btn-sm"
                  :disabled="devicePage >= devicePageCount"
                  @click="devicePage++"
                >
                  {{ t('desktopPageNext') }}
                </button>
              </div>
            </div>
          </div>
        </template>
      </section>

      <!-- 3. 发行台账（带筛选、分页与紧凑卡片） -->
      <section v-if="ledger" class="panel-card" aria-labelledby="ledger-title">
        <div class="section-head">
          <div class="section-title-group">
            <h2 id="ledger-title">{{ t('desktopLedger') }}</h2>
            <span v-if="items.length" class="count-badge">
              {{
                t('desktopLedgerCount', { total: filteredLedgerItems.length })
              }}
            </span>
          </div>
          <div v-if="items.length" class="filter-bar">
            <input
              v-model="ledgerQuery"
              type="search"
              class="filter-input"
              :placeholder="t('desktopLedgerSearch')"
              :aria-label="t('desktopLedgerSearch')"
            />
            <select
              v-model="ledgerPlatform"
              class="filter-select"
              :aria-label="t('desktopPlatform')"
            >
              <option value="">{{ t('desktopAllPlatforms') }}</option>
              <option
                v-for="target in desktopTargets"
                :key="target"
                :value="target"
              >
                {{ platforms[target] }}
              </option>
            </select>
            <select
              v-model="ledgerChannel"
              class="filter-select"
              :aria-label="t('desktopDeviceColumnChannel')"
            >
              <option value="">{{ t('desktopAllChannels') }}</option>
              <option value="stable">{{ t('desktopStable') }}</option>
              <option value="beta">{{ t('desktopBeta') }}</option>
            </select>
            <select
              v-model="ledgerStatus"
              class="filter-select"
              :aria-label="t('status')"
            >
              <option value="">{{ t('desktopAllStatuses') }}</option>
              <option value="active">{{ t('desktopStatusActive') }}</option>
              <option value="withdrawn">{{ t('desktopWithdrawn') }}</option>
            </select>
          </div>
        </div>

        <p v-if="!items.length" class="muted">{{ t('desktopEmpty') }}</p>
        <template v-else>
          <VersionCleanupBar :model="cleanup" desktop />
          <p
            v-if="!filteredLedgerItems.length && visibleItems.length"
            class="muted"
          >
            {{ t('desktopLedgerEmptyFilter') }}
          </p>
          <div v-else class="release-list">
            <article
              v-for="item in pagedLedgerItems"
              :key="item.manifest.sequence"
              class="release"
              :class="{
                'release--withdrawn':
                  item.withdrawn ||
                  cleanup.removed(String(item.manifest.sequence)),
                'release--current': isCurrentRelease(item.manifest),
              }"
            >
              <div class="release-head">
                <div class="release-title">
                  <h3>
                    {{ platforms[item.manifest.platform] }} ·
                    {{ item.manifest.version }}
                    <small>#{{ item.manifest.sequence }}</small>
                  </h3>
                  <span
                    class="pill"
                    :class="
                      item.manifest.channel === 'beta'
                        ? 'pill--warn'
                        : 'pill--accent'
                    "
                  >
                    {{
                      t(
                        item.manifest.channel === 'beta'
                          ? 'desktopBeta'
                          : 'desktopStable',
                      )
                    }}
                  </span>
                  <span
                    v-if="isCurrentRelease(item.manifest)"
                    class="pill pill--ok"
                  >
                    {{ t('desktopStatusCurrent') }}
                  </span>
                </div>
                <div class="release-actions">
                  <span
                    v-if="
                      item.withdrawn ||
                      cleanup.removed(String(item.manifest.sequence))
                    "
                    class="pill pill--muted"
                    >{{ t('desktopWithdrawn') }}</span
                  ><button
                    v-else
                    type="button"
                    class="btn-secondary btn-sm"
                    :disabled="busy || checking || loading || !!withdrawal"
                    @click="withdrawal = item.manifest"
                  >
                    {{ t('desktopWithdraw') }}
                  </button>
                </div>
              </div>
              <div class="release-meta">
                <span>
                  {{
                    t('desktopPolicySummary', {
                      channel: t(
                        item.manifest.channel === 'beta'
                          ? 'desktopBeta'
                          : 'desktopStable',
                      ),
                      minimumVersion: item.manifest.minimumVersion,
                      percentage: item.manifest.rolloutPercentage ?? 100,
                    })
                  }}
                </span>
                <span class="meta-sep">·</span>
                <span class="muted">
                  {{ (item.manifest.sizeBytes / 1048576).toFixed(1) }} MiB
                </span>
                <span class="meta-sep">·</span>
                <span class="muted">
                  <AdminDateTime
                    :value="item.manifest.publishedAt"
                    :locale="locale"
                  />
                </span>
                <template v-if="item.manifest.rollbackFrom">
                  <span class="meta-sep">·</span>
                  <span>
                    {{
                      t('desktopRollbackSource', {
                        version: item.manifest.rollbackFrom,
                      })
                    }}
                  </span>
                </template>
              </div>
              <p v-if="item.manifest.notes" class="release-notes">
                {{ item.manifest.notes }}
              </p>
              <div class="release-foot">
                <code class="sha-code" :title="item.manifest.sha256">{{
                  item.manifest.sha256
                }}</code>
                <VersionCleanupCell
                  :id="String(item.manifest.sequence)"
                  :model="cleanup"
                  desktop
                />
              </div>
            </article>
          </div>
          <div v-if="ledgerPageCount > 1" class="pager">
            <span class="muted">
              {{
                t('desktopPageInfo', {
                  page: ledgerPage,
                  total: ledgerPageCount,
                })
              }}
            </span>
            <div class="pager-actions">
              <button
                type="button"
                class="btn-secondary btn-sm"
                :disabled="ledgerPage <= 1"
                @click="ledgerPage--"
              >
                {{ t('desktopPagePrev') }}
              </button>
              <button
                type="button"
                class="btn-secondary btn-sm"
                :disabled="ledgerPage >= ledgerPageCount"
                @click="ledgerPage++"
              >
                {{ t('desktopPageNext') }}
              </button>
            </div>
          </div>
        </template>
      </section>

      <!-- 4. 上传发布与可折叠流程说明 -->
      <section v-if="ledger" class="panel-card" aria-labelledby="upload-title">
        <div class="section-head">
          <div>
            <h2 id="upload-title">{{ t('desktopUpload') }}</h2>
            <p class="muted section-sub">
              {{ t('desktopPolicyInstructions') }}
              {{ t('desktopMandatoryInstructions') }}
            </p>
          </div>
        </div>
        <form class="upload-form" @submit.prevent="publish">
          <div class="files">
            <label class="file-box">
              <span class="file-label">{{ t('desktopManifest') }}</span>
              <input
                type="file"
                accept=".json,application/json"
                :disabled="busy || checking"
                @change="selected($event, 'manifest')"
              />
            </label>
            <label class="file-box">
              <span class="file-label">{{ t('desktopArchive') }}</span>
              <input
                type="file"
                accept=".exe,.tar.gz"
                :disabled="busy || checking"
                @change="selected($event, 'archive')"
              />
            </label>
          </div>
          <div class="upload-actions">
            <button
              type="button"
              class="btn-secondary"
              :disabled="!manifest || !archive || !ledger || busy || checking"
              @click="validate"
            >
              {{ t(checking ? 'desktopChecking' : 'desktopValidate') }}
            </button>
            <p v-if="checking" role="status" class="inline-status">
              {{ t('desktopHashProgress', { percentage: progress }) }}
            </p>
          </div>
          <p
            v-if="validationError"
            data-test="validation-error"
            class="error-banner"
            role="alert"
          >
            {{ validationError }}
          </p>
          <dl v-if="preview" class="preview">
            <dt>{{ t('desktopPlatform') }}</dt>
            <dd>{{ platforms[preview.platform] }}</dd>
            <dt>{{ t('desktopVersionSequence') }}</dt>
            <dd>{{ preview.version }} / #{{ preview.sequence }}</dd>
            <dt>{{ t('desktopPolicy') }}</dt>
            <dd>
              {{
                t('desktopPolicySummary', {
                  channel: t(
                    preview.channel === 'beta'
                      ? 'desktopBeta'
                      : 'desktopStable',
                  ),
                  minimumVersion: preview.minimumVersion,
                  percentage: preview.rolloutPercentage ?? 100,
                })
              }}
            </dd>
            <dt>rollbackFrom</dt>
            <dd>{{ preview.rollbackFrom ?? '—' }}</dd>
            <dt>{{ t('desktopPackageSize') }}</dt>
            <dd>
              {{ archive?.size.toLocaleString() }} /
              {{ preview.sizeBytes.toLocaleString() }} bytes
            </dd>
            <dt>SHA256</dt>
            <dd>
              <code>{{ preview.sha256 }}</code>
            </dd>
            <dt>{{ t('desktopSigningKey') }}</dt>
            <dd>
              <code>{{ ledger?.publicKeyFingerprint }}</code>
            </dd>
          </dl>
          <p
            v-if="publishing"
            class="notice-banner"
            role="status"
            data-test="publish-progress"
          >
            {{
              publishing === 'upload'
                ? t('publishUploading', { version: preview?.version })
                : t(
                    publishing === 'reconcile'
                      ? 'publishReconciling'
                      : 'publishVerifying',
                  )
            }}
          </p>
          <p v-else-if="validated" class="notice-banner" role="status">
            {{ t('desktopValidationPassed') }}
          </p>
          <label class="confirmation">
            <input
              v-model="confirmed"
              type="checkbox"
              :disabled="!validated || busy || checking"
            />
            <span>{{ t('desktopConfirm') }}</span>
          </label>
          <button
            type="submit"
            :disabled="!validated || !confirmed || busy || checking"
          >
            {{ t('desktopPublish') }}
          </button>
        </form>

        <details class="workflow-details">
          <summary>{{ t('desktopWorkflowSummary') }}</summary>
          <section class="workflow" aria-labelledby="workflow-title">
            <h2 id="workflow-title" class="workflow-heading">
              {{ t('desktopWorkflow') }}
            </h2>
            <ol>
              <li>
                <strong>{{ t('desktopBuild') }}</strong>
                <p>{{ t('desktopBuildHelp') }}</p>
              </li>
              <li>
                <strong>{{ t('desktopSign') }}</strong>
                <p>{{ t('desktopSignHelp') }}</p>
              </li>
              <li>
                <strong>{{ t('desktopUpload') }}</strong>
                <p>{{ t('desktopUploadHelp') }}</p>
              </li>
              <li>
                <strong>{{ t('desktopUpdate') }}</strong>
                <p>{{ t('desktopUpdateHelp') }}</p>
              </li>
            </ol>
            <a
              href="https://github.com/hansjone/auriga/blob/main/MAINTAIN.md"
              target="_blank"
              rel="noopener noreferrer"
              >{{ t('desktopGuide') }}</a
            >
          </section>
        </details>
      </section>
      <ActionConfirm
        :message="
          withdrawal
            ? t('confirmWithdrawal', { release: releaseLabel(withdrawal) })
            : undefined
        "
        :busy="busy"
        @cancel="withdrawal = undefined"
        @confirm="withdraw"
      />
    </template>
  </section>
</template>

<style scoped>
.desktop-console {
  max-width: 1280px;
  margin-inline: auto;
  line-height: 1.55;
  display: grid;
  gap: 1.25rem;
}
h1 {
  margin: 0;
  font-size: 1.375rem;
  font-weight: 600;
  letter-spacing: -0.02em;
}
h2 {
  margin: 0;
  font-size: 1.05rem;
  font-weight: 600;
}
h3 {
  margin: 0;
  font-size: 0.95rem;
  font-weight: 600;
}
p {
  margin-block: 0.4rem;
}
.page-head,
.section-head,
.subsection-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.85rem;
  flex-wrap: wrap;
}
.page-head p,
.section-sub {
  margin: 0.25rem 0 0;
  font-size: 13px;
}
.section-title-group {
  display: flex;
  align-items: center;
  gap: 0.6rem;
}
.panel-section {
  display: grid;
  gap: 0.75rem;
}
.panel-card {
  padding: 1.15rem 1.25rem;
  background: var(--auriga-surface);
  border: 1px solid var(--auriga-border);
  border-radius: 12px;
  display: grid;
  gap: 0.9rem;
}
.muted,
dt,
small {
  color: var(--auriga-muted);
}
.error {
  color: var(--auriga-danger);
}
.status-banner,
.notice-banner,
.error-banner {
  margin: 0;
  padding: 0.6rem 0.9rem;
  border-radius: 8px;
  font-size: 13px;
}
.notice-banner {
  background: color-mix(in srgb, var(--auriga-accent) 10%, transparent);
  border: 1px solid color-mix(in srgb, var(--auriga-accent) 28%, transparent);
}
.error-banner {
  color: var(--auriga-danger);
  background: color-mix(in srgb, var(--auriga-danger) 10%, transparent);
  border: 1px solid color-mix(in srgb, var(--auriga-danger) 28%, transparent);
}
.count-badge {
  display: inline-flex;
  align-items: center;
  padding: 0.15rem 0.55rem;
  border-radius: 999px;
  font-size: 12px;
  color: var(--auriga-muted);
  background: var(--auriga-bg, rgba(127, 127, 127, 0.08));
  border: 1px solid var(--auriga-border);
}
.pill {
  display: inline-flex;
  align-items: center;
  padding: 0.1rem 0.5rem;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 500;
  white-space: nowrap;
}
.pill--accent {
  color: var(--auriga-accent);
  background: color-mix(in srgb, var(--auriga-accent) 12%, transparent);
}
.pill--ok {
  color: #15803d;
  background: rgba(22, 163, 74, 0.12);
}
.pill--warn {
  color: #b45309;
  background: rgba(245, 158, 11, 0.14);
}
.pill--muted {
  color: var(--auriga-muted);
  background: rgba(127, 127, 127, 0.12);
}
.channels {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(245px, 1fr));
  gap: 0.9rem;
}
.channel {
  padding: 0.95rem 1.1rem;
  background: var(--auriga-surface);
  border: 1px solid var(--auriga-border);
  border-radius: 10px;
  display: grid;
  gap: 0.35rem;
  align-content: start;
}
.channel--empty {
  opacity: 0.8;
}
.archive-check {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}
.archive-digest {
  overflow-wrap: anywhere;
  font-size: 12px;
}
.archive-download {
  justify-self: start;
  font-size: 13px;
  color: var(--auriga-accent);
  text-underline-offset: 3px;
}
.channel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}
.version {
  margin: 0.15rem 0;
  font-size: 1.5rem;
  font-weight: 600;
  letter-spacing: -0.02em;
}
.version small {
  font-size: 0.85rem;
  font-weight: 400;
}
.channel-policy,
.channel-meta,
.channel-empty {
  margin: 0;
  font-size: 12.5px;
}
.kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 0.7rem;
  margin: 0;
}
.kpi-card {
  padding: 0.7rem 0.85rem;
  border-radius: 9px;
  border: 1px solid var(--auriga-border);
  background: var(--auriga-bg, rgba(127, 127, 127, 0.03));
  display: grid;
  gap: 0.2rem;
}
.kpi-card dt {
  font-size: 12px;
}
.kpi-card dd {
  margin: 0;
  font-size: 1.05rem;
  font-weight: 600;
}
.kpi-card--ok {
  border-color: rgba(22, 163, 74, 0.28);
}
.kpi-card--warn {
  border-color: rgba(245, 158, 11, 0.32);
}
.kpi-card--bad {
  border-color: rgba(220, 38, 38, 0.25);
}
.section-help {
  margin: 0;
  font-size: 12.5px;
}
.distribution-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  flex-wrap: wrap;
}
.unreported-note {
  margin: 0;
  font-size: 13px;
}
.distribution-hint {
  font-size: 12px;
}
.distribution {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin: 0;
}
.dist-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.35rem 0.7rem;
  border-radius: 8px;
  border: 1px solid var(--auriga-border);
  background: var(--auriga-bg, rgba(127, 127, 127, 0.04));
  cursor: pointer;
  transition:
    border-color 0.15s ease,
    background-color 0.15s ease;
}
.dist-chip:hover {
  border-color: var(--auriga-accent);
}
.dist-chip--active {
  border-color: var(--auriga-accent);
  background: color-mix(in srgb, var(--auriga-accent) 12%, transparent);
}
.dist-chip dt {
  font-family: var(--auriga-font-mono, ui-monospace, SFMono-Regular, monospace);
  font-size: 13px;
  color: var(--auriga-text);
  font-weight: 500;
}
.dist-chip dd {
  margin: 0;
  font-size: 12px;
  color: var(--auriga-muted);
}
.device-details {
  display: grid;
  gap: 0.75rem;
  padding-top: 0.75rem;
  border-top: 1px solid var(--auriga-border);
}
.filter-bar {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
}
.filter-input,
.filter-select {
  font: inherit;
  font-size: 13px;
  padding: 0.35rem 0.65rem;
  border-radius: 7px;
  border: 1px solid var(--auriga-border-strong, var(--auriga-border));
  background: var(--auriga-surface);
  color: var(--auriga-text);
}
.filter-input {
  min-width: 190px;
}
.table-wrap {
  overflow-x: auto;
  border: 1px solid var(--auriga-border);
  border-radius: 9px;
}
.detail-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}
.detail-table th,
.detail-table td {
  padding: 0.55rem 0.75rem;
  text-align: left;
  border-bottom: 1px solid var(--auriga-border);
  vertical-align: middle;
}
.detail-table th {
  font-size: 12px;
  font-weight: 600;
  color: var(--auriga-muted);
  background: var(--auriga-bg, rgba(127, 127, 127, 0.04));
  white-space: nowrap;
}
.detail-table tbody tr:last-child td {
  border-bottom: 0;
}
.cell-strong {
  font-weight: 500;
}
.cell-nowrap {
  white-space: nowrap;
}
.empty-cell {
  text-align: center;
  padding-block: 1.5rem;
}
.version-code {
  font-family: var(--auriga-font-mono, ui-monospace, SFMono-Regular, monospace);
  font-size: 12.5px;
  padding: 0.1rem 0.4rem;
  border-radius: 5px;
  background: var(--auriga-bg, rgba(127, 127, 127, 0.08));
}
.failure-hint {
  margin-top: 0.15rem;
  font-size: 11.5px;
  color: var(--auriga-danger);
}
.release-list {
  display: grid;
  gap: 0.6rem;
}
.release {
  padding: 0.8rem 0.95rem;
  border: 1px solid var(--auriga-border);
  border-radius: 9px;
  background: var(--auriga-bg, rgba(127, 127, 127, 0.02));
  display: grid;
  gap: 0.4rem;
}
.release--current {
  border-color: color-mix(
    in srgb,
    var(--auriga-accent) 45%,
    var(--auriga-border)
  );
}
.release--withdrawn {
  opacity: 0.76;
}
.release-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  flex-wrap: wrap;
}
.release-title {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
}
.release-meta {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  flex-wrap: wrap;
  font-size: 12.5px;
}
.meta-sep {
  color: var(--auriga-muted);
}
.release-notes {
  margin: 0;
  font-size: 13px;
  color: var(--auriga-text);
}
.release-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  flex-wrap: wrap;
}
.sha-code {
  font-size: 11.5px;
  color: var(--auriga-muted);
  word-break: break-all;
}
.pager {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding-top: 0.25rem;
  font-size: 13px;
}
.pager-actions {
  display: flex;
  gap: 0.4rem;
}
.upload-form {
  display: grid;
  justify-items: start;
  gap: 0.85rem;
}
.files {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.9rem;
  width: 100%;
}
.file-box {
  display: grid;
  gap: 0.45rem;
  padding: 0.75rem 0.9rem;
  border: 1px dashed var(--auriga-border-strong, var(--auriga-border));
  border-radius: 9px;
  background: var(--auriga-bg, rgba(127, 127, 127, 0.03));
}
.file-label {
  font-size: 13px;
  font-weight: 500;
}
input[type='file'] {
  max-width: 100%;
  color: var(--auriga-text);
  font-size: 13px;
}
.upload-actions {
  display: flex;
  align-items: center;
  gap: 0.85rem;
  flex-wrap: wrap;
}
.inline-status {
  margin: 0;
  font-size: 13px;
  color: var(--auriga-muted);
}
.preview {
  display: grid;
  grid-template-columns: minmax(150px, auto) minmax(0, 1fr);
  gap: 0.45rem 1.25rem;
  width: 100%;
  margin: 0;
  padding: 0.85rem 1rem;
  border-radius: 9px;
  border: 1px solid var(--auriga-border);
  background: var(--auriga-bg, rgba(127, 127, 127, 0.03));
  font-size: 13px;
}
dd {
  margin: 0;
  overflow-wrap: anywhere;
}
code {
  overflow-wrap: anywhere;
}
.confirmation {
  display: flex;
  align-items: start;
  gap: 0.5rem;
  font-size: 13px;
}
.workflow-details {
  border-top: 1px solid var(--auriga-border);
  padding-top: 0.75rem;
}
.workflow-details summary {
  cursor: pointer;
  font-size: 13px;
  font-weight: 500;
  color: var(--auriga-accent-line, var(--auriga-accent));
  user-select: none;
}
.workflow {
  padding-top: 0.75rem;
}
.workflow-heading {
  font-size: 0.95rem;
  margin-bottom: 0.5rem;
}
ol {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  padding-left: 1.3rem;
  gap: 1.25rem;
  margin: 0.5rem 0 0.75rem;
}
li p {
  color: var(--auriga-muted);
  font-size: 0.85rem;
}
button {
  font: inherit;
  font-size: 13px;
  padding: 0.42rem 0.95rem;
  border: 1px solid var(--auriga-border-strong, var(--auriga-border));
  border-radius: 7px;
  background: var(--auriga-surface);
  color: var(--auriga-text);
  cursor: pointer;
}
.btn-sm {
  padding: 0.25rem 0.65rem;
  font-size: 12.5px;
}
button[type='submit'] {
  background: var(--auriga-accent);
  border-color: var(--auriga-accent);
  color: #fff;
}
button:disabled {
  opacity: 0.5;
  cursor: default;
}
button:focus-visible,
input:focus-visible,
select:focus-visible,
a:focus-visible,
.dist-chip:focus-visible {
  outline: 2px solid var(--auriga-accent-line, var(--auriga-accent));
  outline-offset: 2px;
}
a {
  color: var(--auriga-accent-line, var(--auriga-accent));
  font-size: 13px;
}
@media (max-width: 760px) {
  .files,
  ol {
    grid-template-columns: 1fr;
  }
  ol {
    gap: 0.6rem;
  }
  .preview {
    grid-template-columns: 1fr;
    gap: 0.25rem;
  }
  .preview dd {
    margin-bottom: 0.6rem;
  }
}
</style>
