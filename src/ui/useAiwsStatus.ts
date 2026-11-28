// The project's AI workspace status in a view (T-M5-07/08): the last answer, then each new one.
import { useEffect, useState } from "react";
import type { AiwsStatus } from "../ipc/types";
import type { AiwsServices } from "../session/aiwsActions";

/** The project's AI workspace status, kept current (null until the first answer, or without the services). */
export function useAiwsStatus(
  aiws: AiwsServices | undefined,
  projectId: string,
): AiwsStatus | null {
  const [status, setStatus] = useState<AiwsStatus | null>(() => aiws?.current(projectId) ?? null);
  useEffect(() => {
    if (!aiws) return;
    setStatus(aiws.current(projectId));
    return aiws.subscribe(projectId, setStatus);
  }, [aiws, projectId]);
  return status;
}
