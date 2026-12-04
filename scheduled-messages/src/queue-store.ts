import type {
  ScheduledQueueRow,
  ScheduledRecovery,
  SchedulingQueue,
} from "@buzz/author";

type QueueSnapshot = Readonly<{
  rows: readonly ScheduledQueueRow[];
  recovery: readonly ScheduledRecovery[];
  loading: boolean;
  error?: string;
  recoveryNotice?: string;
}>;

const EMPTY: QueueSnapshot = { rows: [], recovery: [], loading: true };
const BACKSTOP = 15 * 60_000;
const RETRY_INITIAL = 5000;
const RETRY_MAX = 300_000;
const jitter = (delay: number) => delay * (0.8 + Math.random() * 0.4);

export function describeError(
  cause: unknown,
  fallback = "Could not update this message.",
) {
  return cause instanceof Error && cause.message ? cause.message : fallback;
}

/** A page and a conversation dialog share a reader for an exact queue identity. */
export function createQueueStore(queue: SchedulingQueue, owner: AbortSignal) {
  let snapshot = EMPTY;
  const listeners = new Set<() => void>();
  let request: AbortController | undefined;
  let invalidated = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let visit: AbortController | undefined;
  let stopRows: (() => void) | undefined;
  let stopRecovery: (() => void) | undefined;
  let retryDelay = RETRY_INITIAL;

  function emit(next: QueueSnapshot) {
    snapshot = next;
    for (const listener of listeners) listener();
  }

  function plan(delay: number) {
    clearTimeout(timer);
    if (listeners.size && !owner.aborted) timer = setTimeout(refresh, delay);
  }

  function retryLater() {
    plan(Math.min(jitter(retryDelay), RETRY_MAX));
    retryDelay = Math.min(retryDelay * 2, RETRY_MAX);
  }

  function planRefresh() {
    const now = Date.now();
    let next = Infinity;
    for (const row of snapshot.rows) {
      if (row.status === "scheduled") next = Math.min(next, row.sendAt);
    }
    if (next <= now) {
      retryLater();
      return;
    }
    retryDelay = RETRY_INITIAL;
    plan(Math.min(next - now + 3000, jitter(BACKSTOP)));
  }

  async function read(controller: AbortController) {
    const { signal } = controller;
    try {
      const rows = await queue.list(signal);
      if (signal.aborted) return;
      request = undefined;
      emit({
        ...snapshot,
        rows,
        recovery: queue.recovery(),
        loading: false,
        error: undefined,
      });
      if (invalidated) {
        invalidated = false;
        refresh();
      } else planRefresh();
    } catch (cause) {
      if (signal.aborted) return;
      request = undefined;
      invalidated = false;
      emit({
        ...snapshot,
        loading: false,
        error: describeError(cause, "Could not load scheduled messages."),
      });
      retryLater();
    }
  }

  function refresh() {
    if (!listeners.size || owner.aborted || document.visibilityState === "hidden")
      return;
    if (request) return;
    clearTimeout(timer);
    request = new AbortController();
    emit({ ...snapshot, loading: true, error: undefined });
    void read(request);
  }

  function invalidate() {
    if (request) invalidated = true;
    else refresh();
  }

  function stopRead() {
    request?.abort();
    request = undefined;
    invalidated = false;
    clearTimeout(timer);
  }

  function focused() {
    if (document.visibilityState === "hidden") stopRead();
    else refresh();
  }

  function readRecovery() {
    const recovery = queue.recovery();
    if (recovery !== snapshot.recovery) emit({ ...snapshot, recovery });
  }

  async function recover({ signal }: AbortController) {
    try {
      const outcome = await queue.recoverOne(signal);
      if (signal.aborted || !outcome) return;
      emit({
        ...snapshot,
        recoveryNotice:
          outcome === "move" ? "Message moved to drafts." : "Scheduling change saved.",
      });
      refresh();
    } catch (cause) {
      if (!signal.aborted) emit({ ...snapshot, recoveryNotice: describeError(cause) });
    }
  }

  function stop() {
    stopRead();
    visit?.abort();
    visit = undefined;
    stopRows?.();
    stopRows = undefined;
    stopRecovery?.();
    stopRecovery = undefined;
    window.removeEventListener("focus", focused);
    document.removeEventListener("visibilitychange", focused);
    owner.removeEventListener("abort", stop);
    snapshot = EMPTY;
    retryDelay = RETRY_INITIAL;
  }

  return {
    snapshot: () => snapshot,
    refresh,
    subscribe(listener: () => void) {
      if (owner.aborted) return () => {};
      listeners.add(listener);
      if (listeners.size === 1) {
        owner.addEventListener("abort", stop, { once: true });
        visit = new AbortController();
        stopRows = queue.subscribe(invalidate);
        stopRecovery = queue.subscribeRecovery(readRecovery);
        window.addEventListener("focus", focused);
        document.addEventListener("visibilitychange", focused);
        readRecovery();
        refresh();
        void recover(visit);
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) stop();
      };
    },
  };
}
