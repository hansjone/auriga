/**
 * Wrap a built package directory into one self-extracting setup .exe.
 *
 * The stub (windows/sfx/Stub.cs) is compiled with the C# compiler that ships
 * with Windows (.NET Framework 4, no extra install, free); the package zip is
 * appended to it with a small trailer. The exe unpacks to a temp directory,
 * runs install.ps1 (arguments are forwarded) and cleans up.
 *
 *   node scripts/make-exe.mjs --stage <package dir> --out <exe path>
 *   node scripts/make-exe.mjs --helper-x86 <diagnostic output directory>
 * The latter only builds a separate comparison helper; it never stages a package.
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  openSync,
  closeSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkBrandManifest,
  defaultIcon,
  inverseIcon,
} from '../../../assets/brand/index.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const windowsRoot = process.env.SystemRoot ?? 'C:\\Windows';
const TAR = join(windowsRoot, 'System32', 'tar.exe');
const CSC = join(
  windowsRoot,
  'Microsoft.NET',
  'Framework64',
  'v4.0.30319',
  'csc.exe',
);
const MAGIC_V2 = 'AURZIP02';
const DEFAULT_VERSION = '0.2.0';

function escapeCsString(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r|\n/g, ' ')
    .trim();
}

export function normalizeAssemblyVersion(version) {
  const raw = String(version ?? '').trim();
  const match = raw.match(/^v?(\d+)\.(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!match) return `${DEFAULT_VERSION}.0`;
  const parts = [match[1], match[2], match[3] ?? '0', match[4] ?? '0'].map(
    (n) => {
      const parsed = Number.parseInt(n, 10);
      return Number.isFinite(parsed) && parsed >= 0 && parsed <= 65535
        ? parsed
        : 0;
    },
  );
  return parts.join('.');
}

function withAssemblyInfo({ title, description, version }, fn) {
  const infoVersion = String(version ?? '').trim() || DEFAULT_VERSION;
  const numericVersion = normalizeAssemblyVersion(infoVersion);
  const dir = join(tmpdir(), `auriga-csc-meta-${randomUUID()}`);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'AssemblyInfo.cs');
  const content = [
    'using System.Reflection;',
    'using System.Runtime.InteropServices;',
    '',
    `[assembly: AssemblyTitle("${escapeCsString(title)}")]`,
    `[assembly: AssemblyDescription("${escapeCsString(description)}")]`,
    '[assembly: AssemblyCompany("Auriga")]',
    '[assembly: AssemblyProduct("Auriga DSH")]',
    '[assembly: AssemblyCopyright("Copyright (C) Auriga Contributors")]',
    '[assembly: ComVisible(false)]',
    `[assembly: AssemblyVersion("${numericVersion}")]`,
    `[assembly: AssemblyFileVersion("${numericVersion}")]`,
    `[assembly: AssemblyInformationalVersion("${escapeCsString(infoVersion)}")]`,
    '',
  ].join('\r\n');
  writeFileSync(file, content, 'utf8');
  try {
    return fn(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The Windows shell only accepts one static executable icon. The wizard
// and tray can additionally choose a light mark at runtime. A custom icon
// still owns every surface when supplied by the packager.
function themedIconArgs(icon) {
  if (!icon) return [];
  const args = [`/win32icon:${icon}`];
  if (resolve(icon) === defaultIcon.windows) {
    args.push(`/resource:${inverseIcon.windows},Auriga.White.ico`);
  }
  return args;
}

export function compileStub(output, icon = defaultIcon.windows, options = {}) {
  if (!existsSync(CSC)) throw new Error(`C# compiler not found: ${CSC}`);
  const source = join(here, '..', 'windows', 'sfx', 'Stub.cs');
  const manifest =
    options.manifest ?? join(here, '../windows/sfx/app.manifest');
  return withAssemblyInfo(
    {
      title: 'Auriga DSH Setup',
      description: 'Auriga DSH Desktop Installer',
      version: options.version,
    },
    (assemblyInfo) => {
      const result = spawnSync(
        CSC,
        [
          '/nologo',
          '/codepage:65001',
          '/target:winexe',
          '/platform:x86',
          '/optimize+',
          '/debug-',
          '/r:System.Windows.Forms.dll',
          '/r:System.Drawing.dll',
          '/r:System.IO.Compression.dll',
          '/r:System.IO.Compression.FileSystem.dll',
          '/r:System.Web.Extensions.dll',
          `/win32manifest:${manifest}`,
          ...themedIconArgs(icon),
          `/out:${output}`,
          assemblyInfo,
          source,
        ],
        { encoding: 'utf8' },
      );
      if (result.status !== 0)
        throw new Error(`csc failed: ${result.stdout}${result.stderr}`);
    },
  );
}

/** The tray app (windows/tray/Tray.cs): Start menu target, DSH owner, updates, uninstall UI. */
export function compileTray(output, icon = defaultIcon.windows, options = {}) {
  if (!existsSync(CSC)) throw new Error(`C# compiler not found: ${CSC}`);
  mkdirSync(dirname(output), { recursive: true });
  return withAssemblyInfo(
    {
      title: 'AurigaDesktop',
      description: 'Auriga DSH Desktop Launcher',
      version: options.version,
    },
    (assemblyInfo) => {
      const result = spawnSync(
        CSC,
        [
          '/nologo',
          '/codepage:65001',
          '/target:winexe',
          '/platform:x86',
          '/optimize+',
          '/debug-',
          '/r:System.Windows.Forms.dll',
          '/r:System.Drawing.dll',
          '/r:System.Web.Extensions.dll',
          `/win32manifest:${join(here, '../windows/tray/app.manifest')}`,
          ...themedIconArgs(icon),
          `/out:${output}`,
          assemblyInfo,
          join(here, '..', 'windows', 'tray', 'Tray.cs'),
          join(here, '..', 'windows', 'launcher', 'DesktopShortcut.cs'),
        ],
        { encoding: 'utf8' },
      );
      if (result.status !== 0)
        throw new Error(`csc failed: ${result.stdout}${result.stderr}`);
      return output;
    },
  );
}

/** Native Win32 launcher placed in bin\AurigaDesktop.exe: stable .exe shortcut target with embedded icon. */
export function compileLauncher(
  output,
  icon = defaultIcon.windows,
  options = {},
) {
  if (!existsSync(CSC)) throw new Error(`C# compiler not found: ${CSC}`);
  mkdirSync(dirname(output), { recursive: true });
  return withAssemblyInfo(
    {
      title: 'Auriga DSH',
      description: 'Auriga DSH',
      version: options.version,
    },
    (assemblyInfo) => {
      const result = spawnSync(
        CSC,
        [
          '/nologo',
          '/codepage:65001',
          '/target:winexe',
          '/platform:x86',
          '/optimize+',
          '/debug-',
          `/win32manifest:${join(here, '../windows/tray/app.manifest')}`,
          ...(icon ? [`/win32icon:${icon}`] : []),
          `/out:${output}`,
          assemblyInfo,
          join(here, '..', 'windows', 'tray', 'Launcher.cs'),
        ],
        { encoding: 'utf8' },
      );
      if (result.status !== 0)
        throw new Error(`csc failed: ${result.stdout}${result.stderr}`);
      return output;
    },
  );
}

/** Native Win32 helper (windows/helper/WinHelper.cs): fast NTFS/process/ACL ops without PowerShell cold starts. */
export function compileHelper(output, { x86 = false, version } = {}) {
  if (!existsSync(CSC)) throw new Error(`C# compiler not found: ${CSC}`);
  mkdirSync(dirname(output), { recursive: true });
  return withAssemblyInfo(
    {
      title: 'Auriga Windows Helper',
      description: 'Auriga DSH Windows System Helper',
      version,
    },
    (assemblyInfo) => {
      const result = spawnSync(
        CSC,
        [
          '/nologo',
          '/codepage:65001',
          '/target:exe',
          ...(x86 ? ['/platform:x86'] : []),
          '/optimize+',
          '/debug-',
          '/r:System.Web.Extensions.dll',
          '/r:System.Management.dll',
          `/out:${output}`,
          assemblyInfo,
          join(here, '..', 'windows', 'helper', 'WinHelper.cs'),
          join(here, '..', 'windows', 'launcher', 'DesktopShortcut.cs'),
        ],
        { encoding: 'utf8' },
      );
      if (result.status !== 0)
        throw new Error(`csc failed: ${result.stdout}${result.stderr}`);
      return output;
    },
  );
}

export function makeExe({ stage, out, icon, archive, manifest, version }) {
  checkBrandManifest();
  stage = resolve(stage);
  out = resolve(out);
  const work = `${out}.work`;
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  const zip = archive ? resolve(archive) : join(work, 'package.zip');
  const tar = archive
    ? { status: 0 }
    : spawnSync(TAR, ['-a', '-cf', zip, '-C', stage, '.'], {
        encoding: 'utf8',
      });
  if (tar.status !== 0) throw new Error(`zip failed: ${tar.stderr}`);
  rmSync(out, { force: true });
  compileStub(out, icon, { manifest, version });
  const trailer = Buffer.alloc(16);
  trailer.write(MAGIC_V2, 0, 'ascii');
  trailer.writeBigInt64LE(BigInt(statSync(zip).size), 8);
  // Keep packaging usable on 16 GiB field machines even for large DSH archives.
  // Hash the embedded ZIP while streaming it so setup can verify whole-archive
  // integrity in one sequential pass instead of hashing tens of thousands of files.
  const zipHash = createHash('sha256');
  const input = openSync(zip, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    for (;;) {
      const count = readSync(input, buffer, 0, buffer.length, null);
      if (!count) break;
      const chunk = buffer.subarray(0, count);
      zipHash.update(chunk);
      appendFileSync(out, chunk);
    }
  } finally {
    closeSync(input);
  }
  appendFileSync(out, Buffer.concat([zipHash.digest(), trailer]));
  rmSync(work, { recursive: true, force: true });
  return out;
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.includes('--helper-x86')) {
    if (
      args.length !== 2 ||
      args[0] !== '--helper-x86' ||
      !args[1] ||
      args[1].startsWith('--')
    )
      throw new Error(
        'Usage: make-exe.mjs --helper-x86 <diagnostic output directory>',
      );
    console.log(
      compileHelper(join(resolve(args[1]), 'auriga-win-helper-x86.exe'), {
        x86: true,
      }),
    );
  } else {
    const get = (k) => args[args.indexOf(`--${k}`) + 1];
    mkdirSync(dirname(resolve(get('out'))), { recursive: true });
    console.log(makeExe({ stage: get('stage'), out: get('out') }));
  }
}
