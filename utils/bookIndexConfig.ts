// Server rollout switch, read fresh during bootstrap. No persistent override.
let enabled = false;
let preparation = false;
export const bookIndexSyncEnabled = () => enabled;
export const bookPreparationEnabled = () => preparation;
export function configureBookIndexSync(flag: unknown,prepare?:unknown) {
  enabled = flag === true;
  preparation = prepare === true;
}
