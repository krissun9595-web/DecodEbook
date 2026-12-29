// One parser on both sides. Never print model responses on failure.
export const safeJsonParse = <T>(text: string): T => {
  if (!text) throw new Error("Empty text provided to parser");

  // 1. Remove markdown code blocks
  let clean = text.replace(/```json\s*/g, '').replace(/```\s*/g, '').trim();

  // 2. Try direct parse
  try {
    return JSON.parse(clean);
  } catch (e) {
    // 3. Try to extract the first JSON object or array
    const match = clean.match(/(\{[\s\S]*\}|\[[\s\S]*\])/);
    if (match) {
      try {
        return JSON.parse(match[0]);
      } catch (e2) {
        // Fall through to error
      }
    }
    throw new Error("Failed to parse structured data from model response.");
  }
};
