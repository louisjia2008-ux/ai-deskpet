import { expect, it } from 'vitest';
import type { ProviderConfig } from './contracts';
import { effortLevels, parseEffort, wireEffort } from './reply-effort';
const service = (kind: ProviderConfig['kind'], baseUrl = 'http://127.0.0.1:11434') => ({ id: 'x', kind, baseUrl });
it('offers only levels the service is known to accept, and sends nothing else', () => {
  expect(effortLevels(service('ollama'), 'qwen3.8:27b')).toEqual(['auto', 'off', 'high']);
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
