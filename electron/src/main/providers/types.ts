import type { ProviderConfig, ProviderModel, ProviderRequestObservation, ProviderUsageTokenDetails } from '../../shared';
import type { ProviderResponseItem } from './response-items';
export type { ProviderResponseItem } from './response-items';

// Ephemeral tool continuation. Its content never enters user messages or receipts.
export interface ProviderToolThought { protocol: 'deepseek' | 'ollama'; content: string; bindingDigest: string }
/** A picture for her own engine. No other service ever gets one. */
export interface ProviderPicture { png: string; width: number; height: number }
export interface ProviderChatMessage {
  toolThought?: ProviderToolThought;
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCallId?: string;
  toolCalls?: Array<{ id: string; name: string; argumentsJson: string }>;
  /** Validated output from the preceding Responses turn, including opaque reasoning. */
  responseItems?: ProviderResponseItem[];
  images?: ProviderPicture[];
}

export interface ProviderToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ProviderChatRequest {
  model: string;
  ollamaNumCtx?: number | undefined;
  /** How long Ollama keeps the model, and what it has already read, after this reply. */
  ollamaKeepAlive?: '30m' | undefined;
  /** Optional structured output for a host-defined local Ollama request. */
  ollamaFormat?: Record<string, unknown>;
  wireProtocol?: 'responses' | undefined;
  /** Host-selected protocol: this request can only produce plain text. */
  executionMode?: 'background-text';
  messages: ProviderChatMessage[];
  tools?: ProviderToolDefinition[];
  temperature?: number;
  reasoningEffort?: 'none' | 'low' | 'medium' | 'high' | 'xhigh';
  /** Someone other than the owner is waiting for this: it never takes the last place a service has. */
  guest?: true;
  /** Her own engine: the place that already holds this conversation. */
  engineSlot?: number;
  /** Her own engine: the only shape the answer can take, as a grammar. */
  rule?: string;
  /** Her own engine: this is over once it is answered, so what was read for it is not written to disk. */
  passing?: true;
  maxOutputTokens?: number;
  outputTokenParameter?: 'max_tokens' | 'max_completion_tokens';
  contextBudget?: {
    contextWindowTokens: number;
    safetyMarginTokens: number;
    /** application-limit bounds host resources; provider capacity is unconfirmed.
     * conservative-fallback is retained for existing frozen jobs. */
    capacitySource: 'configured' | 'provider-reported' | 'conservative-fallback' | 'application-limit';
  };
  identity?: { requestId: string; bindingDigest: string };
}

export interface ProviderModelInspection {
  /** Model metadata ceiling, not proof of the server's active context allocation. */
  contextWindowTokens: number | null;
  executionDestination: 'local' | 'remote' | 'unknown';
  source: 'ollama-show' | 'local-engine' | 'unknown';
  /** Positive GGUF metadata from the local Ollama endpoint, or a file the app itself opens; never a user grant. */
  localGguf?: true | undefined;
}

export type ProviderStreamEvent =
  | { type: 'text'; text: string }
  | { type: 'tool-call'; id: string; name: string; argumentsJson: string }
  | { type: 'tool-thought'; thought: ProviderToolThought }
  | { type: 'response-items'; items: ProviderResponseItem[] }
  | ({ type: 'usage'; inputTokens: number | null; outputTokens: number | null; reportedCostUSD?: number | null | undefined } & ProviderUsageTokenDetails)
  | { type: 'request-observation'; observation: ProviderRequestObservation }
  | { type: 'done'; finishReason: string | null };

/** Host-side admission only: running means a slot is held, not model output. */
export type ProviderAdmissionState = 'queued' | 'running';

export interface ProviderDispatchOptions {
  /** Recheck asynchronous source authority after admission, before network dispatch. */
  validateBeforeSend?: () => Promise<void>;
  /** Host authority recheck after admission and directly before dispatch. */
  assertCurrent?: () => void;
  /** Never serialized into a request, utility IPC, or persisted task state. */
  onAdmissionState?: (state: ProviderAdmissionState) => void;
}

export interface ProviderAdapter {
  streamChat(request: ProviderChatRequest, signal?: AbortSignal, options?: ProviderDispatchOptions): AsyncGenerator<ProviderStreamEvent>;
  listModels(signal?: AbortSignal): Promise<ProviderModel[]>;
  inspectModel?(model: string, signal?: AbortSignal): Promise<ProviderModelInspection>;
}

export interface ProviderCredentials {
  config: ProviderConfig;
  apiKey: string | null;
}
