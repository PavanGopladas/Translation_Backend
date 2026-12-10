import type { AppConfig } from "../config.ts";
import { buildContextAndGlossaryBlock, buildTranslationSystemPrompt } from "./promptBuilder.ts";
import {
  ProviderNotConfiguredError,
  UpstreamProviderError,
  type AudioTranslationInput,
  type LlmTranslationProvider,
  type TextTranslationInput,
  type TranslationOutput,
} from "./types.ts";

const RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    transcript: {
      type: "STRING",
      description: "Accurate verbatim transcription of what was spoken with punctuation. Empty if silence/noise.",
    },
    detectedLanguage: {
      type: "STRING",
      description: "2-letter ISO-639-1 language code of the speaker (e.g., en, te, hi, ta, kn, ml).",
    },
    translatedText: {
      type: "STRING",
      description: "Natural, context-aware translation in the target language preserving tone and idioms.",
    },
    confidence: {
      type: "NUMBER",
      description: "Confidence between 0.0 and 1.0.",
    },
    preservedTerms: {
      type: "ARRAY",
      items: { type: "STRING" },
      description: "Proper nouns, numbers, or glossary terms preserved during translation.",
    },
  },
  required: ["transcript", "detectedLanguage", "translatedText", "confidence", "preservedTerms"],
};

export class GeminiTranslationProvider implements LlmTranslationProvider {
  readonly name = "gemini";
  private readonly config: AppConfig;

  constructor(config: AppConfig) {
    this.config = config;
  }

  isConfigured(): boolean {
    return this.config.geminiApiKey.length > 0;
  }

  async translateAudio(input: AudioTranslationInput): Promise<TranslationOutput> {
    const startMs = Date.now();
    const contextBlock = buildContextAndGlossaryBlock(
      input.conversationContext,
      input.glossaryHints,
      input.sourceLanguageHint
    );
    const hintLine = input.transcriptHint
      ? `Optional on-device ASR draft (verify against the audio): "${input.transcriptHint}"\n\n`
      : "";

    const promptText = [
      hintLine,
      contextBlock,
      `\nListen to the attached speech audio, transcribe it cleanly with punctuation, detect the speaker language code, and translate naturally into target language "${input.targetLanguage}".`,
    ].join("");

    const payload = {
      systemInstruction: {
        parts: [{ text: buildTranslationSystemPrompt(input.targetLanguage) }],
      },
      contents: [
        {
          parts: [
            {
              inlineData: {
                mimeType: input.mimeType,
                data: input.audioBase64,
              },
            },
            { text: promptText },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: "application/json",
        responseSchema: RESPONSE_SCHEMA,
        thinkingConfig: {
          thinkingBudget: this.config.geminiThinkingBudget,
        },
      },
    };

    return this.executeWithRetry(payload, startMs);
  }

  async translateText(input: TextTranslationInput): Promise<TranslationOutput> {
    const startMs = Date.now();
    const contextBlock = buildContextAndGlossaryBlock(
      input.conversationContext,
      input.glossaryHints,
      input.sourceLanguageHint
    );

    const promptText = [
      contextBlock,
      `\nSpoken utterance to translate into "${input.targetLanguage}":\n"${input.text}"`,
    ].join("\n");

    const payload = {
      systemInstruction: {
        parts: [{ text: buildTranslationSystemPrompt(input.targetLanguage) }],
      },
      contents: [
        {
          parts: [{ text: promptText }],
        },
      ],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: "application/json",
        responseSchema: RESPONSE_SCHEMA,
        thinkingConfig: {
          thinkingBudget: this.config.geminiThinkingBudget,
        },
      },
    };

    return this.executeWithRetry(payload, startMs);
  }

  private async executeWithRetry(payload: unknown, startMs: number): Promise<TranslationOutput> {
    if (!this.isConfigured()) {
      throw new ProviderNotConfiguredError("GEMINI_API_KEY is not configured on the backend.");
    }

    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const parsed = await this.callGemini(payload);
        return {
          ...parsed,
          provider: this.name,
          latencyMs: Date.now() - startMs,
        };
      } catch (err) {
        lastError = err;
        if (err instanceof UpstreamProviderError && err.retryable && attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 250));
          continue;
        }
        throw err;
      }
    }
    throw lastError;
  }

  private async callGemini(payload: unknown): Promise<Omit<TranslationOutput, "provider" | "latencyMs">> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      this.config.geminiModel
    )}:generateContent?key=${encodeURIComponent(this.config.geminiApiKey)}`;

    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.config.requestTimeoutMs),
      });
    } catch (err) {
      throw new UpstreamProviderError(
        err instanceof Error ? err.message : "Failed to reach Gemini API",
        504,
        true
      );
    }

    if (!response.ok) {
      const retryable = response.status === 429 || response.status >= 500;
      throw new UpstreamProviderError(
        `Gemini API returned HTTP ${response.status}`,
        response.status,
        retryable
      );
    }

    const body = (await response.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const jsonText = body.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!jsonText) {
      throw new UpstreamProviderError("Gemini API returned empty content", 502, false);
    }

    const parsed = JSON.parse(jsonText) as Partial<TranslationOutput>;
    return {
      transcript: (parsed.transcript ?? "").trim(),
      detectedLanguage: normalizeIsoLang(parsed.detectedLanguage),
      translatedText: (parsed.translatedText ?? "").trim(),
      confidence: typeof parsed.confidence === "number" ? parsed.confidence : 0.85,
      preservedTerms: Array.isArray(parsed.preservedTerms)
        ? parsed.preservedTerms.filter((t): t is string => typeof t === "string")
        : [],
    };
  }
}

export function normalizeIsoLang(raw: string | undefined): string {
  const cleaned = (raw ?? "").trim().toLowerCase().split(/[-_]/)[0];
  return cleaned.length >= 2 && cleaned.length <= 3 ? cleaned : "und";
}
