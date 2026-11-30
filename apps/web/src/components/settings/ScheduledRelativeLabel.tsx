import { useMessages } from "gt-react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { formatScheduledRelativeTimeLabel } from "../../timestampFormat";

// Use the label's minute tick because the compiler caches render-time Date.now() on the timestamp.
export function ScheduledRelativeLabel(props: {
  value: string | null;
  mode?: "upcoming" | "past";
}) {
  const messages = useMessages();
  const nowMinute = useNowMinute();
  return formatScheduledRelativeTimeLabel(
    props.value,
    Date.parse(`${nowMinute}:00.000Z`),
    props.mode ?? "upcoming",
    messages,
  );
}
