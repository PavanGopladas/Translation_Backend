import http, { type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { pathToFileURL } from "node:url";
import { loadConfig, type AppConfig } from "./config.ts";
import { getClientKey, isAuthorizedRequest, SlidingWindowRateLimiter } from "./middleware/security.ts";
import { GeminiTranslationProvider } from "./providers/geminiProvider.ts";
import { OpenAiTranslationProvider } from "./providers/openaiProvider.ts";
import {
  ProviderNotConfiguredError,
  UpstreamProviderError,
  type ConversationTurn,
  type GlossaryEntry,
  type LlmTranslationProvider,
  type RagDomain,
} from "./providers/types.ts";
import { retrieveRelevantGlossary } from "./rag/glossaryRag.ts";

interface AudioRequestBody {
  audioBase64?: unknown;
  mimeType?: unknown;
  targetLanguage?: unknown;
  sourceLanguageHint?: unknown;
  transcriptHint?: unknown;
  conversationContext?: unknown;
  ragEnabled?: unknown;
  activeDomains?: unknown;
  customGlossary?: unknown;
}

interface TextRequestBody {
  text?: unknown;
  targetLanguage?: unknown;
  sourceLanguageHint?: unknown;
  conversationContext?: unknown;
  ragEnabled?: unknown;
  activeDomains?: unknown;
  customGlossary?: unknown;
}

export function createProvider(config: AppConfig): LlmTranslationProvider {
  return config.provider === "openai"
    ? new OpenAiTranslationProvider(config)
    : new GeminiTranslationProvider(config);
}

export function createTranslationServer(
  config: AppConfig = loadConfig(),
  provider: LlmTranslationProvider = createProvider(config)
): Server {
  const rateLimiter = new SlidingWindowRateLimiter(config.rateLimitRpm);

  return http.createServer(async (req, res) => {
    const startedAt = Date.now();
    const urlPath = (req.url ?? "/").split("?")[0];

    try {
      if (req.method === "GET" && urlPath === "/health") {
        sendJson(res, 200, {
          ok: true,
          provider: provider.name,
          model: config.provider === "gemini" ? config.geminiModel : config.openaiModel,
          configured: provider.isConfigured(),
          ragDomains: ["medical", "software", "business", "custom"],
        });
        return;
      }

      if (!isAuthorizedRequest(req, config.appClientToken)) {
        sendJson(res, 401, { error: "Unauthorized client token" });
        return;
      }

      const clientKey = getClientKey(req);
      if (!rateLimiter.allow(clientKey)) {
        sendJson(res, 429, { error: "Rate limit exceeded. Please slow down." });
        return;
      }

      if (req.method === "POST" && urlPath === "/v1/translate-audio") {
        const body = (await readJsonBody(req, config.maxAudioBytes * 2)) as AudioRequestBody;
        const audioBase64 = asNonEmptyString(body.audioBase64);
        const targetLanguage = asNonEmptyString(body.targetLanguage);
        if (!audioBase64 || !targetLanguage) {
          sendJson(res, 400, { error: "audioBase64 and targetLanguage are required." });
          return;
        }

        const estimatedBytes = Math.floor((audioBase64.length * 3) / 4);
        if (estimatedBytes > config.maxAudioBytes) {
          sendJson(res, 413, { error: "Audio segment exceeds maximum allowed size." });
          return;
        }

        const transcriptHint = asOptionalString(body.transcriptHint);
        const ragEnabled = body.ragEnabled === true;
        const activeDomains = parseDomains(body.activeDomains);
        const customGlossary = parseGlossary(body.customGlossary);
        const glossaryHints = retrieveRelevantGlossary({
          queryText: transcriptHint,
          ragEnabled,
          activeDomains,
          customGlossary,
        });

        const result = await provider.translateAudio({
          audioBase64,
          mimeType: asOptionalString(body.mimeType) ?? "audio/wav",
          targetLanguage,
          sourceLanguageHint: asOptionalString(body.sourceLanguageHint),
          transcriptHint,
          conversationContext: parseContext(body.conversationContext),
          glossaryHints,
        });

        sendJson(res, 200, {
          ...result,
          ragTermsUsed: glossaryHints.map((g) => g.term),
        });
        return;
      }

      if (req.method === "POST" && urlPath === "/v1/translate-text") {
        const body = (await readJsonBody(req, 128 * 1024)) as TextRequestBody;
        const text = asNonEmptyString(body.text);
        const targetLanguage = asNonEmptyString(body.targetLanguage);
        if (!text || !targetLanguage) {
          sendJson(res, 400, { error: "text and targetLanguage are required." });
          return;
        }

        const ragEnabled = body.ragEnabled === true;
        const glossaryHints = retrieveRelevantGlossary({
          queryText: text,
          ragEnabled,
          activeDomains: parseDomains(body.activeDomains),
          customGlossary: parseGlossary(body.customGlossary),
        });

        const result = await provider.translateText({
          text,
          sourceLanguageHint: asOptionalString(body.sourceLanguageHint),
          targetLanguage,
          conversationContext: parseContext(body.conversationContext),
          glossaryHints,
        });

        sendJson(res, 200, {
          ...result,
          ragTermsUsed: glossaryHints.map((g) => g.term),
        });
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      if (err instanceof ProviderNotConfiguredError) {
        sendJson(res, 503, { error: err.message });
      } else if (err instanceof UpstreamProviderError) {
        sendJson(res, err.statusCode, { error: err.message });
      } else if (err instanceof PayloadError) {
        sendJson(res, err.statusCode, { error: err.message });
      } else {
        sendJson(res, 500, { error: "Internal translation service error" });
      }
    } finally {
      // Privacy rule: log only metadata (status & latency), never transcript or translation text.
      console.info(`${req.method ?? "?"} ${urlPath} -> ${res.statusCode} (${Date.now() - startedAt}ms)`);
    }
  });
}

class PayloadError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode: number) {
    super(message);
    this.statusCode = statusCode;
  }
}

async function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new PayloadError("Request payload too large", 413);
    }
    chunks.push(buf);
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new PayloadError("Invalid JSON request body", 400);
  }
}

function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function parseDomains(raw: unknown): RagDomain[] {
  if (!Array.isArray(raw)) return [];
  const valid = new Set<RagDomain>(["medical", "software", "business", "custom"]);
  return raw.filter((d): d is RagDomain => typeof d === "string" && valid.has(d as RagDomain));
}

function parseContext(raw: unknown): ConversationTurn[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
    .map((item) => ({
      sourceLang: typeof item.sourceLang === "string" ? item.sourceLang : "und",
      originalText: typeof item.originalText === "string" ? item.originalText : "",
      translatedText: typeof item.translatedText === "string" ? item.translatedText : "",
    }))
    .filter((t) => t.originalText.length > 0 && t.translatedText.length > 0)
    .slice(-4);
}

function parseGlossary(raw: unknown): GlossaryEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
    .map((item) => ({
      term: typeof item.term === "string" ? item.term.trim() : "",
      preferredTranslation:
        typeof item.preferredTranslation === "string" ? item.preferredTranslation.trim() : "",
      domain: (typeof item.domain === "string" ? item.domain : "custom") as RagDomain,
      notes: typeof item.notes === "string" ? item.notes.trim() : undefined,
    }))
    .filter((g) => g.term.length > 0 && g.preferredTranslation.length > 0);
}

const isMainModule =
  typeof process.argv[1] === "string" && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMainModule) {
  const config = loadConfig();
  const server = createTranslationServer(config);
  server.listen(config.port, "0.0.0.0", () => {
    console.info(`BackgroundTranslation backend listening on http://0.0.0.0:${config.port} (provider=${config.provider})`);
  });
}
