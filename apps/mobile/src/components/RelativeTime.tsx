import { useMessages } from "gt-react-native";
import { useSyncExternalStore } from "react";
import { msUntilRelativeTimeChange, relativeTime, relativeTimeAgo } from "../lib/time";

// The React Compiler caches inline relativeTime calls on the timestamp alone.
export function RelativeTime(props: { timestamp: string; withAgo?: boolean }) {
  const messages = useMessages();
  const subscribe = (onChange: () => void) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      const delayMs = msUntilRelativeTimeChange(props.timestamp);
      if (delayMs === null) return;
      timer = setTimeout(() => {
        onChange();
        schedule();
      }, delayMs);
    };
    schedule();
    return () => clearTimeout(timer);
  };
  const getSnapshot = () =>
    props.withAgo
      ? relativeTimeAgo(props.timestamp, Date.now(), messages)
      : relativeTime(props.timestamp, Date.now(), messages);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
