import { describe, expect, it } from "vite-plus/test";

import { ComposerContextId, GuestMessageId } from "@t3tools/contracts";

import { resolveUserMessageFileCards, resolveUserMessagePresentation } from "./userMessage.ts";

describe("resolveUserMessageFileCards", () => {
  const file = {
    type: "file" as const,
    id: "report",
    name: "report.pdf",
    mimeType: "application/pdf",
    sizeBytes: 1024,
  };
  const record = {
    ...file,
    version: 1 as const,
    kind: "file" as const,
    contextId: ComposerContextId.make("report"),
    label: file.name,
    attachmentId: file.id,
  };
  const context = { version: 1 as const, records: [record] };
  const reference = "[report.pdf](t3-context://v1/file/report)";

  it("shows file cards for bare attachments and bound file references", () => {
    for (const text of ["", " \n", reference]) {
      expect(resolveUserMessageFileCards({ text, attachments: [file], context })).toEqual([file]);
    }
    expect(
      resolveUserMessageFileCards({
        text: `${reference}\n${reference}`,
        attachments: [file],
        context,
      }),
    ).toEqual([file]);
  });

  it("keeps words and unavailable or non-file references in the bubble", () => {
    for (const text of [
      `read ${reference}`,
      "[missing.pdf](t3-context://v1/file/missing)",
      "[report.pdf](t3-context://v1/mention/report)",
    ]) {
      expect(resolveUserMessageFileCards({ text, attachments: [file], context })).toBeNull();
    }
    expect(resolveUserMessageFileCards({ text: reference, attachments: [file] })).toBeNull();
    expect(
      resolveUserMessageFileCards({
        text: reference,
        attachments: [file],
        context: {
          version: 1,
          records: [
            {
              version: 1,
              kind: "file",
              contextId: record.contextId,
              label: file.name,
              payload: {},
            },
          ],
        },
      }),
    ).toBeNull();
    expect(
      resolveUserMessageFileCards({
        text: reference,
        attachments: [{ ...file, id: "other" }],
        context,
      }),
    ).toBeNull();
  });
});

describe("resolveUserMessagePresentation", () => {
  it("shows a guest's own words and name, not the attributed text the agent reads", () => {
    expect(
      resolveUserMessagePresentation({
        role: "user",
        createdBy: "user",
        text: "Message from guest Sam, sent by the owner:\n\nWhy?",
        context: {
          guest: {
            guestMessageId: GuestMessageId.make("guest-message:one"),
            name: "Sam",
            text: "Why?",
          },
        },
      }),
    ).toEqual({ text: "Why?", attribution: "guest", scheduledTaskId: undefined, guestName: "Sam" });
  });

  it("folds a Bot's own Home check and note refresh prompts instead of showing them as sent", () => {
    const home = "bot-home:bot-1:project-1";
    for (const [id, title] of [
      [`bot-home-check:${home}:2026-11-24T21:40:00.000Z`, "Home check"],
      [`bot-home-check-early:${home}:2026-11-24T10:14:00.000Z`, "Early Home check"],
      [`bot-maintenance:note:${home}:7`, "Note refresh"],
      ["bot-task-update:bot-task:1:completed:run-1", "Task update"],
    ] as const) {
      const text = "Daily Home check: decide whether anything here needs the user.";
      expect(
        resolveUserMessagePresentation({
          id,
          role: "user",
          createdBy: "agent",
          creationSource: "server",
          text,
        }),
      ).toEqual({ text, attribution: "automation", scheduledTaskId: undefined, title });
      expect(
        resolveUserMessagePresentation({ id, role: "user", createdBy: "user", text }),
      ).toMatchObject({ attribution: null });
    }
  });
});
