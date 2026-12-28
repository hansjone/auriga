import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { registrationSession } from '../network/host/native/host-port.js';
import { catalogIdentity } from './catalog-api.js';
import { invalid } from './submission-files.js';
import { higherPluginVersion } from './plugin-version.js';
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
const marketTags = [
  '演示文稿=presentation 电子表格=spreadsheet 主题=theme 搜索=search 图示=diagram 排障=troubleshooting 架构=architecture',
  '自动化=automation 上下文=context 验收=verification 壁纸=wallpaper 绘图=drawing 画布=canvas 视频=video',
  '重试=retry 电脑操控=computer-use 自动继续=auto-continue 代码审查=code-review 测试=testing 构建=build 调试=debugging',
  '部署=deployment 监控=monitoring 日志分析=log-analysis 网络诊断=network-diagnostics 权限管理=permissions 合规检查=compliance 数据查询=query',
  '数据清洗=data-cleaning 报表=reporting 图表=chart 文档转换=document-conversion 文字识别=ocr 写作=writing 翻译=translation',
  '摘要=summary 笔记=notes 知识库=knowledge-base 记忆=memory 联网=web 资料调研=research 消息=messaging',
  '邮件=email 会议纪要=meeting-notes 任务管理=task-management 定时任务=scheduling 批处理=batch 工作流=workflow 提示词=prompts',
  '模型管理=models 智能体编排=agent-orchestration 图片处理=image-processing PDF=pdf',
].join(' ');
const metadataFields = {
  name: {
    ...documents.package.$defs.Name,
    description:
      '可选。目录资源名，仅允许小写字母、数字和短横线（^[a-z0-9]+(-[a-z0-9]+)*$），不要带 npm @scope；省略时从 package.json 或 SKILL.md 提取。升级保持技术名和 npm 包名不变。/ Optional catalog slug (lowercase kebab-case without @scope). Omit to auto-derive.',
  },
  version: {
    ...documents.package.$defs.Version,
    description:
      '严格 SemVer 版本号，如 1.0.0。技能必填；插件取 package.json 的 version，显式提供时须一致。升级须高于已有版本。/ Strict SemVer (e.g. 1.0.0). Required for skills; plugins use package.json version.',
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
      '仅限插件。填写 windows（仅 Windows）、linux（仅 Linux）或 any（通用，默认），与预检所在系统无关。npm 中 Windows 仍写 win32。两套归档须用不同技术名分别送审。/ Plugin target OS only.',
  },
  dshVersionRange: {
    ...str,
    maxLength: 128,
    description:
      '可选。兼容的 DSH 版本范围（如 >=0.3.0-rc.3）。插件若声明了 engines.dsh 须与其一致。/ Optional compatible DSH SemVer range.',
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
  'common.conflict':
    '用 auriga_resource_versions 核对已有版本，版本冲突时递增版本号。修改版本或提交参数后重新预检。',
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
    if (path && !/^[/\\]|^[a-z]:/i.test(path) && reason) {
      detail = path + ': ' + reason + ' ';
      if (path === 'auriga-resource.json')
        detail +=
          '请在资源根目录补齐 localizedTags 和 usage 的 en、zh-CN，按实际用途填写。';
      if (path === 'SKILL.md')
        detail +=
          '请检查文件及 YAML 头的 name、单行 description（与 metadata.description.en 一致）。';
      if (path === 'package.json')
        detail +=
          '请核对 npm 名、版本、英文简介、许可证和 dsh.bundle.patch 所指文件。';
    }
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
  for (const field of ['displayName', 'description']) {
    const value = fields[field];
    const max =
      field === 'displayName'
        ? metadataFields.displayName.properties.en.maxLength
        : metadataFields.description.properties.en.maxLength;
    for (const locale of ['en', 'zh-CN']) {
      if (!text(value?.[locale], max) || value[locale] !== value[locale].trim())
        invalid(
          'metadata.' + field + '.' + locale,
          '请填写 1–' + max + ' 字符的非空文本，去掉首尾空白。',
        );
    }
    if (!exact(value, ['en', 'zh-CN']))
      invalid('metadata.' + field, '仅填写 en 和 zh-CN。');
  }
  for (const key of /** @type {(keyof typeof metadataFields)[]} */ (
    Object.keys(fields)
  )) {
    const value = fields[key];
    if (!Object.hasOwn(metadataFields, key))
      invalid(
        'metadata',
        '请移除未声明字段。提交人由平台记录，安装授权和分发由管理台配置。',
      );
    if (key === 'displayName' || key === 'description') continue;
    if (key === 'os') {
      if (args.kind !== 'plugin' || !metadataFields.os.enum.includes(value))
        invalid(
          'metadata.os',
          '技能省略此项，插件按实际兼容性选择 windows、linux 或 any。',
        );
      continue;
    }
    const max = metadataFields[key].maxLength;
    if (!text(value, max))
      invalid('metadata.' + key, '请填写 1–' + max + ' 字符的非空文本。');
  }
  if (fields.name !== undefined && !schemaValid('package', 'Name', fields.name))
    invalid(
      'metadata.name',
      '只用小写字母、数字和短横线，不填 npm @scope，省略时从源文件提取。',
    );
  if (
    (args.kind === 'skill' || fields.version !== undefined) &&
    !schemaValid('package', 'Version', fields.version)
  )
    invalid('metadata.version', '请填写严格的 SemVer 版本号，如 1.0.0。');
  if (
    args.kind === 'skill' &&
    !text(fields.license, metadataFields.license.maxLength)
  )
    invalid('metadata.license', '请补充技能的实际许可证。');
  if (!schemaValid('package', 'Permissions', permissions))
    invalid(
      'metadata.permissions',
      '仅声明制品所需的 tools、outboundHosts 和 dataAccess 三个数组，未使用的填 []。',
    );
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
          if (!generation) return unauthorized();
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
                const conflict = [
                  match.latestVersion,
                  match.publishedVersion,
                ].find(
                  (version) =>
                    version && !higherPluginVersion(manifest.version, version),
                );
                if (conflict) {
                  warnings.push(
                    `版本 ${manifest.version} 未高于已有版本 ${conflict}，请先递增 ${kind === 'plugin' ? 'package.json 的 version' : 'metadata.version'} 后重新预检。`,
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
            nextStep:
              '仅预检，尚未上传。展示名称、双语资料、版本、模式、平台、权限、变更、文件数、大小、摘要和预估风险。先解决警告，用户明确要求送审后才可用本句柄调用 auriga_resource_submit。文件变动须重新预检。',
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
                  '用户要把插件或技能发布到 Auriga、上传送审、更新已有包或查审核进度时，先查本人资源，核对 kind、技术名、packageId 和最新状态。complete 或 versionsComplete 为 false 时记录不全。再用 auriga_resource_versions 查版本，auriga_resource_prepare 做预检。/ List owned packages before submission, upgrades or status checks.',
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
                  '桌面主会话上传送审或更新插件、技能时，先用 auriga_resource_list 核对已有包。本工具仅预检，冻结本地归档并返回摘要和句柄，不上传。先依据 README、SKILL.md 或 package.json 整理资料，在资源根目录新建或更新 auriga-resource.json，保留其他有效字段。两种语言 en、zh-CN 均需 localizedTags（各 1–5 个不同标签，每个至多 32 字符）和 usage（各 1–4096 字符，写入口、步骤或示例）。只询问无法核实的事实。提交人由平台记录，不填 author，不接受安装授权或分发对象。/ Preflight only. Prepare bilingual tags and usage in the root manifest before calling.',
                parameters: {
                  type: 'object',
                  properties: {
                    kind: {
                      type: 'string',
                      enum: ['plugin', 'skill'],
                      description:
                        'plugin 需 package.json、dsh.bundle.patch 所指文件、入口与打包的运行依赖，移除生命周期脚本和原生构建声明。skill 需 SKILL.md（YAML 头含 name 和单行 description），附件限 scripts/、references/、assets/ 的支持文件与根目录依赖清单。正文无需双语。',
                    },
                    directory: {
                      ...str,
                      description:
                        '相对会话工作目录，例如 skills/example 或 plugins/example，根目录用 .。不要使用绝对路径、越界路径或链接。/ Relative directory under the current workspace.',
                    },
                    metadata: {
                      type: 'object',
                      description:
                        '技能必填 version、license。标签和用法只写入 auriga-resource.json，例如 {"localizedTags":{"en":["search"],"zh-CN":["搜索"]},"usage":{"en":"Enter a keyword.","zh-CN":"输入关键词。"}}。按实际功能同序选取中英词对，避免同义词、作者、版本、平台和宣传词。无适用词时用简短中文和短横线连接的小写英文。词库 ' +
                        marketTags,
                      properties: {
                        ...metadataFields,
                        permissions: {
                          ...permissionsSchema,
                          description:
                            '只声明运行所需工具名、外连主机（不含协议或路径）和数据访问，未使用的数组填 []。不授予安装权限。/ Runtime requirements only.',
                        },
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
                  '仅在用户明确要求送审或提交更新、资料齐全且已解决预检警告后调用。只要求预检时不得提交。使用同一账号、设备和会话的 15 分钟句柄，升级自动关联已有 packageId，建议提供 changeNotes。文件修改、换账号或句柄失效须重新预检，断线恢复后用原句柄和相同参数重试。成功后报告待审核（pending_review）、packageId、versionId 和 digest，不宣称已上架。安装授权、审批与分发由管理台处理。/ Submit for review only on explicit request. Retry with identical arguments.',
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
                  '用 auriga_resource_list 返回的 packageId 查看版本、versionId、state、reviewId 和变更说明。complete=false 时记录不全。rejected 表示已驳回，查驳回原因时，具备审核权限者可按 auriga-resource-admin 用 auriga_resource_admin_query 的 review_detail 和 reviewId 查看 decisions 中的 reject 理由。无权或未返回时说明原因不可见，不得猜测。修正后递增版本并重新预检。/ Track versions and reviews. Report only verified rejection reasons.',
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
                  '仅管理本人未发布资源。先用 auriga_resource_versions 核对状态。cancel_submission 将 pending_review 撤回为 draft，须填 reason。delete_version 仅限从未发布且无引用的 draft 或 rejected 版本。delete_package 仅限从未发布、未归档、无引用的空包或全部版本均满足上述条件的包。删除不可逆，先列包名、packageId、受影响版本号、versionId 和状态，结束本轮，等用户下一轮逐项明确授权后再执行，禁止同轮连调。正式审核、发布或下架按 auriga-resource-admin 办理，禁止自审自发。/ Manage own drafts. Require explicit confirmation in a subsequent turn before deletion.',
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
                      description:
                        'decide_review 需要 approve 或 reject。驳回理由会向该版本原作者展示，请勿填写内部信息。',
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
                        'decide_review、publish、deprecate、withdraw、archive 均需填写操作理由。驳回理由会向该版本原作者展示，请勿填写内部信息。The original version author can read the rejection reason. Omit internal details.',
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
