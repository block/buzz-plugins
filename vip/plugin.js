export const inject = ["react", "pages", "relay", "navigation"];

export function vipKey(origin, viewer) {
  return `sathishrvijay.vip.v1:${JSON.stringify([origin, viewer])}`;
}

export function readVips(storage, key) {
  const raw = storage.getItem(key);
  if (raw === null) return [];
  const value = JSON.parse(raw);
  if (value?.version !== 1 || !Array.isArray(value.people) ||
      value.people.length > 300 || value.people.some(id => typeof id !== "string" || !/^[0-9a-f]{64}$/.test(id)))
    throw new Error("The saved VIP list cannot be read. It has not been changed.");
  return [...new Set(value.people)];
}

export function changeVip(storage, key, pubkey, add) {
  if (typeof pubkey !== "string" || !/^[0-9a-f]{64}$/.test(pubkey)) throw new Error("Invalid person.");
  const people = new Set(readVips(storage, key));
  if (add) people.add(pubkey);
  else people.delete(pubkey);
  if (people.size > 300) throw new Error("You can add up to 300 VIPs.");
  const next = [...people];
  storage.setItem(key, JSON.stringify({ version: 1, people: next }));
  return next;
}

export function activityRows(snapshot, preferences, unreadOnly) {
  const muted = new Set(preferences.cached ? [] : preferences.data?.muted);
  return snapshot.items.flatMap(item => {
    const row = item.target.kind === "channel" || !muted.has(item.channelId) ? item : item.mention;
    return row && (!unreadOnly || row.unreadCount > 0 || row.manual) ? [row] : [];
  });
}

export function activityTarget(row, origin, viewer) {
  return {
    version: 1, kind: "conversation", scope: { communityOrigin: origin, viewer },
    channelId: row.channelId, messageId: row.messageId,
    ...(row.rootId && (row.target.kind !== "channel" || row.threadOnly)
      ? { threadRootId: row.rootId } : {}),
  };
}

export function apply(ctx) {
  const React = ctx.react;
  const h = React.createElement;
  const ui = ctx.reflect.get("ui");
  if (!ui) throw new Error("Update Buzz to use VIP controls.");
  const { Button, Input, Field, Switch } = ui;
  const empty = { status: "idle", items: [], freshness: "unknown" };
  const useSnapshot = source => React.useSyncExternalStore(source.subscribe, source.snapshot, source.snapshot);
  const stores = new Map();
  const storeFor = key => {
    if (!stores.has(key)) stores.set(key, new Set());
    return stores.get(key);
  };
  function Page() {
    const connection = useSnapshot(ctx.relay);
    if (connection.status !== "ready" || connection.cached || !connection.origin ||
        !connection.viewer || !connection.scope?.endsWith(`:${connection.viewer}`))
      return h("p", { role: "status" }, "Connect to a community to see VIP Activity.");
    if (!connection.session.unread.inboxView)
      return h("p", { role: "status" }, "Update Buzz to a version with selected Activity views to use VIPs.");
    return h(VipPage, { key: `${connection.scope}:${connection.generation}`, connection });
  }
  function VipPage({ connection }) {
    const { session, origin, viewer } = connection;
    const key = vipKey(origin, viewer);
    const current = () => {
      const now = ctx.relay.snapshot();
      return now.status === "ready" && !now.cached && now.session === session &&
        now.scope === connection.scope && now.generation === connection.generation;
    };
    const [error, setError] = React.useState("");
    const [refreshError, setRefreshError] = React.useState("");
    const [people, setPeople] = React.useState([]);
    const [query, setQuery] = React.useState("");
    const [results, setResults] = React.useState(null);
    const [searching, setSearching] = React.useState(false);
    const [manage, setManage] = React.useState(false);
    const [unreadOnly, setUnreadOnly] = React.useState(false);
    const [view, setView] = React.useState(null);
    const [loading, setLoading] = React.useState(false);
    const search = React.useRef();
    const profiles = useSnapshot(session.profiles);
    const preferences = useSnapshot(session.sidebarPreferences);
    const feed = useSnapshot(session.inboxFeed);
    const snapshot = React.useSyncExternalStore(view?.subscribe ?? (() => () => {}),
      view?.snapshot ?? (() => empty), view?.snapshot ?? (() => empty));
    React.useEffect(() => {
      const update = () => {
        if (!current()) return;
        try { setPeople(readVips(localStorage, key)); }
        catch (e) { setError(e.message); }
      };
      update();
      const listeners = storeFor(key);
      listeners.add(update);
      const storage = event => { if (event.key === key || event.key === null) update(); };
      window.addEventListener("storage", storage);
      return () => {
        listeners.delete(update);
        if (!listeners.size) stores.delete(key);
        window.removeEventListener("storage", storage);
        search.current?.abort();
      };
    }, [key]);
    const ids = people.join(",");
    React.useEffect(() => {
      const selected = session.unread.inboxView({
        senders: people.map(id => `person:${id}`), categories: ["direct", "mention"],
      });
      setView(selected);
      return () => selected.dispose();
    }, [session, ids]);
    React.useEffect(() => {
      if (people.length) void session.profiles.ensure(people, "background").catch(() => {});
    }, [session, ids, profiles]);
    React.useEffect(() => {
      void refresh(false);
    }, [session]);
    async function refresh(force) {
      setLoading(true);
      try {
        await Promise.all([force ? session.unread.refresh() : session.unread.ensure(),
          force ? session.inboxFeed.refresh() : session.inboxFeed.ensure()]);
        if (current()) setRefreshError("");
      } catch { if (current()) setRefreshError("Activity could not be refreshed. Try Refresh."); }
      finally { if (current()) setLoading(false); }
    }
    function change(pubkey, add) {
      if (!current()) return;
      try {
        changeVip(localStorage, key, pubkey, add);
        setError("");
        for (const listener of storeFor(key)) listener();
      } catch (e) { setError(e.message || "The VIP list could not be saved."); }
    }
    async function find(event) {
      event.preventDefault();
      search.current?.abort();
      const controller = new AbortController();
      search.current = controller;
      setSearching(true);
      setResults(null);
      try {
        const result = await session.directMessages.people(query.trim(), 1, controller.signal);
        if (!controller.signal.aborted && current()) {
          setResults(result);
          setError("");
        }
      } catch { if (!controller.signal.aborted && current()) setError("People could not be found. Try Search again."); }
      finally { if (!controller.signal.aborted && current()) setSearching(false); }
    }
    async function open(row) {
      if (!current()) return;
      try {
        const result = await ctx.navigation.open(activityTarget(row, origin, viewer));
        if (result.status === "failed" && current()) setError("This conversation could not be opened.");
      } catch { if (current()) setError("This conversation could not be opened."); }
    }
    const label = id => profiles.get(id)?.name ?? `${id.slice(0, 8)}…`;
    const rows = activityRows(snapshot, preferences, unreadOnly)
      .filter(row => !row.workflowOwnerId && people.includes(row.authorId));
    const stack = { display: "grid", alignContent: "start", gap: "var(--space-2)" };
    return h("section", { style: { ...stack, padding: "var(--space-panel-inset)", overflow: "auto", height: "100%" } },
      h("h1", null, "VIP Activity"),
      h("p", null, "DMs and mentions from your VIPs. Your list is private to this account and community on this device."),
      h("div", { style: { display: "flex", gap: "var(--space-2)", flexWrap: "wrap" } },
        h(Button, { onClick: () => setManage(!manage) }, manage ? "Hide VIP list" : `Manage VIPs (${people.length})`),
        h(Button, { onClick: () => refresh(true), loading }, "Refresh")),
      h(Switch, { label: "Unread only", checked: unreadOnly, onCheckedChange: setUnreadOnly }),
      (error || refreshError) && h("p", { role: "alert" }, error || refreshError),
      manage && h("section", { className: "ui-card", style: { ...stack, padding: "var(--space-panel-inset)" } },
        h("h2", null, "Your VIPs"),
        h("form", { onSubmit: find, style: stack },
          h(Field, { label: "Find people", description: "Search by name or public key. Up to 300 VIPs." },
            h(Input, { value: query, onValueChange: value => {
              search.current?.abort(); setSearching(false); setResults(null); setQuery(value);
            }, maxLength: 100 })),
          h(Button, { type: "submit", loading: searching }, "Search")),
        results && h("div", { style: stack },
          !results.people.length && h("p", null, "No matching people."),
          results.people.filter(person => person.pubkey !== viewer).map(person => h("div", { key: person.pubkey },
            h("span", null, `${person.name} · ${person.pubkey.slice(0, 8)}… `),
            h(Button, { size: "sm", disabled: people.includes(person.pubkey) || people.length >= 300,
              onClick: () => change(person.pubkey, true) }, people.includes(person.pubkey) ? "Added" : `Add ${person.name}`))),
          results.hasMore && h("p", null, "More matches exist. Refine your search.")),
        !people.length && h("p", null, "No VIPs yet. Search for someone to add."),
        people.map(id => h("div", { key: id }, h("span", null, `${label(id)} · ${id.slice(0, 8)}… `),
          h(Button, { size: "sm", onClick: () => change(id, false), "aria-label": `Remove ${label(id)} from VIPs` }, "Remove")))),
      h("section", { style: stack, "aria-label": "VIP conversations" },
        (loading || snapshot.status === "loading" || feed.status === "loading") && h("p", { role: "status" }, "Loading Activity…"),
        (snapshot.error || feed.error) && h("p", { role: "alert" }, "Some Activity could not be loaded. Try Refresh."),
        h("p", null, "Recent observed Activity, not a complete history. Sounds, mutes and Focus are unchanged."),
        !rows.length && h("p", null, people.length ? "No matching VIP Activity in the loaded history." : "Add VIPs to see their DMs and mentions here."),
        rows.map(row => h("article", { key: row.id, className: "ui-card", style: { ...stack, padding: "var(--space-panel-inset)" } },
          h("strong", null, `${label(row.authorId)} · ${row.target.kind === "channel" ? "DM" : "Mention"}${row.unreadCount ? ` · ${row.unreadCount} unread` : ""}`),
          h("p", { style: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } }, row.preview),
          h(Button, { onClick: () => open(row), "aria-label": `Open conversation with ${label(row.authorId)}` }, "Open conversation")))));
  }
  ctx.pages.register({ id: "activity", title: "VIP Activity", primary: true, component: Page });
}
