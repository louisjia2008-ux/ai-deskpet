import { expect, it, vi } from 'vitest';
import { ToolRegistry } from '../runtime/tool-registry';
import { isLoginWalledPost, LOGIN_WALLED_POST, registerBuiltinTools } from './builtins';

const context = { runId: 'synthetic', taskId: 'synthetic', signal: new AbortController().signal };
const setup = (plugins?: { enabled: boolean; read: () => Promise<unknown> }) => {
  const read = vi.fn(async () => ({ url: 'https://example.com', contentType: 'text/plain', text: 'page' }));
  const registry = new ToolRegistry();
  registerBuiltinTools(registry, { workspace: {}, web: { read }, notify: vi.fn(), createTimer: vi.fn(), ...(plugins ? { webPlugins: plugins } : {}) } as unknown as Parameters<typeof registerBuiltinTools>[1]);
  return { tool: registry.get('web.read'), read };
};

it('recognises X and Twitter hosts only', () => {
  for (const url of ['https://x.com/a/status/1', 'https://mobile.twitter.com/a/status/1', 'https://twitter.com/a']) expect(isLoginWalledPost(url), url).toBe(true);
  for (const url of ['https://example.com/x.com', 'https://notx.com/a', 'https://xcom.example', 'not a url']) expect(isLoginWalledPost(url), url).toBe(false);
});

it('tells the model to ask for the text instead of fetching the X shell page', async () => {
  const { tool, read } = setup();
  expect(await tool.execute(tool.inputSchema.parse({ url: 'https://x.com/a/status/2132159151375876178?s=46' }), context)).toBe(LOGIN_WALLED_POST);
  expect(read).not.toHaveBeenCalled();
  await tool.execute(tool.inputSchema.parse({ url: 'https://example.com' }), context);
  expect(read).toHaveBeenCalledOnce();
});

it('lets a browser plugin try X first and falls back to the same hint when it fails', async () => {
  const ok = setup({ enabled: true, read: async () => ({ text: 'rendered post' }) });
  expect(await ok.tool.execute(ok.tool.inputSchema.parse({ url: 'https://x.com/a/status/1' }), context)).toEqual({ text: 'rendered post' });
  const failing = setup({ enabled: true, read: async () => { throw new Error('blocked'); } });
  expect(await failing.tool.execute(failing.tool.inputSchema.parse({ url: 'https://x.com/a/status/1' }), context)).toBe(LOGIN_WALLED_POST);
});
