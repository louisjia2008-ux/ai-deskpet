import { expect, it } from 'vitest';
import { authorizeIpcRequest } from '../../src/main/ipc-policy';
import type { InvokeChannel } from '../../src/shared';
const id='01234567-89ab-4def-8123-456789abcdef';
const cases:Array<[InvokeChannel,Record<string,unknown>]> = [
  ['memory-recall:search',{operationId:id,sessionId:id,query:'A synthetic question'}],
  ['personal:status',{}], ['personal:connect',{source:'calendar'}], ['personal:disconnect',{source:'mail'}], ['personal:open-settings',{source:'mail'}], ['personal:undo-event',{messageId:id,eventId:'event'}], ['browser:clear',{}],
  ['memory-recall:cancel',{operationId:id}], ['research:list',{}], ['research:pause',{id}],
  ['research:cancel',{id}], ['research:resume',{id,operationId:id,note:'Only this year'}], ['research:open-result',{id}],
  ['extensions:set-skill-exposure',{id,digest:'a'.repeat(64),revision:1,exposure:'public'}],
  ['extensions:save-method',{name:'Reviewed method',text:'Read actual evidence.'}],
];
for (const [channel,payload] of cases) it(`${channel} requires the trusted desktop and refuses injected authority`,()=>{
  const request={channel,envelope:{version:1,payload},senderRole:'console' as const,senderUrl:'deskpet://app/main_window/index.html',allowedRoles:['console'] as const,development:false};
  expect(authorizeIpcRequest(request)).toEqual(payload);
  expect(()=>authorizeIpcRequest({...request,senderRole:'overlay'})).toThrow('role');
  expect(()=>authorizeIpcRequest({...request,senderUrl:'https://example.org'})).toThrow('origin');
  expect(()=>authorizeIpcRequest({...request,envelope:{version:1,payload:{...payload,approved:true,permissionRevision:99}}})).toThrow();
});
