import assert from "node:assert/strict";
import test from "node:test";
import type { AppConfig } from "../src/config.ts";
import { GeminiTranslationProvider } from "../src/providers/geminiProvider.ts";

function geminiConfig(model: string): AppConfig {
  return {
    port: 0,
    provider: "gemini",
    geminiApiKey: "test-key",
    geminiModel: model,
    geminiThinkingBudget: 0,
    openaiApiKey: "",
    openaiModel: "gpt-4o-mini",
    appClientToken: "",
    requestTimeoutMs: 5000,
    rateLimitRpm: 30,
    maxAudioBytes: 1024 * 1024,
  };
}

test("GeminiTranslationProvider strips models/ prefix and falls back on 404", async () => {
  const originalFetch = globalThis.fetch;
  const calledUrls: string[] = [];
  const calledBodies: Array<Record<string, unknown>> = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calledUrls.push(url);
    calledBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);

    if (url.includes("models/gemini-old-model:generateContent")) {
      return new Response(
        JSON.stringify({ error: { message: "models/gemini-old-model is not found" } }),
        { status: 404, headers: { "Content-Type": "application/json" } }
      );
    }

    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    transcript: "Hello",
                    detectedLanguage: "en",
                    translatedText: "హలో",
                    confidence: 0.95,
                    preservedTerms: [],
                  }),
                },
              ],
            },
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  }) as typeof fetch;

  try {
    const provider = new GeminiTranslationProvider(geminiConfig("models/gemini-old-model"));
    const result = await provider.translateText({
      text: "Hello",
      targetLanguage: "te",
      conversationContext: [],
      glossaryHints: [],
    });

    assert.equal(calledUrls.length, 2);
    assert.ok(calledUrls[0].includes("/models/gemini-old-model:generateContent"));
    assert.ok(calledUrls[1].includes("/models/gemini-3.5-flash-lite:generateContent"));

    const fallbackGenConfig = calledBodies[1].generationConfig as Record<string, unknown>;
    assert.deepEqual(fallbackGenConfig.thinkingConfig, { thinkingLevel: "MINIMAL" });
    assert.equal(result.translatedText, "హలో");
    assert.equal(result.provider, "gemini:gemini-3.5-flash-lite");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
