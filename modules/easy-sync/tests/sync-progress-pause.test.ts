import { describe, expect, it } from "vitest";
import { SyncProgressStore } from "../src/sync/sync-progress";

describe("sync progress pause state", () => {
  it("keeps pause and cancellation mutually exclusive", () => {
    const store = new SyncProgressStore();
    store.markStarted("fullSync");
    store.requestPause();

    expect(store.state.pauseRequested).toBe(true);
    expect(store.state.cancelRequested).toBe(false);

    store.requestCancel();
    expect(store.state.pauseRequested).toBe(false);
    expect(store.state.cancelRequested).toBe(true);
  });

  it("clears the pause flag when the run settles", () => {
    const store = new SyncProgressStore();
    store.markStarted("fullSync");
    store.requestPause();
    store.finish();

    expect(store.state.phase).toBe("done");
    expect(store.state.pauseRequested).toBe(false);
    expect(store.state.cancelRequested).toBe(false);
  });

  it("drops a pause request whose round settled before the checkpoint", () => {
    const store = new SyncProgressStore();
    store.markStarted("fullSync");
    store.requestPause();
    store.clearPauseRequest();

    expect(store.state.pauseRequested).toBe(false);
    expect(store.state.cancelRequested).toBe(false);

    store.requestCancel();
    expect(store.state.cancelRequested).toBe(true);
  });
});
