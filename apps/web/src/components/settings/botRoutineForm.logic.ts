import type { BotRoutineDraft } from "@t3tools/client-runtime/bots";

import { toDateTimeLocalValue } from "./scheduledTasksSettings.logic";

/** The routine form; timing fields stay filled while the user switches between them. */
export interface BotRoutineForm {
  readonly title: string;
  readonly prompt: string;
  readonly allowChanges: boolean;
  readonly watch: boolean;
  readonly timing: BotRoutineDraft["timing"];
  /** A `datetime-local` value in the browser's time zone. */
  readonly dateTime: string;
  /** Keeps the original instant when editing a Bot-created run with sub-minute precision or a repeated local time. */
  readonly savedRunAtMs: number | null;
  readonly leadHours: string;
  readonly timeOfDay: string;
  readonly weekdays: ReadonlyArray<number>;
}

export function botRoutineForm(draft: BotRoutineDraft): BotRoutineForm {
  const base = {
    title: draft.title,
    prompt: draft.prompt,
    allowChanges: draft.allowChanges,
    watch: draft.watch,
    dateTime: "",
    savedRunAtMs: draft.timing === "once" ? draft.runAtMs : null,
    leadHours: "24",
    timeOfDay: "09:00",
    weekdays: [],
  };
  if (draft.timing === "recurring") {
    return { ...base, timing: draft.timing, timeOfDay: draft.timeOfDay, weekdays: draft.weekdays };
  }
  const instant = draft.timing === "once" ? draft.runAtMs : draft.sessionAtMs;
  return {
    ...base,
    timing: draft.timing,
    dateTime: instant === null ? "" : toDateTimeLocalValue(new Date(instant)),
    leadHours: draft.timing === "session" ? String(draft.leadMinutes / 60) : base.leadHours,
  };
}

/** Unparseable session or lead fields become values the shared validation rejects. */
export function botRoutineDraftFromForm(form: BotRoutineForm): BotRoutineDraft {
  const base = {
    title: form.title,
    prompt: form.prompt,
    allowChanges: form.allowChanges,
    watch: form.watch,
  };
  if (form.timing === "recurring") {
    return { ...base, timing: "recurring", timeOfDay: form.timeOfDay, weekdays: form.weekdays };
  }
  const date = new Date(form.dateTime);
  const instant =
    Number.isFinite(date.getTime()) && toDateTimeLocalValue(date) === form.dateTime
      ? date.getTime()
      : null;
  if (form.timing === "once") {
    const saved = form.savedRunAtMs;
    const runAtMs =
      saved !== null && toDateTimeLocalValue(new Date(saved)) === form.dateTime ? saved : instant;
    return { ...base, timing: "once", runAtMs };
  }
  const leadHours = form.leadHours.trim() === "" ? Number.NaN : Number(form.leadHours);
  return {
    ...base,
    timing: "session",
    sessionAtMs: instant,
    leadMinutes: Math.round(leadHours * 60),
  };
}
