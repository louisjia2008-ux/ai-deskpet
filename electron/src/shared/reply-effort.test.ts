import { expect, it } from 'vitest';
import type { ProviderConfig } from './contracts';
import { LOCAL_ENGINE_ID, LOCAL_ENGINE_URL } from './local-engine';
import { effortLevels, parseEffort, wireEffort } from './reply-effort';
const service = (kind: ProviderConfig['kind'], baseUrl = 'http://127.0.0.1:11434') => ({ id: 'x', kind, baseUrl });
it('offers only levels the service is known to accept, and sends nothing else', () => {
  expect(effortLevels(service('ollama'), 'qwen3.8:27b')).toEqual(['auto', 'off']);
  const engine = { id: LOCAL_ENGINE_ID, kind: 'lm-studio', baseUrl: LOCAL_ENGINE_URL } as Parameters<typeof effortLevels>[0];
  expect(effortLevels(engine, 'Qwen4-35B-A3B-Uncensored-Heretic-v3')).toEqual(['auto', 'off', 'low', 'high']);
  expect(effortLevels(engine, 'some-other-model')).toEqual(['auto', 'off']);
  expect(['off', 'low', 'high'].map(level => wireEffort({ wechat: level as 'off' }, 'wechat', engine, 'Qwen4-35B-A3B'))).toEqual(['none', 'low', 'xhigh']);
  expect(effortLevels(service('openai', 'https://relay.example/v1'), 'gpt-6.3-sol')).toEqual(['auto']);
  expect(effortLevels(service('openai', 'https://api.openai.com/v1'), 'gpt-5-pro')).toEqual(['auto']);
  expect(effortLevels(service('ollama'), 'gpt-oss:20b')).toEqual(['auto', 'low', 'medium', 'high']);
  expect(effortLevels(service('openai', 'https://api.openai.com/v1'), 'gpt-6.3-sol')).toEqual(['auto', 'low', 'medium', 'high']);
  expect(effortLevels(service('openai', 'https://api.openai.com/v1'), 'gpt-4o')).toEqual(['auto']);
  expect(wireEffort({ wechat: 'off' }, 'wechat', service('ollama'), 'qwen3.8:27b')).toBe('none');
  expect(wireEffort({ wechat: 'medium' }, 'wechat', service('ollama'), 'qwen3.8:27b')).toBeUndefined();
  expect(wireEffort({ wechat: 'high' }, 'desktop', service('ollama'), 'qwen3.8:27b')).toBeUndefined();
  expect(wireEffort(undefined, 'desktop', service('ollama'), 'qwen3.8:27b')).toBeUndefined();
});
it('understands both languages', () => {
  expect(['高', 'HIGH', '不思考', '自动', 'mid', '很多'].map(parseEffort)).toEqual(['high', 'high', 'off', 'auto', 'medium', null]);
});
