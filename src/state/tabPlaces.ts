// What each document tab adds to the saved view, by the tab's id. The tabs themselves, their mode
// and a file's line are saved with the documents.
import type { DiffScope } from "../ipc/types";
import * as D from "./documents";
import { editorPlace } from "./editorPlace";
import { isAmount, isFlag, isRecord, oneOf } from "./keptView";
import {
  remoteView,
  tabView,
  variantKey,
  viewsOf,
  ZOOM_MAX,
  ZOOM_MIN,
  type TabView,
} from "./viewState";

const MAX_TABS = 200;
const isDelimiter = oneOf(",", ";", "\t", "|");
const isScope = oneOf<DiffScope>("all", "staged", "unstaged");

/** As the Jira and pull request views name theirs. */
const remoteKey = (doc: D.Doc) => `view:${D.viewOf(doc)}`;

export function savedPlaces(
  projectId: string,
  { docs, activeId }: D.DocumentsModel,
): Record<string, unknown> {
  const views = viewsOf(projectId);
  const out: [string, unknown][] = [];
  for (const [at, doc] of docs.slice(0, MAX_TABS).entries()) {
    const tab: TabView = views.tabs.get(D.editorKey(doc)) ?? {};
    const editor = views.editors.get(variantKey(doc, "text"));
    const place = {
      editor: editor ? editor.place() : tab.place,
      wrap: tab.wrap,
      delimiter: tab.csvDelimiter,
      zoom: tab.imageZoom ?? tab.pdf?.zoom ?? undefined,
      scope: tab.scope,
      // Only its draft brings it back: the saved tabs are files and views.
      ...(doc.kind === "untitled" ? { at, active: doc.id === activeId || undefined } : {}),
      scroll: (views.remote.get(remoteKey(doc))?.scroll ?? tab.scroll) || undefined,
    };
    const set = Object.entries(place).filter(([, v]) => v !== undefined);
    if (set.length > 0) out.push([doc.id, Object.fromEntries(set)]);
  }
  return Object.fromEntries(out);
}

/** After its tab was opened, before it is shown. */
export function restorePlace(projectId: string, doc: D.Doc, saved: unknown): void {
  if (!isRecord(saved)) return;
  const zoom = isAmount(saved.zoom);
  const scaled = zoom !== null && zoom >= ZOOM_MIN && zoom <= ZOOM_MAX;
  const pdf = D.isPdf(doc.title);
  const place: TabView = {
    place: editorPlace(saved.editor) ?? undefined,
    wrap: isFlag(saved.wrap) ?? undefined,
    csvDelimiter: isDelimiter(saved.delimiter) ?? undefined,
    scope: isScope(saved.scope) ?? undefined,
    scroll: isAmount(saved.scroll) ?? undefined,
    ...(scaled && !pdf ? { imageZoom: zoom } : {}),
    ...(scaled && pdf ? { pdf: { zoom, at: doc.scrollTop } } : {}),
  };
  if (D.isRemoteView(D.viewOf(doc))) remoteView(projectId, remoteKey(doc)).scroll = place.scroll;
  else Object.assign(tabView(projectId, D.editorKey(doc)), place);
}
