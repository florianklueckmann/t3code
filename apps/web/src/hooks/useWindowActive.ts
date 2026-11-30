import { useSyncExternalStore } from "react";

const EVENTS = ["focus", "blur", "visibilitychange"] as const;

function subscribe(onChange: () => void) {
  for (const event of EVENTS) window.addEventListener(event, onChange);
  return () => {
    for (const event of EVENTS) window.removeEventListener(event, onChange);
  };
}

function isActive() {
  return document.visibilityState === "visible" && document.hasFocus();
}

/** False while the window is hidden or another app has focus. */
export function useWindowActive(): boolean {
  return useSyncExternalStore(subscribe, isActive, () => true);
}
