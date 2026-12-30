import { OpenAICompatibleAdapter } from '../main/providers';
import type { ProviderChatRequest } from '../main/providers/types';
import { providerFailureCode } from '../shared/provider-errors';
import { providerUtilityCommandSchema, providerUtilityEnvelopeSchema } from './provider-protocol';
import type { ProviderUtilityResponse } from './provider-protocol';
import { providerNetworkFetch } from './provider-network';

const port = process.parentPort;
if (port === null) throw new Error('DeskPet provider utility requires an Electron parent port.');

const controllers = new Map<string, AbortController>();
const post = (response: ProviderUtilityResponse): void => port.postMessage(response);

port.on('message', (messageEvent) => {
  void (async () => {
    const parsed = providerUtilityCommandSchema.safeParse(messageEvent.data);
    if (!parsed.success) {
      // Silence here would leave someone waiting for minutes.
      const envelope = providerUtilityEnvelopeSchema.safeParse(messageEvent.data);
      if (envelope.success && envelope.data.kind !== 'provider:cancel') post({ version: 1, kind: 'provider:error', requestId: envelope.data.requestId, errorCode: 'provider.failed' });
      return;
    }
    const command = parsed.data;
    if (command.kind === 'provider:cancel') {
      controllers.get(command.requestId)?.abort();
      return;
    }
    const controller = new AbortController();
    controllers.set(command.requestId, controller);
    try {
      let lastProgress = 0;
      const adapter = new OpenAICompatibleAdapter(command.credentials, providerNetworkFetch, undefined, () => {
        if (command.kind === 'provider:chat' && Date.now() - lastProgress >= 1_000) {
          lastProgress = Date.now();
          post({ version: 1, kind: 'provider:progress', requestId: command.requestId });
        }
      });
      if (command.kind === 'provider:models') {
        post({ version: 1, kind: 'provider:models-result', requestId: command.requestId, models: await adapter.listModels(controller.signal) });
      } else if (command.kind === 'provider:inspect-model') {
        post({ version: 1, kind: 'provider:inspect-model-result', requestId: command.requestId, inspection: await adapter.inspectModel(command.model, controller.signal) });
      } else {
        // The strict schema has already refused anything unknown. Copying field by field here once lost new ones without a word.
        for await (const event of adapter.streamChat(command.request as ProviderChatRequest, controller.signal)) {
          post({ version: 1, kind: 'provider:event', requestId: command.requestId, event });
        }
        post({ version: 1, kind: 'provider:complete', requestId: command.requestId });
      }
    } catch (error) {
      const errorCode = error instanceof Error && error.message === 'job.toolsForbidden'
        ? 'job.toolsForbidden' : providerFailureCode(error, controller.signal.aborted ? 'provider.cancelled' : 'provider.failed');
      post({ version: 1, kind: 'provider:error', requestId: command.requestId, errorCode });
    } finally {
      controllers.delete(command.requestId);
    }
  })();
});
