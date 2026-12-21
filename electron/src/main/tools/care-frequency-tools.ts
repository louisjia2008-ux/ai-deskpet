import { z } from 'zod';
import { careFrequencies, type CareFrequency } from '../../shared/care-frequency';
import { ToolFailure } from '../runtime/tool-failure';
import type { ToolRegistry } from '../runtime/tool-registry';

const selection = z.object({ frequency: z.enum(['rare', 'normal', 'often']) }).strict();
interface CareFrequencyHost {
  owner(runId: string): 'desktop' | 'wechat';
  read(): string;
  propose(runId: string, wording: string): void;
  set(value: CareFrequency, guard: () => void): Promise<string>;
}

export function careFrequencyPreview(input: unknown, locale: 'en' | 'zh-CN'): string {
  const { frequency } = selection.parse(input);
  const { dailyLimit, cooldownMinutes } = careFrequencies[frequency];
  return locale === 'en' ? `Set check-ins to at most ${dailyLimit} per day, at least ${cooldownMinutes} minutes apart.`
    : `主动问候改为每天最多 ${dailyLimit} 次，至少间隔 ${cooldownMinutes} 分钟。`;
}

export function registerCareFrequencyTools(registry: ToolRegistry, host: CareFrequencyHost): void {
  registry.register({
    id: 'care.getFrequency', capabilityId: 'care.read', title: 'Check current check-in settings', risk: 'low', sideEffect: false,
    description: 'Read the actual check-in limits and whether check-ins currently send. Use these facts when discussing how often you contact the owner.',
    inputSchema: z.object({}).strict(),
    execute: async (_input, context) => {
      context.signal.throwIfAborted(); context.assertAuthorized?.(); host.owner(context.runId);
      return { settings: host.read() };
    },
  });
  registry.register({
    id: 'care.setFrequency', capabilityId: 'care.configure', title: 'Adjust check-in frequency', risk: 'medium', sideEffect: true,
    description: 'For an owner request to adjust check-ins, select rare (1/day), normal (2/day), or often (3/day). Desktop asks for approval. If the result needs owner confirmation, give the exact confirmation text and do not claim the setting has changed. Keeps the on/off switch and all other settings.',
    inputSchema: selection,
    execute: async (input, context) => {
      const { frequency } = selection.parse(input);
      const scope = () => {
        context.signal.throwIfAborted();
        if (!context.assertAuthorized) throw new ToolFailure('tool.notRequested');
        context.assertAuthorized(); return host.owner(context.runId);
      };
      if (scope() === 'wechat') {
        const label = { rare: '较少', normal: '正常', often: '较多' }[frequency];
        const confirmText = `把主动问候频率设为${label}`;
        const wording = `建议把${careFrequencyPreview(input, 'zh-CN')}还没更改。你同意的话，回复「${confirmText}」。`;
        host.propose(context.runId, wording);
        return { status: 'needs-owner-confirmation', wording, confirmText };
      }
      const settings = await host.set(frequency, () => { scope(); });
      return { status: 'applied', settings };
    },
  });
}
