import type { QQ_CHANNEL_POLICY_VERSION } from './qq-channel';

import type { QqCronApproval } from './qq-channel';
export const CHAT_CRON_CAPABILITIES = ['web.search', 'web.read', 'workspace.write', 'math.calculate', 'time.read'] as const;
export type ChatCronCapability = typeof CHAT_CRON_CAPABILITIES[number];
export interface ChatCronBinding { sessionId: string; providerId: string; model: string | null }
/** Present when the schedule was created from a bound QQ channel; execution and
 * delivery then carry QQ restrictions for the schedule's lifetime. */
export interface ChatCronChannelRef { kind: 'qq'; bindingId: string; senderId: string; policyVersion: 1 | typeof QQ_CHANNEL_POLICY_VERSION; approval?: QqCronApproval | undefined }
export interface ChatCronInput {
  title: string;
  instruction: string;
  expression: string;
  timezone: string;
  allowedCapabilities: ChatCronCapability[];
  missedPolicy: 'skip' | 'run-once';
}
export type ChatCronUpdate = Partial<Omit<ChatCronInput, 'allowedCapabilities'>> & Pick<ChatCronInput, 'allowedCapabilities'>;
export interface ChatCronSchedule extends ChatCronBinding, ChatCronInput {
  id: string;
  enabled: boolean;
  revision: number;
  nextRunAt: string | null;
  createdAt: string;
  updatedAt: string;
  cancelledAt: string | null;
  channel?: ChatCronChannelRef | undefined;
  wechatOwnerBinding?: string | undefined;
  telegramDelivery?: { bindingId: string; revision: number; grantedAt: string } | undefined;
  /** The owner's choice to also send this desktop schedule's results to their own QQ private chat. */
  qqDelivery?: { bindingId: string; revision: number; grantedAt: string } | undefined;
}
export type ChatCronRunStatus = 'reserved' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted' | 'missed';
export type WeChatCronStatus = 'queued' | 'sending' | 'retry' | 'sent' | 'failed' | 'uncertain';
export interface WeChatCronSource {
  binding: string;
  sourceId: string;
  contentSHA256: string;
  locale: 'en' | 'zh-CN';
  stickerAsset?: string | undefined;
}
export interface WeChatCronDelivery extends WeChatCronSource {
  status: WeChatCronStatus;
  attempts: number;
  expiresAt: string;
  nextAttemptAt: string;
  updatedAt: string;
  firstFailureAt: string | null;
  firstErrorCode: string | null;
  lastFailureAt: string | null;
  lastErrorCode: string | null;
}
export type ChatCronScheduleView = ChatCronSchedule & {
  /** Its first results are shown to the owner before it may save files on its own. */
  trial?: boolean | undefined;
  latestWeChat?: { status: WeChatCronStatus; updatedAt: string; firstFailureAt: string | null; reason?: string | null | undefined; nextAttemptAt?: string | null | undefined } | undefined;
};
export interface ChatCronRun {
  id: string;
  key: string;
  scheduleId: string;
  sessionId: string;
  scheduleRevision: number;
  wechatBindingWait?: { firstAt: string; nextCheckAt: string; expiresAt: string } | undefined;
  wechatDelivery?: WeChatCronDelivery | undefined;
  dueAt: string;
  status: ChatCronRunStatus;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  errorCode: string | null;
}
export interface ChatCronState {
  chatCronSchedules: ChatCronSchedule[];
  chatCronRuns: ChatCronRun[];
  chatSessions: Array<{ id: string; channelBindingId?: string | undefined; archivedAt?: string | null | undefined; deletedAt?: string | null | undefined }>;
}
export interface ChatCronStore {
  snapshot(): ChatCronState;
  read?(key: 'chatCronRuns'): ChatCronRun[];
  transaction<T>(mutation: (state: ChatCronState) => T | Promise<T>): Promise<T>;
}
