import appCss from "../../index.css?inline";
import { BotAppearance } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { BotAvatar } from "../BotAvatar";
import { BotAppearancePicker } from "./BotAppearancePicker";

const isBotAppearance = Schema.is(BotAppearance);

function Harness(props: {
  readonly partsSupported: boolean;
  readonly initial: BotAppearance | null;
  readonly onChange: (appearance: BotAppearance | null) => void;
}) {
  const [appearance, setAppearance] = useState(props.initial);
  return (
    <BotAppearancePicker
      botId="release-helper"
      appearance={appearance}
      supported
      partsSupported={props.partsSupported}
      environmentLabel="This Mac"
      disabled={false}
      onChange={(next) => {
        setAppearance(next);
        props.onChange(next);
      }}
    />
  );
}

it("edits shape, eyes and accessory, and a new face drops the eye override", async () => {
  const onChange = vi.fn<(appearance: BotAppearance | null) => void>();
  await using screen = await render(<Harness partsSupported initial={null} onChange={onChange} />);
  await screen.getByRole("button", { name: "Change appearance" }).click();

  await page.getByRole("radio", { name: "Capsule" }).click();
  expect(onChange).toHaveBeenLastCalledWith({
    color: "sky",
    face: "curious",
    topper: "ears",
    shape: "capsule",
    accessory: "none",
  });

  await page.getByRole("radio", { name: "Wide" }).click();
  await page.getByRole("radio", { name: "Headset" }).click();
  expect(onChange.mock.lastCall?.[0]).toMatchObject({ eyes: "wide", accessory: "headset" });

  await page.getByRole("radio", { name: "Joy" }).click();
  const refaced = onChange.mock.lastCall?.[0];
  expect(refaced).toMatchObject({ face: "joy", shape: "capsule", accessory: "headset" });
  expect(refaced).not.toHaveProperty("eyes");
  await expect.element(page.getByRole("radio", { name: "Match face" }).first()).toBeChecked();

  await page.getByRole("button", { name: "Reset" }).click();
  expect(onChange).toHaveBeenLastCalledWith(null);
});

it("keeps to color, face and topper on a server without parts", async () => {
  const onChange = vi.fn<(appearance: BotAppearance | null) => void>();
  await using screen = await render(
    <Harness partsSupported={false} initial={null} onChange={onChange} />,
  );
  await screen.getByRole("button", { name: "Change appearance" }).click();

  await expect.element(page.getByRole("radio", { name: "Joy" })).toBeVisible();
  await expect.element(page.getByRole("radio", { name: "Capsule" })).not.toBeInTheDocument();
  await expect.element(page.getByRole("radio", { name: "Glasses" })).not.toBeInTheDocument();

  for (let index = 0; index < 5; index += 1) {
    await page.getByRole("button", { name: "Randomize" }).click();
    const look = onChange.mock.lastCall?.[0];
    expect(isBotAppearance(look)).toBe(true);
    expect(look).toMatchObject({ shape: "rounded", accessory: "none" });
    expect(look).not.toHaveProperty("eyes");
    expect(look).not.toHaveProperty("mouth");
  }
});

it("shows every status at 24px in the preview", async () => {
  await using screen = await render(
    <Harness
      partsSupported
      initial={{ color: "teal", face: "happy", topper: "none", shape: "round", accessory: "visor" }}
      onChange={() => {}}
    />,
  );
  await screen.getByRole("button", { name: "Change appearance" }).click();
  const preview = page.getByRole("list", { name: "Preview at 24 px" });
  for (const label of ["Idle", "Working", "Needs you", "Done", "Failed", "14 px"]) {
    await expect.element(preview.getByText(label, { exact: true })).toBeVisible();
  }
});

it("never animates an idle Bot, and only an expressive one keeps moving", async () => {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  const look = { color: "lime", face: "joy", topper: "sprout" } as const;
  const cases = [
    { mood: "idle", motion: "expressive" },
    { mood: "working", motion: "subtle" },
    { mood: "working", motion: "expressive" },
    { mood: "done", motion: "subtle" },
    { mood: "done", motion: "off" },
  ] as const;
  try {
    await using screen = await render(
      <div>
        {cases.map(({ mood, motion }) => (
          <span key={`${mood}/${motion}`} data-case={`${mood}/${motion}`}>
            <BotAvatar appearance={look} size={26} mood={mood} motion={motion} />
          </span>
        ))}
      </div>,
    );
    const animation = (id: string) => {
      const element = screen.container.querySelector(`[data-case="${id}"] svg`);
      if (!element) throw new Error(`missing ${id}`);
      const computed = getComputedStyle(element);
      return { name: computed.animationName, count: computed.animationIterationCount };
    };
    expect(animation("idle/expressive").name).toBe("none");
    expect(animation("working/subtle").name).toBe("none");
    expect(animation("working/expressive")).toEqual({ name: "bot-bob", count: "infinite" });
    expect(animation("done/subtle")).toEqual({ name: "bot-pop", count: "1" });
    expect(animation("done/off").name).toBe("none");
  } finally {
    style.remove();
  }
});
