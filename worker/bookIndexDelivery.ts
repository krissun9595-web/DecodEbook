// Called on trusted results only. The browser never supplies either a provider
// receipt or the bytes used to prove delivery. No route is enabled here.
import type { IndexPlan } from './bookIndexPlan';
import { inspectIndexResponse } from './bookIndexUsage';
import { PREPARED_INDEX_PROFILE } from '../utils/preparedIndexSource';
import { encodeVectors } from '../utils/bookIndexVectors';

export async function verifiedIndexBlock(plan:IndexPlan, ordinal:number, response:unknown) {
  const batch=plan.batches[ordinal-1];
  if (!batch || !Number.isSafeInteger(ordinal) || plan.profile!==PREPARED_INDEX_PROFILE) {
    throw new Error('Unexpected index batch');
  }
  const {vectors,meter}=inspectIndexResponse(response,batch.count,true);
  if (meter.conflict || meter.tokens===null) throw new Error('Incomplete index receipt');
  if (vectors.some(v=>!v.some(n=>Math.fround(n)!==0))) throw new Error('Invalid stored vector');
  const packet=await encodeVectors(vectors);
  return {ordinal,revision:plan.revision,profile:plan.profile,...packet,
    receipt:{key:batch.key,count:batch.count,tokens:meter.tokens}};
}
