import { spawn } from 'node:child_process';
import { BRAND_NAME } from './brand.mjs';

const question =
  '启用共享技能需要重启 DSH，当前会话将断开。现在重启吗？选择稍后可继续使用当前会话，准备好后请退出并重新打开 Auriga。';

// Only a positive result from an interactive desktop dialog is consent. No
// stdin/TTY fallback (tray stdin is a control channel). Never block the guardian.
export function confirmActivationRestart(
  { signal },
  platform = process.platform,
  launch = spawn,
) {
  let exe, args;
  if (platform === 'win32') {
    exe = 'powershell.exe';
    args = [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$ErrorActionPreference='Stop';try {$w=New-Object -ComObject WScript.Shell; if ($w.Popup('${question} 选“是”立即重启；选“否”稍后重启。',60,'${BRAND_NAME}',292) -eq 6) {exit 0}} catch {}; exit 1`,
    ];
  } else if (platform === 'linux') {
    exe = 'zenity';
    args = [
      '--question',
      '--default-cancel',
      '--timeout=60',
      '--title',
      BRAND_NAME,
      '--text',
      question,
      '--ok-label=立即重启',
      '--cancel-label=稍后重启',
    ];
  } else return false;
  return new Promise((resolve) => {
    const child = launch(exe, args, {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 65000,
      signal,
    });
    child.once('error', () => resolve(false));
    child.once('exit', (code) => resolve(code === 0 && !signal.aborted));
  });
}
