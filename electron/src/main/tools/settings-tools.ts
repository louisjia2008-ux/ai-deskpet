import { z } from 'zod';
import type { SettingOutcome } from '../domain/owner-settings';
import { ToolFailure } from '../runtime/tool-failure';
import type { ToolRegistry } from '../runtime/tool-registry';

export const SETTINGS_CHANGE_TOOL = 'settings.change';
export const SETTINGS_UNDO_TOOL = 'settings.undo';
export const SETTINGS_TOOL_IDS: readonly string[] = ['settings.list', SETTINGS_CHANGE_TOOL, SETTINGS_UNDO_TOOL, 'settings.open'];
/** Pages with secrets, permissions or money. She can only open them; the owner does the rest. */
export const settingsPages = ['providers', 'people', 'permissions', 'privacy', 'wechat', 'qq', 'telegram', 'knowledge', 'general'] as const;
export type SettingsPageName = typeof settingsPages[number];

const change = z.object({
  setting: z.string().trim().min(1).max(80).describe('Name or id from settings.list'),
  value: z.string().trim().min(1).max(200).describe('The new value in the owner’s words, such as 23:00-08:00, off, or a model name'),
}).strict();
const none = z.object({}).strict();
const open = z.object({ page: z.enum(settingsPages) }).strict();

interface SettingsToolHost {
  /** Throws unless this run is the owner's own message in a place that may change settings. */
  assertOwner(runId: string): void;
  list(): Promise<unknown>;
  change(runId: string, setting: string, value: string, guard: () => void): Promise<SettingOutcome>;
  undo(runId: string): Promise<string>;
  open(runId: string, page: SettingsPageName): void;
}

export function registerSettingsTools(registry: ToolRegistry, host: SettingsToolHost): void {
  registry.register({
    id: 'settings.list', capabilityId: 'settings.read', title: 'List settings you can change', risk: 'low', sideEffect: false, inputSchema: none,
    description: 'The settings the owner can change by asking you, with current values and what each accepts. Read it before answering how something is set.',
    execute: async (_input, context) => {
      context.signal.throwIfAborted(); context.assertAuthorized?.(); host.assertOwner(context.runId);
      return { settings: await host.list() };
    },
  });
  registry.register({
    id: SETTINGS_CHANGE_TOOL, capabilityId: 'settings.write', title: 'Change a setting', risk: 'medium', sideEffect: true, inputSchema: change,
    description: 'Change one of your own settings when the owner asks for it in this message, for example quiet hours, how often you check in, voice, theme, the daily summary, or which model answers. '
      + 'Small changes apply at once and can be undone. If the result is needs-owner-confirmation, nothing has changed: repeat its text word for word and stop. Never say a setting changed unless the status is applied. '
      + 'Passwords, keys, permissions, payments and backups are not here; use settings.open for those.',
    execute: async (input, context) => {
      const { setting, value } = change.parse(input);
      const guard = (): void => {
        context.signal.throwIfAborted();
        if (!context.assertAuthorized) throw new ToolFailure('tool.notRequested');
        context.assertAuthorized(); host.assertOwner(context.runId);
      };
      guard();
      return host.change(context.runId, setting, value, guard);
    },
  });
  registry.register({
    id: SETTINGS_UNDO_TOOL, capabilityId: 'settings.write', title: 'Undo the last setting change', risk: 'low', sideEffect: true, inputSchema: none,
    description: 'Put back the setting changed last, when the owner asks to undo it.',
    execute: async (_input, context) => {
      context.signal.throwIfAborted(); context.assertAuthorized?.(); host.assertOwner(context.runId);
      return { result: await host.undo(context.runId) };
    },
  });
  registry.register({
    id: 'settings.open', capabilityId: 'settings.read', title: 'Open a settings page', risk: 'low', sideEffect: false, inputSchema: open,
    description: 'Open a settings page for the owner: providers for keys and model services, permissions for what you may do, privacy for backups and data. The owner makes the change there.',
    execute: async (input, context) => {
      context.signal.throwIfAborted(); context.assertAuthorized?.(); host.assertOwner(context.runId);
      const { page } = open.parse(input);
      host.open(context.runId, page);
      return { opened: page };
    },
  });
}
