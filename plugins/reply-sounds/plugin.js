// Reply sounds: one sound for agent replies, another for human replies.
//
// Buzz's own notification sounds are chosen per category (DMs, mentions,
// thread replies, Solo completions), not per sender. This plugin watches the
// selected community's incoming messages, applies the same "would this alert
// me?" checks (eligible attention, unread, not muted, not viewing), then plays
// the agent or human sound based on the author's profile `isAgent` flag.
//
// Turn off Settings → Notifications → Sound to avoid hearing both, banners
// keep working.
//
// Uses internal relay-session calls (subscribeIncoming, unread.attention,
// profiles, sidebarPreferences) that can change between Buzz versions.

export const inject = ["react", "relay", "settingsCards"];

const BUNDLED = [
  "bong", "boo", "dng", "doo", "doodone", "doong", "doop",
  "flirl", "flutter", "oh-no", "ping", "soft", "unison",
];
const STORAGE_KEY = "local.reply-sounds.v1";
const DEFAULTS = Object.freeze({
  enabled: true,
  agentSound: "doodone",
  humanSound: "unison",
  volume: 80,
  whileViewing: false,
  onlyAlerts: true,
});
const MAX_AGE_MS = 120_000;
const RETRY_MS = 300;
const MAX_TRIES = 12;
const THROTTLE_MS = 1_200;

export function apply(ctx) {
  const React = ctx.react;
  const h = React.createElement;

  // ---- settings store -----------------------------------------------------
  const listeners = new Set();
  let settings = load();
  function load() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      return Object.freeze({ ...DEFAULTS, ...(raw ? JSON.parse(raw) : {}) });
    } catch {
      return DEFAULTS;
    }
  }
  function update(patch) {
    settings = Object.freeze({ ...settings, ...patch });
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    } catch {
      /* stays active for this session */
    }
    for (const listener of listeners) listener();
  }
  const store = {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => settings,
  };

  // ---- picked sound files (IndexedDB, so large files don't fill localStorage)
  const DB_NAME = "local.reply-sounds";
  function db() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore("files");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  async function fileOp(mode, fn) {
    const database = await db();
    try {
      return await new Promise((resolve, reject) => {
        const tx = database.transaction("files", mode);
        const request = fn(tx.objectStore("files"));
        tx.oncomplete = () => resolve(request?.result);
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      database.close();
    }
  }
  const savePicked = (kind, record) => fileOp("readwrite", (store) => store.put(record, kind));
  const loadPicked = (kind) => fileOp("readonly", (store) => store.get(kind));

  // ---- playback -----------------------------------------------------------
  let lastPlayed = { agent: 0, human: 0 };

  async function soundBytes(kind) {
    const name = kind === "agent" ? settings.agentSound : settings.humanSound;
    if (name === "silent") return null;
    if (name === "picked") {
      const record = await loadPicked(kind);
      if (record?.bytes) return record.bytes.slice(0);
    }
    const bundled = BUNDLED.includes(name) ? name : kind === "agent" ? DEFAULTS.agentSound : DEFAULTS.humanSound;
    const response = await fetch(`/sounds/${bundled}.mp3`);
    if (!response.ok) throw new Error("Could not load sound");
    return response.arrayBuffer();
  }

  async function play(kind) {
    const bytes = await soundBytes(kind);
    if (!bytes) return;
    // A fresh context per alert, like Buzz's own sounds, so alerts never
    // become a resumable media player for the system's media keys.
    const context = new AudioContext();
    try {
      await context.resume();
      const buffer = await context.decodeAudioData(bytes);
      const source = context.createBufferSource();
      const gain = context.createGain();
      gain.gain.value = Math.max(0, Math.min(100, Number(settings.volume) || 0)) / 100;
      source.buffer = buffer;
      source.connect(gain).connect(context.destination);
      await new Promise((resolve) => {
        source.onended = resolve;
        source.start();
        setTimeout(resolve, Math.ceil(buffer.duration * 1000) + 500);
      });
    } finally {
      void context.close().catch(() => {});
    }
  }

  function trigger(kind) {
    const now = Date.now();
    if (now - lastPlayed[kind] < THROTTLE_MS) return;
    lastPlayed[kind] = now;
    play(kind).catch((error) => console.warn("[reply-sounds]", error));
  }

  // ---- incoming messages --------------------------------------------------
  const handled = new Set();
  const timers = new Set();

  function isAgent(session, pubkey) {
    return session.profiles.snapshot().get(pubkey)?.isAgent === true;
  }

  function later(fn) {
    const id = setTimeout(() => {
      timers.delete(id);
      fn();
    }, RETRY_MS);
    timers.add(id);
  }

  function consider(session, viewer, message, tries) {
    if (!settings.enabled) return;
    if (ctx.relay.snapshot().session !== session) return;
    if (Date.now() - message.createdAt * 1000 > MAX_AGE_MS) return;
    const author = message.workflowOwnerId ?? message.authorId;

    if (settings.onlyAlerts) {
      const attention = session.unread.attention(message.channelId, message.messageId);
      if ((attention.status === "unknown" || attention.pending) && tries < MAX_TRIES) {
        later(() => consider(session, viewer, message, tries + 1));
        return;
      }
      if (attention.status !== "eligible" || !attention.category) return;
      if (attention.viewing && !settings.whileViewing) return;
      if (!attention.unread && !(attention.viewing && settings.whileViewing)) return;
      if (!attention.mentioned) {
        const muted = session.sidebarPreferences?.snapshot?.().data?.muted;
        if (muted?.includes(message.channelId)) return;
      }
    }

    // Workflow posts count as agent replies.
    if (message.workflowOwnerId) return trigger("agent");
    const profiles = session.profiles.snapshot();
    if (!profiles.has(author) && tries < MAX_TRIES) {
      session.profiles.ensure?.([author], "background")?.catch?.(() => {});
      later(() => consider(session, viewer, message, MAX_TRIES));
      return;
    }
    trigger(isAgent(session, author) ? "agent" : "human");
  }

  ctx.effect(() => {
    let session;
    let stop = () => {};
    const sync = () => {
      const snapshot = ctx.relay.snapshot();
      const next = snapshot.status === "ready" && snapshot.viewer ? snapshot.session : undefined;
      if (next === session) return;
      stop();
      stop = () => {};
      session = next;
      if (!session || typeof session.subscribeIncoming !== "function") return;
      const viewer = snapshot.viewer;
      const owned = session;
      stop = owned.subscribeIncoming((messages) => {
        for (const message of messages) {
          if (handled.has(message.messageId)) continue;
          if (message.audience) continue; // agent-to-agent coordination
          if ((message.workflowOwnerId ?? message.authorId) === viewer) continue;
          if (message.authorId === viewer) continue;
          const age = Date.now() - message.createdAt * 1000;
          if (age < -30_000 || age > MAX_AGE_MS) continue;
          handled.add(message.messageId);
          if (handled.size > 2000) handled.delete(handled.values().next().value);
          consider(owned, viewer, message, 0);
        }
      });
    };
    sync();
    const unsubscribe = ctx.relay.subscribe(sync);
    return () => {
      unsubscribe();
      stop();
      for (const id of timers) clearTimeout(id);
      timers.clear();
    };
  });

  // ---- settings card ------------------------------------------------------
  const LABELS = {
    bong: "Bong", boo: "Boo", dng: "Ding", doo: "Doo", doodone: "Doo-done",
    doong: "Doong", doop: "Doop", flirl: "Flirl", flutter: "Flutter (Buzz default)",
    "oh-no": "Oh no", ping: "Ping", soft: "Soft", unison: "Unison",
  };

  function SoundRow({ kind, label }) {
    const current = React.useSyncExternalStore(store.subscribe, store.snapshot);
    const soundKey = kind === "agent" ? "agentSound" : "humanSound";
    const pickedKey = kind === "agent" ? "agentPickedName" : "humanPickedName";
    const [error, setError] = React.useState("");
    const input = React.useRef(null);
    const preview = () => {
      setError("");
      play(kind).catch((e) => setError(String(e?.message ?? e)));
    };
    const choose = (value) => {
      update({ [soundKey]: value });
      setError("");
      // Hear it right away, like Buzz's own sound menu.
      setTimeout(preview, 0);
    };
    const picked = async (event) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file) return;
      if (file.size > 10 * 1024 * 1024) {
        setError("That file is over 10 MB; pick a shorter sound.");
        return;
      }
      try {
        const bytes = await file.arrayBuffer();
        // Make sure it actually decodes before saving it.
        const check = new AudioContext();
        try {
          await check.decodeAudioData(bytes.slice(0));
        } finally {
          void check.close().catch(() => {});
        }
        await savePicked(kind, { name: file.name, bytes });
        update({ [soundKey]: "picked", [pickedKey]: file.name });
        setError("");
        setTimeout(preview, 0);
      } catch {
        setError("Buzz couldn't play that file. Try an mp3, wav, m4a or aiff.");
      }
    };
    const pickedName = current[pickedKey];
    return h(
      "div",
      { style: { display: "grid", gap: "var(--space-2)" } },
      h(
        "label",
        { style: { display: "flex", gap: "var(--space-2)", alignItems: "center", flexWrap: "wrap" } },
        h("span", { style: { minWidth: "9em", fontWeight: 600 } }, label),
        h(
          "select",
          { value: current[soundKey], onChange: (event) => choose(event.target.value) },
          [
            h(
              "optgroup",
              { key: "buzz", label: "Buzz sounds" },
              BUNDLED.map((name) => h("option", { key: name, value: name }, LABELS[name] ?? name)),
            ),
            h(
              "optgroup",
              { key: "mine", label: "Your sounds" },
              [
                h("option", { key: "picked", value: "picked", disabled: !pickedName }, pickedName || "(use Choose file…)"),
              ],
            ),
            h("option", { key: "silent", value: "silent" }, "Silent"),
          ],
        ),
        h("button", { type: "button", onClick: preview }, "▶ Play"),
        // A direct button click: macOS only opens the file panel from a real
        // click, not from a menu's change event.
        h("button", { type: "button", onClick: () => input.current?.click() }, "Choose file…"),
      ),
      h("input", {
        ref: input,
        type: "file",
        accept: "audio/*,.mp3,.wav,.m4a,.aiff,.aif,.ogg,.caf",
        tabIndex: -1,
        "aria-hidden": true,
        style: { position: "absolute", width: 1, height: 1, opacity: 0, overflow: "hidden", pointerEvents: "none" },
        onChange: picked,
      }),
      error && h("p", { style: { color: "var(--color-text-danger, red)", margin: 0 } }, error),
    );
  }

  function Toggle({ field, label }) {
    const current = React.useSyncExternalStore(store.subscribe, store.snapshot);
    return h(
      "label",
      { style: { display: "flex", gap: "var(--space-2)", alignItems: "center" } },
      h("input", {
        type: "checkbox",
        checked: !!current[field],
        onChange: (event) => update({ [field]: event.target.checked }),
      }),
      label,
    );
  }

  function SettingsCard() {
    const current = React.useSyncExternalStore(store.subscribe, store.snapshot);
    return h(
      "div",
      { style: { display: "grid", gap: "var(--space-panel-inset)" } },
      h(
        "p",
        { style: { margin: 0 } },
        "Plays one sound when an agent replies and another when a person does. To avoid hearing two sounds, turn off Sound in Settings → Notifications; banners keep working.",
      ),
      h(Toggle, { field: "enabled", label: "Play reply sounds" }),
      h(SoundRow, { kind: "agent", label: "Agent replies" }),
      h(SoundRow, { kind: "human", label: "Human replies" }),
      h(
        "label",
        { style: { display: "flex", gap: "var(--space-2)", alignItems: "center" } },
        h("span", { style: { minWidth: "9em", fontWeight: 600 } }, "Volume"),
        h("input", {
          type: "range",
          min: 0,
          max: 100,
          value: current.volume,
          onChange: (event) => update({ volume: Number(event.target.value) }),
        }),
        h("span", null, `${current.volume}%`),
      ),
      h(Toggle, {
        field: "onlyAlerts",
        label: "Only for messages that would notify me (mentions, DMs, followed threads)",
      }),
      h(Toggle, { field: "whileViewing", label: "Also play while I'm viewing the conversation" }),
    );
  }

  ctx.settingsCards.register({ id: "settings", title: "Reply sounds", component: SettingsCard });
}
