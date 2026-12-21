import type { Intention, BrainInput } from './common';
import { context } from './context';
import { emergency } from './layers/emergency';
import { safety } from './layers/safety';
import { escapeTrap } from './layers/escapeTrap';
import { recovery } from './layers/recovery';
import { supplies } from './layers/supplies';
import { shelter } from './layers/shelter';
import { departure } from './layers/departure';
import { requests } from './layers/requests';
import { housekeeping } from './layers/housekeeping';
import { foodReturn } from './layers/foodReturn';
import { food } from './layers/food';
import { returnHome } from './layers/returnHome';
import { wand } from './layers/wand';
import { company } from './layers/company';
import { storage } from './layers/storage';
import { stalled } from './layers/stalled';
import { plan } from './plan/planner';
import { idle } from './layers/idle';
export function decideNow(input: BrainInput): Intention {
  const facts = context(input);
  let why = '';
  const action = emergency(facts) ??
    safety(facts) ??
    escapeTrap(facts) ??
    recovery(facts) ??
    supplies(facts) ??
    shelter(facts) ??
    departure(facts) ??
    requests(facts) ??
    housekeeping(facts) ??
    foodReturn(facts) ??
    food(facts) ??
    returnHome(facts) ??
    wand(facts) ??
    company(facts) ??
    storage(facts) ??
    stalled(facts) ??
    plan(facts, reason => { why = reason; });
  if (action) return action;
  const wait = idle(facts);
  return why ? { ...wait, why: wait.why + '。' + why } : wait;
}
