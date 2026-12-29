import type { ProviderToolDefinition } from '../../providers/types';
import { ToolFailure } from '../../runtime/tool-failure';
import type { ToolDescriptor } from '../../runtime/tool-registry';
import { WECHAT_CRON_CAPABILITIES } from '../../security/channel-policy';

/** The recurring-task tools share one long description on the desktop, where approval cards follow it. */
const CRON_WORDING: Record<string, string> = {
  'cron.create': 'Repeats an instruction on a cron schedule and sends each result to this chat, while DeskPet is open. It may only search and read the web, calculate and read the time.',
  'cron.update': 'Pass scheduleId and only what changes. allowedCapabilities replaces the earlier list.',
  'cron.pause': 'It stays saved and can be resumed.',
  'cron.cancel': 'It cannot be resumed.',
  'cron.resume': 'Repeat the allowedCapabilities it already has.',
};

/** Every call is checked against the full schema on this Mac, so the model needs only the shape. */
const shape = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(shape);
  if (value === null || typeof value !== 'object') return value;
  const schema = value as Record<string, unknown>;
  return Object.fromEntries(Object.entries(schema).filter(([key, item]) => !(key === 'additionalProperties' && item === false)
    && !(key === 'pattern' && schema.format !== undefined) && !(key === 'maximum' && item === Number.MAX_SAFE_INTEGER)
    && !(key === 'minLength' && item === 1)).map(([key, item]) => [key, shape(item)]));
};

/** A tool as the model reads it in WeChat, where no approval card exists and the host decides alone. */
export const wechatProviderTool = (tool: ToolDescriptor): ProviderToolDefinition => {
  const description = CRON_WORDING[tool.id] ?? tool.description;
  const parameters = shape(tool.parameters) as Record<string, unknown>;
  const capabilities = (parameters.properties as Record<string, { items?: { enum?: unknown } }> | undefined)?.allowedCapabilities?.items;
  if (capabilities) capabilities.enum = [...WECHAT_CRON_CAPABILITIES];
  return { name: tool.id, description: `${tool.title}.${description ? ` ${description}` : ''}`, parameters };
};

/** The owner's chat declares the same tools for every message: a changing list would make a model service
 * read everything again. What this message does not allow is declined when it is called. */
export const wechatToolRefusal = (toolId: string, turn: { delegation: boolean; noteSave: boolean; ownerWords: boolean }):
{ failure: ToolFailure; message: string } | undefined => {
  const message = toolId === 'task.delegate' && !turn.delegation
    ? 'This message cannot go to the background. Nothing was started. Answer it here.'
    : toolId === 'notes.save' && !turn.noteSave
      ? 'Nothing was saved: this message does not clearly ask for a note. Answer it, and if the owner seems to want a note, ask what to save.'
      : (/^(?:settings|reminder|calendar)\./u.test(toolId)) && !turn.ownerWords
        ? 'Not done: this message quotes someone else’s words, so reminders, the calendar and settings are off for it. Tell the owner to ask again without the quote.'
        : null;
  return message === null ? undefined : { failure: new ToolFailure('tool.notRequested'), message };
};
