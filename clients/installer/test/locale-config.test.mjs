import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  extractLocalePreference,
  mergeLocalePatch,
  normalizeLocale,
  readDshLocalePreference,
  resolveDesktopLocale,
  writeDshLocalePreference,
} from '../runtime/locale-config.mjs';
import { compileStub, compileTray } from '../scripts/make-exe.mjs';
import { tempBase } from './helpers.mjs';

const windows = process.platform === 'win32';
const here = fileURLToPath(new URL('.', import.meta.url));
const icon = resolve(here, '../../../assets/brand/auriga-dsh.ico');

test('normalizeLocale normalizes zh/en variants and rejects unsupported tags', () => {
  assert.equal(normalizeLocale('zh'), 'zh');
  assert.equal(normalizeLocale('zh-CN'), 'zh');
  assert.equal(normalizeLocale('zh_Hans'), 'zh');
  assert.equal(normalizeLocale('EN'), 'en');
  assert.equal(normalizeLocale('en-US'), 'en');
  assert.equal(normalizeLocale('  en_GB  '), 'en');
  assert.equal(normalizeLocale('fr-FR'), null);
  assert.equal(normalizeLocale(''), null);
  assert.equal(normalizeLocale(null), null);
});

test('mergeLocalePatch creates, updates in-place, and preserves unrelated !!js entries', () => {
  const fromEmpty = mergeLocalePatch('', null, 'en');
  assert.equal(fromEmpty, '- id: locale\n  config:\n    preference: en\n');

  const fromEmptyArray = mergeLocalePatch('[]\n', null, 'zh');
  assert.equal(fromEmptyArray, '- id: locale\n  config:\n    preference: zh\n');

  const withJs = [
    '- id: auriga-shared-skills',
    '  config:',
    '    dir: !!js process.exit(99)',
    '',
  ].join('\n');
  const appended = mergeLocalePatch(withJs, null, 'en');
  assert.ok(appended.includes('!!js process.exit(99)'));
  assert.equal(extractLocalePreference(appended), 'en');

  // Idempotent when already matching.
  assert.equal(mergeLocalePatch(appended, null, 'en'), appended);

  // Updates existing locale entry in-place without duplicating `- id: locale`.
  const switched = mergeLocalePatch(appended, null, 'zh');
  assert.equal(extractLocalePreference(switched), 'zh');
  assert.equal((switched.match(/- id: locale/g) ?? []).length, 1);
  assert.ok(switched.includes('!!js process.exit(99)'));

  // JSON array patches are updated cleanly.
  const jsonPatch = JSON.stringify([
    { id: 'default-model', config: { provider: 'auriga' } },
  ]);
  const jsonUpdated = mergeLocalePatch(jsonPatch, null, 'en');
  assert.deepEqual(JSON.parse(jsonUpdated), [
    { id: 'default-model', config: { provider: 'auriga' } },
    { id: 'locale', config: { preference: 'en' } },
  ]);
  const jsonSwitched = mergeLocalePatch(jsonUpdated, null, 'zh');
  assert.deepEqual(JSON.parse(jsonSwitched), [
    { id: 'default-model', config: { provider: 'auriga' } },
    { id: 'locale', config: { preference: 'zh' } },
  ]);

  // FM-3: outer `preference:` before `config:` must not be clobbered.
  const outerPref = [
    '- id: locale',
    '  preference: outer-value',
    '  config:',
    '    preference: en',
    '',
  ].join('\n');
  const outerUpdated = mergeLocalePatch(outerPref, null, 'zh');
  assert.ok(outerUpdated.includes('  preference: outer-value\n'));
  assert.equal(extractLocalePreference(outerUpdated), 'zh');

  // FM-3: multi-key inline config and empty inline config update in place.
  const multiInline =
    '- id: locale\n  config: { fallback: zh, preference: en }\n';
  const multiUpdated = mergeLocalePatch(multiInline, null, 'zh');
  assert.equal((multiUpdated.match(/- id: locale/g) ?? []).length, 1);
  assert.equal(extractLocalePreference(multiUpdated), 'zh');
  assert.ok(multiUpdated.includes('fallback: zh'));

  const emptyInline = '- id: locale\n  config: {}\n';
  const emptyUpdated = mergeLocalePatch(emptyInline, null, 'en');
  assert.equal((emptyUpdated.match(/- id: locale/g) ?? []).length, 1);
  assert.equal(extractLocalePreference(emptyUpdated), 'en');

  // FM-3: YAML document-end marker `...` keeps new entry before `...`.
  const withDocEnd = '- id: other\n  config: {}\n...\n';
  const beforeEnd = mergeLocalePatch(withDocEnd, null, 'en');
  assert.ok(beforeEnd.indexOf('- id: locale') < beforeEnd.indexOf('...'));
  assert.equal(extractLocalePreference(beforeEnd), 'en');

  // HM-1: `config:` appearing before `id: locale` and CRLF line endings.
  const reversedKeys = '- config:\r\n    preference: en\r\n  id: locale\r\n';
  assert.equal(extractLocalePreference(reversedKeys), 'en');
  const reversedUpdated = mergeLocalePatch(reversedKeys, null, 'zh');
  assert.equal(extractLocalePreference(reversedUpdated), 'zh');
  assert.ok(reversedUpdated.includes('\r\n'));

  // FM-3: post-merge parse verification rejects broken merge results.
  assert.throws(
    () =>
      mergeLocalePatch(
        '- id: other\n',
        (src) => (src.includes('locale') ? [] : [{ id: 'other' }]),
        'en',
      ),
    /failed verification/,
  );
});

test('writeDshLocalePreference and resolveDesktopLocale round-trip via $DSH_HOME/cordis.patch.yml', (t) => {
  const dataHome = join(tempBase(t), 'home');
  mkdirSync(dataHome, { recursive: true });
  assert.equal(readDshLocalePreference(dataHome), null);
  assert.equal(
    resolveDesktopLocale({ dataHome, fallbackLocale: 'zh-CN' }),
    'zh',
  );
  assert.equal(
    resolveDesktopLocale({ dataHome, fallbackLocale: 'en-US' }),
    'en',
  );

  assert.equal(writeDshLocalePreference(dataHome, null, 'en'), true);
  assert.ok(existsSync(join(dataHome, 'cordis.patch.yml')));
  assert.equal(readDshLocalePreference(dataHome), 'en');
  // Stored DSH preference overrides fallback OS locale.
  assert.equal(
    resolveDesktopLocale({ dataHome, fallbackLocale: 'zh-CN' }),
    'en',
  );
  // Writing same locale is a no-op.
  assert.equal(writeDshLocalePreference(dataHome, null, 'en-US'), false);

  // Switching back to zh updates file in-place.
  assert.equal(writeDshLocalePreference(dataHome, null, 'zh'), true);
  assert.equal(readDshLocalePreference(dataHome), 'zh');
  assert.match(
    readFileSync(join(dataHome, 'cordis.patch.yml'), 'utf8'),
    /preference: zh/,
  );
});

test(
  'compiled Stub.cs and Tray.cs read DSH locale.preference and localize UI text',
  { skip: !windows, timeout: 120000 },
  (t) => {
    const base = tempBase(t);
    const stubExe = join(base, 'stub.exe');
    const trayExe = join(base, 'tray', 'AurigaDesktop.exe');
    compileStub(stubExe, icon);
    compileTray(trayExe, icon);

    const root = join(base, 'install-root');
    const dataHome = join(base, 'data-home');
    mkdirSync(root, { recursive: true });
    mkdirSync(dataHome, { recursive: true });
    writeFileSync(
      join(root, 'install.json'),
      JSON.stringify({ current: 'v1', dataHome }),
    );
    writeFileSync(
      join(dataHome, 'cordis.patch.yml'),
      '- id: locale\n  config:\n    preference: en\n',
    );

    const shell = join(
      process.env.SystemRoot ?? 'C:\\Windows',
      'SysWOW64',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    );
    const probe = spawnSync(
      shell,
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `
        $ErrorActionPreference='Stop'
        $stubAsm = [Reflection.Assembly]::LoadFrom($env:TEST_STUB_EXE)
        $setup = $stubAsm.GetType('Setup')
        $extract = $setup.GetMethod('ExtractLocaleFromPatch')
        if ($extract.Invoke($null, @("- id: locale\`n  config:\`n    preference: en\`n")) -ne 'en') { throw 'stub yaml en failed' }
        if ($extract.Invoke($null, @("- config:\`n    preference: en\`n  id: locale\`n")) -ne 'en') { throw 'stub reversed yaml en failed' }
        if ($extract.Invoke($null, @('[{"id":"locale","config":{"preference":"zh-CN"}}]')) -ne 'zh') { throw 'stub json zh failed' }
        $normSilent = $setup.GetMethod('NormalizeSilentLanguageArgs')
        $silentArgs = $normSilent.Invoke($null, @(,[string[]]@('--lang=en', '-NoAutostart')))
        if (($silentArgs -join ' ') -ne '-NoAutostart -Locale en') { throw "silent lang normalize failed: $($silentArgs -join ' ')" }
        $hasOverride = $setup.GetMethod('HasExplicitLanguageOverride')
        if (-not $hasOverride.Invoke($null, @(,[string[]]@('--lang=invalid', '/LANG=en')))) { throw 'HasExplicitLanguageOverride skipped valid arg' }
        $pickerType = $stubAsm.GetType('LanguagePickerDialog')
        $picker = [Activator]::CreateInstance($pickerType, @($true))
        if (-not $picker.UseEnglish) { throw 'picker initial en failed' }
        $picker.Dispose()

        $trayAsm = [Reflection.Assembly]::LoadFrom($env:TEST_TRAY_EXE)
        $desktop = $trayAsm.GetType('Desktop')
        $desktop.GetMethod('RefreshLocale').Invoke($null, @($env:TEST_ROOT))
        $enPlatform = $desktop.GetMethod('PlatformText').Invoke($null, @('authenticated', $null))
        if ($enPlatform -notmatch 'Platform connected') { throw "expected en platform text, got: $enPlatform" }

        [IO.File]::WriteAllText((Join-Path $env:TEST_DATA_HOME 'cordis.patch.yml'), "- config:\`n    preference: zh\`n  id: locale\`n")
        $desktop.GetMethod('RefreshLocale').Invoke($null, @($env:TEST_ROOT))
        $zhPlatform = $desktop.GetMethod('PlatformText').Invoke($null, @('authenticated', $null))
        if ($zhPlatform -notmatch '平台已连接') { throw "expected zh platform text, got: $zhPlatform" }
        'OK'
      `,
      ],
      {
        env: {
          ...process.env,
          TEST_STUB_EXE: stubExe,
          TEST_TRAY_EXE: trayExe,
          TEST_ROOT: root,
          TEST_DATA_HOME: dataHome,
        },
        encoding: 'utf8',
        windowsHide: true,
        timeout: 60000,
      },
    );
    assert.equal(probe.status, 0, probe.stdout + probe.stderr);
    assert.equal(probe.stdout.trim(), 'OK');
  },
);
