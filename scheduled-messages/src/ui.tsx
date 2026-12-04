import type { Context, PluginUi } from "@buzz/author";
import {
  clockLabel,
  dateBounds,
  localScheduleTime,
  parseScheduleTime,
  scheduleError,
  scheduleZoneLabel,
  timeOfDay,
} from "./schedule-time";
import { describeError } from "./queue-store";

export type SharedUi = PluginUi & Required<Pick<PluginUi, "Menu">>;

export function sharedUi(ui: PluginUi | undefined): ui is SharedUi {
  return (
    typeof ui?.Menu === "function" &&
    typeof ui.Dialog === "function" &&
    typeof ui.Button === "function" &&
    typeof ui.Field === "function" &&
    typeof ui.Input === "function"
  );
}

export function createUseLifetime(React: Context["react"], owner: AbortSignal) {
  return function useLifetime(parent?: AbortSignal) {
    const current = React.useRef<AbortController>(null);
    React.useLayoutEffect(() => {
      const controller = new AbortController();
      const abort = () => controller.abort();
      current.current = controller;
      if (owner.aborted || parent?.aborted) abort();
      owner.addEventListener("abort", abort, { once: true });
      parent?.addEventListener("abort", abort, { once: true });
      return () => {
        abort();
        owner.removeEventListener("abort", abort);
        parent?.removeEventListener("abort", abort);
      };
    }, [parent]);
    return current;
  };
}

export const stack = { display: "grid", gap: "var(--space-3)" };
export const quiet = { color: "var(--text-secondary)" };
export const danger = { color: "var(--text-danger)" };

export function createTimeControls(
  React: Context["react"],
  ui: SharedUi,
  owner: AbortSignal,
) {
  const { Button, Dialog, Field, Input } = ui;
  const useLifetime = createUseLifetime(React, owner);

  function DateTime({
    initialTime,
    disabled,
    onChange,
  }: {
    initialTime: number;
    disabled: boolean;
    onChange(time: number): void;
  }) {
    const [date, setDate] = React.useState(() =>
      localScheduleTime(initialTime).slice(0, 10),
    );
    const [text, setText] = React.useState(() => clockLabel(initialTime));
    // Keep the exact local minute for the initial value even when the locale
    // renders it in a form that the free-text parser does not accept.
    const [clock, setClock] = React.useState<string | undefined>(() =>
      localScheduleTime(initialTime).slice(11, 16),
    );
    const bounds = dateBounds();

    function change(nextDate: string, nextClock?: string) {
      onChange(nextClock ? parseScheduleTime(`${nextDate}T${nextClock}`) : NaN);
    }

    return (
      <div
        style={{
          ...stack,
          gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 10rem), 1fr))",
        }}
      >
        <label
          style={{ display: "grid", gap: "var(--space-1)", alignContent: "start" }}
        >
          Schedule date
          <input
            type="date"
            style={{
              font: "inherit",
              color: "var(--text-standard)",
              background: "var(--surface-inset)",
              border: "1px solid var(--border-standard)",
              borderRadius: "0.5rem",
              padding: "var(--space-2)",
              minWidth: 0,
              maxWidth: "100%",
            }}
            min={bounds.min}
            max={bounds.max}
            value={date}
            disabled={disabled}
            onChange={(event) => {
              setDate(event.currentTarget.value);
              change(event.currentTarget.value, clock);
            }}
          />
        </label>
        <Field label="Schedule time">
          <Input
            value={text}
            disabled={disabled}
            placeholder="9:15 AM"
            onValueChange={(value) => {
              const parsed = timeOfDay(value);
              setText(value);
              setClock(parsed);
              change(date, parsed);
            }}
          />
        </Field>
      </div>
    );
  }

  function TimeDialog({
    title,
    submitLabel,
    initialTime,
    close,
    commit,
    parentSignal,
  }: {
    title: string;
    submitLabel: string;
    initialTime: number;
    close(): void;
    commit(time: number, signal: AbortSignal): Promise<void>;
    parentSignal?: AbortSignal;
  }) {
    const [time, setTime] = React.useState(initialTime);
    const [error, setError] = React.useState<string>();
    const [busy, setBusy] = React.useState(false);
    const pending = React.useRef(false);
    const formId = React.useId();
    const lifetime = useLifetime(parentSignal);
    const invalid = scheduleError(time);

    async function submit() {
      const signal = lifetime.current?.signal;
      if (!signal || signal.aborted || pending.current) return;
      const reason = scheduleError(time);
      if (reason) {
        setError(reason);
        return;
      }
      pending.current = true;
      setBusy(true);
      setError(undefined);
      try {
        await commit(time, signal);
        if (!signal.aborted) close();
      } catch (cause) {
        if (!signal.aborted) setError(describeError(cause));
      } finally {
        if (!signal.aborted) {
          pending.current = false;
          setBusy(false);
        }
      }
    }

    return (
      <Dialog
        open
        title={title}
        description={<>Time zone: {scheduleZoneLabel(time)}</>}
        dismissOnOutsideClick={false}
        preventClose={busy}
        onOpenChange={(open) => {
          if (!open && !pending.current) close();
        }}
        actions={
          <>
            <Button disabled={busy} onClick={close}>
              Cancel
            </Button>
            <Button
              variant="prominent"
              type="submit"
              form={formId}
              loading={busy}
              disabled={!!invalid}
            >
              {submitLabel}
            </Button>
          </>
        }
      >
        <form
          id={formId}
          noValidate
          style={stack}
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            void submit();
          }}
        >
          <DateTime
            initialTime={initialTime}
            disabled={busy}
            onChange={(value) => {
              setTime(value);
              setError(undefined);
            }}
          />
          {(invalid || error) && (
            <p role="alert" style={danger}>
              {invalid || error}
            </p>
          )}
        </form>
      </Dialog>
    );
  }

  return { DateTime, TimeDialog };
}
