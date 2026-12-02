# Channel mentions

A small desktop/web plugin: type `@channel`, then choose **@channel** under
**Notify people**. It replaces the shortcut with visible mention chips for the
other people in that channel. Review the recipients, then send as usual.

- Excludes you, known agents, and archived identities. Uses Buzz's agent profile
  markers and known agent inventory; this is not proof that an identity is human.
- Works in channels and their threads, not DMs or Solo chats.
- Uses ordinary mention notifications. It does not change recipients' OS or
  notification settings. People who join after selection are not added.
- Fails closed if membership or a member's profile cannot be confirmed. Retry
  after the read finishes; it never silently mentions only part of the group.
- Refuses more than 32 people, matching Buzz's current recipient limit. Other
  mentions already in the draft count toward that limit too; Buzz rejects an
  insertion that would exceed it without adding anyone.
- Selection is explicit: Space alone does not broadcast. Existing individual
  mentions, including agents you tagged separately, stay in the draft.
- `@here` (online people only) is not implemented.

## Install

Requires a Buzz build that supports `registerCompletionSupplement`. Older hosts
show an update error instead of changing ordinary mentions. Uses Buzz's built-in
mention chooser. No host permissions or build step are needed.

For local testing, add this folder with **Settings → Plugins → Manage plugins →
Add → Browse**. Review and approve it. The plugin does not install itself or
change anyone's channel membership.

After this folder is published, it can also be installed from its Git repository
with `channel-mentions` as the plugin subfolder. Directory listing is a separate
step after merge; this PR does not list or enable the plugin automatically.

## Test

From the repository root, with Node 24:

```sh
node --test channel-mentions/plugin.test.js
```

The tests cover exact human recipients, stale membership, unknown profiles,
recipient limits, and a roster with 5,000 agents. `pnpm test` includes them too.
