import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { SystemTimers } from './domain/timer-service';

/** Load only the bundled addon, not a profile-supplied program. */
export function macSystemTimers(resources: string, finished: () => string): SystemTimers {
  const load = createRequire(join(resources, 'deskpet-main.cjs'));
  const call = (action: string, id: string, label = '', due = 0): Promise<string> =>
    new Promise((resolve, reject) => {
      const addon = load(join(resources, 'deskpet-timer.node')) as {
        run(action: string, id: string, title: string, body: string, deadline: number, reply: (status: string) => void): void;
      };
      const timeout = setTimeout(() => reject(Error('timer.systemUnconfirmed')), action === 'authorize' ? 120_000 : 8_000);
      try { addon.run(action, id, label || 'DeskPet', finished(), due, result => { clearTimeout(timeout); resolve(result); }); }
      catch (error) { clearTimeout(timeout); reject(error); }
    });
  return {
    authorize: async id => await call('authorize', id) === 'allowed',
    schedule: async timer => {
      // Missing addon, service failure or no permission before submission is a
      // known app-only fallback; only a lost add-request reply is ambiguous.
      if (await call('access', timer.id).catch(() => 'app') !== 'allowed') return false;
      return await call('schedule', timer.id, timer.label, Date.parse(timer.dueAt)) === 'system';
    },
    hasRequest: async id => ['system', 'delivered'].includes(await call('inspect', id)),
    cancel: async id => { if (await call('cancel', id) !== 'absent') throw Error('timer.systemUnconfirmed'); },
  };
}
