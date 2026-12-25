import { useEffect, useState } from "react";
import type { AiwsStatus } from "../ipc/types";
import type { AiwsServices } from "../session/aiwsActions";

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
