// User-facing error/status text must never name an upstream AI vendor or model.
// This scrub is the last line of defense for messages derived from raw provider
// responses (worker applies the same pattern server-side in jsonError).
const VENDOR_RE = /gemini[a-z0-9.\-]*|googleapis|google ai|veo[-\s]?[0-9.]*|seedance[a-z0-9.\-]*|dreamina[a-z0-9.\-]*|byteplus|doubao[a-z0-9.\-]*|deepseek[a-z0-9.\-]*|openai|gpt-[a-z0-9.\-]+|anthropic|claude[a-z0-9.\-]*|fal\.ai|generativelanguage|vertex ai/gi;

export const scrubVendor = (s: string): string => s.replace(VENDOR_RE, 'AI engine');
