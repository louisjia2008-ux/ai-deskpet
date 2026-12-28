import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { ServerResponse } from 'node:http';
import type { ResearchTaskView } from '../../../src/shared/research-tasks';
import { isRecentSummary } from './recent-summary';

/**
 * Background work starts from an ordinary chat message. The fixture model hands over whatever follows
 * this marker, exactly as a real model would when the owner asks for it.
 */
const MARKER = 'HAND_OVER:';
interface Body {
  messages: ReadonlyArray<{ role: string; content?: unknown }>;
  tools?: ReadonlyArray<{ function: { name: string; description: string } }>;
}
const asked = (body: Body): string | null => {
  const last = body.messages.filter(message => message.role === 'user').at(-1)?.content;
  return typeof last === 'string' && last.startsWith(MARKER) ? last.slice(MARKER.length).trim() : null;
};
/** The recent-plans summary quotes the same words but is not a turn, so it is left to the test's own fixture. */
export const isHandover = (body: Body): boolean => asked(body) !== null && !isRecentSummary(body);

export const answerHandover = (response: ServerResponse, body: Body): void => {
  const [goal, material] = asked(body)!.split('\nMATERIAL:');
  const tool = body.tools?.find(item => item.function.description.startsWith('Look into something in the background.'));
  const done = body.messages.at(-1)?.role === 'tool';
  if (!tool && !done) throw new Error(`The background task tool was not offered: ${JSON.stringify({ tools: body.tools?.length ?? 0, system: body.messages.filter(item => item.role === 'system').map(item => String(item.content).slice(0, 160)) })}`);
  const choice = done ? { delta: { content: 'HANDED_OVER' }, finish_reason: 'stop' }
    : { delta: { tool_calls: [{ index: 0, id: 'hand-over', type: 'function', function: { name: tool!.function.name,
      arguments: JSON.stringify({ goal: goal!.trim(), ...(material ? { material: material.trim() } : {}) }) } }] }, finish_reason: 'tool_calls' };
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  response.end(`data: ${JSON.stringify({ choices: [{ index: 0, ...choice }] })}\n\ndata: [DONE]\n\n`);
};

/** The same request without the composer, for a page that is showing something else. */
export const handOverIn = async (page: Page, input: { goal: string; providerId: string; model: string | null }): Promise<ResearchTaskView> => {
  await page.evaluate(async ({ content, providerId, model }) => {
    const session = await window.deskpet.chat.createSession({ title: 'Hand over', kind: 'normal' });
    await window.deskpet.chat.send({ sessionId: session.id, content, providerId, ...(model ? { model } : {}) });
  }, { content: `${MARKER} ${input.goal}`, providerId: input.providerId, model: input.model });
  let task: ResearchTaskView | undefined;
  await expect.poll(async () => { task = (await page.evaluate(() => window.deskpet.research!.list())).find(item => item.input.goal === input.goal); return task?.input.model; }, { timeout: 20_000 }).toBe(input.model);
  return task!;
};

export const researchTask = (page: Page, id: string): Promise<ResearchTaskView | undefined> =>
  page.evaluate(async taskId => (await window.deskpet.research!.list()).find(item => item.id === taskId), id);

/** Asks in the conversation on screen and returns the task it started. */
export const handOver = async (page: Page, goal: string, material?: string): Promise<ResearchTaskView> => {
  const known = new Set((await page.evaluate(() => window.deskpet.research!.list())).map(item => item.id));
  await page.locator('.composer textarea').fill(`${MARKER} ${goal}${material ? `\nMATERIAL: ${material}` : ''}`);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  let task: ResearchTaskView | undefined;
  await expect.poll(async () => { task = (await page.evaluate(() => window.deskpet.research!.list())).find(item => !known.has(item.id)); return task?.input.goal; }, { timeout: 20_000 }).toBe(goal);
  return task!;
};
