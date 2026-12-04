import type {
  ScheduledQueueRow,
  ScheduledRecovery,
  SchedulingQueue,
} from "@buzz/author";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createQueueStore } from "./queue-store";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function fixture() {
  let invalidate = () => {};
  let changedRecovery = () => {};
  const stopRows = vi.fn();
  const stopRecovery = vi.fn();
  const queue = {
    list: vi.fn<(signal: AbortSignal) => Promise<readonly ScheduledQueueRow[]>>(),
    recovery: vi.fn<() => readonly ScheduledRecovery[]>(() => []),
    subscribe: vi.fn((listener: () => void) => {
      invalidate = listener;
      return stopRows;
    }),
    subscribeRecovery: vi.fn((listener: () => void) => {
      changedRecovery = listener;
      return stopRecovery;
    }),
    recoverOne: vi
      .fn<(signal: AbortSignal) => Promise<"move" | "write" | undefined>>()
      .mockResolvedValue(undefined),
    Editor: () => null,
    reschedule: vi.fn(),
    cancel: vi.fn(),
    moveToDraft: vi.fn(),
    retryRecovery: vi.fn(),
    dismissRecovery: vi.fn(),
  } satisfies SchedulingQueue;
  return {
    queue,
    stopRows,
    stopRecovery,
    invalidate: () => invalidate(),
    changedRecovery: () => changedRecovery(),
  };
}

const row = (sendAt: number): ScheduledQueueRow => ({
  id: "message",
  revision: "1",
  content: "Later",
  sendAt,
  status: "scheduled",
  thread: false,
  destinationName: "General",
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the Scheduled queue reader", () => {
  it("coalesces two views and repeated invalidations, then drops both subscriptions and the final request", async () => {
    const { queue, stopRows, stopRecovery, invalidate } = fixture();
    const first = deferred<readonly ScheduledQueueRow[]>();
    const next = deferred<readonly ScheduledQueueRow[]>();
    queue.list.mockReturnValueOnce(first.promise).mockReturnValueOnce(next.promise);
    const store = createQueueStore(queue, new AbortController().signal);
    const stopPage = store.subscribe(vi.fn());
    const stopDialog = store.subscribe(vi.fn());
    expect(queue.list).toHaveBeenCalledTimes(1);
    expect(queue.subscribe).toHaveBeenCalledTimes(1);
    expect(queue.subscribeRecovery).toHaveBeenCalledTimes(1);
    expect(queue.recoverOne).toHaveBeenCalledTimes(1);

    invalidate();
    invalidate();
    store.refresh();
    window.dispatchEvent(new Event("focus"));
    expect(queue.list).toHaveBeenCalledTimes(1);
    first.resolve([row(Date.now() + 60_000)]);
    await first.promise;
    expect(queue.list).toHaveBeenCalledTimes(2);
    stopPage();
    expect(queue.list.mock.calls[1][0].aborted).toBe(false);
    stopDialog();
    expect(queue.list.mock.calls[1][0].aborted).toBe(true);
    expect(queue.recoverOne.mock.calls[0][0].aborted).toBe(true);
    expect(stopRows).toHaveBeenCalledTimes(1);
    expect(stopRecovery).toHaveBeenCalledTimes(1);

    next.resolve([row(Date.now() + 60_000)]);
    await next.promise;
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(900_000);
    expect(store.snapshot().rows).toEqual([]);
    expect(queue.list).toHaveBeenCalledTimes(2);
  });

  it("revalidates just after a due time and uses one long backstop when the queue becomes empty", async () => {
    const { queue } = fixture();
    queue.list.mockResolvedValueOnce([row(Date.now() + 10_000)]).mockResolvedValue([]);
    const store = createQueueStore(queue, new AbortController().signal);
    const close = store.subscribe(vi.fn());
    await vi.advanceTimersByTimeAsync(12_999);
    expect(queue.list).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(queue.list).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(899_999);
    expect(queue.list).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(queue.list).toHaveBeenCalledTimes(3);
    close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("backs off failed reads and cancels timers and pending work on owner retirement", async () => {
    const { queue, stopRows, stopRecovery } = fixture();
    queue.list.mockRejectedValue(new Error("Relay unavailable"));
    const owner = new AbortController();
    const store = createQueueStore(queue, owner.signal);
    const close = store.subscribe(vi.fn());
    await vi.advanceTimersByTimeAsync(4999);
    expect(store.snapshot().error).toBe("Relay unavailable");
    expect(queue.list).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(queue.list).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(9999);
    expect(queue.list).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(queue.list).toHaveBeenCalledTimes(3);
    owner.abort();
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(900_000);
    expect(queue.list).toHaveBeenCalledTimes(3);
    expect(stopRows).toHaveBeenCalledTimes(1);
    expect(stopRecovery).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    close();
  });

  it("aborts hidden work and does not publish late rows from it", async () => {
    const { queue, changedRecovery } = fixture();
    const old = deferred<readonly ScheduledQueueRow[]>();
    queue.list.mockReturnValueOnce(old.promise).mockResolvedValue([]);
    const store = createQueueStore(queue, new AbortController().signal);
    const close = store.subscribe(vi.fn());
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(queue.list.mock.calls[0][0].aborted).toBe(true);
    window.dispatchEvent(new Event("focus"));
    expect(queue.list).toHaveBeenCalledTimes(1);

    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    old.resolve([row(Date.now() + 60_000)]);
    await old.promise;
    expect(queue.list).toHaveBeenCalledTimes(2);
    expect(store.snapshot().rows).toEqual([]);

    const recovery = [
      { id: "message", handle: "opaque", state: "move-needs-space", content: "Later" },
    ] as const;
    queue.recovery.mockReturnValue(recovery);
    changedRecovery();
    expect(store.snapshot().recovery).toEqual(recovery);
    expect(queue.list).toHaveBeenCalledTimes(2);
    close();
  });
});
