// Local-only API v1 spike. No runtime imports or host permissions.
export const inject = ["react", "pages", "clientPerformance", "ui"];

export function apply(ctx) {
  const React = ctx.react;
  let stop;
  let samples = [];
  let state = { enabled: false, samples };
  const listeners = new Set();
  const publish = () => {
    state = { enabled: !!stop, samples };
    for (const listener of listeners) listener();
  };
  const disable = () => {
    stop?.();
    stop = undefined;
    samples = [];
    publish();
  };
  // Closing the page does not disable collection; disabling/uninstalling the
  // plugin does. Never persist consent or the buffer across plugin activations.
  ctx.effect(() => disable);
  const enable = () => {
    if (stop) return;
    stop = ctx.clientPerformance.subscribe((input) => {
      if (
        input.version !== 1 ||
        input.operation !== "channel_open_to_visible_rows" ||
        input.outcome !== "ok" ||
        !Number.isFinite(input.durationMs) ||
        input.durationMs < 0 ||
        input.durationMs > 3_600_000
      )
        return;
      // Project even a future host payload; never spread unknown fields.
      const sample = {
        version: 1,
        operation: "channel_open_to_visible_rows",
        durationMs: Math.round(input.durationMs),
        outcome: "ok",
      };
      samples = [...samples.slice(-49), sample];
      publish();
    });
    publish();
  };
  const subscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const snapshot = () => state;
  ctx.pages.register({
    id: "main",
    title: "Local performance preview",
    primary: true,
    component: function PerformancePreview() {
      const current = React.useSyncExternalStore(subscribe, snapshot);
      return React.createElement(
        "section",
        {
          className: "ui-card",
          style: { padding: "var(--space-panel-inset)" },
        },
        React.createElement("h1", null, "Local performance preview"),
        React.createElement(
          "p",
          null,
          "Opt in to measure sidebar channel selection (click or keyboard) to the first visible message rows after paint. Route/mount-only opens, search, Activity, links, notifications and Back/Forward are not covered. The preview holds only schema version, operation, rounded duration in ms and outcome. Up to 50 samples stay in memory on this device. No uploads, disk storage, messages, URLs, identifiers or raw errors. Closing this page keeps collection running; Stop and clear or disabling this plugin discards everything. Empty and failed opens are not sampled.",
        ),
        React.createElement(
          "p",
          { role: "status" },
          `Collection ${current.enabled ? "ON" : "OFF"} · ${current.samples.length}/50 samples`,
        ),
        React.createElement(
          ctx.ui.Button,
          {
            onClick: current.enabled ? disable : enable,
          },
          current.enabled ? "Stop and clear" : "Enable local collection",
        ),
        React.createElement(
          "p",
          null,
          "After enabling, select another populated channel in the Messages sidebar, then return here. This is a channel timing, not a thread, login or reconnect timing.",
        ),
        React.createElement(
          "pre",
          { "aria-label": "Local samples" },
          JSON.stringify(current.samples, null, 2),
        ),
      );
    },
  });
}
