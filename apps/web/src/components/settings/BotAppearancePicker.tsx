import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group";
import {
  BOT_ACCESSORY_OPTIONS,
  BOT_COLOR_OPTIONS,
  BOT_COLOR_PALETTE,
  BOT_EYES_OPTIONS,
  BOT_FACE_OPTIONS,
  BOT_MOUTH_OPTIONS,
  BOT_SHAPE_OPTIONS,
  BOT_TOPPER_OPTIONS,
  completeBotAppearance,
  defaultBotAppearance,
  randomBotAppearance,
  type BotMood,
} from "@t3tools/client-runtime/bot-appearance";
import type { BotAppearance } from "@t3tools/contracts";
import { PencilIcon, ShuffleIcon } from "lucide-react";
import { type ReactNode, useId } from "react";

import { BotAvatar } from "../BotAvatar";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";

const TILE_RADIO_CLASSNAME =
  "grid size-10 cursor-pointer place-items-center rounded-lg border border-transparent outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-checked:border-foreground/64 data-checked:bg-accent data-disabled:cursor-default data-disabled:opacity-64";

/** Eye and mouth groups lead with this choice: no override, the face decides. */
const FROM_FACE = "face";
const FROM_FACE_OPTION = { value: FROM_FACE, label: "Match face" } as const;

const MOOD_PREVIEWS: ReadonlyArray<{ readonly mood: BotMood; readonly label: string }> = [
  { mood: "idle", label: "Idle" },
  { mood: "working", label: "Working" },
  { mood: "attention", label: "Needs you" },
  { mood: "done", label: "Done" },
  { mood: "failed", label: "Failed" },
];

/** A look this server can keep: servers without parts would silently drop them. */
function storable(appearance: BotAppearance, partsSupported: boolean): BotAppearance {
  return completeBotAppearance(
    partsSupported
      ? appearance
      : { color: appearance.color, face: appearance.face, topper: appearance.topper },
  );
}

function withEyes(
  appearance: BotAppearance,
  eyes: NonNullable<BotAppearance["eyes"]> | typeof FROM_FACE,
): BotAppearance {
  const { eyes: _replaced, ...rest } = appearance;
  return eyes === FROM_FACE ? rest : { ...rest, eyes };
}

function withMouth(
  appearance: BotAppearance,
  mouth: NonNullable<BotAppearance["mouth"]> | typeof FROM_FACE,
): BotAppearance {
  const { mouth: _replaced, ...rest } = appearance;
  return mouth === FROM_FACE ? rest : { ...rest, mouth };
}

/**
 * The Bot's avatar, which opens its appearance choices. `appearance` is the draft: null keeps
 * the default look derived from `botId`.
 */
export function BotAppearancePicker({
  botId,
  appearance,
  supported,
  partsSupported,
  environmentLabel,
  disabled,
  onChange,
}: {
  readonly botId: string;
  readonly appearance: BotAppearance | null;
  /** False on servers that cannot store an appearance; the picker then only explains why. */
  readonly supported: boolean;
  /** False on servers that keep only color, face and topper. */
  readonly partsSupported: boolean;
  readonly environmentLabel: string;
  readonly disabled: boolean;
  readonly onChange: (appearance: BotAppearance | null) => void;
}) {
  const shown = appearance ?? defaultBotAppearance(botId);
  const set = (next: BotAppearance) => onChange(storable(next, partsSupported));
  const preview = (patch: Partial<BotAppearance>) => storable({ ...shown, ...patch }, true);
  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            aria-label="Change appearance"
            className="relative grid size-14 shrink-0 cursor-pointer place-items-center rounded-xl border bg-muted/40 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:opacity-64"
          />
        }
      >
        <BotAvatar appearance={shown} size={44} />
        <span className="absolute -right-1.5 -bottom-1.5 grid size-5 place-items-center rounded-full border bg-background text-muted-foreground">
          <PencilIcon className="size-2.5" aria-hidden />
        </span>
      </PopoverTrigger>
      <PopoverPopup align="start" width="lg">
        <div className="space-y-3">
          <div className="flex min-h-6 items-center justify-between gap-2">
            <PopoverTitle>Appearance</PopoverTitle>
            {supported ? (
              <div className="flex gap-1">
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={disabled}
                  onClick={() => set(randomBotAppearance())}
                >
                  <ShuffleIcon aria-hidden />
                  Randomize
                </Button>
                {/* Stays enabled at the default: disabling the focused button would drop focus
                    out of the popover, and the next Escape would close the whole editor. */}
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={disabled}
                  onClick={() => onChange(null)}
                >
                  Reset
                </Button>
              </div>
            ) : null}
          </div>
          {supported ? (
            <>
              <MoodPreview appearance={shown} />
              <OptionGroup
                label="Color"
                value={shown.color}
                options={BOT_COLOR_OPTIONS}
                disabled={disabled}
                onValueChange={(color) => set({ ...shown, color })}
                renderOption={(option) => (
                  <RadioPrimitive.Root
                    key={option.value}
                    value={option.value}
                    aria-label={option.label}
                    className="grid size-7 cursor-pointer place-items-center rounded-full border border-transparent outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-checked:border-foreground/64 data-disabled:cursor-default data-disabled:opacity-64"
                  >
                    <span
                      className="size-5 rounded-full border border-black/10"
                      style={{ backgroundColor: BOT_COLOR_PALETTE[option.value].body }}
                    />
                  </RadioPrimitive.Root>
                )}
              />
              {partsSupported ? (
                <OptionGroup
                  label="Shape"
                  value={shown.shape ?? "rounded"}
                  options={BOT_SHAPE_OPTIONS}
                  disabled={disabled}
                  onValueChange={(shape) => set({ ...shown, shape })}
                  renderOption={(option) => (
                    <Tile key={option.value} value={option.value} label={option.label}>
                      <BotAvatar
                        appearance={preview({ shape: option.value, topper: "none" })}
                        size={28}
                      />
                    </Tile>
                  )}
                />
              ) : null}
              <OptionGroup
                label="Face"
                value={shown.face}
                options={BOT_FACE_OPTIONS}
                disabled={disabled}
                // A new face brings its own eyes and mouth.
                onValueChange={(face) => {
                  const { eyes: _eyes, mouth: _mouth, ...rest } = shown;
                  set({ ...rest, face });
                }}
                renderOption={(option) => (
                  <Tile key={option.value} value={option.value} label={option.label}>
                    <BotAvatar
                      appearance={{
                        color: shown.color,
                        face: option.value,
                        topper: "none",
                        shape: shown.shape ?? "rounded",
                      }}
                      size={28}
                    />
                  </Tile>
                )}
              />
              {partsSupported ? (
                <>
                  <OptionGroup
                    label="Eyes"
                    value={shown.eyes ?? FROM_FACE}
                    options={[FROM_FACE_OPTION, ...BOT_EYES_OPTIONS]}
                    disabled={disabled}
                    onValueChange={(eyes) => set(withEyes(shown, eyes))}
                    renderOption={(option) => (
                      <Tile key={option.value} value={option.value} label={option.label}>
                        <BotAvatar
                          appearance={withEyes(preview({ topper: "none" }), option.value)}
                          size={28}
                        />
                      </Tile>
                    )}
                  />
                  <OptionGroup
                    label="Mouth"
                    value={shown.mouth ?? FROM_FACE}
                    options={[FROM_FACE_OPTION, ...BOT_MOUTH_OPTIONS]}
                    disabled={disabled}
                    onValueChange={(mouth) => set(withMouth(shown, mouth))}
                    renderOption={(option) => (
                      <Tile key={option.value} value={option.value} label={option.label}>
                        <BotAvatar
                          appearance={withMouth(preview({ topper: "none" }), option.value)}
                          size={28}
                        />
                      </Tile>
                    )}
                  />
                </>
              ) : null}
              <OptionGroup
                label="Topper"
                value={shown.topper}
                options={BOT_TOPPER_OPTIONS}
                disabled={disabled}
                onValueChange={(topper) => set({ ...shown, topper })}
                renderOption={(option) => (
                  <Tile key={option.value} value={option.value} label={option.label}>
                    <BotAvatar appearance={{ ...shown, topper: option.value }} size={28} />
                  </Tile>
                )}
              />
              {partsSupported ? (
                <OptionGroup
                  label="Accessory"
                  value={shown.accessory ?? "none"}
                  options={BOT_ACCESSORY_OPTIONS}
                  disabled={disabled}
                  onValueChange={(accessory) => set({ ...shown, accessory })}
                  renderOption={(option) => (
                    <Tile key={option.value} value={option.value} label={option.label}>
                      <BotAvatar appearance={preview({ accessory: option.value })} size={28} />
                    </Tile>
                  )}
                />
              ) : null}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              Update T3 Code on {environmentLabel} to change how this Bot looks.
            </p>
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

/** The look at rail size in each status, so a choice can be judged where it is seen most. */
function MoodPreview({ appearance }: { readonly appearance: BotAppearance }) {
  const labelId = useId();
  return (
    <div className="space-y-1.5">
      <div id={labelId} className="text-xs font-medium text-muted-foreground">
        Preview at 24 px
      </div>
      <ul aria-labelledby={labelId} className="flex items-end gap-3">
        {MOOD_PREVIEWS.map(({ mood, label }) => (
          <li key={mood} className="flex flex-col items-center gap-0.5">
            <BotAvatar appearance={appearance} size={24} mood={mood} />
            <span className="text-3xs text-muted-foreground">{label}</span>
          </li>
        ))}
        <li className="ml-auto flex flex-col items-center gap-0.5">
          <BotAvatar appearance={appearance} size={14} />
          <span className="text-3xs text-muted-foreground">14 px</span>
        </li>
      </ul>
    </div>
  );
}

function Tile({
  value,
  label,
  children,
}: {
  readonly value: string;
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <RadioPrimitive.Root
      value={value}
      aria-label={label}
      title={label}
      className={TILE_RADIO_CLASSNAME}
    >
      {children}
    </RadioPrimitive.Root>
  );
}

function OptionGroup<T extends string>({
  label,
  value,
  options,
  disabled,
  onValueChange,
  renderOption,
}: {
  readonly label: string;
  readonly value: T;
  readonly options: ReadonlyArray<{ readonly value: T; readonly label: string }>;
  readonly disabled: boolean;
  readonly onValueChange: (value: T) => void;
  readonly renderOption: (option: { readonly value: T; readonly label: string }) => ReactNode;
}) {
  const labelId = useId();
  return (
    <div className="space-y-1.5">
      <div id={labelId} className="text-xs font-medium text-muted-foreground">
        {label}
      </div>
      <RadioGroupPrimitive
        aria-labelledby={labelId}
        className="flex flex-wrap gap-1"
        disabled={disabled}
        value={value}
        onValueChange={(next) => {
          const option = options.find((entry) => entry.value === next);
          if (option) onValueChange(option.value);
        }}
      >
        {options.map(renderOption)}
      </RadioGroupPrimitive>
    </div>
  );
}
