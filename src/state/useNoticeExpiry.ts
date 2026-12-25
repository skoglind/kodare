import { useEffect, useRef } from "react";
import { INFO_EXPIRY_MS } from "./notices";

/** A new notice starts the wait again. `clear` need not be stable. */
export function useNoticeExpiry(notice: unknown, clear: () => void): void {
  const clearRef = useRef(clear);
  clearRef.current = clear;
  useEffect(() => {
    if (notice === null) return;
    const timer = setTimeout(() => clearRef.current(), INFO_EXPIRY_MS);
    return () => clearTimeout(timer);
  }, [notice]);
}
