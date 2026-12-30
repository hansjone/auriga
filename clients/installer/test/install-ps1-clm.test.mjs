import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  compileHelper,
  compileLauncher,
  compileStub,
} from '../scripts/make-exe.mjs';
import { tempBase } from './helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const windows = process.platform === 'win32';

test(
  'shell-integration.ps1 and install.ps1 succeed under PowerShell ConstrainedLanguageMode',
  { skip: !windows, timeout: 90000 },
  async (t) => {
    const base = tempBase(t);
    const stage = join(base, 'stage');
    const payload = join(stage, 'payload');
    const nodeDir = join(payload, 'upstream', 'node');
    const runtimeDir = join(payload, 'auriga', 'runtime');
    const launcherDir = join(payload, 'auriga', 'launcher');
    for (const dir of [nodeDir, runtimeDir, launcherDir]) {
      mkdirSync(dir, { recursive: true });
    }
    copyFileSync(
      resolve(here, '../windows/install.ps1'),
      join(stage, 'install.ps1'),
    );
    copyFileSync(
      resolve(here, '../windows/launcher/shell-integration.ps1'),
      join(launcherDir, 'shell-integration.ps1'),
    );
    copyFileSync(
      resolve(here, '../../../assets/brand/auriga-dsh.ico'),
      join(launcherDir, 'auriga.ico'),
    );
    // Copy current node.exe, compiled auriga-win-helper.exe, and AurigaDesktop.exe launcher into payload fixture.
    copyFileSync(process.execPath, join(nodeDir, 'node.exe'));
    const helper = compileHelper(join(runtimeDir, 'auriga-win-helper.exe'));
    assert.ok(existsSync(helper));
    const launcherExe = compileLauncher(
      join(launcherDir, 'AurigaDesktop.exe'),
      join(launcherDir, 'auriga.ico'),
    );
    assert.ok(existsSync(launcherExe));

    // Stub cli.mjs writes minimal install.json + manifest.json + bin files so install.ps1
    // exercises post-install ACL, shortcuts, and registry registration under CLM.
    writeFileSync(
      join(runtimeDir, 'cli.mjs'),
      `import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const args = process.argv.slice(2);
const root = args[args.indexOf('--root') + 1];
const dataHome = args[args.indexOf('--data-home') + 1];
const payload = args[args.indexOf('--payload') + 1];
const version = process.env.TEST_VERSION;
const verDir = join(root, 'versions', version);
mkdirSync(join(verDir, 'auriga', 'runtime'), { recursive: true });
mkdirSync(join(verDir, 'auriga', 'launcher'), { recursive: true });
mkdirSync(join(root, 'bin'), { recursive: true });
mkdirSync(dataHome, { recursive: true });
copyFileSync(
  join(payload, 'auriga', 'runtime', 'auriga-win-helper.exe'),
  join(verDir, 'auriga', 'runtime', 'auriga-win-helper.exe'),
);
writeFileSync(join(root, '.auriga-desktop-install'), 'clm-test\\n');
writeFileSync(join(root, 'install.json'), JSON.stringify({ current: version, dataHome }));
writeFileSync(join(verDir, 'manifest.json'), JSON.stringify({ bundleVersion: version, files: [{ size: 2048 }] }));
writeFileSync(join(root, 'bin', 'auriga-desktop.cmd'), '@echo off\\r\\n');
writeFileSync(join(root, 'bin', 'uninstall.cmd'), '@echo off\\r\\n');
copyFileSync(join(payload, 'auriga', 'launcher', 'AurigaDesktop.exe'), join(root, 'bin', 'AurigaDesktop.exe'));
copyFileSync(join(payload, 'auriga', 'launcher', 'auriga.ico'), join(verDir, 'auriga', 'launcher', 'auriga.ico'));
copyFileSync(join(payload, 'auriga', 'launcher', 'auriga.ico'), join(root, 'bin', 'auriga.ico'));
`,
    );

    const installDir = join(base, 'installed-app');
    const dataHome = join(base, 'data-home');
    const startMenu = join(base, 'start-menu');
    const desktop = join(base, 'desktop');
    const regKey = `AurigaClmTest-${Date.now()}`;
    t.after(() => {
      spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `Remove-Item -LiteralPath 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${regKey}' -Recurse -Force -ErrorAction SilentlyContinue; ` +
            `Remove-ItemProperty -LiteralPath 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -Name '${regKey}' -ErrorAction SilentlyContinue`,
        ],
        { encoding: 'utf8', windowsHide: true },
      );
    });

    const clmRunner = join(base, 'run-clm.ps1');
    writeFileSync(
      clmRunner,
      `$ExecutionContext.SessionState.LanguageMode = 'ConstrainedLanguage'
$choices = @{}
if ($env:TEST_RESTORE_DESKTOP -eq '1') { $choices.NoDesktopShortcut = $false }
& $env:TEST_INSTALL_PS1 @choices -InstallDir $env:TEST_INSTALL_DIR -DataHome $env:TEST_DATA_HOME -StartMenuDir $env:TEST_START_MENU -DesktopDir $env:TEST_DESKTOP -RegistryKey $env:TEST_REG_KEY -Autostart -NoShortcuts:($env:TEST_NO_SHORTCUTS -eq '1')
exit $LASTEXITCODE
`,
    );

    const install = (version, { noShortcuts, restoreDesktop } = {}) =>
      spawnSync(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', clmRunner],
        {
          encoding: 'utf8',
          timeout: 60000,
          windowsHide: true,
          env: {
            ...process.env,
            TEST_INSTALL_PS1: join(stage, 'install.ps1'),
            TEST_INSTALL_DIR: installDir,
            TEST_DATA_HOME: dataHome,
            TEST_START_MENU: startMenu,
            TEST_DESKTOP: desktop,
            TEST_REG_KEY: regKey,
            TEST_VERSION: version,
            TEST_NO_SHORTCUTS: noShortcuts ? '1' : '0',
            TEST_RESTORE_DESKTOP: restoreDesktop ? '1' : '0',
          },
        },
      );
    // Seed a legacy standalone uninstall shortcut to verify install/upgrade removes it.
    mkdirSync(startMenu, { recursive: true });
    mkdirSync(join(installDir, 'bin'), { recursive: true });
    writeFileSync(join(installDir, 'bin', 'uninstall.cmd'), '@echo off\r\n');
    const legacyUninstallLink = join(startMenu, '卸载 Auriga DSH.lnk');
    const seededUninstall = spawnSync(
      helper,
      [
        'shortcut-save',
        legacyUninstallLink,
        join(installDir, 'bin', 'uninstall.cmd'),
        installDir,
        '卸载 Auriga DSH',
        join(launcherDir, 'auriga.ico'),
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 10000 },
    );
    assert.equal(seededUninstall.status, 0, seededUninstall.stderr);
    assert.ok(existsSync(legacyUninstallLink));

    const res = install('1.0.0-clm');
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.ok(
      existsSync(join(installDir, 'install.json')),
      res.stdout + res.stderr,
    );
    assert.ok(
      existsSync(join(installDir, 'shell.json')),
      res.stdout + res.stderr,
    );
    const shell = JSON.parse(
      readFileSync(join(installDir, 'shell.json'), 'utf8').replace(
        /^\uFEFF/,
        '',
      ),
    );
    assert.equal(shell.registryKey, regKey);
    assert.ok(
      existsSync(join(desktop, 'Auriga DSH.lnk')),
      'desktop shortcut should be created via auriga-win-helper.exe under CLM',
    );
    assert.equal(
      existsSync(legacyUninstallLink),
      false,
      'legacy standalone Start menu uninstall shortcut must be removed',
    );
    assert.equal(
      shell.shortcuts.some((s) => s.includes('卸载 Auriga DSH')),
      false,
      'shell.json must not retain standalone uninstall shortcut',
    );
    const links = [
      join(desktop, 'Auriga DSH.lnk'),
      join(startMenu, 'Auriga DSH.lnk'),
    ];
    const expectedLauncher = join(installDir, 'bin', 'AurigaDesktop.exe');
    for (const path of links) {
      const targetCheck = spawnSync(helper, ['shortcut-get', path], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 10000,
      });
      assert.equal(
        targetCheck.status,
        0,
        targetCheck.stderr || String(targetCheck.error),
      );
      assert.equal(targetCheck.stdout.trim(), expectedLauncher);
    }
    const checkIcons = (fallback = false, expectedLinks = links) => {
      const bytes = readFileSync(join(launcherDir, 'auriga.ico'));
      const icon = join(
        installDir,
        'bin',
        fallback
          ? 'auriga.ico'
          : `auriga-icon-${createHash('sha256').update(bytes).digest('hex')}.ico`,
      );
      assert.deepEqual(readFileSync(icon), bytes);
      for (const path of expectedLinks) {
        const inspected = spawnSync(helper, ['shortcut-get-icon', path], {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 10000,
        });
        assert.equal(
          inspected.status,
          0,
          inspected.stderr || String(inspected.error),
        );
        assert.equal(inspected.stdout.trim(), `${icon},0`);
      }
      return icon;
    };
    const oldIcon = checkIcons();
    // Change the ICO bytes without changing its source filename.
    appendFileSync(join(launcherDir, 'auriga.ico'), 'updated icon fixture');
    const updated = install('1.1.0-clm');
    assert.equal(updated.status, 0, updated.stdout + updated.stderr);
    const newIcon = checkIcons();
    assert.notEqual(newIcon, oldIcon);
    assert.ok(existsSync(oldIcon));
    const sameIcon = install('1.2.0-clm');
    assert.equal(sameIcon.status, 0, sameIcon.stdout + sameIcon.stderr);
    assert.equal(
      checkIcons(),
      newIcon,
      'identical image keeps the same icon path',
    );
    // A stale directory occupying the cached path must not prevent shell integration.
    appendFileSync(join(launcherDir, 'auriga.ico'), 'blocked cache fixture');
    const blockedHash = createHash('sha256')
      .update(readFileSync(join(launcherDir, 'auriga.ico')))
      .digest('hex');
    mkdirSync(join(installDir, 'bin', `auriga-icon-${blockedHash}.ico`));
    const fallback = install('1.3.0-clm');
    assert.equal(fallback.status, 0, fallback.stdout + fallback.stderr);
    assert.equal(checkIcons(true), join(installDir, 'bin', 'auriga.ico'));
    // No recreation requested. The existing Start and desktop links must
    // still follow the upgrade, even with unreadable registration data.
    writeFileSync(join(installDir, 'shell.json'), '{');
    appendFileSync(join(launcherDir, 'auriga.ico'), 'next release');
    const repair = install('1.4.0-clm', { noShortcuts: true });
    assert.equal(repair.status, 0, repair.stdout + repair.stderr);
    checkIcons();

    const inventory = join(installDir, 'shell.json');
    const [deskLink, menuLink] = links;
    const registered = () =>
      JSON.parse(readFileSync(inventory, 'utf8').replace(/^\uFEFF/, ''))
        .shortcuts;
    assert.deepEqual(registered().sort(), [...links].sort());
    await t.test(
      'CLM preserves a missing desktop entry unless explicitly requested',
      () => {
        unlinkSync(deskLink);
        for (const [version, raw] of [
          ['1.5.0-clm', '{'],
          ['1.6.0-clm', '{"shortcuts":[null,12]}'],
        ]) {
          writeFileSync(inventory, raw);
          const result = install(version);
          assert.equal(result.status, 0, result.stdout + result.stderr);
          assert.equal(existsSync(deskLink), false);
          checkIcons(false, [menuLink]);
        }
        writeFileSync(inventory, '{}');
        const restored = install('1.7.0-clm', { restoreDesktop: true });
        assert.equal(restored.status, 0, restored.stdout + restored.stderr);
        checkIcons();
      },
    );

    await t.test(
      'native setup repairs damaged inventory and command-line-only directories on upgrade',
      () => {
        const setup = join(base, 'setup.exe');
        compileStub(setup);
        const env = {
          ...process.env,
          TEST_STAGE: stage,
          TEST_SETUP: setup,
          TEST_INSTALL_DIR: installDir,
          TEST_DATA_HOME: dataHome,
          TEST_MENU: startMenu,
          TEST_DESKTOP: desktop,
          TEST_REG_KEY: regKey,
        };
        delete env.AURIGA_START_MENU_DIR;
        delete env.AURIGA_DESKTOP_DIR;
        const native = (version, skipCreation) => {
          writeFileSync(inventory, '{');
          appendFileSync(join(launcherDir, 'auriga.ico'), version);
          const result = spawnSync(
            join(
              process.env.SystemRoot,
              'SysWOW64/WindowsPowerShell/v1.0/powershell.exe',
            ),
            [
              '-NoProfile',
              '-NonInteractive',
              '-Command',
              `
            $ErrorActionPreference='Stop'
            $setup = [Reflection.Assembly]::LoadFile($env:TEST_SETUP).GetType('Setup')
            $setup::ConfigurePaths()
            $options = @('-InstallDir',$env:TEST_INSTALL_DIR,'-DataHome',$env:TEST_DATA_HOME,
              '-StartMenuDir',$env:TEST_MENU,'-DesktopDir',$env:TEST_DESKTOP,'-RegistryKey',$env:TEST_REG_KEY)
            if ($env:TEST_SKIP_CREATION -eq '1') { $options += '-NoShortcuts' }
            $log = [Action[string]]{ param($line) [Console]::WriteLine($line) }
            exit $setup::RunNativeInstall($env:TEST_STAGE,[string[]]$options,$env:TEST_STAGE,$log,$null)
          `,
            ],
            {
              env: {
                ...env,
                TEST_VERSION: version,
                TEST_SKIP_CREATION: skipCreation ? '1' : '0',
              },
              encoding: 'utf8',
              windowsHide: true,
              timeout: 30000,
            },
          );
          assert.equal(result.status, 0, result.stdout + result.stderr);
          assert.equal(
            JSON.parse(readFileSync(join(installDir, 'install.json'), 'utf8'))
              .current,
            version,
          );
        };
        unlinkSync(deskLink);
        native('1.8.0-native', false);
        assert.equal(existsSync(deskLink), false);
        checkIcons(false, [menuLink]);
        const other = spawnSync(
          helper,
          [
            'shortcut-save',
            deskLink,
            process.execPath,
            base,
            'Foreign',
            oldIcon,
          ],
          {
            encoding: 'utf8',
            windowsHide: true,
            timeout: 10000,
          },
        );
        assert.equal(other.status, 0, other.stderr);
        const unchanged = readFileSync(deskLink);
        native('1.9.0-native', true);
        checkIcons(false, [menuLink]);
        assert.deepEqual(registered(), [menuLink]);
        assert.deepEqual(readFileSync(deskLink), unchanged);
      },
    );
  },
);
