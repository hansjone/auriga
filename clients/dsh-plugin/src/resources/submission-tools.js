import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { registrationSession } from '../network/host/native/host-port.js';
import { catalogIdentity } from './catalog-api.js';
import { diagnoseResource } from './diagnostics.js';
import { exact, refuse, uuid } from './trust.js';
import documents from './schema-data.js';
import { schemaValid } from './schema.js';

const maxArchiveBytes = 512 * 1024 * 1024;
/** Total bytes retained across prepare handles (one near-limit plugin at a time). */
const maxRetainedBytes = 512 * 1024 * 1024;
const handleTtl = 15 * 60 * 1000;
const maxHandles = 8;
const maxReviewReason = 1024;
const maxChangeNotes = 4096;
const str = { type: 'string', minLength: 1 };
const permissionsSchema = documents.package.$defs.Permissions;
const metadataFields = {
  name: {
    ...str,
    maxLength: 64,
    description:
      '可选。目录资源名，仅允许小写字母、数字和短横线（^[a-z0-9]+(-[a-z0-9]+)*$），不要带 npm @scope；留空将自动从 package.json 或 SKILL.md 提取。/ Optional catalog slug (lowercase kebab-case without @scope). Omit to auto-derive.',
  },
  version: {
    ...str,
    maxLength: 128,
    description:
      '严格 SemVer 版本号，如 1.0.0。技能必填；插件默认读取 package.json 的 version，升级时须递增。/ Strict SemVer (e.g. 1.0.0). Required for skills; plugins use package.json version.',
  },
  displayName: {
    type: 'object',
    description:
      '必填中英别名 { en, "zh-CN" }，给人看的展示名；升级时改名只改别名，不要改技术 name。/ Required bilingual aliases { en, "zh-CN" }. Renaming means changing aliases only.',
    properties: {
      en: { ...str, maxLength: 128 },
      'zh-CN': { ...str, maxLength: 128 },
    },
    required: ['en', 'zh-CN'],
    additionalProperties: false,
  },
  description: {
    type: 'object',
    description:
      '必填中英简介 { en, "zh-CN" }。技能 SKILL.md frontmatter description 必须等于 description.en；插件 package.json description 必须等于 description.en。/ Required bilingual summaries; host single-line description must equal description.en.',
    properties: {
      en: { ...str, maxLength: 1024 },
      'zh-CN': { ...str, maxLength: 1024 },
    },
    required: ['en', 'zh-CN'],
    additionalProperties: false,
  },
  license: {
    ...str,
    maxLength: 128,
    description:
      '许可证（如 MIT、Apache-2.0、Proprietary）。技能必填；插件留空时自动读取 package.json 的 license。/ License identifier; plugins fall back to package.json license.',
  },
  os: {
    type: 'string',
    enum: documents.package.$defs.PluginArtifact.properties.os.enum,
    description:
      '仅限插件。填写 windows（仅 Windows）、linux（仅 Linux）或 any（通用，默认）。/ Plugin target OS only.',
  },
  dshVersionRange: {
    ...str,
    maxLength: 128,
    description:
      '可选。兼容的 DSH 版本范围（如 >=0.3.0-rc.2）。插件若声明了 engines.dsh 须与其一致。/ Optional compatible DSH SemVer range.',
  },
  changeNotes: {
    ...str,
    maxLength: maxChangeNotes,
    description:
      '可选（升级版本强烈建议填写）。本次发布或升级的变更说明，审核员将在审核页直接看到。/ Optional release/upgrade change notes displayed to reviewers.',
  },
};
const validationFailed = () => refuse('common.validation_failed');
const unauthorized = () => refuse('common.unauthenticated');

/** @param {unknown} value @param {number} [max] */
function text(value, max = 4096) {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value.length <= max &&
    !value.includes('\0')
  );
}

const hints = {
  'common.validation_failed': '检查目录、参数和清单后重新预检。',
  'common.unauthenticated':
    '平台登录已失效，请在桌面 Auriga 重新扫码登录，再预检。',
  'common.forbidden':
    '请检查租户成员身份及目标资源归属，并在桌面主会话中操作。',
  'common.not_found': '检查目标资源 ID，或在当前会话重新预检取得有效句柄。',
  'common.conflict': '检查目标资源和版本。若更改提交参数，重新预检。',
  'common.precondition_failed':
    '目标资源有并发更新，确认最新状态后用原参数重试。',
  'common.rate_limited': '等待当前工作结束或旧句柄到期后重试。',
  'common.unavailable':
    '平台连接暂时不可达（系统正在自动重连，无需重新扫码），待连接恢复后用原句柄和参数重试。',
  'resource.digest_mismatch': '检查源文件并重新预检，随后提交新的句柄。',
  'resource.storage_unavailable': '等待当前账号资源状态恢复，随后重试。',
};
const lifecycleHints = {
  'common.validation_failed': '检查操作类型、资源/版本 ID 及必填参数后重试。',
  'common.unauthenticated': '平台登录已失效，请在桌面 Auriga 重新登录后重试。',
  'common.forbidden':
    '当前账号缺少对应权限，或试图操作他人未发布资源/自审自发。',
  'common.not_found': '目标资源、版本或审核单不存在，请重新查询最新列表。',
  'common.conflict':
    '当前状态不允许该操作（例如未达审核人数、仍有在用引用、包已归档或版本非草稿）。',
  'common.precondition_failed':
    '目标资源或预览令牌已有并发更新，请重新查询最新状态后再试。',
  'common.rate_limited': '操作过于频繁，请稍后重试。',
  'common.unavailable':
    '平台连接暂时不可达（系统正在自动重连），待连接恢复后重试。',
};
const uploadRules = {
  bundled_dependency_required: '将声明的运行时依赖纳入归档，再重新预检。',
  lifecycle_scripts_disallowed: '移除归档中的包生命周期脚本，再重新预检。',
  bundle_patch_missing: '补入 package.json 声明的 DSH patch 文件，再重新预检。',
  native_build_disallowed: '移除包的原生构建文件和声明，再重新预检。',
};

/** @param {unknown} value @param {number} size */
function diagnosticText(value, size) {
  return typeof value === 'string'
    ? value
        .replace(/[\p{C}\r\n]/gu, ' ')
        .trim()
        .slice(0, size)
    : '';
}

/** The SDK displays Error.message. Use local preflight context and fixed platform replies.
 * @param {any} error @param {'prepare'|'submit'|'list'|'versions'|'manage'|'admin_query'|'admin_action'} action */
function toolFailure(error, action) {
  const { code } = diagnoseResource(error, 'catalog').body;
  const stage =
    action === 'submit' &&
    ['package', 'upload', 'submit'].includes(error?.stage)
      ? error.stage
      : action;
  let detail = '';
  if (action === 'prepare' && code === 'common.validation_failed') {
    const path = diagnosticText(error.path, 240);
    const reason = diagnosticText(error.reason, 240);
    if (path && !/^[/\\]|^[a-z]:/i.test(path) && reason)
      detail = path + ': ' + reason + ' ';
  }
  if (stage === 'upload' && Object.hasOwn(uploadRules, error?.rule))
    detail =
      error.rule +
      ' ' +
      uploadRules[/** @type {keyof typeof uploadRules} */ (error.rule)];
  /** @type {Record<string, string>} */
  const hintTable = ['prepare', 'submit', 'list'].includes(action)
    ? hints
    : lifecycleHints;
  const hint =
    detail && stage === 'upload'
      ? ''
      : (hintTable[code] ?? hintTable['common.unavailable']);
  return Object.assign(new Error(`${code} [${stage}] ${detail}${hint}`), {
    code,
  });
}

/** @param {any} args */
function checkPrepare(args) {
  if (
    !exact(args, ['kind', 'directory', 'metadata']) ||
    !['plugin', 'skill'].includes(args.kind) ||
    !text(args.directory) ||
    !args.metadata ||
    typeof args.metadata !== 'object' ||
    Array.isArray(args.metadata)
  )
    validationFailed();
  const { permissions, ...fields } = args.metadata;
  /** @param {unknown} value @param {number} max */
  const bilingualOk = (value, max) =>
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    text(/** @type {{en?:unknown}} */ (value).en, max) &&
    text(/** @type {{'zh-CN'?:unknown}} */ (value)['zh-CN'], max);
  if (
    !bilingualOk(fields.displayName, 128) ||
    !bilingualOk(fields.description, 1024) ||
    Object.entries(fields).some(([key, value]) => {
      if (!Object.hasOwn(metadataFields, key)) return true;
      if (key === 'displayName' || key === 'description') return false;
      if (key === 'os')
        return (
          args.kind !== 'plugin' || !metadataFields.os.enum.includes(value)
        );
      return !text(value, key === 'changeNotes' ? maxChangeNotes : 1024);
    }) ||
    (args.kind === 'skill' &&
      (!text(fields.version) || !text(fields.license))) ||
    !schemaValid('package', 'Permissions', permissions)
  )
    validationFailed();
}

/** @param {'plugin'|'skill'} kind @param {any} permissions @param {boolean} [hasScripts] */
function estimateRisk(kind, permissions, hasScripts = false) {
  if (kind === 'plugin' || hasScripts) return 'r2';
  const hasPermissions =
    (permissions?.tools?.length ?? 0) > 0 ||
    (permissions?.outboundHosts?.length ?? 0) > 0 ||
    (permissions?.dataAccess?.length ?? 0) > 0;
  return hasPermissions ? 'r2' : 'r1';
}

/** @typedef {{manifest:any,archive:Buffer,files?:string[],hasScripts?:boolean,changeNotes?:string}} Prepared */
/** @typedef {{cwd:string,directory:string,kind:'plugin'|'skill',metadata:any}} PrepareInput */
/** @typedef {{packageId:string,versionId:string,state:'pending_review',digest:string}} Receipt */
/** @typedef {{reason:string,packageId?:string,changeNotes?:string,key:string}} Operation */
/** @typedef {{prepared:Prepared, session:any, cwd:string, expires:number, existingPackageId?:string, operation?:Operation, pending?:Promise<Receipt>, receipt?:Receipt}} Snapshot */

/** Register with the desktop host. Scope changes retire every handle created under the previous login.
 * @param {any} ctx
 * @param {{current:()=>any,service:(runtime:any)=>any,prepare:(input:PrepareInput)=>Promise<Prepared>,now?:()=>number}} options */
export function installSubmissionTools(
  ctx,
  { current, service, prepare, now = Date.now },
) {
  ctx.inject(
    [
      'tools',
      'sessions',
      'sessionController',
      'agents',
      'sessionPersistence',
      'workspaceRegistry',
    ],
    (/** @type {any} */ host) => {
      /** @type {Map<string, Snapshot>} */
      const handles = new Map();
      /** @type {{runtime:any, stamp:string}|undefined} */
      let scope;
      let closed = false;
      let preparing = false;
      function active() {
        if (closed) return unauthorized();
        try {
          const runtime = current();
          const generation = runtime?.catalogGeneration?.();
          if (!generation || runtime.resourceIdentity) return unauthorized();
          const brokerState = runtime?.broker?.state?.current?.()?.state;
          if (brokerState === 'unreachable') {
            return refuse('common.unavailable');
          }
          const { tenantId, ownerId, hostId } = catalogIdentity(runtime);
          const stamp = JSON.stringify([generation, tenantId, ownerId, hostId]);
          if (scope?.runtime !== runtime || scope?.stamp !== stamp) {
            handles.clear();
            scope = { runtime, stamp };
          }
          return scope;
        } catch (error) {
          if (/** @type {any} */ (error)?.code === 'common.unavailable')
            throw error;
          scope = undefined;
          handles.clear();
          return unauthorized();
        }
      }

      /** @param {any} execution */
      async function admitted(execution) {
        const source = active();
        /** @type {ReturnType<typeof registrationSession>} */
        let native;
        try {
          native = registrationSession(host, execution);
        } catch {
          return refuse('common.forbidden');
        }
        const check = () => {
          if (active() !== source) return unauthorized();
          if (source.runtime.vault?.snapshot?.().resourceIsolationPending)
            return refuse('resource.storage_unavailable');
          try {
            native.check();
            if (execution.signal?.aborted) return refuse('common.forbidden');
          } catch {
            return refuse('common.forbidden');
          }
        };
        async function verify() {
          check();
          try {
            await native.verify();
          } catch {
            check();
            return refuse('common.forbidden');
          }
          check();
        }
        await verify();
        for (const [handle, row] of handles)
          if (row.expires <= now()) handles.delete(handle);
        return {
          native,
          source,
          check,
          verify,
          session: host.sessions.get(native.id),
        };
      }

      /** @param {any} args @param {any} execution */
      async function listTool(args, execution) {
        if (
          args !== undefined &&
          (typeof args !== 'object' ||
            args === null ||
            Array.isArray(args) ||
            Object.keys(args).some((k) => k !== 'kind') ||
            (args.kind !== undefined &&
              !['plugin', 'skill'].includes(args.kind)))
        )
          return validationFailed();
        const { source, check, verify } = await admitted(execution);
        check();
        const svc = service(source.runtime);
        if (typeof svc?.ownedPackages !== 'function')
          return refuse('common.unavailable');
        const result = await svc.ownedPackages(args?.kind, verify);
        check();
        return Array.isArray(result)
          ? { items: result, complete: true }
          : { items: result.items, complete: !!result.complete };
      }

      /** @param {any} args @param {any} execution */
      async function prepareTool(args, execution) {
        checkPrepare(args);
        const { native, session, source, check, verify } =
          await admitted(execution);
        check();
        if (!isAbsolute(native.cwd)) return refuse('common.forbidden');
        if (preparing || handles.size >= maxHandles)
          return refuse('common.rate_limited');
        preparing = true;
        try {
          const { directory, kind, metadata } = args;
          /** @type {Prepared} */
          const { manifest, archive, files, hasScripts, changeNotes } =
            await prepare({
              cwd: native.cwd,
              directory,
              kind,
              metadata,
            });
          check();
          if (
            !Buffer.isBuffer(archive) ||
            !archive.length ||
            archive.length > maxArchiveBytes ||
            manifest?.kind !== kind ||
            !text(manifest.name) ||
            !text(manifest.version) ||
            !schemaValid('package', 'BilingualTags', manifest.localizedTags) ||
            !schemaValid('package', 'BilingualUsage', manifest.usage)
          )
            return validationFailed();
          const retained = [...handles.values()].reduce(
            (bytes, row) => bytes + row.prepared.archive.length,
            archive.length,
          );
          if (retained > maxRetainedBytes) return refuse('common.rate_limited');

          // Best-effort lookup to detect upgrade mode against an existing owned package.
          /** @type {{packageId:string,latestVersion:string|null,latestState:string|null,publishedVersion:string|null,versionsComplete:boolean}|undefined} */
          let existingPackage;
          /** @type {'create'|'upgrade'|'unknown'} */
          let mode = 'unknown';
          const warnings = [];
          try {
            const svc = service(source.runtime);
            if (typeof svc?.ownedPackages === 'function') {
              const raw = await svc.ownedPackages(kind, verify);
              const owned = Array.isArray(raw) ? raw : (raw?.items ?? []);
              const complete = Array.isArray(raw) ? true : !!raw?.complete;
              const match = owned.find(
                (/** @type {any} */ item) =>
                  item.kind === kind && item.name === manifest.name,
              );
              if (match) {
                mode = 'upgrade';
                existingPackage = {
                  packageId: match.packageId,
                  latestVersion: match.latestVersion ?? null,
                  latestState: match.latestState ?? null,
                  publishedVersion: match.publishedVersion ?? null,
                  versionsComplete: match.versionsComplete !== false,
                };
                if (
                  match.latestVersion === manifest.version ||
                  match.publishedVersion === manifest.version
                ) {
                  warnings.push(
                    `版本 ${manifest.version} 已存在，升级请先递增版本号后重新预检。`,
                  );
                } else if (match.versionsComplete === false) {
                  warnings.push(
                    '目标资源历史版本超过分页上限，未能查全最新版本，请确认新版本号未与已有版本冲突。',
                  );
                }
              } else if (complete) {
                mode = 'create';
              } else {
                mode = 'unknown';
                warnings.push(
                  '目录分页超过上限，未能完整核对是否已有同名资源；如为升级请先确认并显式传入 packageId。',
                );
              }
            }
          } catch {
            mode = 'unknown';
            warnings.push(
              '未能查询当前目录已有资源，无法自动判断首次发布或升级；如为升级请显式传入 packageId。',
            );
          }
          check();

          const normalizedChangeNotes =
            typeof changeNotes === 'string' && changeNotes.trim()
              ? changeNotes.trim()
              : typeof metadata.changeNotes === 'string' &&
                  metadata.changeNotes.trim()
                ? metadata.changeNotes.trim()
                : undefined;

          const handle = randomUUID();
          handles.set(handle, {
            prepared: {
              manifest: globalThis.structuredClone(manifest),
              archive: Buffer.from(archive),
              ...(Array.isArray(files) ? { files: [...files] } : {}),
              ...(normalizedChangeNotes
                ? { changeNotes: normalizedChangeNotes }
                : {}),
            },
            session,
            cwd: native.cwd,
            expires: now() + handleTtl,
            ...(existingPackage
              ? { existingPackageId: existingPackage.packageId }
              : {}),
          });

          const fileList = Array.isArray(files) ? files : [];
          const archiveDigest =
            typeof manifest.artifacts?.[0]?.digest === 'string'
              ? manifest.artifacts[0].digest
              : '';
          const dshVersionRange =
            kind === 'plugin'
              ? manifest.plugin?.dshVersionRange
              : manifest.skill?.dshVersionRange;
          return {
            handle,
            mode,
            kind,
            name: manifest.name,
            version: manifest.version,
            tags: globalThis.structuredClone(manifest.localizedTags),
            usage: globalThis.structuredClone(manifest.usage),
            displayName: manifest.displayName
              ? globalThis.structuredClone(manifest.displayName)
              : undefined,
            description: manifest.description
              ? globalThis.structuredClone(manifest.description)
              : undefined,
            license: manifest.license ?? '',
            ...(dshVersionRange ? { dshVersionRange } : {}),
            ...(kind === 'plugin' ? { os: manifest.artifacts[0].os } : {}),
            permissions: manifest.permissions
              ? globalThis.structuredClone(manifest.permissions)
              : { tools: [], outboundHosts: [], dataAccess: [] },
            ...(normalizedChangeNotes
              ? { changeNotes: normalizedChangeNotes }
              : {}),
            digest: archiveDigest,
            archiveBytes: archive.length,
            fileCount: fileList.length,
            estimatedRisk: estimateRisk(
              kind,
              manifest.permissions,
              Boolean(hasScripts),
            ),
            ...(existingPackage ? { existingPackage } : {}),
            ...(warnings.length ? { warnings } : {}),
          };
        } catch (error) {
          check();
          throw error;
        } finally {
          preparing = false;
        }
      }

      /** @param {any} args @param {any} execution */
      async function submitTool(args, execution) {
        const keys = args && typeof args === 'object' ? Object.keys(args) : [];
        const allowedKeys = new Set([
          'handle',
          'reason',
          'packageId',
          'changeNotes',
        ]);
        if (
          !args ||
          typeof args !== 'object' ||
          Array.isArray(args) ||
          !Object.hasOwn(args, 'handle') ||
          !Object.hasOwn(args, 'reason') ||
          keys.some((k) => !allowedKeys.has(k)) ||
          !uuid(args.handle) ||
          !text(args.reason, maxReviewReason) ||
          (Object.hasOwn(args, 'packageId') && !uuid(args.packageId)) ||
          (Object.hasOwn(args, 'changeNotes') &&
            !text(args.changeNotes, maxChangeNotes))
        )
          return validationFailed();
        const { handle, reason, packageId } = args;
        const { native, session, source, check, verify } =
          await admitted(execution);
        check();
        const row = handles.get(handle);
        if (
          !row ||
          row.session !== session ||
          row.cwd !== native.cwd ||
          row.expires <= now()
        )
          return refuse('common.not_found');
        const resolvedPackageId = packageId ?? row.existingPackageId;
        const resolvedChangeNotes =
          (Object.hasOwn(args, 'changeNotes')
            ? args.changeNotes.trim()
            : row.prepared.changeNotes) ?? undefined;
        const operation = (row.operation ??= {
          reason,
          key: randomUUID(),
          ...(resolvedPackageId ? { packageId: resolvedPackageId } : {}),
          ...(resolvedChangeNotes ? { changeNotes: resolvedChangeNotes } : {}),
        });
        if (
          operation.reason !== reason ||
          operation.packageId !== resolvedPackageId ||
          operation.changeNotes !== resolvedChangeNotes
        )
          return refuse('common.conflict');
        if (row.receipt) return row.receipt;
        const expectedDigest =
          typeof row.prepared.manifest?.artifacts?.[0]?.digest === 'string'
            ? row.prepared.manifest.artifacts[0].digest
            : '';
        const pending = (row.pending ??= (async () => {
          const { packageId, versionId, state, digest } = await service(
            source.runtime,
          ).submitPrepared(
            {
              manifest: globalThis.structuredClone(row.prepared.manifest),
              archive: Buffer.from(row.prepared.archive),
              ...operation,
            },
            verify,
          );
          if (
            !uuid(packageId) ||
            !uuid(versionId) ||
            state !== 'pending_review' ||
            typeof digest !== 'string' ||
            !digest ||
            (expectedDigest && digest !== expectedDigest)
          )
            return refuse('common.unavailable');
          return Object.freeze({
            packageId,
            versionId,
            state,
            digest,
          });
        })());
        try {
          const receipt = await pending;
          await verify();
          row.receipt = receipt;
          return receipt;
        } catch (error) {
          check();
          throw error;
        } finally {
          if (row.pending === pending) row.pending = undefined;
        }
      }

      /** @param {any} args @param {any} execution */
      async function versionsTool(args, execution) {
        if (
          !args ||
          typeof args !== 'object' ||
          Array.isArray(args) ||
          !exact(args, ['packageId']) ||
          !uuid(args.packageId)
        )
          return validationFailed();
        const { source, check, verify } = await admitted(execution);
        check();
        const svc = service(source.runtime);
        if (typeof svc?.packageVersions !== 'function')
          return refuse('common.unavailable');
        const result = await svc.packageVersions(args.packageId, verify);
        check();
        return result;
      }

      /** @param {any} args @param {any} execution */
      async function manageTool(args, execution) {
        if (!args || typeof args !== 'object' || Array.isArray(args))
          return validationFailed();
        const { action } = args;
        if (
          !['cancel_submission', 'delete_version', 'delete_package'].includes(
            action,
          )
        )
          return validationFailed();
        if (action === 'cancel_submission') {
          if (
            !exact(args, ['action', 'packageId', 'versionId', 'reason']) ||
            !uuid(args.packageId) ||
            !uuid(args.versionId) ||
            !text(args.reason, maxReviewReason)
          )
            return validationFailed();
        } else if (action === 'delete_version') {
          if (
            !exact(args, ['action', 'packageId', 'versionId']) ||
            !uuid(args.packageId) ||
            !uuid(args.versionId)
          )
            return validationFailed();
        } else if (action === 'delete_package') {
          if (!exact(args, ['action', 'packageId']) || !uuid(args.packageId))
            return validationFailed();
        }
        const { source, check, verify } = await admitted(execution);
        check();
        const svc = service(source.runtime);
        const key = randomUUID();
        if (action === 'cancel_submission') {
          if (typeof svc?.cancelSubmission !== 'function')
            return refuse('common.unavailable');
          const res = await svc.cancelSubmission(
            {
              packageId: args.packageId,
              versionId: args.versionId,
              reason: args.reason.trim(),
              key,
            },
            verify,
          );
          check();
          return res;
        }
        if (action === 'delete_version') {
          if (typeof svc?.deleteVersion !== 'function')
            return refuse('common.unavailable');
          const res = await svc.deleteVersion(
            {
              packageId: args.packageId,
              versionId: args.versionId,
              key,
            },
            verify,
          );
          check();
          return res;
        }
        if (typeof svc?.deletePackage !== 'function')
          return refuse('common.unavailable');
        const res = await svc.deletePackage(
          { packageId: args.packageId, key },
          verify,
        );
        check();
        return res;
      }

      /** @param {any} args @param {any} execution */
      async function adminQueryTool(args, execution) {
        if (!args || typeof args !== 'object' || Array.isArray(args))
          return validationFailed();
        const { action } = args;
        const keys = Object.keys(args);
        const allowOnly = (/** @type {string[]} */ allowed) =>
          keys.every((k) => allowed.includes(k));
        if (action === 'review_queue' || action === 'published_list') {
          if (
            !allowOnly(['action', 'kind', 'limit', 'cursor']) ||
            (args.kind !== undefined &&
              !['plugin', 'skill'].includes(args.kind)) ||
            (args.limit !== undefined &&
              (!Number.isInteger(args.limit) ||
                args.limit < 1 ||
                args.limit > 200)) ||
            (args.cursor !== undefined && !text(args.cursor, 512))
          )
            return validationFailed();
        } else if (action === 'review_detail') {
          if (!exact(args, ['action', 'reviewId']) || !uuid(args.reviewId))
            return validationFailed();
        } else if (action === 'taxonomy') {
          if (!exact(args, ['action'])) return validationFailed();
        } else if (action === 'impact') {
          if (
            !allowOnly(['action', 'packageId', 'versionId']) ||
            !uuid(args.packageId) ||
            (args.versionId !== undefined && !uuid(args.versionId))
          )
            return validationFailed();
        } else if (action === 'cleanup_preview') {
          if (!exact(args, ['action', 'packageId']) || !uuid(args.packageId))
            return validationFailed();
        } else {
          return validationFailed();
        }
        const { source, check, verify } = await admitted(execution);
        check();
        const svc = service(source.runtime);
        if (typeof svc?.adminQuery !== 'function')
          return refuse('common.unavailable');
        const res = await svc.adminQuery(args, verify);
        check();
        return res;
      }

      /** @param {any} args @param {any} execution */
      async function adminActionTool(args, execution) {
        if (!args || typeof args !== 'object' || Array.isArray(args))
          return validationFailed();
        const { action } = args;
        const keys = Object.keys(args);
        const allowOnly = (/** @type {string[]} */ allowed) =>
          keys.every((k) => allowed.includes(k));
        if (action === 'decide_review') {
          if (
            !allowOnly([
              'action',
              'reviewId',
              'decision',
              'role',
              'reason',
              'riskLevel',
              'categoryIds',
            ]) ||
            !uuid(args.reviewId) ||
            !['approve', 'reject'].includes(args.decision) ||
            !text(args.reason, maxReviewReason) ||
            (args.role !== undefined &&
              !['general', 'security'].includes(args.role)) ||
            (args.riskLevel !== undefined &&
              !['r1', 'r2', 'r3'].includes(args.riskLevel)) ||
            (args.categoryIds !== undefined &&
              (args.decision !== 'approve' ||
                !Array.isArray(args.categoryIds) ||
                args.categoryIds.length < 1 ||
                args.categoryIds.length > 2 ||
                new Set(args.categoryIds).size !== args.categoryIds.length ||
                args.categoryIds.some(
                  (/** @type {unknown} */ id) =>
                    typeof id !== 'string' || !/^[a-z0-9-]+$/.test(id),
                )))
          )
            return validationFailed();
        } else if (action === 'publish' || action === 'deprecate') {
          if (
            !exact(args, ['action', 'packageId', 'versionId', 'reason']) ||
            !uuid(args.packageId) ||
            !uuid(args.versionId) ||
            !text(args.reason, maxReviewReason)
          )
            return validationFailed();
        } else if (action === 'withdraw') {
          if (
            !allowOnly([
              'action',
              'packageId',
              'versionId',
              'reason',
              'mode',
              'fallbackVersionId',
            ]) ||
            !uuid(args.packageId) ||
            !uuid(args.versionId) ||
            !text(args.reason, maxReviewReason) ||
            (args.mode !== undefined &&
              !['withdrawn', 'malicious'].includes(args.mode)) ||
            (args.fallbackVersionId !== undefined &&
              (args.mode === 'malicious' || !uuid(args.fallbackVersionId)))
          )
            return validationFailed();
        } else if (action === 'archive') {
          if (
            !allowOnly(['action', 'packageId', 'reason', 'cascade']) ||
            !uuid(args.packageId) ||
            !text(args.reason, maxReviewReason) ||
            (args.cascade !== undefined && typeof args.cascade !== 'boolean')
          )
            return validationFailed();
        } else if (action === 'cleanup') {
          if (
            !exact(args, ['action', 'packageId', 'ids', 'token']) ||
            !uuid(args.packageId) ||
            !Array.isArray(args.ids) ||
            args.ids.length === 0 ||
            args.ids.length > 100 ||
            new Set(args.ids).size !== args.ids.length ||
            args.ids.some((/** @type {unknown} */ id) => !uuid(id)) ||
            typeof args.token !== 'string' ||
            !/^[0-9a-f]{64}$/.test(args.token)
          )
            return validationFailed();
        } else {
          return validationFailed();
        }
        const { source, check, verify } = await admitted(execution);
        check();
        const svc = service(source.runtime);
        if (typeof svc?.adminAction !== 'function')
          return refuse('common.unavailable');
        const res = await svc.adminAction(
          {
            ...args,
            ...(typeof args.reason === 'string'
              ? { reason: args.reason.trim() }
              : {}),
            key: randomUUID(),
          },
          verify,
        );
        check();
        return res;
      }

      /** @param {any} tool @param {'prepare'|'submit'|'list'|'versions'|'manage'|'admin_query'|'admin_action'} action */
      function register(tool, action) {
        return host.tools.register({
          ...tool,
          output: {
            schema: { type: 'object', additionalProperties: true },
            render: (/** @type {any} */ _args, /** @type {any} */ value) => [
              { type: 'text', text: JSON.stringify(value) },
            ],
          },
          async execute(/** @type {any} */ args, /** @type {any} */ execution) {
            if (closed) return unauthorized();
            try {
              return await tool.execute(args, execution);
            } catch (error) {
              throw toolFailure(error, action);
            }
          },
        });
      }
      host.effect(() => {
        /** @type {(()=>void)[]} */
        const disposers = [];
        const dispose = () => {
          closed = true;
          scope = undefined;
          handles.clear();
          for (const unregister of disposers.reverse()) unregister();
        };
        try {
          disposers.push(
            register(
              {
                name: 'auriga_resource_list',
                description:
                  '查询当前登录用户在 Auriga 目录中已发布的或待审核的插件/技能，获取 packageId、当前最新版本和状态，用于升级已有资源或追踪审核状态。/ List catalog plugins and skills owned by the authenticated user for upgrades and status checks.',
                parameters: {
                  type: 'object',
                  properties: {
                    kind: {
                      type: 'string',
                      enum: ['plugin', 'skill'],
                      description:
                        '可选，按资源类型过滤（plugin 或 skill）。/ Optional kind filter.',
                    },
                  },
                  additionalProperties: false,
                },
                execute: listTool,
              },
              'list',
            ),
          );
          disposers.push(
            register(
              {
                name: 'auriga_resource_prepare',
                description:
                  '预检当前会话工作目录内的 DSH 插件或技能，返回短期送审句柄及完整摘要（含是否命中已有资源升级）。从资源根目录 auriga-resource.json 读取双语标签和使用说明。平台自动记录提交人。/ Preflight a plugin or skill directory and read bilingual tags and usage from its root auriga-resource.json. The platform records the author.',
                parameters: {
                  type: 'object',
                  properties: {
                    kind: {
                      type: 'string',
                      enum: ['plugin', 'skill'],
                      description: '资源类型：plugin 或 skill。',
                    },
                    directory: {
                      ...str,
                      description:
                        '相对会话工作目录，例如 skills/example 或 plugins/my-plugin / Relative directory, e.g. skills/example',
                    },
                    metadata: {
                      type: 'object',
                      description:
                        '资源元数据。作者身份由平台认证信息自动填充，请勿填写 author。',
                      properties: {
                        ...metadataFields,
                        permissions: permissionsSchema,
                      },
                      required: ['displayName', 'description', 'permissions'],
                      additionalProperties: false,
                    },
                  },
                  required: ['kind', 'directory', 'metadata'],
                  additionalProperties: false,
                },
                execute: prepareTool,
              },
              'prepare',
            ),
          );
          disposers.push(
            register(
              {
                name: 'auriga_resource_submit',
                description:
                  '使用同一会话的预检句柄提交成员资源审核（支持首次发布与版本升级）。升级已有资源时自动关联预检匹配的 packageId 或显式传入 packageId，并建议提供变更说明 changeNotes。/ Submit the prepared resource for review (create or upgrade).',
                parameters: {
                  type: 'object',
                  properties: {
                    handle: {
                      ...str,
                      description: 'auriga_resource_prepare 返回的预检句柄。',
                    },
                    reason: {
                      ...str,
                      maxLength: maxReviewReason,
                      description:
                        '送审理由（1-1024 字符），将展示给审核员，请简明说明本次提交/升级目的。',
                    },
                    packageId: {
                      ...str,
                      description:
                        '可选。向已有资源升级追加新版本时指定目标资源 packageId（预检命中同名已有资源时会自动关联）。',
                    },
                    changeNotes: {
                      ...str,
                      maxLength: maxChangeNotes,
                      description:
                        '可选。本次发布或升级的详细变更说明（若预检时已传则可省略）。',
                    },
                  },
                  required: ['handle', 'reason'],
                  additionalProperties: false,
                },
                execute: submitTool,
              },
              'submit',
            ),
          );
          disposers.push(
            register(
              {
                name: 'auriga_resource_versions',
                description:
                  '查询指定资源的包详情及所有版本记录（含 versionId、版本号、状态、revision、reviewId 与变更说明），用于追踪审核进度或准备撤回/删除未发布版本。/ List versions and status for a catalog package.',
                parameters: {
                  type: 'object',
                  properties: {
                    packageId: {
                      ...str,
                      description: '目标资源 packageId（UUID）。',
                    },
                  },
                  required: ['packageId'],
                  additionalProperties: false,
                },
                execute: versionsTool,
              },
              'versions',
            ),
          );
          disposers.push(
            register(
              {
                name: 'auriga_resource_manage',
                description:
                  "作者管理自己权限内的未发布资源：cancel_submission（撤回待审核投稿为草稿）、delete_version（删除自己的草稿/被拒版本）、delete_package（删除从未发布且无引用的空包/草稿包）。/ Manage the current user's own unpublished submissions, drafts, or packages.",
                parameters: {
                  type: 'object',
                  properties: {
                    action: {
                      type: 'string',
                      enum: [
                        'cancel_submission',
                        'delete_version',
                        'delete_package',
                      ],
                      description: '操作类型。',
                    },
                    packageId: {
                      ...str,
                      description: '目标资源 packageId（UUID）。',
                    },
                    versionId: {
                      ...str,
                      description:
                        'cancel_submission 和 delete_version 必填：目标版本 versionId（UUID）。',
                    },
                    reason: {
                      ...str,
                      maxLength: maxReviewReason,
                      description: 'cancel_submission 必填：撤回理由。',
                    },
                  },
                  required: ['action', 'packageId'],
                  additionalProperties: false,
                },
                execute: manageTool,
              },
              'manage',
            ),
          );
          disposers.push(
            register(
              {
                name: 'auriga_resource_admin_query',
                description:
                  '管理员只读查询资源治理信息（服务端实时校验管理员权限，无权限返回 common.forbidden）：review_queue（待审核队列）、review_detail（单条审核详情）、published_list（已发布列表）、taxonomy（分类词库）、impact（下架/归档影响面）、cleanup_preview（清理历史版本预览及 token）。整包永久删除仅限在管理台手动操作。/ Admin read-only resource governance queries.',
                parameters: {
                  type: 'object',
                  properties: {
                    action: {
                      type: 'string',
                      enum: [
                        'review_queue',
                        'published_list',
                        'review_detail',
                        'taxonomy',
                        'impact',
                        'cleanup_preview',
                      ],
                      description: '查询类型。',
                    },
                    kind: {
                      type: 'string',
                      enum: ['plugin', 'skill'],
                      description:
                        '可选，用于 review_queue / published_list 过滤类型。',
                    },
                    limit: {
                      type: 'integer',
                      minimum: 1,
                      maximum: 200,
                      description: '可选，分页条数（默认 50）。',
                    },
                    cursor: {
                      ...str,
                      description: '可选，下一页游标。',
                    },
                    reviewId: {
                      ...str,
                      description: 'review_detail 必填：审核单 ID（UUID）。',
                    },
                    packageId: {
                      ...str,
                      description:
                        'impact / cleanup_preview 必填：资源 packageId（UUID）。',
                    },
                    versionId: {
                      ...str,
                      description: 'impact 可选：按具体版本查询影响面。',
                    },
                  },
                  required: ['action'],
                  additionalProperties: false,
                },
                execute: adminQueryTool,
              },
              'admin_query',
            ),
          );
          disposers.push(
            register(
              {
                name: 'auriga_resource_admin_action',
                description:
                  '管理员执行资源审批与治理写操作（服务端实时校验管理员权限并禁止作者自审自发）：decide_review（审批通过/驳回）、publish（正式发布或重新上架普通下架/已弃用版本）、deprecate（弃用版本）、withdraw（下架或恶意撤销）、archive（归档整包）、cleanup（按 preview token 清理历史版本）。高危操作必须先向管理员展示影响面/预览并停下来等待下一轮明确授权，严禁单轮自动连调；整包永久删除禁止由 Agent 执行，须在管理台手动完成。/ Admin resource review, publish/republish, withdraw, archive, and cleanup actions.',
                parameters: {
                  type: 'object',
                  properties: {
                    action: {
                      type: 'string',
                      enum: [
                        'decide_review',
                        'publish',
                        'deprecate',
                        'withdraw',
                        'archive',
                        'cleanup',
                      ],
                      description: '治理动作。',
                    },
                    reviewId: {
                      ...str,
                      description: 'decide_review 必填：审核单 ID（UUID）。',
                    },
                    decision: {
                      type: 'string',
                      enum: ['approve', 'reject'],
                      description: 'decide_review 必填：approve 或 reject。',
                    },
                    role: {
                      type: 'string',
                      enum: ['general', 'security'],
                      description:
                        'decide_review 可选：审核角色，默认 general。',
                    },
                    riskLevel: {
                      type: 'string',
                      enum: ['r1', 'r2', 'r3'],
                      description: 'decide_review 可选：调整风险等级。',
                    },
                    categoryIds: {
                      type: 'array',
                      items: { ...str, maxLength: 64 },
                      description: 'decide_review 可选：指定分类 ID 列表。',
                    },
                    packageId: {
                      ...str,
                      description:
                        'publish/deprecate/withdraw/archive/cleanup 必填：资源 packageId（UUID）。',
                    },
                    versionId: {
                      ...str,
                      description:
                        'publish/deprecate/withdraw 必填：版本 versionId（UUID）。',
                    },
                    reason: {
                      ...str,
                      maxLength: maxReviewReason,
                      description:
                        'decide_review/publish/deprecate/withdraw/archive 必填：操作理由。',
                    },
                    mode: {
                      type: 'string',
                      enum: ['withdrawn', 'malicious'],
                      description:
                        'withdraw 可选：withdrawn（普通下架，默认）或 malicious（恶意撤销并封禁摘要）。',
                    },
                    fallbackVersionId: {
                      ...str,
                      description:
                        'withdraw(mode=withdrawn) 可选：下架当前默认版本时回退到的已发布版本 ID。',
                    },
                    cascade: {
                      type: 'boolean',
                      description:
                        'archive 可选：是否级联下架在用版本并停用分发。',
                    },
                    ids: {
                      type: 'array',
                      items: { ...str },
                      description: 'cleanup 必填：待清理历史版本 ID 列表。',
                    },
                    token: {
                      ...str,
                      description:
                        'cleanup 必填：来自 cleanup_preview 的 64 位十六进制确认令牌。',
                    },
                  },
                  required: ['action'],
                  additionalProperties: false,
                },
                execute: adminActionTool,
              },
              'admin_action',
            ),
          );
        } catch (error) {
          dispose();
          throw error;
        }
        return dispose;
      }, 'auriga-dsh: desktop resource submission tools');
    },
  );
}
