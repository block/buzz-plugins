import type {
  ComposerSendMenuProps,
  Context,
  OpenTarget,
  Page,
  PluginUi,
  ScheduledEditorProps,
  ScheduledQueueRow,
  ScheduledRecovery,
  SchedulingQueue,
} from "@buzz/author";
import * as React from "react";
import { createPortal } from "react-dom";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { apply } from "./index";
import { localScheduleTime } from "./schedule-time";

const ui: PluginUi = {
  Button: ({ children, loading, disabled, title, type = "button", ...props }) => (
    <button {...props} type={type} disabled={disabled || loading} title={title}>
      {children}
    </button>
  ),
  Field: ({ label, children }) => (
    <label>
      {label}
      {children}
    </label>
  ),
  Input: ({ onValueChange, ...props }) => (
    <input
      {...props}
      onChange={(event) => onValueChange?.(event.currentTarget.value)}
    />
  ),
  Switch: () => <input type="checkbox" />,
  Dialog: ({
    open,
    onOpenChange,
    preventClose,
    title,
    description,
    children,
    actions,
  }) =>
    createPortal(
      open && (
        <section
          role="dialog"
          aria-label={typeof title === "string" ? title : undefined}
        >
          <button
            type="button"
            disabled={preventClose}
            onClick={() => onOpenChange(false)}
          >
            Close
          </button>
          {description && <p>{description}</p>}
          {children}
          {actions}
        </section>
      ),
      document.body,
    ),
  Menu: ({ items, label, "aria-label": name }) => {
    const [open, setOpen] = React.useState(false);
    return (
      <>
        <button
          type="button"
          aria-haspopup="menu"
          aria-label={name}
          onClick={() => setOpen(!open)}
        >
          {label}
        </button>
        {open && (
          <div role="menu">
            {items.map(({ label, onSelect, disabled }) => (
              <button
                key={label}
                type="button"
                role="menuitem"
                disabled={disabled}
                onClick={() => {
                  setOpen(false);
                  onSelect();
                }}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </>
    );
  },
};

const scope = { viewer: "a".repeat(64), communityOrigin: "https://example.org" };
const destination = {
  version: 1,
  kind: "conversation",
  scope,
  channelId: "general",
  messageId: "b".repeat(64),
  threadRootId: "c".repeat(64),
} satisfies OpenTarget;

function fixture(
  options: {
    oldHost?: boolean;
    pageUnavailable?: boolean;
    recovery?: readonly ScheduledRecovery[];
    rows?: readonly ScheduledQueueRow[];
  } = {},
) {
  const owner = new Set<() => void>();
  const time = Date.now() + 15 * 60_000;
  const row = {
    id: "schedule-id",
    revision: "7",
    sendAt: time,
    status: "scheduled",
    destinationName: "General",
    thread: true,
    content: "Original message",
  } as const;
  const save = vi.fn();
  const editorMount = vi.fn();
  function Editor({ item, sendAt, onNeedsTime, onSaved }: ScheduledEditorProps) {
    const [value, setValue] = React.useState(row.content as string);
    React.useEffect(() => {
      editorMount();
    }, []);
    return (
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if ((sendAt ?? row.sendAt) <= Date.now()) onNeedsTime();
          else {
            save(item, value, sendAt ?? row.sendAt);
            onSaved();
          }
        }}
      >
        <label>
          Scheduled message
          <input
            value={value}
            onChange={(event) => setValue(event.currentTarget.value)}
          />
        </label>
        <button type="submit">Save changes</button>
      </form>
    );
  }
  const closeRows = vi.fn();
  const closeRecovery = vi.fn();
  const queue = {
    list: vi
      .fn<(signal: AbortSignal) => Promise<readonly ScheduledQueueRow[]>>()
      .mockResolvedValue(options.rows ?? [row]),
    subscribe: vi.fn(() => closeRows),
    reschedule: vi.fn().mockResolvedValue(undefined),
    cancel: vi.fn().mockResolvedValue(undefined),
    moveToDraft: vi.fn().mockResolvedValue(undefined),
    Editor,
    recovery: vi.fn(() => options.recovery ?? []),
    subscribeRecovery: vi.fn(() => closeRecovery),
    retryRecovery: vi.fn().mockResolvedValue(undefined),
    dismissRecovery: vi.fn().mockResolvedValue(undefined),
    recoverOne: vi.fn().mockResolvedValue(undefined),
  } satisfies SchedulingQueue;
  let PageView: Page["component"] = () => {
    throw new Error("Missing page registration");
  };
  let page: Page | undefined;
  let SendMenu: React.ComponentType<ComposerSendMenuProps> = () => {
    throw new Error("Missing menu registration");
  };
  const registerSendMenu = vi.fn((item: { component: typeof SendMenu }) => {
    SendMenu = item.component;
  });
  const open = vi.fn().mockResolvedValue({ status: "opened" });
  const session = {};
  const snapshot = {
    status: "ready",
    session,
    origin: scope.communityOrigin,
    viewer: scope.viewer,
  };
  const subscribe = () => () => {};
  apply({
    react: React,
    effect(start: () => () => void) {
      owner.add(start());
    },
    reflect: { get: () => ui },
    conversation: options.oldHost
      ? {}
      : {
          scheduling: (input: object) => (input === session ? queue : undefined),
          registerSendMenu,
        },
    relay: { snapshot: () => snapshot, subscribe },
    pages: {
      register(item: Page) {
        PageView = item.component;
        page = item;
      },
      snapshot: () =>
        options.pageUnavailable || !page
          ? []
          : [{ ...page, pluginId: "buzz.scheduled-messages" }],
    },
    navigation: { open },
  } as unknown as Context);

  return {
    PageView,
    SendMenu,
    queue,
    row,
    save,
    editorMount,
    open,
    registerSendMenu,
    closeRows,
    closeRecovery,
    dispose() {
      for (const cleanup of owner) cleanup();
    },
  };
}

function viewFromMenu() {
  fireEvent.click(screen.getByRole("button", { name: "Schedule message" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "View scheduled messages" }));
}

beforeEach(() =>
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible"),
);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("shows compatibility guidance without registering an inert Send menu", () => {
  const { PageView, registerSendMenu, queue } = fixture({ oldHost: true });
  render(<PageView />);
  expect(screen.getByText("Update Buzz to use scheduled messages.")).toBeTruthy();
  expect(registerSendMenu).not.toHaveBeenCalled();
  expect(queue.list).not.toHaveBeenCalled();
});

it("opens the exact scoped page and drops a superseded navigation", async () => {
  const { SendMenu, queue, open } = fixture();
  open.mockResolvedValue({ status: "superseded" });
  render(<SendMenu queue={queue} canSchedule={false} />);
  viewFromMenu();
  expect(open).toHaveBeenCalledWith({
    version: 1,
    kind: "plugin",
    pluginId: "buzz.scheduled-messages",
    pageId: "scheduled",
    scope,
  });
  await act(async () => {});
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(queue.list).not.toHaveBeenCalled();
});

it("shares page and fallback reads, then starts one move only after confirmation", async () => {
  const { PageView, SendMenu, queue, row, closeRows, closeRecovery, dispose } = fixture(
    { pageUnavailable: true },
  );
  let completeMove!: () => void;
  queue.moveToDraft.mockReturnValue(
    new Promise<void>((resolve) => {
      completeMove = resolve;
    }),
  );
  const renderResult = render(
    <>
      <PageView />
      <SendMenu queue={queue} canSchedule={false} />
    </>,
  );
  viewFromMenu();
  const fallback = await screen.findByRole("dialog", { name: "Scheduled messages" });
  expect(queue.list).toHaveBeenCalledTimes(1);
  expect(queue.recoverOne).toHaveBeenCalledTimes(1);
  fireEvent.click(within(fallback).getByRole("button", { name: "Move to drafts" }));
  const confirm = screen.getByRole("dialog", { name: "Move this message to drafts?" });
  expect(queue.moveToDraft).not.toHaveBeenCalled();
  const approve = within(confirm).getByRole("button", { name: "Move to drafts" });
  fireEvent.click(approve);
  fireEvent.click(approve);
  expect(queue.moveToDraft).toHaveBeenCalledExactlyOnceWith(
    { id: row.id, revision: row.revision },
    expect.any(AbortSignal),
  );
  const operation = queue.moveToDraft.mock.calls[0][1] as AbortSignal;
  const close = within(confirm).getByRole("button", { name: "Close" });
  expect(close).toHaveProperty("disabled", true);
  dispose();
  renderResult.unmount();
  expect(operation.aborted).toBe(true);
  expect(closeRows).toHaveBeenCalledTimes(1);
  expect(closeRecovery).toHaveBeenCalledTimes(1);
  await act(async () => completeMove());
});

it("keeps the original time on Save and passes time-only rescheduling the exact revision", async () => {
  const { PageView, queue, row, save } = fixture();
  render(<PageView />);
  const edit = await screen.findByRole("button", { name: "Edit scheduled message" });
  fireEvent.click(edit);
  const dialog = screen.getByRole("dialog", { name: "Edit scheduled message" });
  fireEvent.change(within(dialog).getByRole("textbox", { name: "Scheduled message" }), {
    target: { value: "Changed text" },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
  expect(save).toHaveBeenCalledWith(
    { id: row.id, revision: row.revision },
    "Changed text",
    row.sendAt,
  );
  fireEvent.click(screen.getByRole("button", { name: "Change time" }));
  const reschedule = screen.getByRole("dialog", { name: "Reschedule message" });
  const day = localScheduleTime(row.sendAt + 7 * 86_400_000).slice(0, 10);
  fireEvent.change(within(reschedule).getByLabelText("Schedule date"), {
    target: { value: day },
  });
  fireEvent.change(within(reschedule).getByRole("textbox", { name: "Schedule time" }), {
    target: { value: "9 AM" },
  });
  fireEvent.click(within(reschedule).getByRole("button", { name: "Save changes" }));
  await waitFor(() =>
    expect(queue.reschedule).toHaveBeenCalledExactlyOnceWith(
      { id: row.id, revision: row.revision },
      new Date(`${day}T09:00`).getTime(),
      expect.any(AbortSignal),
    ),
  );
  expect(save).toHaveBeenCalledTimes(1);
});

it("keeps the host editor mounted when an expired time needs replacement", async () => {
  const { PageView, row, save, editorMount } = fixture();
  render(<PageView />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Edit scheduled message" }),
  );
  const dialog = screen.getByRole("dialog", { name: "Edit scheduled message" });
  const editor = within(dialog).getByRole("textbox", { name: "Scheduled message" });
  fireEvent.change(editor, { target: { value: "Keep my edits" } });
  vi.spyOn(Date, "now").mockReturnValue(row.sendAt + 1000);
  fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
  expect(save).not.toHaveBeenCalled();
  const day = localScheduleTime(row.sendAt + 7 * 86_400_000).slice(0, 10);
  fireEvent.change(within(dialog).getByLabelText("Schedule date"), {
    target: { value: day },
  });
  fireEvent.change(within(dialog).getByRole("textbox", { name: "Schedule time" }), {
    target: { value: "9 AM" },
  });
  const expired = new Date(`${day}T09:00`).getTime();
  vi.spyOn(Date, "now").mockReturnValue(expired + 1000);
  fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
  expect(save).not.toHaveBeenCalled();
  expect(within(dialog).getByRole("alert").textContent).toContain(
    "Choose a new send time",
  );
  expect(within(dialog).getByLabelText("Schedule date")).toHaveProperty("value", day);
  expect(within(dialog).getByRole("textbox", { name: "Schedule time" })).toHaveProperty(
    "value",
    "9 AM",
  );
  fireEvent.change(within(dialog).getByRole("textbox", { name: "Schedule time" }), {
    target: { value: "10 AM" },
  });
  expect(editor).toHaveProperty("value", "Keep my edits");
  expect(editorMount).toHaveBeenCalledTimes(1);
  fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
  expect(save).toHaveBeenCalledWith(
    { id: row.id, revision: row.revision },
    "Keep my edits",
    new Date(`${day}T10:00`).getTime(),
  );
});

it("keeps custom time form submission out of the ordinary composer", async () => {
  const { SendMenu, queue } = fixture();
  const schedule = vi.fn().mockResolvedValue({ status: "accepted", draft: "retired" });
  const immediate = vi.fn();
  render(
    <form onSubmit={immediate}>
      <SendMenu queue={queue} canSchedule schedule={schedule} />
    </form>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Schedule message" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Custom time" }));
  const dialog = await screen.findByRole("dialog", { name: "Schedule message" });
  const button = within(dialog).getByRole("button", {
    name: "Schedule message",
  }) as HTMLButtonElement;
  fireEvent.change(within(dialog).getByRole("textbox", { name: "Schedule time" }), {
    target: { value: "25:00" },
  });
  expect(button.disabled).toBe(true);
  expect(within(dialog).getByRole("alert").textContent).toMatch(/Choose a future time/);
  const tomorrow = localScheduleTime(Date.now() + 24 * 60 * 60_000).slice(0, 10);
  fireEvent.change(within(dialog).getByLabelText("Schedule date"), {
    target: { value: tomorrow },
  });
  fireEvent.change(within(dialog).getByRole("textbox", { name: "Schedule time" }), {
    target: { value: "09:00" },
  });
  fireEvent.click(button);
  await waitFor(() =>
    expect(schedule).toHaveBeenCalledExactlyOnceWith(
      new Date(`${tomorrow}T09:00`).getTime(),
    ),
  );
  expect(immediate).not.toHaveBeenCalled();
});

it("uses an opaque recovery handle and the host's exact scoped destination", async () => {
  const { PageView, queue, open } = fixture({
    recovery: [
      {
        id: "schedule-id",
        handle: "recovery-handle",
        content: "Original message",
        state: "move-needs-space",
        openTarget: destination,
      },
    ],
  });
  render(<PageView />);
  const retry = await screen.findByRole("button", { name: "Retry move" });
  fireEvent.click(screen.getByRole("button", { name: "Open draft" }));
  expect(open).toHaveBeenCalledExactlyOnceWith(destination);
  fireEvent.click(retry);
  await waitFor(() =>
    expect(queue.retryRecovery).toHaveBeenCalledExactlyOnceWith(
      "recovery-handle",
      expect.any(AbortSignal),
    ),
  );
});
