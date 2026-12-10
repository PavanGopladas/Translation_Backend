import type { AppConfig } from "../config.ts";
import { normalizeIsoLang } from "./geminiProvider.ts";
import { buildContextAndGlossaryBlock, buildTranslationSystemPrompt } from "./promptBuilder.ts";
import {
  ProviderNotConfiguredError,
  UpstreamProviderError,
  type AudioTranslationInput,
  type LlmTranslationProvider,
  type TextTranslationInput,
  type TranslationOutput,
} from "./types.ts";

/**
 * Modular OpenAI adapter implementing the same [LlmTranslationProvider] contract
 * so LLM_PROVIDER=openai can be swapped in via environment config without Android changes.
 */
export class OpenAiTranslationProvider implements LlmTranslationProvider {
  readonly name = "openai";
  private readonly config: AppConfig;

  constructor(config: AppConfig) {
    this.config = config;
  }

  isConfigured(): boolean {
    return this.config.openaiApiKey.length > 0;
  }

  async translateAudio(input: AudioTranslationInput): Promise<TranslationOutput> {
    if (!this.isConfigured()) {
      throw new ProviderNotConfiguredError("OPENAI_API_KEY is not configured on the backend.");
    }
    const startMs = Date.now();
    const audioBuffer = Buffer.from(input.audioBase64, "base64");
    const formData = new FormData();
    formData.append("file", new Blob([audioBuffer], { type: input.mimeType }), "speech.wav");
    formData.append("model", "whisper-1");
    formData.append("response_format", "verbose_json");
    if (input.sourceLanguageHint && input.sourceLanguageHint !== "auto") {
      formData.append("language", input.sourceLanguageHint);
    }

    const sttResp = await fetch("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: `Bearer ${this.config.openaiApiKey}` },
      body: formData,
      signal: AbortSignal.timeout(this.config.requestTimeoutMs),
    });

    if (!sttResp.ok) {
      throw new UpstreamProviderError(
        `OpenAI STT returned HTTP ${sttResp.status}`,
        sttResp.status,
        sttResp.status === 429 || sttResp.status >= 500
      );
    }

    const sttJson = (await sttResp.json()) as { text?: string; language?: string };
    const transcript = (sttJson.text ?? "").trim();
    const detectedLang = normalizeIsoLang(sttJson.language);
    if (!transcript) {
      return {
        transcript: "",
        detectedLanguage: detectedLang,
        translatedText: "",
        confidence: 0,
        preservedTerms: [],
        provider: this.name,
        latencyMs: Date.now() - startMs,
      };
    }

    const translated = await this.translateText({
      text: transcript,
      sourceLanguageHint: detectedLang === "und" ? input.sourceLanguageHint : detectedLang,
      targetLanguage: input.targetLanguage,
      conversationContext: input.conversationContext,
      glossaryHints: input.glossaryHints,
    });

    return {
      ...translated,
      latencyMs: Date.now() - startMs,
    };
  }

  async translateText(input: TextTranslationInput): Promise<TranslationOutput> {
    if (!this.isConfigured()) {
      throw new ProviderNotConfiguredError("OPENAI_API_KEY is not configured on the backend.");
    }
    const startMs = Date.now();
    const contextBlock = buildContextAndGlossaryBlock(
      input.conversationContext,
      input.glossaryHints,
      input.sourceLanguageHint
    );

    const resp = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.config.openaiApiKey}`,
      },
      body: JSON.stringify({
        model: this.config.openaiModel,
        temperature: 0.2,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content:
              buildTranslationSystemPrompt(input.targetLanguage) +
              '\nRespond with JSON keys: {"transcript","detectedLanguage","translatedText","confidence","preservedTerms"}.',
          },
          {
            role: "user",
            content: `${contextBlock}\n\nUtterance to translate into "${input.targetLanguage}":\n"${input.text}"`,
          },
        ],
      }),
      signal: AbortSignal.timeout(this.config.requestTimeoutMs),
    });

    if (!resp.ok) {
      throw new UpstreamProviderError(
        `OpenAI chat returned HTTP ${resp.status}`,
        resp.status,
        resp.status === 429 || resp.status >= 500
      );
    }

    const body = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const rawJson = body.choices?.[0]?.message?.content;
    if (!rawJson) {
      throw new UpstreamProviderError("OpenAI returned empty response", 502, false);
    }

    const parsed = JSON.parse(rawJson) as Partial<TranslationOutput>;
    return {
      transcript: (parsed.transcript ?? input.text).trim(),
      detectedLanguage: normalizeIsoLang(parsed.detectedLanguage ?? input.sourceLanguageHint),
      translatedText: (parsed.translatedText ?? "").trim(),
      confidence: typeof parsed.confidence === "number" ? parsed.confidence : 0.85,
      preservedTerms: Array.isArray(parsed.preservedTerms) ? parsed.preservedTerms : [],
      provider: this.name,
      latencyMs: Date.now() - startMs,
    };
  }
}
