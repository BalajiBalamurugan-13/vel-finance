import { useEffect, useRef } from "react";
import { currentIstDateStr } from "./clientCache";

const DEFAULT_INACTIVITY_MS = 30000;

/**
 * Zero-polling revalidation hook:
 * Triggers `onRevalidate()` ONLY when:
 *   1. The user returns to the app (`visibilitychange` -> visible) after being
 *      hidden/inactive for at least `minHiddenMs` (default 30s), OR
 *   2. The IST calendar date rolled over while the app was backgrounded.
 */
export function useVisibilityRevalidate(onRevalidate, minHiddenMs = DEFAULT_INACTIVITY_MS) {
  const hiddenAtRef = useRef(null);
  const lastIstDateRef = useRef(currentIstDateStr());
  const cbRef = useRef(onRevalidate);

  useEffect(() => {
    cbRef.current = onRevalidate;
  }, [onRevalidate]);

  useEffect(() => {
    function handleVisibility() {
      if (document.visibilityState === "hidden") {
        hiddenAtRef.current = Date.now();
        return;
      }
      if (document.visibilityState === "visible") {
        const nowIst = currentIstDateStr();
        const rolledOver = nowIst !== lastIstDateRef.current;
        const hiddenDuration = hiddenAtRef.current ? Date.now() - hiddenAtRef.current : 0;
        hiddenAtRef.current = null;

        if (rolledOver || hiddenDuration >= minHiddenMs) {
          lastIstDateRef.current = nowIst;
          cbRef.current?.({ rolledOver, newIstDate: nowIst });
        }
      }
    }

    document.addEventListener("visibilitychange", handleVisibility);
    return () => document.removeEventListener("visibilitychange", handleVisibility);
  }, [minHiddenMs]);
}
