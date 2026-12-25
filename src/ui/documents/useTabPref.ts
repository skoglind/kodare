import { useState } from "react";
import { touchView } from "../../state/keptView";
import { tabView, type TabView } from "../../state/viewState";

type TabPrefKey = "wrap" | "csvDelimiter" | "editReadOnly" | "imageZoom" | "scope";

export function useTabPref<K extends TabPrefKey>(
  projectId: string,
  tabKey: string,
  key: K,
): [TabView[K], (value: TabView[K]) => void] {
  const [value, setValue] = useState(() => tabView(projectId, tabKey)[key]);
  const set = (next: TabView[K]) => {
    tabView(projectId, tabKey)[key] = next;
    setValue(next);
    touchView(projectId);
  };
  return [value, set];
}
