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

const FALLBACK_MODELS = ["gemini-3.5-flash-lite", "gemini-2.5-flash", "gemini-2.0-flash"];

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

    const systemText = buildTranslationSystemPrompt(input.targetLanguage);
    const parts = [
      {
        inlineData: {
          mimeType: input.mimeType,
          data: input.audioBase64,
        },
      },
      { text: promptText },
    ];

    return this.executeWithModelFallback(systemText, parts, startMs);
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

    const systemText = buildTranslationSystemPrompt(input.targetLanguage);
    return this.executeWithModelFallback(systemText, [{ text: promptText }], startMs);
  }

  private async executeWithModelFallback(
    systemText: string,
    parts: Array<Record<string, unknown>>,
    startMs: number
  ): Promise<TranslationOutput> {
    if (!this.isConfigured()) {
      throw new ProviderNotConfiguredError("GEMINI_API_KEY is not configured on the backend.");
    }

    const primary = this.config.geminiModel.replace(/^models\//, "");
    const candidateModels = [primary, ...FALLBACK_MODELS.filter((m) => m !== primary)];

    let lastError: unknown;
    for (const modelId of candidateModels) {
      try {
        const parsed = await this.executeSingleModelWithRetry(modelId, systemText, parts);
        return {
          ...parsed,
          provider: `${this.name}:${modelId}`,
          latencyMs: Date.now() - startMs,
        };
      } catch (err) {
        lastError = err;
        // Only fall through to next candidate model if Gemini returned 404 (model not found/retired)
        if (err instanceof UpstreamProviderError && err.statusCode === 404) {
          continue;
        }
        throw err;
      }
    }
    throw lastError;
  }

  private async executeSingleModelWithRetry(
    modelId: string,
    systemText: string,
    parts: Array<Record<string, unknown>>
  ): Promise<Omit<TranslationOutput, "provider" | "latencyMs">> {
    const payload = this.buildPayload(modelId, systemText, parts);

    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await this.callGemini(modelId, payload);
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

  private buildPayload(
    modelId: string,
    systemText: string,
    parts: Array<Record<string, unknown>>
  ): Record<string, unknown> {
    const isGemini3OrNewer = modelId.startsWith("gemini-3") || modelId.startsWith("gemini-4");
    const generationConfig: Record<string, unknown> = {
      responseMimeType: "application/json",
      responseSchema: RESPONSE_SCHEMA,
    };

    if (isGemini3OrNewer) {
      generationConfig.thinkingConfig = {
        thinkingLevel: "MINIMAL",
      };
    } else {
      generationConfig.temperature = 0.2;
      if (modelId.startsWith("gemini-2.5")) {
        generationConfig.thinkingConfig = {
          thinkingBudget: this.config.geminiThinkingBudget,
        };
      }
    }

    return {
      systemInstruction: {
        parts: [{ text: systemText }],
      },
      contents: [
        {
          role: "user",
          parts,
        },
      ],
      generationConfig,
    };
  }

  private async callGemini(
    modelId: string,
    payload: Record<string, unknown>
  ): Promise<Omit<TranslationOutput, "provider" | "latencyMs">> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      modelId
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
      const detail = await readUpstreamErrorMessage(response);
      const retryable = response.status === 429 || response.status >= 500;
      const suffix = detail ? `: ${detail}` : "";
      throw new UpstreamProviderError(
        `Gemini API (${modelId}) returned HTTP ${response.status}${suffix}`,
        response.status,
        retryable
      );
    }

    const body = (await response.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const jsonText = body.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!jsonText) {
      throw new UpstreamProviderError(`Gemini API (${modelId}) returned empty content`, 502, false);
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

async function readUpstreamErrorMessage(response: Response): Promise<string> {
  try {
    const raw = await response.text();
    const json = JSON.parse(raw) as { error?: { message?: string } };
    return (json.error?.message ?? raw).slice(0, 200).trim();
  } catch {
    return "";
  }
}

export function normalizeIsoLang(raw: string | undefined): string {
  const cleaned = (raw ?? "").trim().toLowerCase().split(/[-_]/)[0];
  return cleaned.length >= 2 && cleaned.length <= 3 ? cleaned : "und";
}
