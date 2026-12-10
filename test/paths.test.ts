import { afterEach, describe, expect, test } from 'vitest';
import { basename, canonicalFolder, appHomeFrom, dirname, isAbsolute, join, projectKey } from '../src/platform/paths.ts';
import { quotePath } from '../src/platform/shell.ts';

const g = globalThis as { NL_OS?: string };
const asLinux = () => (g.NL_OS = 'Linux');
const asWindows = () => (g.NL_OS = 'Windows');
afterEach(() => delete g.NL_OS);

describe('Linux paths', () => {
  test('join, dirname, basename, isAbsolute', () => {
    asLinux();
    expect(join('/home/u', '.docker-agent-desktop', 'agents/')).toBe('/home/u/.docker-agent-desktop/agents');
    expect(join('/a//b/', '/c')).toBe('/a/b/c');
    expect(dirname('/home/u/x.yaml')).toBe('/home/u');
    expect(dirname('/x')).toBe('/');
    expect(dirname('x')).toBe('.');
    expect(basename('/home/u/proj/')).toBe('proj');
    expect(isAbsolute('/a')).toBe(true);
    expect(isAbsolute('a/b')).toBe(false);
  });

  test('canonicalFolder', () => {
    asLinux();
    expect(canonicalFolder('/home/u/proj/')).toBe('/home/u/proj');
    expect(canonicalFolder('/home/u/./x/../proj')).toBe('/home/u/proj');
    expect(canonicalFolder('/')).toBe('/');
    expect(canonicalFolder('/a b/ünï')).toBe('/a b/ünï');
    expect(() => canonicalFolder('rel/x')).toThrow();
  });

  test('appHome', () => {
    asLinux();
    expect(appHomeFrom({ HOME: '/home/u' })).toBe('/home/u/.docker-agent-desktop');
    expect(appHomeFrom({ DOCKER_AGENT_DESKTOP_HOME: '/tmp/h/', HOME: '/home/u' })).toBe('/tmp/h');
    expect(() => appHomeFrom({})).toThrow();
  });

  test('projectKey', async () => {
    asLinux();
    const k = await projectKey('/home/u/My Project!/');
    expect(k).toMatch(/^my-project--[0-9a-f]{12}$/);
    expect(await projectKey('/home/u/My Project!')).toBe(k);
    expect(await projectKey('/home/u/my project!')).not.toBe(k); // case matters on Linux
    expect((await projectKey('/x/' + 'a'.repeat(60))).split('-')[0]).toHaveLength(40);
  });
});

describe('Windows paths', () => {
  test('join, dirname, basename, isAbsolute', () => {
    asWindows();
    expect(join('C:/Users/u', '.docker-agent-desktop', 'agents')).toBe('C:\\Users\\u\\.docker-agent-desktop\\agents');
    expect(dirname('C:\\Users\\u\\x.yaml')).toBe('C:\\Users\\u');
    expect(dirname('C:\\x')).toBe('C:\\');
    expect(basename('C:/Users/u/proj')).toBe('proj');
    expect(isAbsolute('C:\\a')).toBe(true);
    expect(isAbsolute('c:/a')).toBe(true);
    expect(isAbsolute('a\\b')).toBe(false);
  });

  test('canonicalFolder uses backslashes and no trailing separator', () => {
    asWindows();
    expect(canonicalFolder('C:/docker-agent-test/proj/')).toBe('C:\\docker-agent-test\\proj');
    expect(canonicalFolder('c:\\docker-agent-test\\.\\x\\..\\with space')).toBe('C:\\docker-agent-test\\with space');
    expect(canonicalFolder('C:/')).toBe('C:\\');
    expect(canonicalFolder('\\\\server\\share\\x')).toBe('\\\\server\\share\\x');
  });

  test('appHome', () => {
    asWindows();
    expect(appHomeFrom({ USERPROFILE: 'C:\\Users\\u' })).toBe('C:\\Users\\u\\.docker-agent-desktop');
    expect(appHomeFrom({ DOCKER_AGENT_DESKTOP_HOME: 'C:/docker-agent-test/home' })).toBe('C:\\docker-agent-test\\home');
  });

  test('projectKey ignores case and separator style', async () => {
    asWindows();
    const k = await projectKey('C:/docker-agent-test/Proj');
    expect(k).toMatch(/^proj-[0-9a-f]{12}$/);
    expect(await projectKey('c:\\DOCKER-AGENT-TEST\\proj\\')).toBe(k);
  });
});

describe('quotePath', () => {
  test('Linux', () => {
    expect(quotePath('/a b/c', false)).toBe("'/a b/c'");
    expect(() => quotePath("/it's", false)).toThrow();
    expect(() => quotePath('/a\nb', false)).toThrow();
  });
  test('Windows', () => {
    expect(quotePath('C:\\Program Files\\Docker Agent\\x.exe', true)).toBe('"C:\\Program Files\\Docker Agent\\x.exe"');
    expect(() => quotePath('C:\\a"b', true)).toThrow();
    expect(() => quotePath('C:\\%TEMP%\\x', true)).toThrow();
    expect(quotePath("C:\\it's", true)).toBe("\"C:\\it's\"");
  });
});

describe('Linux treats only / as a separator (B9)', () => {
  test('a backslash is part of a name', () => {
    asLinux();
    expect(canonicalFolder('/home/u/a\\b')).toBe('/home/u/a\\b');
    expect(join('/home/u', 'a\\b', 'c')).toBe('/home/u/a\\b/c');
    expect(basename('/home/u/a\\b')).toBe('a\\b');
    expect(dirname('/home/u/a\\b')).toBe('/home/u');
    expect(isAbsolute('\\x')).toBe(false);
  });
  test('the project key keeps a\\b and a/b apart', async () => {
    asLinux();
    expect(await projectKey('/home/u/a\\b')).not.toBe(await projectKey('/home/u/a/b'));
  });
  test('Windows still accepts both', () => {
    asWindows();
    expect(canonicalFolder('C:/Users/u\\proj/')).toBe('C:\\Users\\u\\proj');
  });
});
