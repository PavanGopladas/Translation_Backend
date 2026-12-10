export type RagDomain = "medical" | "software" | "business" | "custom";

export interface GlossaryEntry {
  term: string;
  preferredTranslation: string;
  domain: RagDomain;
  aliases?: string[];
  notes?: string;
}

export interface ConversationTurn {
  sourceLang: string;
  originalText: string;
  translatedText: string;
}

export interface AudioTranslationInput {
  audioBase64: string;
  mimeType: string;
  targetLanguage: string;
  sourceLanguageHint?: string;
  transcriptHint?: string;
  conversationContext: ConversationTurn[];
  glossaryHints: GlossaryEntry[];
}

export interface TextTranslationInput {
  text: string;
  sourceLanguageHint?: string;
  targetLanguage: string;
  conversationContext: ConversationTurn[];
  glossaryHints: GlossaryEntry[];
}

export interface TranslationOutput {
  transcript: string;
  detectedLanguage: string;
  translatedText: string;
  confidence: number;
  preservedTerms: string[];
  provider: string;
  latencyMs: number;
}

export interface LlmTranslationProvider {
  readonly name: string;
  isConfigured(): boolean;
  translateAudio(input: AudioTranslationInput): Promise<TranslationOutput>;
  translateText(input: TextTranslationInput): Promise<TranslationOutput>;
}

export class ProviderNotConfiguredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderNotConfiguredError";
  }
}

export class UpstreamProviderError extends Error {
  readonly statusCode: number;
  readonly retryable: boolean;

  constructor(message: string, statusCode: number, retryable: boolean) {
    super(message);
    this.name = "UpstreamProviderError";
    this.statusCode = statusCode;
    this.retryable = retryable;
  }
}
