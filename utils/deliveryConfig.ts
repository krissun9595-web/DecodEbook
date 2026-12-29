// Client retry scope and optimistic balance display follow the server rollout.
// Only the server decides what is charged. This value is never persisted.
let enabled = false;
export const deliveryChecksEnabled = () => enabled;
export function configureDeliveryChecks(value: unknown) {
  enabled = value === true;
}

// A successful platform response refreshes the displayed balance.
// App owns authentication and drops reads superseded by an account change.
export const WALLET_CHANGED = 'decodebook:wallet-changed';
export function notifyWalletChange() {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function')
    window.dispatchEvent(new Event(WALLET_CHANGED));
}
