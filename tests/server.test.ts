import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import type { AppConfig } from "../src/config.ts";
import type {
  AudioTranslationInput,
  LlmTranslationProvider,
  TextTranslationInput,
  TranslationOutput,
} from "../src/providers/types.ts";
import { createTranslationServer } from "../src/server.ts";

function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    port: 0,
    provider: "gemini",
    geminiApiKey: "test-key",
    geminiModel: "gemini-3.5-flash-lite",
    geminiThinkingBudget: 0,
    openaiApiKey: "",
    openaiModel: "gpt-4o-mini",
    appClientToken: "secret-client-token",
    requestTimeoutMs: 5000,
    rateLimitRpm: 30,
    maxAudioBytes: 1024 * 1024,
    ...overrides,
  };
}

class StubTestProvider implements LlmTranslationProvider {
  readonly name = "stub-test";
  lastAudioInput: AudioTranslationInput | null = null;
  lastTextInput: TextTranslationInput | null = null;

  isConfigured(): boolean {
    return true;
  }

  async translateAudio(input: AudioTranslationInput): Promise<TranslationOutput> {
    this.lastAudioInput = input;
    return {
      transcript: "It's raining cats and dogs",
      detectedLanguage: "en",
      translatedText: "భారీ వర్షం పడుతోంది",
      confidence: 0.96,
      preservedTerms: [],
      provider: this.name,
      latencyMs: 42,
    };
  }

  async translateText(input: TextTranslationInput): Promise<TranslationOutput> {
    this.lastTextInput = input;
    return {
      transcript: input.text,
      detectedLanguage: input.sourceLanguageHint ?? "en",
      translatedText: "సెర్వర్ డిప్లాయ్‌మెంట్ పూర్తయింది",
      confidence: 0.95,
      preservedTerms: ["deployment"],
      provider: this.name,
      latencyMs: 25,
    };
  }
}

test("server enforces bearer auth, health check, RAG injection, and audio/text endpoints", async () => {
  const provider = new StubTestProvider();
  const server = createTranslationServer(testConfig(), provider);

  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const healthResp = await fetch(`${baseUrl}/health`);
    assert.equal(healthResp.status, 200);
    const healthJson = (await healthResp.json()) as { ok: boolean; configured: boolean };
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.configured, true);

    const unauthorized = await fetch(`${baseUrl}/v1/translate-text`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Hello", targetLanguage: "te" }),
    });
    assert.equal(unauthorized.status, 401);

    const textResp = await fetch(`${baseUrl}/v1/translate-text`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer secret-client-token",
      },
      body: JSON.stringify({
        text: "The production deployment finished",
        targetLanguage: "te",
        ragEnabled: true,
        activeDomains: ["software", "medical"],
        conversationContext: [
          { sourceLang: "en", originalText: "Are we ready?", translatedText: "మనం సిద్ధంగా ఉన్నామా?" },
        ],
      }),
    });
    assert.equal(textResp.status, 200);
    const textJson = (await textResp.json()) as { translatedText: string; ragTermsUsed: string[] };
    assert.equal(textJson.translatedText, "సెర్వర్ డిప్లాయ్‌మెంట్ పూర్తయింది");
    assert.deepEqual(textJson.ragTermsUsed, ["deployment"]);
    assert.equal(provider.lastTextInput?.conversationContext.length, 1);

    const audioResp = await fetch(`${baseUrl}/v1/translate-audio`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer secret-client-token",
      },
      body: JSON.stringify({
        audioBase64: Buffer.from("RIFFdummywav").toString("base64"),
        mimeType: "audio/wav",
        targetLanguage: "te",
        ragEnabled: false,
      }),
    });
    assert.equal(audioResp.status, 200);
    const audioJson = (await audioResp.json()) as { detectedLanguage: string; translatedText: string };
    assert.equal(audioJson.detectedLanguage, "en");
    assert.equal(audioJson.translatedText, "భారీ వర్షం పడుతోంది");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
