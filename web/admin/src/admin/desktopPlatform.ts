export const platforms = {
  'win-x64': 'Windows x64',
  'linux-x64': 'Linux x64',
} as const;

export function registeredTarget(platform: string) {
  switch (platform.toLowerCase()) {
    case 'win-x64':
    case 'win32/x64':
    case 'windows/amd64':
      return 'win-x64';
    case 'linux-x64':
    case 'linux/x64':
    case 'linux/amd64':
      return 'linux-x64';
  }
}

export function platformDisplay(raw?: string, fallback = '—') {
  const value = raw?.trim();
  if (!value) return fallback;
  const target = registeredTarget(value);
  return target ? platforms[target] : value;
}
