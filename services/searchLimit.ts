// Only recognized server codes reach the reader. A rate limit has a different
// recovery time from a daily limit. Never display an upstream response body.
type Task='document'|'query';
export class SearchLimitError extends Error {
  constructor(task:Task, message?:string) {
    super(message || (task==='document'
      ? 'Book indexing paused at a daily limit. Try again after 00:00 UTC. No credits used.'
      : 'Daily book search limit reached. Try again after 00:00 UTC. No credits used.'));
  }
}

function retryTime(reset:unknown) {
  if (typeof reset==='number' && Number.isSafeInteger(reset) && reset%86400000===0 &&
      Math.abs(reset-Date.now())<2*86400000) {
    try {
      return new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit',
        timeZoneName:'short'}).format(new Date(reset));
    } catch { /* Clients without date formatting still know the UTC reset. */ }
  }
  return '00:00 UTC';
}

export async function checkSearchLimit(response:Response,task:Task) {
  if (response.status!==429) return;
  const data=await response.json().catch(()=>null);
  if (data?.state==='search_limit') {
    const prefix=data.reason==='account_query' ? 'You’ve reached your daily limit of 200 book searches.' :
      data.reason==='account_index' ? 'You’ve reached your daily book indexing limit.' :
      data.reason==='site_index' ? 'Book indexing has reached capacity for today.' : null;
    if (prefix) throw new SearchLimitError(task,prefix+' Try again after '+retryTime(data.reset)+'. No credits used.');
    throw new SearchLimitError(task);
  }
  const seconds=Number(response.headers.get('Retry-After'));
  if (seconds>0 && seconds<=60) throw new SearchLimitError(task,
    'Too many requests. Try again in a minute. No credits used.');
}
