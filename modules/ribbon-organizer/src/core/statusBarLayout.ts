// Desktop status-bar layout: native (the bar keeps its stock width/offset) or
// max (the bar starts at the main editor's left edge and extends to the app's right edge).

export type StatusBarLayout = "default" | "max";

/** Body class that switches the desktop status bar to the max-width layout. */
export const STATUS_BAR_MAX_CLASS = "ribbon-organizer-sb-max";

/** Body CSS variable carrying the active main-editor left edge in px. */
export const STATUS_BAR_MAX_LEFT_VAR = "--ribbon-organizer-sb-left";

/** Body CSS variable carrying the status bar's current height in px. */
export const STATUS_BAR_MAX_HEIGHT_VAR = "--ribbon-organizer-sb-height";

export function normalizeStatusBarLayout(raw: unknown): StatusBarLayout {
  // Persisted builds before the rename stored "full"; both mean the same geometry.
  return raw === "max" || raw === "full" ? "max" : "default";
}
