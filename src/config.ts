export type ProviderName = "gemini" | "openai";

export interface AppConfig {
  port: number;
  provider: ProviderName;
  geminiApiKey: string;
  geminiModel: string;
  geminiThinkingBudget: number;
  openaiApiKey: string;
  openaiModel: string;
  appClientToken: string;
  requestTimeoutMs: number;
  rateLimitRpm: number;
  maxAudioBytes: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const rawProvider = (env.LLM_PROVIDER ?? "gemini").trim().toLowerCase();
  const provider: ProviderName = rawProvider === "openai" ? "openai" : "gemini";

  return {
    port: parsePositiveInt(env.PORT, 8787),
    provider,
    geminiApiKey: (env.GEMINI_API_KEY ?? "").trim(),
    geminiModel: (env.GEMINI_MODEL ?? "gemini-3.5-flash-lite").trim().replace(/^models\//, ""),
    geminiThinkingBudget: parseNonNegativeInt(env.GEMINI_THINKING_BUDGET, 0),
    openaiApiKey: (env.OPENAI_API_KEY ?? "").trim(),
    openaiModel: (env.OPENAI_MODEL ?? "gpt-4o-mini").trim(),
    appClientToken: (env.APP_CLIENT_TOKEN ?? "").trim(),
    requestTimeoutMs: parsePositiveInt(env.REQUEST_TIMEOUT_MS, 15000),
    rateLimitRpm: parsePositiveInt(env.RATE_LIMIT_RPM, 60),
    maxAudioBytes: parsePositiveInt(env.MAX_AUDIO_BYTES, 2 * 1024 * 1024),
  };
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

function parseNonNegativeInt(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : fallback;
}
