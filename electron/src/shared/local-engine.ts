import { z } from 'zod';
import type { ProviderConfig } from './contracts';

/** Kept in its own file so an older build reading settings.json never meets an unknown key. */
export const localEngineSettingsSchema = z.object({
  /** A folder the owner chose, holding engine/llama-server and one GGUF model in model/. */
  dir: z.string().min(1).max(1_024).nullable(),
  /** Written only while it is off, so an older build still reads this file. */
  browser: z.literal(false).optional(),
}).strict();
export type LocalEngineSettings = z.infer<typeof localEngineSettingsSchema>;
export const defaultLocalEngineSettings = (): LocalEngineSettings => ({ dir: null });

/** The service entry this app runs by itself. It keeps an existing service kind,
 * so an older build still opens the profile and only finds a service that is not running. */
export const LOCAL_ENGINE_ID = '3d0e6f52-7c1b-4f0e-9a55-6b1f0c2d8e41';
export const LOCAL_ENGINE_PORT = 18_440;
/** Conversations she can answer at the same moment, each with what it has read still in place. */
export const ENGINE_PLACES = 4;
export const LOCAL_ENGINE_URL = `http://127.0.0.1:${LOCAL_ENGINE_PORT}/v1`;
export const isLocalEngine = (provider: Pick<ProviderConfig, 'id' | 'kind' | 'baseUrl'>): boolean =>
  provider.id === LOCAL_ENGINE_ID && provider.kind === 'lm-studio' && provider.baseUrl.replace(/\/+$/u, '') === LOCAL_ENGINE_URL;

export type LocalEngineProblem = 'folder' | 'engine' | 'model' | 'start';
export type LocalEngineStatus = { dir: string | null;
  /** She works in her browser with this model. */
  browser: boolean;
  /** The model can look at pictures. */
  eyes: boolean;
  /** missing: the folder is not ready; asleep: ready, no memory used; waking: loading; awake: in memory. */
  state: 'missing' | 'asleep' | 'waking' | 'awake' | 'error';
  problem: LocalEngineProblem | null;
  /** The model file's name without its ending. */
  model: string | null;
  /** Awake with only the busiest part of the model in memory, because the Mac is short of it. */
  light: boolean;
};
