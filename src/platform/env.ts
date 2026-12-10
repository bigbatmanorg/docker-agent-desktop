import { os } from '@neutralinojs/lib';

/** Value of an environment variable of the app process, or '' when unset. */
export async function getEnv(name: string): Promise<string> {
  try {
    return (await os.getEnv(name)) ?? '';
  } catch {
    return '';
  }
}

export function platformKey(): 'linux_x64' | 'win_x64' {
  return window.NL_OS === 'Windows' ? 'win_x64' : 'linux_x64';
}

export const appVersion = (): string => window.NL_APPVERSION;
export const hostPid = (): number => Number(window.NL_PID);
