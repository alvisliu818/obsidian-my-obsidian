// Remembered reading positions, persisted in the note itself: every zoom level
// keeps its own offset on the block it zoomed into (`tine.scroll`), and a page
// read without focus keeps its offset in the page's own header property. The
// router owns the when (leaving an entry, restoring an entry) — this module only
// reads and writes the value, so the same store drives both a fresh launch and
// back/forward within one session.
//
// Only page routes have a position: the journal feed, query views and PDFs are
// their own surfaces. A zoom whose block no longer resolves is the page, so it
// uses the page's property.

import { blockProperty, readPageProperty, setBlockViewProperty, setPageViewProperty } from "./document";
import { SCROLL_MEMORY_KEY } from "./scrollMemoryKey";

/** A persisted value is a non-negative whole pixel offset; anything else (a
 *  hand edit, another app's property) reads as "no memory". */
export function parseScrollOffset(raw: string | null | undefined): number {
  if (!raw) return 0;
  const value = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/** The offset remembered for this zoom level (`blockId`) or for the page read
 *  unfocused (`blockId` null). 0 when nothing was saved. Reads the store, so a
 *  page must be loaded to answer. */
export function readScrollMemory(page: string, blockId: string | null): number {
  if (blockId) return parseScrollOffset(blockProperty(blockId, SCROLL_MEMORY_KEY));
  return parseScrollOffset(readPageProperty(page, SCROLL_MEMORY_KEY));
}

/** Persist this level's offset. Top (0) removes the property instead of storing
 *  zero, so files only carry a memory that does something. A read-only page or
 *  guide takes no write; an unchanged value writes nothing. */
export function writeScrollMemory(page: string, blockId: string | null, scrollTop: number): void {
  const offset = Math.max(0, Math.round(scrollTop));
  const value = offset > 0 ? String(offset) : null;
  if (offset === readScrollMemory(page, blockId)) return;
  if (blockId) setBlockViewProperty(blockId, SCROLL_MEMORY_KEY, value);
  else setPageViewProperty(page, SCROLL_MEMORY_KEY, value);
}
