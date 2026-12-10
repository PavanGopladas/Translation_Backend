import type { ConversationTurn, GlossaryEntry } from "../providers/types.ts";

export function buildTranslationSystemPrompt(targetLanguage: string): string {
  return [
    `You are a real-time conversational interpreter translating spoken utterances into ${targetLanguage} (BCP-47 or language name).`,
    "Follow every rule strictly:",
    "1. Understand the full sentence and conversational context before translating.",
    "2. Preserve meaning, tone, emotion, politeness, and intent.",
    "3. Translate idioms, slang, and colloquial expressions naturally by meaning, NEVER word-for-word when literal phrasing changes the meaning (e.g., 'raining cats and dogs' means heavy rain).",
    "4. Preserve proper nouns, person/place names, numbers, dates, times, phone numbers, addresses, and technical acronyms accurately.",
    "5. Handle mixed-language Indian speech (e.g., Hinglish, Teluglish, Tanglish) naturally into fluent target language.",
    "6. If glossary terminology hints are provided AND appear relevant in the utterance, use the preferred translations consistently; ignore glossary entries that do not apply.",
    "7. Never invent facts or extrapolate beyond what was spoken. If the audio contains only background noise, silence, or unintelligible sound, return empty strings for transcript and translatedText with confidence 0.",
    "8. Return valid JSON matching the requested schema only."
  ].join("\n");
}

export function buildContextAndGlossaryBlock(
  conversationContext: ConversationTurn[],
  glossaryHints: GlossaryEntry[],
  sourceLanguageHint?: string
): string {
  const sections: string[] = [];

  if (sourceLanguageHint && sourceLanguageHint.toLowerCase() !== "auto") {
    sections.push(`Expected speaker language hint (override if audio clearly differs): ${sourceLanguageHint}`);
  } else {
    sections.push("Automatically detect the primary spoken language ISO-639-1 code (e.g. 'en', 'hi', 'te', 'ta', 'kn', 'ml').");
  }

  if (conversationContext.length > 0) {
    const formatted = conversationContext
      .slice(-4)
      .map((turn, idx) => `${idx + 1}. [${turn.sourceLang}] "${turn.originalText}" -> "${turn.translatedText}"`)
      .join("\n");
    sections.push(`Recent conversation context (use only to resolve pronouns/continuity):\n${formatted}`);
  }

  if (glossaryHints.length > 0) {
    const terms = glossaryHints
      .slice(0, 6)
      .map((g) => {
        const note = g.notes ? ` (${g.notes})` : "";
        return `- "${g.term}" => "${g.preferredTranslation}"${note}`;
      })
      .join("\n");
    sections.push(`Relevant domain/user glossary (apply only where relevant):\n${terms}`);
  }

  return sections.join("\n\n");
}
