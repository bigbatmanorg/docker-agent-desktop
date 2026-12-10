// @vitest-environment jsdom
// Roadmap milestone 15: ChatGPT signs in instead of taking a key; providers without a catalog
// default model ask for one.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
vi.mock('@neutralinojs/lib', () => {
  const fail = new Proxy({}, { get: () => async () => { throw new Error('no native host in tests'); } });
  return { filesystem: fail, os: fail, app: fail, events: fail, init: () => {}, window: fail, computer: fail, clipboard: fail };
});
vi.mock('../src/platform/env.ts', async (orig) => ({ ...(await orig<typeof import('../src/platform/env.ts')>()), getEnv: async () => '' }));
const signedIn = { value: false };
let finishLogin: ((ok: boolean) => void) | null = null;
const ops = vi.hoisted(() => ({
  chatgptStatus: vi.fn(),
  chatgptLogout: vi.fn(),
  chatgptLogin: vi.fn(),
  chatgptModels: vi.fn(),
}));
vi.mock('../src/runtime/agent-ops.ts', async (orig) => ({ ...(await orig<typeof import('../src/runtime/agent-ops.ts')>()), ...ops }));
import { useChatGPTModels } from '../src/runtime/chatgpt-models.ts';
import type { KeyChanges, ProviderSettings } from '../src/runtime/providers.ts';
import { useAgents } from '../src/stores/agents.ts';
import { DEFAULT_SETTINGS, useSettings } from '../src/stores/settings.ts';
import { ConfirmHost } from '../src/ui/kit/confirm.tsx';
import { Providers } from '../src/ui/setup/Providers.tsx';

let onSave: ReturnType<typeof vi.fn<(next: ProviderSettings, keys: KeyChanges) => Promise<void>>>;
const withChatGPT: ProviderSettings = {
  providers: [{ id: 'openai', kind: 'catalog', keyVar: 'OPENAI_API_KEY' }, { id: 'chatgpt', kind: 'catalog', keyVar: null }],
  defaultModel: 'openai/gpt-5',
};

beforeEach(() => {
  // jsdom has no layout: Radix Select scrolls and captures the pointer.
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
  signedIn.value = false;
  onSave = vi.fn(async () => {});
  ops.chatgptStatus.mockImplementation(async (_b: string, dir: string) => {
    expect(dir.replace(/\\/g, '/')).toBe('/home/engine/config');
    return signedIn.value ? { signedIn: true, email: 'me@example.com', plan: 'plus' } : { signedIn: false };
  });
  ops.chatgptLogout.mockImplementation(async () => { signedIn.value = false; });
  // The account offers the 5.6 variants but not the catalog default `gpt-5.6`.
  ops.chatgptModels.mockReset();
  ops.chatgptModels.mockImplementation(async (_b: string, dir: string) => {
    expect(dir.replace(/\\/g, '/')).toBe('/home/engine/config');
    if (!signedIn.value) throw new Error('chatgpt: not signed in with a ChatGPT account');
    return [{ id: 'gpt-5.6-terra', name: 'GPT-5.6 Terra' }, { id: 'gpt-5.6-luna' }];
  });
  useChatGPTModels.getState().reset();
  ops.chatgptLogin.mockImplementation((_b: string, _d: string, onUrl: (u: string) => void) => {
    const done = new Promise((resolve, reject) => {
      finishLogin = (ok) => {
        if (ok) {
          signedIn.value = true;
          resolve({ signedIn: true, email: 'me@example.com', plan: 'plus' });
        } else reject(new Error('The sign-in was cancelled.'));
      };
    });
    setTimeout(() => onUrl('https://auth.openai.com/oauth/authorize?x=1'), 0);
    return { done, cancel: () => finishLogin?.(false) };
  });
  useAgents.setState({ app: { home: '/home', bridge: '/b', runtime: '/r' } });
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS, ...withChatGPT } });
});
afterEach(cleanup);

describe('ChatGPT provider', () => {
  test('the row shows the sign-in state, never a key state', async () => {
    signedIn.value = true;
    render(<Providers settings={withChatGPT} savedKeys={new Set()} onSave={onSave} />);
    await waitFor(() => expect(screen.getByLabelText('Provider chatgpt').textContent).toContain('signed in as me@example.com, plus plan'));
    expect(screen.getByLabelText('Provider chatgpt').textContent).not.toContain('key');
  });

  test('first run: choosing chatgpt shows Sign in instead of a key field; sign in, the plan\'s first model, save', async () => {
    render(<Providers settings={{ providers: [], defaultModel: null }} savedKeys={new Set()} onSave={onSave} />);
    fireEvent.click(screen.getByRole('button', { name: 'Choose ChatGPT' }));
    expect(screen.queryByLabelText(/API key/)).toBeNull();
    // No catalog guess before the sign-in: ChatGPT's models come from the account only.
    expect((screen.getByLabelText('Default model') as HTMLInputElement).value).toBe('');
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }));
    expect(await screen.findByText(/auth\.openai\.com\/oauth\/authorize/)).toBeTruthy();
    finishLogin!(true);
    await waitFor(() => expect(screen.getByLabelText('ChatGPT sign-in').textContent).toContain('signed in as me@example.com'));
    // The catalog default is replaced by the first model the account offers.
    await waitFor(() => expect((screen.getByLabelText('Default model') as HTMLInputElement).value).toBe('gpt-5.6-terra'));
    expect(screen.getByLabelText('ChatGPT sign-in').textContent).toContain('Models of your plan: gpt-5.6-terra, gpt-5.6-luna');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(
      { providers: [{ id: 'chatgpt', kind: 'catalog', keyVar: null }], defaultModel: 'chatgpt/gpt-5.6-terra' },
      { set: [], remove: ['CHATGPT_OAUTH_TOKEN'] },
    ));
  });

  test('Cancel stops a running sign-in and shows why', async () => {
    render(<Providers settings={withChatGPT} savedKeys={new Set()} onSave={onSave} />);
    fireEvent.click(screen.getByLabelText('Edit chatgpt'));
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel sign-in' }));
    expect((await screen.findByRole('alert')).textContent).toContain('cancelled');
    expect(await screen.findByRole('button', { name: 'Sign in with ChatGPT' })).toBeTruthy();
  });

  test('Sign out in the edit form', async () => {
    signedIn.value = true;
    render(<Providers settings={withChatGPT} savedKeys={new Set()} onSave={onSave} />);
    fireEvent.click(screen.getByLabelText('Edit chatgpt'));
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(ops.chatgptLogout).toHaveBeenCalled());
    expect(await screen.findByRole('button', { name: 'Sign in with ChatGPT' })).toBeTruthy();
  });

  test('removing the provider signs out', async () => {
    signedIn.value = true;
    render(<><Providers settings={withChatGPT} savedKeys={new Set()} onSave={onSave} /><ConfirmHost /></>);
    fireEvent.click(screen.getByLabelText('Remove chatgpt'));
    expect((await screen.findByText(/You are signed out of ChatGPT/))).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    await waitFor(() => expect(ops.chatgptLogout).toHaveBeenCalled());
  });

  test('a provider without a catalog default model asks for the model', async () => {
    render(<Providers settings={{ providers: [], defaultModel: null }} savedKeys={new Set()} onSave={onSave} />);
    fireEvent.click(screen.getByRole('button', { name: 'Choose xAI' }));
    expect((screen.getByLabelText('Default model') as HTMLInputElement).value).toBe('');
    fireEvent.change(screen.getByLabelText(/API key/), { target: { value: 'xai-test' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Enter the default model');
    fireEvent.change(screen.getByLabelText('Default model'), { target: { value: 'grok-5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(
      { providers: [{ id: 'xai', kind: 'catalog', keyVar: 'XAI_API_KEY' }], defaultModel: 'xai/grok-5' },
      { set: [{ name: 'XAI_API_KEY', value: 'xai-test' }], remove: [] },
    ));
  });

  test('a saved default the plan does not offer is pointed out; the default-model menu lists the plan\'s models', async () => {
    signedIn.value = true;
    const s: ProviderSettings = { providers: [{ id: 'chatgpt', kind: 'catalog', keyVar: null }], defaultModel: 'chatgpt/gpt-5.6' };
    useSettings.setState({ settings: { ...DEFAULT_SETTINGS, ...s } });
    render(<Providers settings={s} savedKeys={new Set()} onSave={onSave} />);
    fireEvent.click(screen.getByLabelText('Edit chatgpt'));
    expect((await screen.findByRole('alert')).textContent).toContain('does not offer the default model gpt-5.6');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Default model' }));
    const menu = screen.getByRole('group', { name: 'Choose the default model' });
    await waitFor(() => expect(menu.textContent).toContain('chatgpt/gpt-5.6-terra'));
    expect(menu.textContent).toContain('chatgpt/gpt-5.6-luna');
    // The refused catalog default is no longer offered under ChatGPT (it stays under "Other" as the current choice).
    expect(within(menu).getByRole('group', { name: 'chatgpt' }).textContent).not.toMatch(/chatgpt\/gpt-5\.6(?!-)/);
    fireEvent.click(screen.getByText('chatgpt/gpt-5.6-luna'));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ ...s, defaultModel: 'chatgpt/gpt-5.6-luna' }, { set: [], remove: [] }));
    expect(ops.chatgptModels).toHaveBeenCalledTimes(1);
  });

  test('a failed model list keeps the catalog default and says why', async () => {
    signedIn.value = true;
    ops.chatgptModels.mockRejectedValue(new Error('ChatGPT refused the model list (HTTP 403)'));
    render(<Providers settings={withChatGPT} savedKeys={new Set()} onSave={onSave} />);
    fireEvent.click(screen.getByLabelText('Edit chatgpt'));
    await waitFor(() => expect(screen.getByLabelText('ChatGPT sign-in').textContent).toContain("Couldn't list the models of your plan: ChatGPT refused the model list (HTTP 403)"));
  });

  test('the refused default is replaced with one click by the plan\'s first model', async () => {
    signedIn.value = true;
    const s: ProviderSettings = { providers: [{ id: 'chatgpt', kind: 'catalog', keyVar: null }], defaultModel: 'chatgpt/gpt-5.6' };
    useSettings.setState({ settings: { ...DEFAULT_SETTINGS, ...s } });
    render(<Providers settings={s} savedKeys={new Set()} onSave={onSave} />);
    fireEvent.click(screen.getByLabelText('Edit chatgpt'));
    fireEvent.click(await screen.findByRole('button', { name: 'Use gpt-5.6-terra' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ ...s, defaultModel: 'chatgpt/gpt-5.6-terra' }, { set: [], remove: [] }));
  });

  test('without a list the menu offers no ChatGPT model at all (no catalog guess)', async () => {
    signedIn.value = true;
    ops.chatgptModels.mockResolvedValue(null); // expired
    const s: ProviderSettings = { providers: [{ id: 'chatgpt', kind: 'catalog', keyVar: null }, { id: 'xai', kind: 'catalog', keyVar: 'XAI_API_KEY' }], defaultModel: 'xai/grok-5' };
    useSettings.setState({ settings: { ...DEFAULT_SETTINGS, ...s } });
    render(<Providers settings={s} savedKeys={new Set()} onSave={onSave} />);
    fireEvent.click(screen.getByRole('button', { name: 'Default model' }));
    const group = within(screen.getByRole('group', { name: 'Choose the default model' })).getByRole('group', { name: 'chatgpt' });
    await waitFor(() => expect(group.textContent).toContain('the sign-in has expired'));
    expect(group.textContent).not.toContain('chatgpt/');
  });
});

