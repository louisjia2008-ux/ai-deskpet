import { randomUUID } from 'node:crypto';
import type { MethodProposal, MethodProposalReason } from '../../shared/method-proposals';
import { chatWorkRecords } from './chat-work-schemas';
import type { DomainRepository } from './repository';
import type { PersistentState } from './schemas';

/** Lookups and bookkeeping that do not make a task multi-step on their own. */
const ROUTINE_TOOLS = new Set(['time.current', 'task.update', 'tools.discover', 'math.calculate', 'skills.list', 'skills.read',
  'task.get', 'task.list', 'history.search', 'history.read']);
export const substantiveToolCount = (toolIds: readonly string[]): number => toolIds.filter(id => !ROUTINE_TOOLS.has(id)).length;

const CORRECTION_ZH = /^(?:不对|不是这样|错了|你错了|重新来|重来|不要这样|别这样)|不对[，,。！!]|搞错|弄错|应该先|应该要|应该是|下次(?:记得|要|别|不要|先)|以后(?:记得|要|别|不要|都)|不要再|别再|我说的是/u;
const CORRECTION_EN = /^(?:no[,.!]|wrong|that's not|that is not|not quite)|\b(?:next time|from now on|you should have|instead of)\b/iu;
/** The owner telling her how the work should have gone. Deliberately narrow: a missed correction costs less than a false offer. */
export const looksLikeCorrection = (text: string): boolean => {
  const value = text.trim().slice(0, 400);
  return value.length > 0 && (CORRECTION_ZH.test(value) || CORRECTION_EN.test(value));
};

const FILLER = /帮我|帮忙|请你|请|麻烦|一下|给我|可以吗|好吗|please|could you|can you/giu;
const normalize = (text: string): string => text.toLocaleLowerCase().replace(FILLER, '').replace(/[\s\p{P}\p{S}]+/gu, '').slice(0, 400);
const grams = (text: string): Set<string> => {
  const value = normalize(text), set = new Set<string>();
  for (let index = 0; index < value.length - 1; index += 1) set.add(value.slice(index, index + 2));
  if (value.length === 1) set.add(value);
  return set;
};
/** Character-pair overlap: enough to tell two requests of the same kind apart from unrelated ones, in Chinese or English. */
export const requestSimilarity = (a: string, b: string): number => {
  const left = grams(a), right = grams(b);
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const gram of left) if (right.has(gram)) shared += 1;
  return shared / (left.size + right.size - shared);
};

const SAME_KIND = 0.4;
const DAY = 86_400_000;
export const METHOD_PROPOSAL_POLICY = { perDay: 3, expireDays: 7, repeatWindowDays: 60, cooldownDays: 14, cooldownDismissals: 3, multiStepTools: 3, kept: 200 } as const;

export interface MethodTurn {
  sessionId: string; assistantMessageId: string; taskId: string | null;
  ownerText: string; toolIds: readonly string[]; usedSkillIds: readonly string[];
}

const localDay = (iso: string | number): string => new Date(iso).toLocaleDateString('sv-SE');

/** Pending offers expire after a week; the owner never has to clear them. */
const expire = (state: PersistentState, now: Date): boolean => {
  let changed = false;
  for (const item of state.methodProposals ?? []) {
    if (item.status === 'pending' && now.getTime() - Date.parse(item.createdAt) > METHOD_PROPOSAL_POLICY.expireDays * DAY) {
      item.status = 'expired'; item.decidedAt = now.toISOString(); changed = true;
    }
  }
  return changed;
};

const workLike = (task: { sources: unknown[]; artifacts: unknown[]; plan: unknown[]; skillReferences?: unknown[] | undefined }): boolean =>
  task.sources.length > 0 || task.artifacts.length > 0 || task.plan.length > 0 || (task.skillReferences?.length ?? 0) > 0;

/** Pure: whether this finished turn deserves an offer, and why. No model is asked. */
export function chooseMethodProposal(state: PersistentState, turn: MethodTurn, now: Date): { reason: MethodProposalReason; goal: string; skillId: string | null } | null {
  const proposals = state.methodProposals ?? [];
  if (proposals.some(item => item.sessionId === turn.sessionId && item.status === 'pending')) return null;
  if (turn.taskId && proposals.some(item => item.taskId === turn.taskId)) return null;
  if (proposals.filter(item => now.getTime() - Date.parse(item.createdAt) < DAY).length >= METHOD_PROPOSAL_POLICY.perDay) return null;
  const session = state.chatSessions.find(item => item.id === turn.sessionId);
  if (!session || session.deletedAt || session.archivedAt) return null;
  const coolingDown = (reason: MethodProposalReason): boolean => {
    const recent = proposals.filter(item => item.reason === reason && item.decidedAt && now.getTime() - Date.parse(item.decidedAt) < METHOD_PROPOSAL_POLICY.cooldownDays * DAY);
    return !recent.some(item => item.status === 'saved') && recent.filter(item => item.status === 'dismissed').length >= METHOD_PROPOSAL_POLICY.cooldownDismissals;
  };
  const tasks = chatWorkRecords(state).filter(item => item.status === 'completed' && item.id !== turn.taskId);
  const substantive = substantiveToolCount(turn.toolIds);
  const owned = new Map(state.desktopExtensions.skills.filter(skill => skill.userMethod).map(skill => [skill.id, skill]));

  if (looksLikeCorrection(turn.ownerText) && !coolingDown('correction')) {
    const previous = tasks.filter(item => item.sessionId === turn.sessionId).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    if (previous && (workLike(previous) || substantive > 0)) {
      const corrected = [...(previous.skillReferences ?? []).map(item => item.id), ...turn.usedSkillIds].find(skillId => owned.has(skillId)) ?? null;
      return { reason: 'correction', goal: previous.goal.slice(0, 240), skillId: corrected };
    }
  }
  // She followed a method and the owner did not object: nothing to learn.
  if (turn.usedSkillIds.length) return null;
  const covered = state.desktopExtensions.skills.some(skill => skill.enabled
    && requestSimilarity(`${skill.name} ${skill.description ?? ''}`, turn.ownerText) >= SAME_KIND);
  if (covered) return null;
  if (substantive >= 1 && !coolingDown('repeat')) {
    const since = now.getTime() - METHOD_PROPOSAL_POLICY.repeatWindowDays * DAY;
    const earlier = tasks.find(item => Date.parse(item.createdAt) >= since && workLike(item)
      && state.chatSessions.some(value => value.id === item.sessionId && !value.deletedAt)
      && requestSimilarity(item.goal, turn.ownerText) >= SAME_KIND);
    if (earlier) return { reason: 'repeat', goal: turn.ownerText.trim().slice(0, 240), skillId: null };
  }
  if (substantive >= METHOD_PROPOSAL_POLICY.multiStepTools && !coolingDown('multi-step')) return { reason: 'multi-step', goal: turn.ownerText.trim().slice(0, 240), skillId: null };
  return null;
}

/** Offers to keep a way of working. Detection is local; a model only drafts the method after the owner says yes. */
export class MethodProposalService {
  constructor(private readonly repository: DomainRepository, private readonly changed: () => void = () => undefined) {}

  async consider(turn: MethodTurn, now = new Date()): Promise<MethodProposal | null> {
    const created = await this.repository.transaction(state => {
      state.methodProposals ??= [];
      expire(state, now);
      const choice = chooseMethodProposal(state, turn, now);
      if (!choice) return null;
      const proposal: MethodProposal = { id: randomUUID(), sessionId: turn.sessionId, assistantMessageId: turn.assistantMessageId, taskId: turn.taskId,
        skillId: choice.skillId, reason: choice.reason, goal: choice.goal, status: 'pending', createdAt: now.toISOString(), decidedAt: null, savedSkillId: null };
      state.methodProposals.push(proposal);
      if (state.methodProposals.length > METHOD_PROPOSAL_POLICY.kept) {
        const drop = state.methodProposals.filter(item => item.status !== 'pending').slice(0, state.methodProposals.length - METHOD_PROPOSAL_POLICY.kept);
        state.methodProposals = state.methodProposals.filter(item => !drop.includes(item));
      }
      return structuredClone(proposal);
    });
    if (created) this.changed();
    return created;
  }

  list(sessionId: string, now = new Date()): MethodProposal[] {
    return (this.repository.snapshot().methodProposals ?? []).filter(item => item.sessionId === sessionId && item.status === 'pending'
      && now.getTime() - Date.parse(item.createdAt) <= METHOD_PROPOSAL_POLICY.expireDays * DAY).map(item => structuredClone(item));
  }

  get(id: string): MethodProposal | null {
    const item = (this.repository.snapshot().methodProposals ?? []).find(value => value.id === id);
    return item ? structuredClone(item) : null;
  }

  async dismiss(id: string, now = new Date()): Promise<void> {
    await this.repository.transaction(state => {
      const item = state.methodProposals?.find(value => value.id === id);
      if (!item) throw new Error('methods.unavailable');
      if (item.status !== 'pending') return;
      item.status = 'dismissed'; item.decidedAt = now.toISOString();
    });
    this.changed();
  }
}

/** Offers left from earlier days wait in 动态 instead of interrupting the owner during the day. */
export const methodProposalsForReview = (state: PersistentState, now = new Date()): MethodProposal[] => {
  const today = localDay(now.getTime());
  return (state.methodProposals ?? []).filter(item => item.status === 'pending' && localDay(item.createdAt) < today
    && now.getTime() - Date.parse(item.createdAt) <= METHOD_PROPOSAL_POLICY.expireDays * DAY
    && state.chatSessions.some(session => session.id === item.sessionId && !session.deletedAt));
};

/** Marks an offer kept in the same transaction that saves the method. */
export const settleMethodProposal = (state: PersistentState, proposalId: string, skillId: string, now: Date): void => {
  const item = state.methodProposals?.find(value => value.id === proposalId);
  if (!item || item.status !== 'pending') throw new Error('extensions.changed');
  item.status = 'saved'; item.decidedAt = now.toISOString(); item.savedSkillId = skillId;
};
