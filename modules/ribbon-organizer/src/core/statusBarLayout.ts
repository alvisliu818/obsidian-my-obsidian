// Desktop status-bar layout: native (the bar keeps its stock width/offset) or
// full-row (the bar spans the whole app bottom, edge to edge).

export type StatusBarLayout = "default" | "full";

/** Body class that switches the desktop status bar to the full-row layout. */
export const STATUS_BAR_FULL_ROW_CLASS = "ribbon-organizer-sb-full-row";

export function normalizeStatusBarLayout(raw: unknown): StatusBarLayout {
  return raw === "full" ? "full" : "default";
}
