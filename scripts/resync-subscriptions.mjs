// Operator tool, Node 22.18+. Dry run by default. The Worker and this script call the same
// subscription and invoice checks. This never creates Stripe charges, releases schedules or
// changes Stripe subscriptions. An authorized repair is limited to one named subscription.
//   node scripts/resync-subscriptions.mjs [sub_...] [--apply]
// Requires SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, STRIPE_SECRET_KEY and the same price IDs
// as that Worker. Start in staging. Do not pass secrets on the command line.
import {stripeRequest, stripeId, subscriptionEvidence} from '../worker/stripeEvidence.ts';

const env = process.env;
const options = process.argv.slice(2);
const apply = options.includes('--apply');
const only = options.find(a => /^sub_[a-zA-Z0-9]+$/.test(a));
if (options.some(a => a !== only && a !== '--apply') || (apply && !only)) {
  throw new Error('Usage: resync-subscriptions.mjs [sub_...] [--apply]. An update requires one subscription ID.');
}
for (const k of ['SUPABASE_URL','SUPABASE_SERVICE_ROLE_KEY','STRIPE_SECRET_KEY','STRIPE_PLUS_PRICE_ID','STRIPE_PRO_PRICE_ID']) {
  if (!env[k]) throw new Error('Missing ' + k);
}
if (env.STRIPE_PRO_PRICE_ID === env.STRIPE_PLUS_PRICE_ID) throw new Error('Plan prices must be distinct.');
const db = async (path, args) => {
  const r = await fetch(env.SUPABASE_URL + '/rest/v1/' + path, {
    method: args ? 'POST' : 'GET',
    headers: { apikey:env.SUPABASE_SERVICE_ROLE_KEY, Authorization:'Bearer ' + env.SUPABASE_SERVICE_ROLE_KEY,
      'Content-Type':'application/json', Prefer:'return=representation' },
    body:args ? JSON.stringify(args) : undefined,
  });
  if (!r.ok) throw new Error('Could not access the verified billing schema. HTTP ' + r.status);
  return r.json();
};
let checked=0, changed=0, review=0;
const page=200;
for (let offset=0; ; offset+=page) {
  const filter = only ? 'eq.'+only : 'not.is.null';
  const rows = await db('subscriptions?select=user_id,stripe_subscription_id,stripe_customer_id,tier,status,billing_version&stripe_subscription_id='
    +filter+'&order=user_id.asc&limit='+page+'&offset='+offset);
  if (!Array.isArray(rows) || (only && rows.length!==1)) throw new Error('Expected exactly one matching subscription.');
  for (const row of rows) {
    const id = row.stripe_subscription_id;
    const res = await stripeRequest(env,'GET','/subscriptions/'+encodeURIComponent(id)+'?expand[]=latest_invoice');
    const sub = res.data;
    checked++;
    if (!res.ok || sub?.id!==id || !row.stripe_customer_id || stripeId(sub.customer)!==row.stripe_customer_id ||
        (typeof sub.livemode==='boolean' && sub.livemode!==env.STRIPE_SECRET_KEY.includes('_live_'))) {
      review++; console.log(id, 'customer, environment or subscription lookup needs review'); continue;
    }
    const data = await subscriptionEvidence(env,sub);
    const issue = data.issue || (data.schedule ? 'scheduled_subscription' : null);
    if (issue || (row.status==='canceled' && data.status!=='canceled')) {
      review++; console.log(id,'review',issue || 'prior_binding_ended'); continue;
    }
    console.log(id, row.tier, row.status, '→',data.status==='canceled'?'free':data.tier,data.status);
    if (apply) {
      const result = await db('rpc/billing_sync_subscription',{
        p_user:row.user_id,p_subscription:id,p_customer:row.stripe_customer_id,p_version:row.billing_version,p_data:data,
      });
      if (!['applied','ended'].includes(result)) { review++; console.log(id,'review',result); }
      else changed++;
    }
  }
  if (only || rows.length<page) break;
}
console.log({checked,changed,review,dryRun:!apply});
if (review) process.exitCode = 2;
