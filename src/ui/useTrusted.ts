import { useStore } from "zustand";
import { isTrusted, type ProjectTrustStore } from "../state/projectTrust";

export const useTrusted = (trust: ProjectTrustStore, projectId: string): boolean =>
  useStore(trust, (s) => isTrusted(s.byProject[projectId]));
