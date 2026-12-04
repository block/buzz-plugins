import type {
  Context,
  OpenTarget,
  ScheduledQueueRef,
  ScheduledQueueRow,
  ScheduledRecovery,
  SchedulingQueue,
} from "@buzz/author";
import { createQueueStore, describeError } from "./queue-store";
import {
  nextQuarterHour,
  scheduleError,
  scheduledLabel,
  scheduleZoneLabel,
} from "./schedule-time";
import {
  type SharedUi,
  createTimeControls,
  createUseLifetime,
  danger,
  quiet,
  stack,
} from "./ui";

type ConversationTarget = Extract<OpenTarget, { kind: "conversation" }>;
type Action = Readonly<{
  row: ScheduledQueueRow;
  kind: "edit" | "reschedule" | "move" | "cancel";
  generation: number;
}>;

const recoveryLabels: Record<ScheduledRecovery["state"], string> = {
  "move-unconfirmed": "Cancellation unconfirmed",
  "move-needs-space": "Draft needs space",
  "move-superseded": "The schedule changed",
  "write-unconfirmed": "Schedule change unconfirmed",
  "write-refused": "Message change was refused",
};

const card = { ...stack, minWidth: 0, padding: "var(--space-3)" };
const actions = { display: "flex", flexWrap: "wrap", gap: "var(--space-2)" } as const;
const summary = {
  margin: 0,
  whiteSpace: "pre-wrap",
  overflowWrap: "anywhere",
} as const;
const refOf = ({ id, revision }: ScheduledQueueRef): ScheduledQueueRef => ({
  id,
  revision,
});

export function createQueueView(
  React: Context["react"],
  ui: SharedUi,
  owner: AbortSignal,
) {
  const { Button, Dialog } = ui;
  const { DateTime, TimeDialog } = createTimeControls(React, ui, owner);
  const useLifetime = createUseLifetime(React, owner);
  const stores = new WeakMap<SchedulingQueue, ReturnType<typeof createQueueStore>>();

  function EditDialog({
    queue,
    action,
    current,
    done,
    close,
    onBusy,
  }: {
    queue: SchedulingQueue;
    action: Action;
    current(): boolean;
    done(): void;
    close(): void;
    onBusy(value: boolean): void;
  }) {
    const [sendAt, setSendAt] = React.useState<number | undefined>(() =>
      scheduleError(action.row.sendAt) ? nextQuarterHour() : undefined,
    );
    const [error, setError] = React.useState<{ message: string }>();
    const [busy, setBusy] = React.useState(false);
    const editorRef = React.useMemo(() => refOf(action.row), [action]);
    const Editor = queue.Editor;
    const invalid = sendAt === undefined ? undefined : scheduleError(sendAt);

    return (
      <Dialog
        open
        title="Edit scheduled message"
        description={`Scheduled for ${scheduledLabel(action.row.sendAt)}`}
        preventClose={busy}
        dismissOnOutsideClick={false}
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <div
          style={stack}
          onSubmit={(event) => event.stopPropagation()}
        >
          <Editor
            item={editorRef}
            sendAt={sendAt}
            onNeedsTime={() => {
              if (!current()) return;
              setError({
                message: "Choose a new send time before saving this message.",
              });
              setSendAt((selected) => selected ?? nextQuarterHour());
            }}
            onSaved={() => {
              if (current()) done();
            }}
            onError={(message) => {
              if (current()) setError({ message });
            }}
            onBusyChange={(value) => {
              if (!current()) return;
              onBusy(value);
              setBusy(value);
              if (value) setError(undefined);
            }}
          />
          {sendAt !== undefined && (
            <>
              <p style={quiet}>
                Choose a new send time for this edit. Time zone:{" "}
                {scheduleZoneLabel(sendAt)}
              </p>
              <DateTime
                initialTime={sendAt}
                disabled={busy}
                onChange={(time) => {
                  setSendAt(time);
                  setError(undefined);
                }}
              />
            </>
          )}
          {(invalid || error) && (
            <p role="alert" style={danger}>
              {error?.message || invalid}
            </p>
          )}
        </div>
      </Dialog>
    );
  }

  function QueueView({
    queue,
    openTarget,
    live,
    signal,
  }: {
    queue: SchedulingQueue;
    openTarget(target: ConversationTarget): Promise<void>;
    live(): boolean;
    signal?: AbortSignal;
  }) {
    let store = stores.get(queue);
    if (!store) {
      store = createQueueStore(queue, owner);
      stores.set(queue, store);
    }
    const { rows, recovery, loading, error, recoveryNotice } =
      React.useSyncExternalStore(store.subscribe, store.snapshot);
    const { refresh } = store;
    const [action, setAction] = React.useState<Action>();
    const [notice, setNotice] = React.useState<string>();
    const [failure, setFailure] = React.useState<string>();
    const [busy, setBusy] = React.useState(false);
    const active = React.useRef<Action>(undefined);
    const pending = React.useRef(false);
    const generation = React.useRef(0);
    const navigation = React.useRef(0);
    const lifetime = useLifetime(signal);
    const sorted = React.useMemo(
      () =>
        [...rows].sort(
          (a, b) =>
            Number(a.status === "sent") - Number(b.status === "sent") ||
            (a.status === "sent" ? b.sendAt - a.sendAt : a.sendAt - b.sendAt),
        ),
      [rows],
    );
    const pendingMoves = new Set(
      recovery.filter((record) => record.state.startsWith("move-")).map(({ id }) => id),
    );

    function current(selected?: Action) {
      return (
        lifetime.current?.signal.aborted === false &&
        live() &&
        active.current === selected
      );
    }

    function setPending(value: boolean) {
      pending.current = value;
      setBusy(value);
    }

    function choose(row: ScheduledQueueRow, kind: Action["kind"]) {
      if (!current() || pending.current || pendingMoves.has(row.id)) return;
      const selected = { row, kind, generation: ++generation.current };
      active.current = selected;
      setAction(selected);
      setFailure(undefined);
      setNotice(undefined);
    }

    function dismiss() {
      active.current = undefined;
      setAction(undefined);
      setFailure(undefined);
    }

    function close() {
      if (!pending.current) dismiss();
    }

    function saved(selected: Action, text: string) {
      if (!current(selected)) return;
      setPending(false);
      dismiss();
      setNotice(text);
      refresh();
    }

    async function run(
      selected: Action | undefined,
      work: (signal: AbortSignal) => Promise<void>,
      success: string,
    ) {
      const scope = lifetime.current?.signal;
      if (!scope || !current(selected) || pending.current) return;
      setPending(true);
      setFailure(undefined);
      setNotice(undefined);
      try {
        await work(scope);
        if (!scope.aborted && current(selected)) {
          dismiss();
          setNotice(success);
          refresh();
        }
      } catch (cause) {
        if (!scope.aborted && current(selected)) {
          const message = describeError(cause);
          if (selected) setFailure(message);
          else setNotice(message);
          refresh();
        }
      } finally {
        if (!scope.aborted && live()) setPending(false);
      }
    }

    async function open(target: ConversationTarget) {
      const attempt = ++navigation.current;
      const scope = lifetime.current?.signal;
      if (!scope || scope.aborted || !live()) return;
      try {
        await openTarget(target);
      } catch (cause) {
        if (!scope.aborted && live() && attempt === navigation.current)
          setNotice(describeError(cause, "The conversation could not be opened."));
      }
    }

    return (
      <div style={stack} onSubmit={(event) => event.stopPropagation()}>
        {notice || recoveryNotice ? (
          <p role="status">{notice || recoveryNotice}</p>
        ) : null}
        {error && (
          <p role="alert" style={danger}>
            {error}
          </p>
        )}
        <div>
          <Button size="sm" onClick={refresh} disabled={loading && !error}>
            {error ? "Try again" : "Refresh"}
          </Button>
        </div>
        {loading && !sorted.length && !recovery.length ? (
          <p role="status">Loading scheduled messages…</p>
        ) : null}
        {!loading && !error && !sorted.length && !recovery.length && (
          <div>
            <strong>No scheduled messages</strong>
            <p style={quiet}>Use the arrow beside Send to schedule a message.</p>
          </div>
        )}
        {sorted.length || recovery.length ? (
          <ul
            role="list"
            aria-label="Scheduled messages"
            style={{ ...stack, listStyle: "none", padding: 0, margin: 0 }}
          >
            {recovery.map((record) => {
              const move = record.state.startsWith("move-");
              const { openTarget } = record;
              const dismiss =
                record.state === "move-superseded" || record.state === "write-refused";
              return (
                <li className="ui-card" style={card} key={record.handle}>
                  <strong>{recoveryLabels[record.state]}</strong>
                  <p style={summary}>{record.content || "Attachment"}</p>
                  <div style={actions}>
                    {openTarget && (
                      <Button size="sm" onClick={() => void open(openTarget)}>
                        Open draft
                      </Button>
                    )}
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        void run(
                          undefined,
                          (signal) =>
                            dismiss
                              ? queue.dismissRecovery(record.handle)
                              : queue.retryRecovery(record.handle, signal),
                          dismiss
                            ? "Recovery item dismissed."
                            : move
                              ? "Message moved to drafts."
                              : "Scheduling change saved.",
                        )
                      }
                    >
                      {dismiss
                        ? move
                          ? "Dismiss move"
                          : "Dismiss change"
                        : move
                          ? "Retry move"
                          : "Retry change"}
                    </Button>
                  </div>
                </li>
              );
            })}
            {sorted.map((row) => {
              const blocked = busy || pendingMoves.has(row.id);
              const { openTarget } = row;
              return (
                <li className="ui-card" style={card} key={row.id}>
                  <div
                    style={{
                      ...actions,
                      justifyContent: "space-between",
                      alignItems: "baseline",
                    }}
                  >
                    <strong>
                      {row.destinationName}
                      {row.thread ? " · Thread" : ""}
                    </strong>
                    <time dateTime={new Date(row.sendAt).toISOString()} style={quiet}>
                      {scheduledLabel(row.sendAt)}
                    </time>
                  </div>
                  <p style={summary}>{row.content || "Attachment"}</p>
                  {row.status === "failed" && (
                    <p style={danger}>{row.error ?? "Delivery failed."}</p>
                  )}
                  <div style={actions}>
                    {row.status === "sent" ? (
                      openTarget ? (
                        <Button size="sm" onClick={() => void open(openTarget)}>
                          Sent
                        </Button>
                      ) : (
                        <span>Sent</span>
                      )
                    ) : (
                      <>
                        <Button
                          size="sm"
                          aria-label="Edit scheduled message"
                          disabled={blocked}
                          onClick={() => choose(row, "edit")}
                        >
                          Edit
                        </Button>
                        <Button
                          size="sm"
                          disabled={blocked}
                          onClick={() => choose(row, "reschedule")}
                        >
                          Change time
                        </Button>
                        <Button
                          size="sm"
                          disabled={blocked}
                          onClick={() => choose(row, "move")}
                        >
                          Move to drafts
                        </Button>
                        <Button
                          size="sm"
                          aria-label="Cancel scheduled message"
                          disabled={blocked}
                          onClick={() => choose(row, "cancel")}
                        >
                          Cancel schedule
                        </Button>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : null}
        {action?.kind === "edit" && (
          <EditDialog
            key={action.generation}
            queue={queue}
            action={action}
            current={() => current(action)}
            close={close}
            done={() => saved(action, "Scheduling change saved.")}
            onBusy={setPending}
          />
        )}
        {action?.kind === "reschedule" && (
          <TimeDialog
            key={action.generation}
            title="Reschedule message"
            parentSignal={lifetime.current?.signal}
            submitLabel="Save changes"
            initialTime={action.row.sendAt}
            close={close}
            commit={async (time, signal) => {
              if (!current(action)) return;
              try {
                await queue.reschedule(refOf(action.row), time, signal);
                if (!signal.aborted) saved(action, "Send time changed.");
              } catch (cause) {
                if (!signal.aborted && current(action)) refresh();
                throw cause;
              }
            }}
          />
        )}
        {(action?.kind === "cancel" || action?.kind === "move") && (
          <Dialog
            open
            size="compact"
            title={
              action.kind === "move"
                ? "Move this message to drafts?"
                : "Cancel this scheduled message?"
            }
            description={
              action.kind === "move"
                ? "Buzz cancels the scheduled send before saving a draft on this device."
                : "This removes the message from the queue."
            }
            preventClose={busy}
            dismissOnOutsideClick={false}
            onOpenChange={(open) => {
              if (!open) close();
            }}
            actions={
              <>
                <Button disabled={busy} onClick={close}>
                  Keep scheduled
                </Button>
                <Button
                  variant={action.kind === "move" ? "prominent" : "destructive"}
                  loading={busy}
                  onClick={() =>
                    void run(
                      action,
                      (signal) =>
                        action.kind === "move"
                          ? queue.moveToDraft(refOf(action.row), signal)
                          : queue.cancel(refOf(action.row), signal),
                      action.kind === "move"
                        ? "Message moved to drafts."
                        : "Scheduled message cancelled.",
                    )
                  }
                >
                  {action.kind === "move" ? "Move to drafts" : "Cancel message"}
                </Button>
              </>
            }
          >
            {failure && (
              <p role="alert" style={danger}>
                {failure}
              </p>
            )}
          </Dialog>
        )}
      </div>
    );
  }

  return QueueView;
}
