/**
 * How to settle every file that still differs on both devices.
 *
 * local  — keep this device's copy and replace the peer's.
 * peer   — keep the peer's copy and replace this device's.
 * newer  — the copy made later replaces the earlier one.
 * larger — the larger copy replaces the smaller one.
 */
export type UnsyncedStrategy = "local" | "peer" | "newer" | "larger";

/** Which side wins one file, or why no side can be chosen. */
export type UnsyncedStrategySide = "local" | "peer" | "skip" | "unknown";

/** The fields both sides can compare without reading file content. */
export interface StrategyFileState {
  exists: boolean;
  size?: number;
  /** The file's modified time, in milliseconds. */
  mtime?: number;
}

/**
 * Pick the winning side for one file. Text notes are handled by the caller:
 * their pull is a merge, so they are not force-overwritten here.
 */
export function chooseStrategySide(
  strategy: UnsyncedStrategy,
  local: StrategyFileState,
  peer: StrategyFileState,
): UnsyncedStrategySide {
  if (strategy === "local") return local.exists ? "local" : "skip";
  if (strategy === "peer") return peer.exists ? "peer" : "skip";

  // One side missing: the existing side wins; both missing has nothing to do.
  if (!local.exists && !peer.exists) return "skip";
  if (!local.exists) return peer.exists ? "peer" : "skip";
  if (!peer.exists) return "local";

  if (strategy === "newer") {
    const localTime = local.mtime;
    const peerTime = peer.mtime;
    if (typeof localTime !== "number" || typeof peerTime !== "number") return "unknown";
    if (peerTime > localTime) return "peer";
    if (localTime > peerTime) return "local";
    return "skip";
  }

  if (typeof local.size !== "number" || typeof peer.size !== "number") return "unknown";
  if (peer.size > local.size) return "peer";
  if (local.size > peer.size) return "local";
  return "skip";
}
