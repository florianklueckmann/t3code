import * as NodeAssert from "node:assert/strict";
import { describe, it } from "vite-plus/test";

import {
  buildCodexAdditionalContext,
  buildCodexApplicationInstructions,
  CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
  splitCodexContextValue,
} from "./CodexDeveloperInstructions.ts";

describe("buildCodexApplicationInstructions", () => {
  it("splits long instructions into ordered entries under the cap without losing text", () => {
    const line = "Prefer the campaign vault. 🐉 Ünterwegs.\n";
    const instructions = line.repeat(400);
    const context = buildCodexApplicationInstructions(instructions);
    const keys = Object.keys(context);
    NodeAssert.ok(keys.length > 1);
    NodeAssert.deepEqual(keys, [...keys].sort());
    for (const entry of Object.values(context)) {
      NodeAssert.equal(entry.kind, "application");
      NodeAssert.ok(
        Buffer.byteLength(entry.value, "utf8") <= CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
      );
      NodeAssert.ok(entry.value.endsWith("\n"), "chunks break at line ends when they can");
    }
    NodeAssert.equal(
      Object.values(context)
        .map((entry) => entry.value)
        .join(""),
      instructions,
    );
  });

  it("cuts a long line between code points", () => {
    const chunks = splitCodexContextValue("🐉".repeat(10), 9);
    NodeAssert.deepEqual(chunks, ["🐉🐉", "🐉🐉", "🐉🐉", "🐉🐉", "🐉🐉"]);
  });
});

describe("buildCodexAdditionalContext", () => {
  describe.each([
    { model: "custom-model", modelName: "Custom 🦊 Model", reasoningEffort: "xhigh" },
  ])("with runtime $model", (runtime) => {
    it.each([{ browser: true, device: true }])(
      "keeps every entry within Codex's per-entry cap with tools %j",
      (availability) => {
        const context = buildCodexAdditionalContext(runtime, availability);

        for (const [key, entry] of Object.entries(context)) {
          // Codex counts ceil(UTF-8 bytes / 4) tokens, excluding keys and wrappers.
          const bytes = Buffer.byteLength(entry.value, "utf8");
          const limit = CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES;
          NodeAssert.ok(
            bytes <= limit,
            `${key}: ${bytes} UTF-8 bytes exceeds Codex's ${limit}-byte per-entry cap by ${bytes - limit} bytes; split the instructions into separate entries to avoid silent truncation`,
          );
        }
      },
    );
  });
});
