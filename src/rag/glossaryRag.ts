import type { GlossaryEntry, RagDomain } from "../providers/types.ts";

const BUILT_IN_DOMAIN_GLOSSARIES: Record<Exclude<RagDomain, "custom">, GlossaryEntry[]> = {
  medical: [
    {
      term: "BP",
      aliases: ["blood pressure", "bp reading"],
      preferredTranslation: "Blood Pressure (BP)",
      domain: "medical",
      notes: "Keep BP acronym recognizable alongside translated medical term",
    },
    {
      term: "hypertension",
      aliases: ["high bp", "high blood pressure"],
      preferredTranslation: "high blood pressure / hypertension",
      domain: "medical",
    },
    {
      term: "fasting sugar",
      aliases: ["fasting blood sugar", "fbs", "diabetes"],
      preferredTranslation: "fasting blood glucose",
      domain: "medical",
    },
    {
      term: "prescription",
      aliases: ["rx", "medicines list", "dosage"],
      preferredTranslation: "doctor's prescription",
      domain: "medical",
    },
    {
      term: "ECG",
      aliases: ["ekg", "electrocardiogram"],
      preferredTranslation: "ECG heart test",
      domain: "medical",
    },
  ],
  software: [
    {
      term: "standup",
      aliases: ["daily standup", "scrum"],
      preferredTranslation: "daily standup meeting (keep 'standup')",
      domain: "software",
    },
    {
      term: "PR",
      aliases: ["pull request", "merge request"],
      preferredTranslation: "Pull Request (PR)",
      domain: "software",
    },
    {
      term: "deployment",
      aliases: ["deploy", "rollout", "prod release"],
      preferredTranslation: "production deployment",
      domain: "software",
    },
    {
      term: "latency",
      aliases: ["p95", "response time", "lag"],
      preferredTranslation: "response latency",
      domain: "software",
    },
    {
      term: "API",
      aliases: ["endpoint", "webhook", "rest api"],
      preferredTranslation: "API (keep acronym unchanged)",
      domain: "software",
    },
  ],
  business: [
    {
      term: "KPI",
      aliases: ["key performance indicator", "metrics", "okr"],
      preferredTranslation: "KPI performance target",
      domain: "business",
    },
    {
      term: "invoice",
      aliases: ["gst bill", "billing", "po"],
      preferredTranslation: "GST invoice / bill",
      domain: "business",
    },
    {
      term: "deadline",
      aliases: ["eta", "due date", "eod"],
      preferredTranslation: "target deadline",
      domain: "business",
    },
    {
      term: "onboarding",
      aliases: ["client onboarding", "kickoff"],
      preferredTranslation: "onboarding process",
      domain: "business",
    },
  ],
};

export interface RagRetrievalRequest {
  queryText?: string;
  ragEnabled: boolean;
  activeDomains: RagDomain[];
  customGlossary: GlossaryEntry[];
  maxResults?: number;
}

/**
 * Lightweight, zero-infrastructure glossary & terminology retriever.
 * Uses normalized token matching + alias overlap + character trigram similarity
 * so ordinary sentences without domain terms incur zero unnecessary prompt bloat.
 */
export function retrieveRelevantGlossary(req: RagRetrievalRequest): GlossaryEntry[] {
  if (!req.ragEnabled) return [];

  const maxResults = req.maxResults ?? 5;
  const candidatePool: GlossaryEntry[] = [...req.customGlossary];
  for (const domain of req.activeDomains) {
    if (domain !== "custom" && BUILT_IN_DOMAIN_GLOSSARIES[domain]) {
      candidatePool.push(...BUILT_IN_DOMAIN_GLOSSARIES[domain]);
    }
  }

  if (candidatePool.length === 0) return [];

  const query = (req.queryText ?? "").trim();
  // When audio has no transcriptHint yet, return only small high-priority custom terms.
  if (!query) {
    return req.customGlossary.slice(0, maxResults);
  }

  const queryLower = query.toLowerCase();
  const queryTokens = tokenize(queryLower);

  const scored = candidatePool
    .map((entry) => ({
      entry,
      score: scoreEntry(entry, queryLower, queryTokens),
    }))
    .filter((item) => item.score >= 0.35)
    .sort((a, b) => b.score - a.score);

  const deduped = new Map<string, GlossaryEntry>();
  for (const item of scored) {
    const key = item.entry.term.toLowerCase();
    if (!deduped.has(key)) {
      deduped.set(key, item.entry);
    }
    if (deduped.size >= maxResults) break;
  }

  return Array.from(deduped.values());
}

function scoreEntry(entry: GlossaryEntry, queryLower: string, queryTokens: Set<string>): number {
  const candidates = [entry.term, ...(entry.aliases ?? [])];
  let best = 0;

  for (const rawCandidate of candidates) {
    const candidate = rawCandidate.trim().toLowerCase();
    if (!candidate) continue;

    if (containsWholeTerm(queryLower, candidate)) {
      best = Math.max(best, entry.domain === "custom" ? 1.0 : 0.92);
      continue;
    }

    const candTokens = tokenize(candidate);
    if (candTokens.size > 0 && queryTokens.size > 0) {
      let matches = 0;
      for (const t of candTokens) {
        if (queryTokens.has(t)) matches++;
      }
      if (matches > 0) {
        best = Math.max(best, matches / candTokens.size);
      }
    }

    // Light fuzzy similarity for slightly misspelled ASR words (length >= 4)
    if (candidate.length >= 4) {
      for (const token of queryTokens) {
        if (token.length >= 4) {
          const sim = trigramJaccard(candidate, token);
          if (sim >= 0.5) {
            best = Math.max(best, sim * 0.85);
          }
        }
      }
    }
  }

  return best;
}

function containsWholeTerm(text: string, term: string): boolean {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}([^\\p{L}\\p{N}]|$)`, "iu");
  return pattern.test(text);
}

function tokenize(text: string): Set<string> {
  return new Set(
    text
      .split(/[^\p{L}\p{N}]+/u)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2)
  );
}

function trigramJaccard(a: string, b: string): number {
  if (a === b) return 1;
  const triA = trigrams(a);
  const triB = trigrams(b);
  if (triA.size === 0 || triB.size === 0) return 0;
  let intersection = 0;
  for (const g of triA) {
    if (triB.has(g)) intersection++;
  }
  const union = triA.size + triB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function trigrams(s: string): Set<string> {
  const padded = ` ${s} `;
  const set = new Set<string>();
  for (let i = 0; i <= padded.length - 3; i++) {
    set.add(padded.slice(i, i + 3));
  }
  return set;
}
