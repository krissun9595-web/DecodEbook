// For product-authored copy and controlled browser fixtures only. Never filter a
// reader's book, question or answer. OAuth labels are separate from AI branding.
export const aiName = /\b(?:gemini|google\s+(?:ai|genai)|googleapis|generativelanguage|vertex\s+ai|veo|seedance|dreamina|byteplus|bytedance|doubao|deepseek|openai|chatgpt|gpt-[\w.-]+|anthropic|claude|fal\.ai|elevenlabs)\b/i;

export function assertNeutralCopy(text, location) {
  if (aiName.test(text)) throw new Error(location + ' contains an upstream AI vendor or model name');
}
