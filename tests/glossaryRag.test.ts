import assert from "node:assert/strict";
import test from "node:test";
import { retrieveRelevantGlossary } from "../src/rag/glossaryRag.ts";

test("RAG returns empty list when disabled so normal sentences pay zero prompt cost", () => {
  const result = retrieveRelevantGlossary({
    queryText: "Please check my BP and ECG report",
    ragEnabled: false,
    activeDomains: ["medical"],
    customGlossary: [{ term: "BP", preferredTranslation: "రక్తపోటు", domain: "custom" }],
  });
  assert.equal(result.length, 0);
});

test("RAG retrieves only relevant domain and custom terms and excludes unrelated ones", () => {
  const result = retrieveRelevantGlossary({
    queryText: "We have a daily standup after the production deploy",
    ragEnabled: true,
    activeDomains: ["medical", "software"],
    customGlossary: [
      { term: "Amma", preferredTranslation: "అమ్మ", domain: "custom" },
    ],
  });

  const terms = result.map((r) => r.term);
  assert.ok(terms.includes("standup"));
  assert.ok(terms.includes("deployment"));
  assert.ok(!terms.includes("ECG"));
  assert.ok(!terms.includes("Amma"));
});

test("RAG prioritizes custom user dictionary matches", () => {
  const result = retrieveRelevantGlossary({
    queryText: "Ask Ravi about the GST invoice before EOD",
    ragEnabled: true,
    activeDomains: ["business"],
    customGlossary: [
      { term: "Ravi", preferredTranslation: "రవి", domain: "custom" },
    ],
  });

  assert.equal(result[0].term, "Ravi");
  assert.ok(result.some((r) => r.term === "invoice"));
});
