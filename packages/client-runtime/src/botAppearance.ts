import {
  BOT_APPEARANCE_ACCESSORIES,
  BOT_APPEARANCE_COLORS,
  BOT_APPEARANCE_EYES,
  BOT_APPEARANCE_FACES,
  BOT_APPEARANCE_MOUTHS,
  BOT_APPEARANCE_SHAPES,
  BOT_APPEARANCE_TOPPERS,
  type BotAppearance,
  type BotSummary,
} from "@t3tools/contracts";

type BotColor = BotAppearance["color"];
type BotFace = BotAppearance["face"];
type BotShape = NonNullable<BotAppearance["shape"]>;
type BotEyes = NonNullable<BotAppearance["eyes"]>;
type BotMouth = NonNullable<BotAppearance["mouth"]>;

interface PartOption<T extends string> {
  readonly value: T;
  readonly label: string;
}

function options<T extends string>(values: ReadonlyArray<T>): ReadonlyArray<PartOption<T>> {
  return values.map((value) => ({ value, label: value.charAt(0).toUpperCase() + value.slice(1) }));
}

export const BOT_COLOR_OPTIONS = options(BOT_APPEARANCE_COLORS);
export const BOT_FACE_OPTIONS = options(BOT_APPEARANCE_FACES);
export const BOT_TOPPER_OPTIONS = options(BOT_APPEARANCE_TOPPERS);
export const BOT_SHAPE_OPTIONS = options(BOT_APPEARANCE_SHAPES);
export const BOT_EYES_OPTIONS = options(BOT_APPEARANCE_EYES);
export const BOT_MOUTH_OPTIONS = options(BOT_APPEARANCE_MOUTHS);
export const BOT_ACCESSORY_OPTIONS = options(BOT_APPEARANCE_ACCESSORIES);

/** Fixed tints, so the face keeps its contrast on light and dark backgrounds alike. */
export const BOT_COLOR_PALETTE: Readonly<
  Record<BotColor, { readonly body: string; readonly edge: string; readonly ink: string }>
> = {
  teal: { body: "#5eead4", edge: "#14b8a6", ink: "#134e4a" },
  sky: { body: "#7dd3fc", edge: "#0ea5e9", ink: "#0c4a6e" },
  violet: { body: "#c4b5fd", edge: "#8b5cf6", ink: "#4c1d95" },
  pink: { body: "#f9a8d4", edge: "#ec4899", ink: "#831843" },
  orange: { body: "#fdba74", edge: "#f97316", ink: "#7c2d12" },
  amber: { body: "#fcd34d", edge: "#f59e0b", ink: "#78350f" },
  lime: { body: "#bef264", edge: "#84cc16", ink: "#365314" },
  gray: { body: "#d1d5db", edge: "#6b7280", ink: "#1f2937" },
};

/** The eyes and mouth each face preset stands for; overrides replace one of them. */
const BOT_FACE_PARTS: Readonly<
  Record<BotFace, { readonly eyes: BotEyes; readonly mouth: BotMouth }>
> = {
  happy: { eyes: "dot", mouth: "smile" },
  sleepy: { eyes: "closed", mouth: "soft" },
  wink: { eyes: "wink", mouth: "smile" },
  curious: { eyes: "wide", mouth: "open" },
  joy: { eyes: "caret", mouth: "grin" },
  focused: { eyes: "bar", mouth: "flat" },
};

function hashBotId(botId: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < botId.length; index += 1) {
    hash ^= botId.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/**
 * The look of a Bot nobody customized. Every client derives the same one, so changing
 * this changes how existing Bots look everywhere.
 */
export function defaultBotAppearance(botId: string): BotAppearance {
  const hash = hashBotId(botId);
  return {
    color: BOT_APPEARANCE_COLORS[hash % BOT_APPEARANCE_COLORS.length]!,
    face: BOT_APPEARANCE_FACES[(hash >>> 3) % BOT_APPEARANCE_FACES.length]!,
    topper: BOT_APPEARANCE_TOPPERS[(hash >>> 7) % BOT_APPEARANCE_TOPPERS.length]!,
  };
}

/**
 * The look as this client sends it: with `shape` and `accessory` set, which tells the server
 * the client knows the parts (see `BotAppearance`).
 */
export function completeBotAppearance(appearance: BotAppearance): BotAppearance {
  return {
    ...appearance,
    shape: appearance.shape ?? "rounded",
    accessory: appearance.accessory ?? "none",
  };
}

function known<T extends string>(values: ReadonlyArray<T>, value: string): T | undefined {
  return values.find((option) => option === value);
}

/**
 * The saved custom look with values this client does not know replaced field by field,
 * or null when the Bot uses its default.
 */
export function savedBotAppearance(
  bot: Pick<BotSummary, "id" | "appearance">,
): BotAppearance | null {
  if (bot.appearance == null) return null;
  const fallback = defaultBotAppearance(bot.id);
  const saved = bot.appearance;
  const eyes = saved.eyes === undefined ? undefined : known(BOT_APPEARANCE_EYES, saved.eyes);
  const mouth = saved.mouth === undefined ? undefined : known(BOT_APPEARANCE_MOUTHS, saved.mouth);
  return {
    color: known(BOT_APPEARANCE_COLORS, saved.color) ?? fallback.color,
    face: known(BOT_APPEARANCE_FACES, saved.face) ?? fallback.face,
    topper: known(BOT_APPEARANCE_TOPPERS, saved.topper) ?? fallback.topper,
    shape:
      (saved.shape === undefined ? undefined : known(BOT_APPEARANCE_SHAPES, saved.shape)) ??
      "rounded",
    accessory:
      (saved.accessory === undefined
        ? undefined
        : known(BOT_APPEARANCE_ACCESSORIES, saved.accessory)) ?? "none",
    ...(eyes === undefined ? {} : { eyes }),
    ...(mouth === undefined ? {} : { mouth }),
  };
}

export function resolveBotAppearance(bot: Pick<BotSummary, "id" | "appearance">): BotAppearance {
  return savedBotAppearance(bot) ?? defaultBotAppearance(bot.id);
}

export function sameBotAppearance(
  left: BotAppearance | null,
  right: BotAppearance | null,
): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  const a = completeBotAppearance(left);
  const b = completeBotAppearance(right);
  return (
    a.color === b.color &&
    a.face === b.face &&
    a.topper === b.topper &&
    a.shape === b.shape &&
    a.eyes === b.eyes &&
    a.mouth === b.mouth &&
    a.accessory === b.accessory
  );
}

function pick<T>(values: ReadonlyArray<T>, random: () => number): T {
  return values[Math.min(values.length - 1, Math.floor(random() * values.length))]!;
}

/** A valid look picked at random; eye and mouth overrides stay rare so faces stay coherent. */
export function randomBotAppearance(random: () => number = Math.random): BotAppearance {
  const look: BotAppearance = {
    color: pick(BOT_APPEARANCE_COLORS, random),
    face: pick(BOT_APPEARANCE_FACES, random),
    topper: pick(BOT_APPEARANCE_TOPPERS, random),
    shape: pick(BOT_APPEARANCE_SHAPES, random),
    accessory: random() < 0.5 ? "none" : pick(BOT_APPEARANCE_ACCESSORIES, random),
  };
  return random() < 0.25 ? { ...look, eyes: pick(BOT_APPEARANCE_EYES, random) } : look;
}

/**
 * What a Bot's conversations are doing, most urgent first in `BOT_MOOD_PRIORITY`. `done` is
 * finished work the user has not seen; `attention` only covers states the user can act on.
 */
export type BotMood = "idle" | "working" | "attention" | "done" | "failed";

const BOT_MOOD_PRIORITY: Readonly<Record<BotMood, number>> = {
  attention: 4,
  failed: 3,
  done: 2,
  working: 1,
  idle: 0,
};

export function resolveBotMood(moods: Iterable<BotMood>): BotMood {
  let result: BotMood = "idle";
  for (const mood of moods) {
    if (BOT_MOOD_PRIORITY[mood] > BOT_MOOD_PRIORITY[result]) result = mood;
  }
  return result;
}

/** How much a Bot moves when its mood changes. Clients pass "off" under reduced motion. */
export type BotMotionLevel = "off" | "subtle" | "expressive";

interface ShapePaint {
  readonly fill?: string;
  readonly stroke?: string;
  readonly strokeWidth?: number;
  readonly opacity?: number;
}

/** One SVG primitive in a 32 × 32 view box; web and mobile map these to their own elements. */
export type BotFigureShape =
  | ({ readonly kind: "path"; readonly d: string } & ShapePaint)
  | ({
      readonly kind: "circle";
      readonly cx: number;
      readonly cy: number;
      readonly r: number;
    } & ShapePaint)
  | ({
      readonly kind: "ellipse";
      readonly cx: number;
      readonly cy: number;
      readonly rx: number;
      readonly ry: number;
    } & ShapePaint)
  | ({
      readonly kind: "rect";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly rx: number;
    } & ShapePaint);

export const BOT_FIGURE_VIEW_BOX = "0 0 32 32";

/** Below this size cheeks, sheen and inner ears turn to noise, so the figure drops them. */
const DETAIL_MIN_SIZE = 20;

interface Body {
  readonly outline: (paint: ShapePaint) => BotFigureShape;
  /** Top of the body above its center, where toppers sit. */
  readonly top: number;
  readonly left: number;
  readonly right: number;
  readonly ear: { readonly dx: number; readonly cy: number };
}

const BODIES: Readonly<Record<BotShape, Body>> = {
  rounded: {
    outline: (paint) => ({
      kind: "path",
      d: "M16 7.5C23.6 7.5 27.2 11.4 27.2 18.2C27.2 24.6 23.2 27.8 16 27.8C8.8 27.8 4.8 24.6 4.8 18.2C4.8 11.4 8.4 7.5 16 7.5Z",
      ...paint,
    }),
    top: 7.5,
    left: 4.8,
    right: 27.2,
    ear: { dx: 7.4, cy: 10 },
  },
  round: {
    outline: (paint) => ({ kind: "circle", cx: 16, cy: 17.8, r: 10.4, ...paint }),
    top: 7.4,
    left: 5.6,
    right: 26.4,
    ear: { dx: 7.4, cy: 10 },
  },
  square: {
    outline: (paint) => ({
      kind: "rect",
      x: 5.2,
      y: 8,
      width: 21.6,
      height: 19.8,
      rx: 3.4,
      ...paint,
    }),
    top: 8,
    left: 5.2,
    right: 26.8,
    ear: { dx: 7.8, cy: 9.2 },
  },
  capsule: {
    outline: (paint) => ({
      kind: "rect",
      x: 3.4,
      y: 10.2,
      width: 25.2,
      height: 16.4,
      rx: 8.2,
      ...paint,
    }),
    top: 10.2,
    left: 3.4,
    right: 28.6,
    ear: { dx: 7, cy: 10.6 },
  },
  squircle: {
    outline: (paint) => ({
      kind: "path",
      d: "M16 7.6C24.6 7.6 27 10.2 27 17.8C27 25.4 24.6 28 16 28C7.4 28 5 25.4 5 17.8C5 10.2 7.4 7.6 16 7.6Z",
      ...paint,
    }),
    top: 7.6,
    left: 5,
    right: 27,
    ear: { dx: 7.4, cy: 10 },
  },
};

const EYE_Y = 17;
const LEFT_EYE = 12.2;
const RIGHT_EYE = 19.8;
const MOUTH_Y = 21;
const HEADSET = "#475569";

type DrawnMouth = BotMouth | "frown";

/** Moods only lift or lower the gaze and swap the mouth; everything else stays the Bot's own. */
function moodFace(mood: BotMood, mouth: BotMouth): { readonly eyeDy: number; mouth: DrawnMouth } {
  switch (mood) {
    case "idle":
      return { eyeDy: 0, mouth };
    case "working":
      return { eyeDy: 0.6, mouth };
    case "attention":
      return { eyeDy: -0.5, mouth: "open" };
    case "done":
      return { eyeDy: 0, mouth: mouth === "grin" ? "grin" : "smile" };
    case "failed":
      return { eyeDy: 0.4, mouth: "frown" };
  }
}

function eyeShapes(
  eyes: BotEyes,
  y: number,
  ink: string,
  line: (d: string) => BotFigureShape,
  boost: number,
  detailed: boolean,
): ReadonlyArray<BotFigureShape> {
  const dot = (cx: number, r = 1.7): BotFigureShape => ({
    kind: "circle",
    cx,
    cy: y,
    r: r + boost,
    fill: ink,
  });
  const closed = (x: number) => line(`M${x - 1.7} ${y}Q${x} ${y + 1.4} ${x + 1.7} ${y}`);
  const caret = (x: number) => line(`M${x - 1.6} ${y + 0.9}L${x} ${y - 0.9}L${x + 1.6} ${y + 0.9}`);
  const bar = (x: number): BotFigureShape => ({
    kind: "rect",
    x: x - 1.7,
    y: y - 0.9 - boost / 2,
    width: 3.4,
    height: 1.8 + boost,
    rx: 0.9 + boost / 2,
    fill: ink,
  });
  switch (eyes) {
    case "dot":
      return [dot(LEFT_EYE), dot(RIGHT_EYE)];
    case "wide":
      return [
        dot(LEFT_EYE, 2),
        dot(RIGHT_EYE, 2),
        ...(detailed
          ? [LEFT_EYE, RIGHT_EYE].map((cx): BotFigureShape => ({
              kind: "circle",
              cx: cx + 0.7,
              cy: y - 0.7,
              r: 0.6,
              fill: "#ffffff",
              opacity: 0.85,
            }))
          : []),
      ];
    case "closed":
      return [closed(LEFT_EYE), closed(RIGHT_EYE)];
    case "caret":
      return [caret(LEFT_EYE), caret(RIGHT_EYE)];
    case "bar":
      return [bar(LEFT_EYE), bar(RIGHT_EYE)];
    case "wink":
      return [dot(LEFT_EYE), caret(RIGHT_EYE)];
  }
}

function mouthShape(
  mouth: DrawnMouth,
  ink: string,
  line: (d: string) => BotFigureShape,
): BotFigureShape {
  switch (mouth) {
    case "smile":
      return line(`M14 ${MOUTH_Y}Q16 ${MOUTH_Y + 1.8} 18 ${MOUTH_Y}`);
    case "soft":
      return line(`M15 ${MOUTH_Y + 0.3}Q16 ${MOUTH_Y + 1} 17 ${MOUTH_Y + 0.3}`);
    case "open":
      return { kind: "circle", cx: 16, cy: MOUTH_Y + 0.6, r: 1, fill: ink };
    case "grin":
      return {
        kind: "path",
        d: `M13.6 ${MOUTH_Y - 0.6}H18.4Q18.4 ${MOUTH_Y + 2.2} 16 ${MOUTH_Y + 2.2}Q13.6 ${MOUTH_Y + 2.2} 13.6 ${MOUTH_Y - 0.6}Z`,
        fill: ink,
      };
    case "flat":
      return line(`M14.6 ${MOUTH_Y + 0.5}H17.4`);
    case "frown":
      return line(`M14.4 ${MOUTH_Y + 1.3}Q16 ${MOUTH_Y - 0.1} 17.6 ${MOUTH_Y + 1.3}`);
  }
}

/**
 * The figure as SVG primitives in paint order. `size` is the rendered size in pixels; small
 * sizes thicken the face and drop detail so color and silhouette carry the Bot down to 14px.
 */
export function botFigureShapes(
  appearance: BotAppearance,
  size: number,
  mood: BotMood = "idle",
): ReadonlyArray<BotFigureShape> {
  const palette = BOT_COLOR_PALETTE[appearance.color];
  const detailed = size >= DETAIL_MIN_SIZE;
  const shape = appearance.shape ?? "rounded";
  const accessory = appearance.accessory ?? "none";
  const body = BODIES[shape];
  const dy = body.top - BODIES.rounded.top;
  const parts = BOT_FACE_PARTS[appearance.face];
  const expression = moodFace(mood, appearance.mouth ?? parts.mouth);
  const behind: BotFigureShape[] = [];
  const face: BotFigureShape[] = [];
  const top: BotFigureShape[] = [];

  if (accessory === "headset") {
    behind.push({
      kind: "path",
      d: `M${body.left + 0.4} 15C${body.left + 0.4} ${body.top - 5} ${body.right - 0.4} ${body.top - 5} ${body.right - 0.4} 15`,
      stroke: HEADSET,
      strokeWidth: 1.4,
    });
  }

  if (appearance.topper === "ears") {
    for (const cx of [16 - body.ear.dx, 16 + body.ear.dx]) {
      behind.push({
        kind: "circle",
        cx,
        cy: body.ear.cy,
        r: 3.6,
        fill: palette.body,
        stroke: palette.edge,
        strokeWidth: 1,
      });
      if (detailed) {
        behind.push({
          kind: "circle",
          cx,
          cy: body.ear.cy,
          r: 1.6,
          fill: palette.edge,
          opacity: 0.4,
        });
      }
    }
  }

  behind.push(
    body.outline({
      fill: palette.body,
      stroke: palette.edge,
      strokeWidth: size >= 40 ? 1 : detailed ? 1.2 : 1.4,
    }),
  );

  if (detailed) {
    behind.push({
      kind: "ellipse",
      cx: 11.4,
      cy: body.top + 3.6,
      rx: 3.2,
      ry: 1.5,
      fill: "#ffffff",
      opacity: 0.4,
    });
    const cheek = appearance.color === "pink" ? "#e11d48" : "#fb7185";
    for (const cx of [9.4, 22.6]) {
      behind.push({ kind: "ellipse", cx, cy: 20.6, rx: 1.6, ry: 1, fill: cheek, opacity: 0.32 });
    }
  }

  const strokeWidth = detailed ? 1.4 : 1.8;
  const boost = detailed ? 0 : 0.2;
  const inkLine =
    (ink: string) =>
    (d: string): BotFigureShape => ({ kind: "path", d, stroke: ink, strokeWidth });

  if (accessory === "visor") {
    face.push({
      kind: "rect",
      x: 7.4,
      y: 14.2,
      width: 17.2,
      height: 5.6,
      rx: 2.8,
      fill: palette.ink,
      opacity: 0.9,
    });
  }
  // On the visor's dark glass the eyes glow in the body color.
  const eyeInk = accessory === "visor" ? palette.body : palette.ink;
  face.push(
    ...eyeShapes(
      appearance.eyes ?? parts.eyes,
      EYE_Y + expression.eyeDy,
      eyeInk,
      inkLine(eyeInk),
      boost,
      detailed,
    ),
    mouthShape(expression.mouth, palette.ink, inkLine(palette.ink)),
  );

  if (accessory === "glasses") {
    for (const cx of [LEFT_EYE, RIGHT_EYE]) {
      face.push({
        kind: "circle",
        cx,
        cy: EYE_Y,
        r: 2.9,
        fill: "#ffffff",
        opacity: 0.18,
      });
      face.push({
        kind: "circle",
        cx,
        cy: EYE_Y,
        r: 2.9,
        stroke: palette.ink,
        strokeWidth: detailed ? 0.9 : 1.2,
      });
    }
    face.push({
      kind: "path",
      d: `M${LEFT_EYE + 2.9} ${EYE_Y - 0.3}H${RIGHT_EYE - 2.9}`,
      stroke: palette.ink,
      strokeWidth: detailed ? 0.9 : 1.2,
    });
  }

  if (accessory === "headset") {
    for (const x of [body.left - 1.4, body.right - 2]) {
      top.push({ kind: "rect", x, y: 14.4, width: 3.4, height: 6.4, rx: 1.5, fill: HEADSET });
    }
    if (detailed) {
      top.push(
        {
          kind: "path",
          d: `M${body.left + 0.4} 20.4Q${body.left + 1.6} 24.4 12.4 23.6`,
          stroke: HEADSET,
          strokeWidth: 1.1,
        },
        { kind: "circle", cx: 12.6, cy: 23.5, r: 0.9, fill: HEADSET },
      );
    }
  }

  switch (appearance.topper) {
    case "antenna":
      top.push(
        {
          kind: "path",
          d: `M16 ${body.top}V${body.top - 3.7}`,
          stroke: palette.edge,
          strokeWidth: 1.5,
        },
        { kind: "circle", cx: 16, cy: body.top - 4.3, r: 2, fill: palette.edge },
      );
      break;
    case "sprout":
      top.push(
        {
          kind: "path",
          d: `M16 ${body.top}V${body.top - 2.9}`,
          stroke: "#15803d",
          strokeWidth: 1.3,
        },
        {
          kind: "path",
          d: `M16 ${5 + dy}C14.6 ${2.6 + dy} 12.1 ${2.3 + dy} 10.8 ${3.2 + dy}C11.8 ${5.2 + dy} 14 ${5.9 + dy} 16 ${5 + dy}Z`,
          fill: "#22c55e",
        },
        {
          kind: "path",
          d: `M16 ${5 + dy}C17.4 ${2.6 + dy} 19.9 ${2.3 + dy} 21.2 ${3.2 + dy}C20.2 ${5.2 + dy} 18 ${5.9 + dy} 16 ${5 + dy}Z`,
          fill: "#22c55e",
        },
      );
      break;
    case "bow": {
      const pink = appearance.color === "pink";
      const ribbon = pink ? "#a78bfa" : "#f472b6";
      const y = 8.4 + dy;
      top.push(
        { kind: "path", d: `M22.6 ${y}L19 ${y - 2.6}Q18.3 ${y} 19 ${y + 2.6}Z`, fill: ribbon },
        { kind: "path", d: `M22.6 ${y}L26.2 ${y - 2.6}Q26.9 ${y} 26.2 ${y + 2.6}Z`, fill: ribbon },
        { kind: "circle", cx: 22.6, cy: y, r: 1.4, fill: pink ? "#7c3aed" : "#db2777" },
      );
      break;
    }
    case "ears":
    case "none":
      break;
  }

  return [...behind, ...face, ...top];
}
