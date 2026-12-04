# VIP Activity

An opt-in desktop plugin with a personal list of up to 300 VIPs and a dedicated
**VIP Activity** destination for their DMs and explicit mentions of you.
Ordinary channel messages and non-mention replies in followed threads are not
included. A later message from someone else cannot replace the VIP preview.

## Requirements and installation

Requires the host's optional `session.unread.inboxView` capability
([host prerequisite PR](https://github.com/block/buzz-app/pull/4686)). Older Buzz
versions show an update message instead of an inaccurate sender filter. The
host selector must ship before this plugin is usable in a released desktop app.

After maintainer review, install this repository/ref with subfolder `vip` through
**Settings → Plugins → Add**. Review the exact commit before approving. This PR
does not install, enable, bundle or list the plugin automatically. Source placement
in this repository is proposed for maintainer review.

## Use

Open **VIP Activity → Manage VIPs**, search by name or public key, and select
**Add**. Identity fragments distinguish duplicate names. Remove someone from the
same list. **Unread only** filters the view; **Open conversation** uses normal
host navigation and its ordinary reading behavior. You can add a person's or an
agent's identity; a workflow attributed to its owner does not match that owner's
ordinary messages.

The list is local to this device, account and community, in app local storage.
It is not shared with other people, synced between devices, or published to the
relay. It is not encrypted against other trusted plugins or local device access.
Names are resolved from the host, not saved in the list. Clearing app storage
removes the list. Failed saves are reported without changing the saved record.

Activity uses the host's bounded verified evidence, not a complete message
archive. Refresh uses the existing shared Activity readers; no parallel polling,
message windows, live subscriptions or server protocol are introduced. Viewing
or filtering this page never marks messages read. Cached/disconnected sessions
are withheld, retired-session search results are ignored, and host authorization
removes conversations when access is lost.

Sounds, alerts, mute settings and Focus are unchanged. Confirmed Activity mute
policy is preserved: DMs remain visible, muted non-DM rows show only explicit
mentions. There is no VIP notification bypass, profile-menu action, mobile UI,
VIP unread sidebar badge or cross-device list sync in this first increment.

## Tests

```sh
node --test vip/plugin.test.js
```

The host selector has focused signed-event tests for mixed-sender grouping,
selected previews and edits, counts, read state, access loss and disposal.

With a bootstrapped Buzz app checkout containing `inboxView`, run the opt-in
headless browser proof using that checkout's pinned Node and Playwright:

```sh
BUZZ_APP_CHECKOUT=/path/to/buzz-app node vip/browser.mjs
```

This builds an in-memory replacement for an existing browser fixture, without
editing the app checkout. It exercises real React, host controls and signed
relay evidence: add/remove, persistence, mixed-sender DMs/mentions, unread-only,
exact navigation, access revocation, community isolation and disconnection.
Screenshots and video are written to a temporary directory, printed on success.
No live account, relay or notifications are used.
