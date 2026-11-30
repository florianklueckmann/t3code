import {
  BOT_APPEARANCE_ACCESSORIES,
  BOT_APPEARANCE_SHAPES,
  BotAppearance,
  BotId,
  ReceivedBotAppearance,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  botFigureShapes,
  completeBotAppearance,
  defaultBotAppearance,
  randomBotAppearance,
  resolveBotAppearance,
  resolveBotMood,
  sameBotAppearance,
  savedBotAppearance,
} from "./botAppearance.ts";

const encodeStored = Schema.encodeSync(Schema.fromJsonString(BotAppearance));
const decodeStored = Schema.decodeSync(Schema.fromJsonString(ReceivedBotAppearance));
const isBotAppearance = Schema.is(BotAppearance);
/** The appearance schema of clients that predate shapes and accessories. */
const decodeOldAppearance = Schema.decodeUnknownSync(
  Schema.Struct({ color: Schema.String, face: Schema.String, topper: Schema.String }),
);

describe("defaultBotAppearance", () => {
  // Every client derives an uncustomized Bot's look from its id; these must not drift.
  it.each([
    ["release-helper", { color: "sky", face: "curious", topper: "ears" }],
    ["docs-gardener", { color: "pink", face: "sleepy", topper: "ears" }],
    ["inbox-triage", { color: "violet", face: "curious", topper: "none" }],
    ["6a1f0b7e-3c2d-4e5f-8a9b-0c1d2e3f4a5b", { color: "amber", face: "curious", topper: "bow" }],
  ])("derives the same look for %s on every client", (botId, appearance) => {
    expect(defaultBotAppearance(botId)).toEqual(appearance);
  });

  it("draws a default Bot exactly like the rounded body without accessories", () => {
    const look = defaultBotAppearance("release-helper");
    expect(botFigureShapes(look, 24)).toEqual(botFigureShapes(completeBotAppearance(look), 24));
  });
});

describe("savedBotAppearance", () => {
  const id = BotId.make("release-helper");

  it("keeps a Bot without a saved look on its default", () => {
    expect(savedBotAppearance({ id, appearance: null })).toBeNull();
    expect(savedBotAppearance({ id })).toBeNull();
    expect(resolveBotAppearance({ id })).toEqual(defaultBotAppearance(id));
  });

  it("reads a look saved before parts existed as the rounded body", () => {
    expect(
      savedBotAppearance({ id, appearance: { color: "teal", face: "joy", topper: "bow" } }),
    ).toEqual({ color: "teal", face: "joy", topper: "bow", shape: "rounded", accessory: "none" });
  });

  it("replaces only the values this client does not know", () => {
    expect(
      savedBotAppearance({
        id,
        appearance: {
          color: "teal",
          face: "grumpy",
          topper: "crown",
          shape: "star",
          eyes: "laser",
          mouth: "grin",
          accessory: "cape",
        },
      }),
    ).toEqual({
      color: "teal",
      face: "curious",
      topper: "ears",
      shape: "rounded",
      mouth: "grin",
      accessory: "none",
    });
  });

  it("round-trips every part through the stored JSON", () => {
    const look = {
      color: "violet",
      face: "focused",
      topper: "antenna",
      shape: "capsule",
      eyes: "wide",
      mouth: "smile",
      accessory: "visor",
    } as const;
    expect(savedBotAppearance({ id, appearance: decodeStored(encodeStored(look)) })).toEqual(look);
  });

  it("decodes a look with parts on a client that only knows the first three fields", () => {
    expect(
      decodeOldAppearance({
        color: "lime",
        face: "joy",
        topper: "none",
        shape: "square",
        accessory: "glasses",
      }),
    ).toEqual({ color: "lime", face: "joy", topper: "none" });
  });
});

describe("sameBotAppearance", () => {
  it("treats a missing shape or accessory as the original body", () => {
    expect(
      sameBotAppearance(
        { color: "teal", face: "joy", topper: "bow" },
        { color: "teal", face: "joy", topper: "bow", shape: "rounded", accessory: "none" },
      ),
    ).toBe(true);
  });

  it("sees an eye override as a change", () => {
    const look = completeBotAppearance({ color: "teal", face: "joy", topper: "bow" });
    expect(sameBotAppearance(look, { ...look, eyes: "dot" })).toBe(false);
  });
});

describe("randomBotAppearance", () => {
  it("only picks values the schema accepts", () => {
    let seed = 7;
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let index = 0; index < 200; index += 1) {
      const look = randomBotAppearance(random);
      expect(isBotAppearance(look)).toBe(true);
      expect(BOT_APPEARANCE_SHAPES).toContain(look.shape);
      expect(BOT_APPEARANCE_ACCESSORIES).toContain(look.accessory);
    }
    expect(isBotAppearance(randomBotAppearance(() => 0.9999999))).toBe(true);
  });
});

describe("resolveBotMood", () => {
  it("shows the most urgent state across a Bot's conversations", () => {
    expect(resolveBotMood([])).toBe("idle");
    expect(resolveBotMood(["working", "done"])).toBe("done");
    expect(resolveBotMood(["done", "failed", "working"])).toBe("failed");
    expect(resolveBotMood(["failed", "attention"])).toBe("attention");
  });
});

describe("botFigureShapes", () => {
  const look = completeBotAppearance({
    color: "orange",
    face: "happy",
    topper: "antenna",
    accessory: "headset",
  });

  it("keeps body, topper and accessory through every mood", () => {
    const idle = botFigureShapes(look, 32, "idle");
    for (const mood of ["working", "attention", "done", "failed"] as const) {
      const shapes = botFigureShapes(look, 32, mood);
      expect(shapes.length).toBe(idle.length);
      // Body, sheen and cheeks lead; antenna and headset trail. Only the face may change.
      expect(shapes.slice(0, 5)).toEqual(idle.slice(0, 5));
      expect(shapes.slice(-6)).toEqual(idle.slice(-6));
    }
    expect(botFigureShapes(look, 32, "failed")).not.toEqual(idle);
  });

  it("drops fine detail at rail sizes", () => {
    expect(botFigureShapes(look, 14).length).toBeLessThan(botFigureShapes(look, 32).length);
  });
});
