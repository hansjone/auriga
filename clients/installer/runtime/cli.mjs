/** Command line entry of the installer core, run with the bundled Node. */
import { closeSync, existsSync, openSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  CancelledError,
  diagnoseStartup,
  install,
  launch,
  rollback,
  uninstall,
  pythonCommand,
  postgresCommand,
  readState,
  versionDir,
  launchEnv,
  openVersionSession,
} from './core.mjs';
import {
  bundledDefaultsPath,
  createProxyConfigStore,
} from './network-proxy.mjs';
import { DESKTOP_MEMWIKI_DIR, verifyPackage } from './verify.mjs';
import { legacyMemwikiEnv } from './desktop-memwiki-profile.mjs';
import { desktopInfo, updateCommand } from './desktop-control.mjs';
import { createControl } from './tray-control.mjs';
import { pythonUserFailureReason } from './python-user.mjs';
import { BRAND_NAME } from './brand.mjs';
import { classifyLaunchError } from './launch-log.mjs';
import { formatProfileBackupDiagnostic } from './profile-backup.mjs';
import { formatErrorChain, supportsSystemCa } from './update.mjs';
import { enableDesktopSystemCa } from './platform-https-migration.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const [command, ...rest] = process.argv.slice(2);

function options(argv) {
  const values = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (argv[i].startsWith('--')) {
      const key = argv[i].slice(2);
      const next = argv[i + 1];
      if (command === 'install') {
        // Check each occurrence before the usual last-value-wins parsing.
        const recovery = /^recover-plugin-profile(?:[=:](.*))?$/i.exec(key);
        if (recovery) {
          if (!/^(?:0|\$?false)$/i.test(String(recovery[1] ?? next).trim())) {
            throw new Error(
              '安装已停止。此版本不支持通过升级停用业务插件。请移除恢复参数后重试。[desktop.plugin_recovery_removed]',
            );
          }
          if (recovery[1] === undefined) i += 1;
          continue;
        }
      }
      if (next === undefined || next.startsWith('--')) values[key] = true;
      else {
        values[key] = next;
        i += 1;
      }
    } else positional.push(argv[i]);
  }
  return { values, positional };
}

try {
  enableDesktopSystemCa();
  const { values, positional } = options(rest);
  if (command === 'install') {
    const payload = values.payload ?? join(here, '..', '..');
    const defaultsFile = join(payload, 'auriga', 'defaults.json');
    const defaults = existsSync(defaultsFile)
      ? JSON.parse(readFileSync(defaultsFile, 'utf8'))
      : {};
    const cancelFile =
      typeof values['cancel-file'] === 'string' ? values['cancel-file'] : null;
    const result = install({
      onRename(detail) {
        const line = `@@version-rename ${JSON.stringify(detail)}`;
        if (values.progress === true) console.log(line);
        else console.error(line);
      },
      onSmoke(detail) {
        const line = `@@smoke ${JSON.stringify(detail)}`;
        if (values.progress === true) console.log(line);
        else console.error(line);
      },
      ...(values.progress === true
        ? {
            onTiming: (detail) =>
              console.log(`@@timing ${JSON.stringify(detail)}`),
            // Machine-readable steps for the setup wizard (no paths or secrets).
            progress: (stage, fraction) =>
              console.log(`@@progress ${JSON.stringify({ stage, fraction })}`),
          }
        : {}),
      ...(cancelFile
        ? {
            cancelled: () => existsSync(cancelFile),
            beginCommit() {
              // Cancel and commit compete for the same exclusive decision file.
              try {
                closeSync(openSync(cancelFile, 'wx', 0o600));
              } catch (error) {
                if (error.code === 'EEXIST') throw new CancelledError();
                throw error;
              }
            },
          }
        : {}),
      payload,
      root: values.root,
      dataHome: values['data-home'],
      movePayload: values['move-payload'] === true,
      archiveVerified: values['archive-verified'] === true,
      platformBinding:
        typeof values['platform-origin'] === 'string'
          ? {
              accessMode: values['platform-access-mode'],
              confirmedOrigin: values['confirm-platform-origin'],
            }
          : defaults.platformBinding,
      platformOrigin:
        typeof values['platform-origin'] === 'string'
          ? values['platform-origin']
          : defaults.platformOrigin,
      ...(typeof values.locale === 'string' ? { locale: values.locale } : {}),
    });
    console.log(JSON.stringify(result));
  } else if (command === 'rollback') {
    console.log(JSON.stringify(rollback({ root: values.root })));
  } else if (command === 'uninstall') {
    console.log(
      JSON.stringify(
        uninstall({
          root: values.root,
          purgeData: values['purge-data'] === true,
        }),
      ),
    );
  } else if (command === 'diagnostics' && positional[0] === 'startup') {
    console.log(JSON.stringify(await diagnoseStartup(values.root)));
  } else if (command === 'diagnostics' && positional[0] === 'export') {
    const packaged = join(here, '../shell-auth/diagnostics.mjs');
    const source = existsSync(packaged)
      ? packaged
      : join(here, '../../shell-auth/diagnostics.mjs');
    const { exportDiagnostics } = await import(pathToFileURL(source).href);
    const result = await exportDiagnostics({
      root: values.root,
      output: values.output,
      helper: join(here, '../shell-auth/windows/shell-helper.exe'),
      from: values.from,
      to: values.to,
      tenantId: values.tenant,
      providerId: values.provider,
    });
    console.log(JSON.stringify(result));
    if (result.partial) process.exitCode = 3;
  } else if (command === 'launch') {
    const tray = values['stdin-control'] === true;
    const updateRestartKey = process.env.AURIGA_TRAY_UPDATE_RESTART_KEY;
    delete process.env.AURIGA_TRAY_UPDATE_RESTART_KEY;
    try {
      process.exitCode = await launch({
        root: values.root,
        args: positional,
        ...(tray ? { control: createControl({ updateRestartKey }) } : {}),
      });
    } finally {
      // DSH may also end on its own; an open control pipe must not keep us alive.
      if (tray) process.stdin.destroy();
    }
  } else if (
    command === 'proxy' &&
    positional[0] === 'reset' &&
    values['confirm-reset'] === true
  ) {
    const session = openVersionSession(values.root);
    try {
      const state = readState(values.root);
      const dir = versionDir(values.root, state.current);
      verifyPackage(dir, { trees: false });
      const store = createProxyConfigStore({
        dataHome: state.dataHome,
        defaultsFile: bundledDefaultsPath(dir),
      });
      const { mode, source } = store.reset();
      console.log(JSON.stringify({ mode, source }));
    } finally {
      session.close();
    }
  } else if (command === 'memwiki') {
    const state = readState(values.root);
    if (!state) throw new Error('desktop installation missing');
    const dir = versionDir(values.root, state.current);
    verifyPackage(dir, { trees: false });
    if (
      createProxyConfigStore({
        dataHome: state.dataHome,
        defaultsFile: bundledDefaultsPath(dir),
      }).get().config.mode === 'strict'
    )
      throw new Error(
        '强制代理模式下请从桌面使用记忆功能，独立命令行未启用网络隔离',
      );
    const anchor = join(dir, 'upstream/app/package.json');
    const bootEntry = createRequire(anchor).resolve(
      '@deepseek-ai/dsh-app-boot',
    );
    const boot = await import(pathToFileURL(bootEntry).href);
    const profile = boot.loadProfileDirectory(
      'dsh',
      join(state.dataHome, 'profiles', 'auriga'),
      anchor,
    );
    const legacy = legacyMemwikiEnv(boot, state.dataHome, profile, process.env);
    const rootFlag = rest.lastIndexOf('--root');
    const args =
      rootFlag < 0
        ? rest
        : [...rest.slice(0, rootFlag), ...rest.slice(rootFlag + 2)];
    const nodeArgs = supportsSystemCa() ? ['--use-system-ca'] : [];
    const child = spawn(
      process.execPath,
      [...nodeArgs, join(dir, DESKTOP_MEMWIKI_DIR, 'lib', 'cli.js'), ...args],
      {
        env: launchEnv(dir, state.dataHome, {
          ...process.env,
          ...legacy,
          AURIGA_DESKTOP_ROOT: values.root,
        }),
        stdio: 'inherit',
        windowsHide: true,
      },
    );
    process.exitCode = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code) => resolve(code ?? 1));
    });
  } else if (command === 'python') {
    console.log(
      JSON.stringify(
        pythonCommand(values.root, positional[0], {
          index: values.index === 'none' ? null : values.index,
        }),
      ),
    );
  } else if (command === 'pg') {
    let rootDir = values.root;
    let pgUser;
    const pgArgs = [];
    for (let i = 0; i < rest.length; i += 1) {
      if (rest[i] === '--root' && rest[i + 1] !== undefined) {
        rootDir = rest[i + 1];
        i += 1;
      } else if (rest[i] === '--user' && rest[i + 1] !== undefined) {
        pgUser = rest[i + 1];
        i += 1;
      } else if (rest[i] === '--') {
        pgArgs.push(...rest.slice(i + 1));
        break;
      } else {
        pgArgs.push(rest[i]);
      }
    }
    const action = pgArgs[0] ?? 'status';
    const result = await postgresCommand(rootDir, action, {
      user: pgUser,
      extraArgs: pgArgs.slice(1),
    });
    if (action === 'psql' || action === 'dump' || action === 'restore') {
      process.exitCode = result.exitCode ?? 0;
    } else {
      console.log(JSON.stringify(result));
    }
  } else if (command === 'status') {
    console.log(JSON.stringify(desktopInfo(values.root)));
  } else if (command === 'update') {
    await updateCommand(values.root, positional[0], {
      enabled:
        values.enabled === 'true'
          ? true
          : values.enabled === 'false'
            ? false
            : undefined,
      autoDownload:
        values['auto-download'] === 'true'
          ? true
          : values['auto-download'] === 'false'
            ? false
            : undefined,
      background: values.background === true,
      autoApply: values['auto-apply'] === true,
    });
  } else {
    console.error(
      'usage: cli.mjs install|rollback|uninstall|launch|status|update check|download|approve|configure|python reset|configure --index <url|none>|pg status|start|stop|url|ensure|schemas|sql|psql|dump|restore|proxy reset --confirm-reset|diagnostics export --root <dir> ...',
    );
    process.exitCode = 2;
  }
} catch (error) {
  if (command === 'launch') {
    const stage =
      typeof error?.aurigaLaunchStage === 'string'
        ? error.aurigaLaunchStage
        : undefined;
    const { code, reason } = classifyLaunchError(error, stage);
    console.error(`${BRAND_NAME} 启动失败。[${code ?? reason}]`);
    if (error?.code?.startsWith?.('desktop.strict_proxy_'))
      console.error(
        '强制代理未就绪，已阻止启动。请检查代理地址、系统隔离组件和本机端口。',
      );
    else if (error?.code === 'desktop.https_migration_failed')
      console.error(
        'HTTPS 迁移失败。请核对签名迁移配置、HTTPS 服务和站点证书链后重启。',
      );
    else if (error?.code === 'desktop.https_identity_mismatch')
      console.error(
        'HTTPS 迁移失败。站点身份与签名授权不符，请联系站点管理员。',
      );
  } else if (command === 'python') {
    console.error(`Python 操作失败。[${pythonUserFailureReason(error)}]`);
  } else {
    console.error(formatErrorChain(error));
    const backupDiagnostic = formatProfileBackupDiagnostic(error);
    if (backupDiagnostic)
      console.error(`@@profile-backup-error ${backupDiagnostic}`);
  }
  process.exitCode = error instanceof CancelledError ? 2 : 1;
}
