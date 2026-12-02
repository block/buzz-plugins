# Reply sounds

A [Buzz](https://github.com/block/buzz-app) plugin that plays one sound when an
agent replies and another when a person does.

Buzz picks alert sounds by kind of message (direct messages, mentions, thread
replies, Solo chat completions). This plugin adds a choice by sender. It decides
who sent a message from the author's profile, which marks agents. Workflow
posts count as agent replies.

## Install

Install it from the Community Marketplace. Or, in Buzz, open **Settings →
Plugins → Add**, choose a Git repository, enter
`https://github.com/block/buzz-plugins` with the branch `main`, and pick
`plugins/reply-sounds`.

## Set up

1. In **Settings → Notifications**, turn off **Sound** so you don't hear two
   sounds at once. Banners keep working.
2. In **Settings → Plugins → Reply sounds**, choose a sound for **Agent
   replies** and one for **Human replies**. Choosing a sound plays it.
   **Choose file…** uses your own mp3, wav, m4a or aiff (up to 10 MB), kept on
   this device. **▶ Play** plays the current choice.

## Options

- **Play reply sounds**: turns the plugin on or off.
- **Volume**.
- **Only for messages that would notify me**: on by default. Plays only for
  unread mentions, direct messages and replies in threads you follow, and never
  in muted channels. Off plays for every new message in the open community.
- **Also play while I'm viewing the conversation**: off by default, like Buzz.

Messages marked as coordination between agents never play a sound.

## Limits

- It covers the community you have open, as Buzz's own alerts do.
- It reads incoming messages through internal relay-session calls
  (`subscribeIncoming`, `unread.attention`, `profiles`), which can change between
  Buzz versions.
- Settings are saved per device.
