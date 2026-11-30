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
  readonly sessionAt: string;
  readonly runAt: string;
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
    sessionAt: "",
    runAt: "",
    savedRunAtMs: draft.timing === "once" ? draft.runAtMs : null,
    leadHours: "24",
    timeOfDay: "09:00",
    weekdays: [],
  };
  if (draft.timing === "recurring") {
    return { ...base, timing: draft.timing, timeOfDay: draft.timeOfDay, weekdays: draft.weekdays };
  }
  if (draft.timing === "once") {
    return {
      ...base,
      timing: draft.timing,
      runAt: draft.runAtMs === null ? "" : toDateTimeLocalValue(new Date(draft.runAtMs)),
    };
  }
  return {
    ...base,
    timing: draft.timing,
    sessionAt: draft.sessionAtMs === null ? "" : toDateTimeLocalValue(new Date(draft.sessionAtMs)),
    leadHours: String(draft.leadMinutes / 60),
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
  const dateTime = form.timing === "once" ? form.runAt : form.sessionAt;
  const date = new Date(dateTime);
  const instant =
    Number.isFinite(date.getTime()) && toDateTimeLocalValue(date) === dateTime
      ? date.getTime()
      : null;
  if (form.timing === "once") {
    const saved = form.savedRunAtMs;
    const runAtMs =
      saved !== null && toDateTimeLocalValue(new Date(saved)) === dateTime ? saved : instant;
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
