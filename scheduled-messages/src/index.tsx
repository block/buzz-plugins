import type {
  ComposerSendMenuProps,
  Context,
  NavigationScope,
  OpenTarget,
  Page,
  SchedulingQueue,
} from "@buzz/author";
import { createQueueView } from "./queue";
import { describeError } from "./queue-store";
import {
  nextQuarterHour,
  scheduleError,
  schedulePresets,
  scheduledLabel,
} from "./schedule-time";
import { createTimeControls, createUseLifetime, sharedUi, stack } from "./ui";

export const inject = ["react", "pages", "conversation", "relay", "navigation"];

const PLUGIN_ID = "buzz.scheduled-messages";
const PAGE_ID = "scheduled";
const dialogTitle = "Scheduled messages";

export function apply(ctx: Context) {
  const { react: React, relay, pages, conversation, navigation } = ctx;
  const owner = new AbortController();
  ctx.effect(() => () => owner.abort());

  const ui = ctx.reflect.get("ui");
  const supported =
    sharedUi(ui) &&
    typeof conversation.registerSendMenu === "function" &&
    typeof conversation.scheduling === "function";
  const QueueView = supported ? createQueueView(React, ui, owner.signal) : undefined;
  const controls = supported ? createTimeControls(React, ui, owner.signal) : undefined;
  const useLifetime = createUseLifetime(React, owner.signal);
  const keys = new WeakMap<SchedulingQueue, number>();
  let nextKey = 0;

  function queueKey(queue: SchedulingQueue) {
    if (!keys.has(queue)) keys.set(queue, ++nextKey);
    return keys.get(queue);
  }

  function selected(snapshot = relay.snapshot()) {
    if (
      !supported ||
      owner.signal.aborted ||
      snapshot.status !== "ready" ||
      snapshot.cached ||
      !snapshot.viewer ||
      !snapshot.origin
    )
      return;
    const queue = conversation.scheduling?.(snapshot.session);
    if (!queue) return;
    return {
      queue,
      scope: { viewer: snapshot.viewer, communityOrigin: snapshot.origin },
    };
  }

  function sameScope(left: NavigationScope, right: NavigationScope) {
    return (
      left.viewer === right.viewer && left.communityOrigin === right.communityOrigin
    );
  }

  async function openConversation(
    queue: SchedulingQueue,
    target: Extract<OpenTarget, { kind: "conversation" }>,
    opened?: () => void,
    live = () => !owner.signal.aborted,
  ) {
    const selection = selected();
    if (
      !live() ||
      selection?.queue !== queue ||
      !sameScope(selection.scope, target.scope)
    )
      return;
    const result = await navigation.open(target);
    if (!live() || selected()?.queue !== queue) return;
    if (result.status === "opened") opened?.();
    if (result.status === "failed")
      throw new Error("The conversation could not be opened.");
  }

  const ScheduledPage: Page["component"] = ({ navigation: visit }) => {
    const snapshot = React.useSyncExternalStore(relay.subscribe, relay.snapshot);
    const selection = selected(snapshot);
    const target = visit?.target;
    const scope =
      target && (target.kind === "page" || target.kind === "plugin")
        ? target.scope
        : undefined;
    const signal = visit?.signal;
    const active = React.useSyncExternalStore(
      React.useCallback(
        (listener) => {
          signal?.addEventListener("abort", listener, { once: true });
          return () => signal?.removeEventListener("abort", listener);
        },
        [signal],
      ),
      () => !signal?.aborted,
    );
    const queue =
      active &&
      selection &&
      scope !== null &&
      (scope === undefined || sameScope(scope, selection.scope))
        ? selection.queue
        : undefined;

    return (
      <section
        style={{
          padding: "var(--space-panel-inset)",
          maxWidth: "48rem",
          width: "100%",
          boxSizing: "border-box",
          marginInline: "auto",
          ...stack,
        }}
      >
        <h1>Scheduled</h1>
        {queue && QueueView ? (
          <QueueView
            key={`${queueKey(queue)}:${visit?.entryId ?? ""}`}
            queue={queue}
            signal={signal}
            live={() => !visit?.signal.aborted && selected()?.queue === queue}
            openTarget={(target) =>
              openConversation(queue, target, undefined, () => !visit?.signal.aborted)
            }
          />
        ) : (
          <p>
            {!supported
              ? "Update Buzz to use scheduled messages."
              : snapshot.status === "ready" && scope !== null
                ? "This community does not support scheduled messages."
                : "Connect to a community to see its scheduled messages."}
          </p>
        )}
      </section>
    );
  };

  pages.register({
    id: PAGE_ID,
    title: "Scheduled",
    primary: true,
    layout: "document",
    component: ScheduledPage,
  });

  if (!supported || !QueueView || !controls) return;
  const ActiveQueue = QueueView;
  const { Menu, Dialog } = ui;
  const { TimeDialog } = controls;

  function SendMenu({ queue, canSchedule, schedule }: ComposerSendMenuProps) {
    return queue ? (
      <ScheduleMenu
        key={queueKey(queue)}
        queue={queue}
        canSchedule={canSchedule}
        schedule={schedule}
      />
    ) : null;
  }

  function ScheduleMenu({
    queue,
    canSchedule,
    schedule,
  }: ComposerSendMenuProps & { queue: SchedulingQueue }) {
    const [dialog, setDialog] = React.useState<"time" | "queue">();
    const [busy, setBusy] = React.useState(false);
    const [notice, setNotice] = React.useState<string>();
    const [error, setError] = React.useState<string>();
    const pending = React.useRef(false);
    const generation = React.useRef(0);
    const host = React.useRef<HTMLDivElement>(null);
    const frame = React.useRef<number>(undefined);
    const lifetime = useLifetime();
    const live = () =>
      lifetime.current?.signal.aborted === false && selected()?.queue === queue;
    React.useLayoutEffect(() => {
      const signal = lifetime.current?.signal;
      const cancel = () => {
        if (frame.current !== undefined) cancelAnimationFrame(frame.current);
      };
      signal?.addEventListener("abort", cancel, { once: true });
      return () => {
        cancel();
        signal?.removeEventListener("abort", cancel);
      };
    }, [lifetime]);
    const disabled = !canSchedule || !schedule || busy;

    function show(kind: "time" | "queue", attempt = ++generation.current) {
      if (!live()) return;
      if (frame.current !== undefined) cancelAnimationFrame(frame.current);
      // Let the shared menu finish handling the selection. Record the stable
      // trigger as the opener so Escape returns there even after an item unmounts.
      frame.current = requestAnimationFrame(() => {
        frame.current = undefined;
        if (!live() || attempt !== generation.current) return;
        host.current
          ?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')
          ?.focus();
        setDialog(kind);
      });
    }

    async function scheduleAt(time: number, custom = false) {
      const signal = lifetime.current?.signal;
      if (!signal || !live() || !schedule || pending.current) return;
      const invalid = scheduleError(time);
      if (invalid) throw new Error(invalid);
      pending.current = true;
      setNotice(undefined);
      setError(undefined);
      setBusy(true);
      try {
        const result = await schedule(time);
        if (signal.aborted || !live() || result.status === "inactive") return;
        if (result.status === "blocked") {
          if (custom)
            throw new Error(
              result.reason ||
                "Could not schedule this message. Your draft is still here.",
            );
          // The ordinary composer owns the error for a preset submission.
          return;
        }
        setNotice(
          result.draft === "newer-kept"
            ? "Message scheduled. Your newer draft was kept."
            : result.draft === "recovery-needed"
              ? "Message scheduled. Draft cleanup needs attention."
              : `Your message will be sent ${scheduledLabel(time)}.`,
        );
      } finally {
        if (!signal.aborted && live()) {
          pending.current = false;
          setBusy(false);
        }
      }
    }

    async function viewScheduled() {
      const attempt = ++generation.current;
      const selection = selected();
      if (!live() || selection?.queue !== queue) return;
      setError(undefined);
      if (
        !pages
          .snapshot()
          .some((page) => page.pluginId === PLUGIN_ID && page.id === PAGE_ID)
      ) {
        show("queue", attempt);
        return;
      }
      try {
        const result = await navigation.open({
          version: 1,
          kind: "plugin",
          pluginId: PLUGIN_ID,
          pageId: PAGE_ID,
          scope: selection.scope,
        });
        if (!live() || attempt !== generation.current || result.status !== "failed")
          return;
        if (result.reason === "unavailable" || result.reason === "not-found")
          show("queue", attempt);
        else setError("Scheduled messages could not be opened.");
      } catch (cause) {
        if (live() && attempt === generation.current)
          setError(describeError(cause, "Scheduled messages could not be opened."));
      }
    }

    return (
      <div
        ref={host}
        onSubmit={(event) => event.stopPropagation()}
        style={{ display: "contents" }}
      >
        <Menu
          aria-label="Schedule message"
          align="end"
          icon={<span aria-hidden="true">▾</span>}
          items={[
            ...schedulePresets().map(({ label, time }) => ({
              label,
              disabled,
              onSelect: () =>
                void scheduleAt(time).catch((cause) => {
                  if (live())
                    setError(describeError(cause, "Could not schedule this message."));
                }),
            })),
            { label: "Custom time", disabled, onSelect: () => show("time") },
            { label: "View scheduled messages", onSelect: () => void viewScheduled() },
          ]}
        />
        {notice && (
          <p
            role="status"
            style={{
              position: "absolute",
              insetInlineEnd: 0,
              insetBlockEnd: "100%",
              padding: "var(--space-2)",
              background: "var(--surface-popover)",
              margin: 0,
            }}
          >
            {notice}
          </p>
        )}
        {error && (
          <p
            role="alert"
            style={{
              position: "absolute",
              insetInlineEnd: 0,
              insetBlockEnd: "100%",
              padding: "var(--space-2)",
              color: "var(--text-danger)",
              background: "var(--surface-popover)",
              margin: 0,
            }}
          >
            {error}
          </p>
        )}
        {dialog === "time" && (
          <TimeDialog
            title="Schedule message"
            submitLabel="Schedule message"
            initialTime={nextQuarterHour()}
            parentSignal={lifetime.current?.signal}
            close={() => setDialog(undefined)}
            commit={(time) => scheduleAt(time, true)}
          />
        )}
        {dialog === "queue" && (
          <Dialog
            open
            title={dialogTitle}
            dismissOnOutsideClick={false}
            onOpenChange={(open) => {
              if (!open) setDialog(undefined);
            }}
          >
            <div>
              <ActiveQueue
                queue={queue}
                live={live}
                openTarget={(target) =>
                  openConversation(queue, target, () => setDialog(undefined), live)
                }
              />
            </div>
          </Dialog>
        )}
      </div>
    );
  }

  conversation.registerSendMenu?.({ id: "schedule", component: SendMenu });
}
