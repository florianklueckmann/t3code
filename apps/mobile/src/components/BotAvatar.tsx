import {
  BOT_FIGURE_VIEW_BOX,
  botFigureShapes,
  type BotFigureShape,
  type BotMood,
  type BotMotionLevel,
} from "@t3tools/client-runtime/bot-appearance";
import type { BotAppearance } from "@t3tools/contracts";
import { useEffect, type ReactNode } from "react";
import Reanimated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import Svg, { Circle, Ellipse, Path, Rect } from "react-native-svg";

function paint(shape: BotFigureShape) {
  return {
    fill: shape.fill ?? "none",
    stroke: shape.stroke,
    strokeWidth: shape.strokeWidth,
    strokeLinecap: shape.stroke ? ("round" as const) : undefined,
    strokeLinejoin: shape.stroke ? ("round" as const) : undefined,
    opacity: shape.opacity,
  };
}

function Shape({ shape }: { readonly shape: BotFigureShape }) {
  switch (shape.kind) {
    case "path":
      return <Path d={shape.d} {...paint(shape)} />;
    case "circle":
      return <Circle cx={shape.cx} cy={shape.cy} r={shape.r} {...paint(shape)} />;
    case "ellipse":
      return <Ellipse cx={shape.cx} cy={shape.cy} rx={shape.rx} ry={shape.ry} {...paint(shape)} />;
    case "rect":
      return (
        <Rect
          x={shape.x}
          y={shape.y}
          width={shape.width}
          height={shape.height}
          rx={shape.rx}
          {...paint(shape)}
        />
      );
  }
}

/**
 * Decorative: always show the Bot's name, and its status in words, next to it. Pass
 * `motion` "off" under reduced motion; callers also drop "expressive" while off screen.
 */
export function BotAvatar(props: {
  readonly appearance: BotAppearance;
  readonly size: number;
  readonly mood?: BotMood;
  readonly motion?: BotMotionLevel;
}) {
  const mood = props.mood ?? "idle";
  const figure = (
    <Svg
      width={props.size}
      height={props.size}
      viewBox={BOT_FIGURE_VIEW_BOX}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {botFigureShapes(props.appearance, props.size, mood).map((shape, index) => (
        // Shapes have no identity of their own; their order is the paint order.
        // oxlint-disable-next-line react/no-array-index-key
        <Shape key={index} shape={shape} />
      ))}
    </Svg>
  );
  if ((props.motion ?? "off") === "off") return figure;
  return (
    <MovingBot mood={mood} motion={props.motion ?? "off"} size={props.size}>
      {figure}
    </MovingBot>
  );
}

const SYSTEM = { reduceMotion: ReduceMotion.System } as const;
const ease = (duration: number) => ({ ...SYSTEM, duration, easing: Easing.out(Easing.quad) });

/** Runs on the UI thread: one short move per mood change, a loop only when expressive. */
function MovingBot(props: {
  readonly mood: BotMood;
  readonly motion: BotMotionLevel;
  readonly size: number;
  readonly children: ReactNode;
}) {
  const lift = useSharedValue(0);
  const scale = useSharedValue(1);
  const tilt = useSharedValue(0);
  const { mood, motion, size } = props;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the native animation for the Bot's new mood
  useEffect(() => {
    const unit = size / 32;
    cancelAnimation(lift);
    cancelAnimation(scale);
    cancelAnimation(tilt);
    lift.value = 0;
    scale.value = 1;
    tilt.value = 0;
    const expressive = motion === "expressive";
    switch (mood) {
      case "attention": {
        const hop = withSequence(
          withTiming(-3.8 * unit, ease(190)),
          withTiming(0, ease(220)),
          withTiming(0, { ...SYSTEM, duration: 1190 }),
        );
        lift.value = expressive ? withRepeat(hop, 3) : hop;
        break;
      }
      case "done":
        scale.value = withSequence(withTiming(1.1, ease(190)), withTiming(1, ease(230)));
        break;
      case "failed":
        lift.value = withSequence(withTiming(1.9 * unit, ease(220)), withTiming(0, ease(340)));
        tilt.value = withSequence(
          withTiming(-4, ease(220)),
          withTiming(2, ease(170)),
          withTiming(0, ease(170)),
        );
        break;
      case "working":
        if (expressive) {
          const bob = { ...SYSTEM, duration: 1300, easing: Easing.inOut(Easing.sin) };
          lift.value = withRepeat(
            withSequence(withTiming(-1.9 * unit, bob), withTiming(0, bob)),
            -1,
          );
        }
        break;
      case "idle":
        break;
    }
    return () => {
      cancelAnimation(lift);
      cancelAnimation(scale);
      cancelAnimation(tilt);
    };
  }, [lift, scale, tilt, mood, motion, size]);

  const style = useAnimatedStyle(() => ({
    transform: [{ translateY: lift.value }, { scale: scale.value }, { rotate: `${tilt.value}deg` }],
  }));
  return <Reanimated.View style={style}>{props.children}</Reanimated.View>;
}
