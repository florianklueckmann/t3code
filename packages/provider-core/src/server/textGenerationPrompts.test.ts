import { describe, expect, it } from "vite-plus/test";

import { buildPrContentPrompt, buildThreadTitlePrompt } from "./textGenerationPrompts.ts";
import {
  buildConversationSummaryPrompt,
  conversationSummaryChunks,
} from "./textGenerationPrompts.ts";
import { normalizeCliError } from "./textGenerationUtils.ts";

describe("conversation summary source", () => {
  it("passes every message whole, split into calls instead of truncated", () => {
    const messages = Array.from({ length: 24 }, (_, index) => ({
      role: "assistant" as const,
      runOrdinal: index + 1,
      text: `${"x".repeat(9_000)} fact ${index + 1}`,
    }));
    const chunks = conversationSummaryChunks(messages);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.flat()).toEqual(messages);
    for (const chunk of chunks) {
      const { prompt } = buildConversationSummaryPrompt({ messages: chunk });
      expect(prompt.length).toBeLessThan(170_000);
      for (const message of chunk)
        expect(prompt).toMatch(new RegExp(`fact ${message.runOrdinal}(\\n|$)`));
    }
  });

  it("continues a message longer than one call in the next, under the same label", () => {
    const text = `${"x".repeat(320_000)} decision at the end`;
    const chunks = conversationSummaryChunks([{ role: "user", runOrdinal: 7, text }]);
    expect(chunks.length).toBeGreaterThan(2);
    expect(
      chunks
        .flat()
        .map((piece) => piece.text)
        .join(""),
    ).toBe(text);
    const last = buildConversationSummaryPrompt({ messages: chunks.at(-1)! }).prompt;
    expect(last).toContain("[run 7, user]\n");
    expect(last).toMatch(/decision at the end$/);
  });
});

describe("normalizeCliError", () => {
  it("does not expose CLI failure details in the public error message", () => {
    const result = normalizeCliError(
      "codex",
      "generateCommitMessage",
      new Error("request failed with access_token=secret-token"),
      "Failed to generate a commit message",
    );

    expect(result.detail).toBe("Failed to generate a commit message");
    expect(result.message).not.toContain("secret-token");
  });
});

describe("buildThreadTitlePrompt", () => {
  it("names the project to leave out and puts the user's instructions above the limits", () => {
    for (const previousTitle of [undefined, "Hyperdrive Config Crash"]) {
      const { prompt } = buildThreadTitlePrompt({
        message: "hyperdrive init crashes without a config",
        previousTitle,
        projectTitle: "Hyperdrive",
        instructions: "Prefix every title with the team name.",
      });
      expect(prompt).toContain('Never include the project name ("Hyperdrive")');
      expect(prompt).not.toContain("fewer than 40 characters");
      expect(prompt).toContain("Title instructions from the user:\nPrefix every title");
    }
    expect(buildThreadTitlePrompt({ message: "Fix login", instructions: " " }).prompt).toContain(
      "3-8 words, fewer than 40 characters.",
    );
  });
});

describe("buildPrContentPrompt", () => {
  const change = {
    baseBranch: "main",
    headBranch: "feature/subtract",
    commitSummary: "Add subtract helper",
    diffSummary: "math.ts | 4 ++++",
    diffPatch: "+export function subtract(a: number, b: number) {",
  };
  const requiredHeadings =
    "body must be markdown and include headings '## Summary' and '## Testing'";

  it("lets custom instructions replace the default body format", () => {
    const { prompt } = buildPrContentPrompt({
      ...change,
      policy: {
        kind: "custom",
        inferRepositoryConventions: false,
        changeRequestInstructions:
          "Always leave the PR/MR description completely empty. Do not include headings, summaries, testing notes, or attribution.",
      },
    });
    expect(prompt).toContain("Always leave the PR/MR description completely empty.");
    expect(prompt).not.toContain(requiredHeadings);
  });

  it("asks for Summary and Testing headings when nothing overrides them", () => {
    expect(buildPrContentPrompt(change).prompt).toContain(requiredHeadings);
  });
});
