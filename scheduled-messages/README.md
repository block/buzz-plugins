# Scheduled messages

Choose the arrow beside **Send** to schedule a message. Open **Scheduled** to
edit a message, change its delivery time, cancel it, or move it back to drafts.
The community's relay delivers accepted messages even when Buzz is closed.

Scheduling requires a Buzz version that provides the scheduling author API and
a community relay with scheduled messaging enabled. The **Scheduled** page shows
availability guidance when it cannot reach a supported relay.

## Enable the plugin

- **Desktop:** In **Settings → Plugins**, choose **Load from folder** and select
  this folder, which contains `manifest.json` and `plugin.js`. Install it and turn
  on **Scheduled messages**.
- **Web:** Turn on **Scheduled messages** in **Settings → Plugins** when your
  Buzz web app includes it in the catalog.

The queue shows unconfirmed changes and lets you retry them. If a confirmed
move needs room in Drafts, open the destination draft, make room, and retry the
move. If the exact source draft is reserved by an unconfirmed schedule, the
composer's **Retry scheduling** action remains available when the plugin is off.

## Build from source

Use Node 24 and the pinned pnpm. The vendored `@buzz/author` tarball is a type-only
preview generated from the Buzz host API commit identified in its filename.

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm test
pnpm build
```

The build writes the API v1 module `plugin.js` next to the manifest. A clean build
reproduces the checked-in module.
