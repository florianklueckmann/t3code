import { TrimmedNonEmptyString } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const CalendarId = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
const Title = TrimmedNonEmptyString.check(Schema.isMaxLength(500));
const Bound = TrimmedNonEmptyString.check(Schema.isMaxLength(64));
const Reference = TrimmedNonEmptyString.check(Schema.isMaxLength(128));

const Range = Schema.Struct({
  start: Bound,
  end: Bound,
  time_zone: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
});

const Target = Schema.Struct({
  calendar_id: CalendarId,
  reference: Reference,
  revision: Reference,
  event_start: Bound,
});

const MAX_REMINDERS = 5;
const MAX_REMINDER_MINUTES = 40_320;

const Fields = {
  location: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(500))),
  notes: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2_000))),
  reminders: Schema.optionalKey(
    Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: MAX_REMINDER_MINUTES })))
      .check(Schema.isMaxLength(MAX_REMINDERS))
      .annotate({ description: "Alerts, in minutes before the start (0 to 40320), at most 5." }),
  ),
};

const Repeat = Schema.Struct({
  frequency: Schema.Literals(["daily", "weekly", "monthly", "yearly"]),
  interval: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 99 }))),
  weekdays: Schema.optionalKey(
    Schema.Array(
      Schema.Literals([
        "monday",
        "tuesday",
        "wednesday",
        "thursday",
        "friday",
        "saturday",
        "sunday",
      ]),
    )
      .check(Schema.isMaxLength(7))
      .annotate({ description: "Weekly only." }),
  ),
  count: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 366 })).annotate({
      description: "Number of events.",
    }),
  ),
  until: Schema.optionalKey(Bound.annotate({ description: "Last day, YYYY-MM-DD." })),
}).annotate({ description: "Makes a series. Give exactly one end: count or until." });

/** `this_event` is the only span a Bot may write; the others exist to be refused in words. */
const Span = Schema.optionalKey(
  Schema.Literals(["this_event", "future_events", "all_events"]).annotate({
    description: "Only this_event works.",
  }),
);

export const CreateEvent = Schema.Struct({
  calendar_id: CalendarId,
  title: Title,
  range: Range,
  ...Fields,
  repeat: Schema.optionalKey(Repeat),
});
export const UpdateEvent = Schema.Struct({
  target: Target,
  span: Span,
  title: Schema.optionalKey(Title),
  range: Schema.optionalKey(Range),
  ...Fields,
});
export const DeleteEvent = Schema.Struct({ target: Target, span: Span });

export type CalendarMutation =
  | { readonly kind: "create"; readonly input: typeof CreateEvent.Type }
  | { readonly kind: "update"; readonly input: typeof UpdateEvent.Type }
  | { readonly kind: "delete"; readonly input: typeof DeleteEvent.Type };
