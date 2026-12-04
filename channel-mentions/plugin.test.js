import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apply, channelMention } from './plugin.js';

const key = (n) => n.toString(16).padStart(64, '0');
function fixture() {
  const channel = { id: 'channel', channelType: 'stream', members: [key(1), key(2), key(3), key(4), key(5)] };
  const profiles = new Map([
    [key(1), { name: 'Sender' }],
    [key(2), { name: 'Person' }],
    [key(3), { name: 'Agent', isAgent: true }],
    [key(4), { name: 'Legacy agent', ownerPubkey: key(1) }],
    [key(5), { name: 'Managed agent' }],
  ]);
  const archived = [];
  const session = {
    viewer: key(1),
    channels: { list: () => ({ channels: [channel] }) },
    profiles: { snapshot: () => profiles },
    agentChoices: { snapshot: () => ({ identities: [{ pubkey: key(5) }] }) },
    archives: { snapshot: () => ({ archived }) },
  };
  return { session, channel, profiles, archived };
}

test('expands only current people, excluding the sender, agents, duplicates and archives', () => {
  const { session, channel, profiles, archived } = fixture();
  channel.members.push(key(2), key(6));
  profiles.set(key(6), { name: 'Archived person' });
  archived.push(key(6));
  const result = channelMention(session, 'channel');
  assert.deepEqual(result.items[0].edit, { mentions: [{ pubkey: key(2), name: 'Person' }] });
  assert.equal(result.items[0].canSelect(), true);
  assert.equal(result.holdAutoSelect, true);
  assert.equal(result.spaceId, undefined);
});

test('unknown or unnamed members block the whole group, never a partial broadcast', () => {
  const { session, profiles } = fixture();
  profiles.delete(key(2));
  let row = channelMention(session, 'channel').items[0];
  assert.ok(row.disabled);
  assert.equal(row.edit.mentions, undefined);
  assert.equal(row.canSelect(), false);
  profiles.set(key(2), { name: '0000000000', nameIsFallback: true });
  row = channelMention(session, 'channel').items[0];
  assert.ok(row.disabled);
  assert.equal(row.edit.mentions, undefined);
});

test('a stale row cannot select after membership, classification or write access changes', () => {
  for (const change of [
    ({ channel }) => { channel.members = []; },
    ({ profiles }) => profiles.set(key(2), { name: 'Now an agent', isAgent: true }),
    ({ channel }) => { channel.readOnly = true; },
    ({ channel }) => { channel.cached = true; },
  ]) {
    const state = fixture();
    const row = channelMention(state.session, 'channel').items[0];
    change(state);
    assert.equal(row.canSelect(), false);
  }
});

test('never offers a channel broadcast in DMs, Solo chats or read-only channels', () => {
  const { session, channel } = fixture();
  for (const type of ['dm', 'solo', 'system']) {
    channel.channelType = type;
    assert.deepEqual(channelMention(session, 'channel').items, []);
  }
  for (const type of ['stream', 'forum', undefined]) {
    channel.channelType = type;
    assert.equal(channelMention(session, 'channel').items.length, 1);
  }
  channel.archived = true;
  assert.deepEqual(channelMention(session, 'channel').items, []);
  channel.archived = false;
  channel.readOnly = true;
  assert.deepEqual(channelMention(session, 'channel').items, []);
});

test('requires confirmed membership and refuses empty or oversized audiences', () => {
  const { session, channel, profiles } = fixture();
  for (const field of ['cached', 'metadataCached', 'metadataPending']) {
    channel[field] = true;
    assert.equal(channelMention(session, 'channel').items[0].canSelect(), false);
    delete channel[field];
  }
  channel.members = [];
  assert.ok(channelMention(session, 'channel').items[0].disabled);
  for (let n = 10; n < 43; n++) {
    channel.members.push(key(n));
    profiles.set(key(n), { name: `Person ${n}` });
  }
  const oversized = channelMention(session, 'channel').items[0];
  assert.ok(oversized.disabled);
  assert.equal(oversized.edit.mentions, undefined);
  channel.members.pop();
  assert.equal(channelMention(session, 'channel').items[0].edit.mentions.length, 32);
});

test('many agents do not consume the human recipient budget', () => {
  const { session, channel, profiles } = fixture();
  for (let n = 10; n < 5010; n++) {
    channel.members.push(key(n));
    profiles.set(key(n), { name: `Agent ${n}`, isAgent: true });
  }
  assert.deepEqual(channelMention(session, 'channel').items[0].edit.mentions, [{ pubkey: key(2), name: 'Person' }]);
});

test('supplements rather than replaces people, and matches only a channel mention token', () => {
  let provider;
  apply({ react: {}, conversation: { registerCompletionSupplement: (value) => { provider = value; } } });
  const match = (text) => provider.match({ text, start: text.length, end: text.length });
  assert.deepEqual(match('Hello (@chan'), { start: 7, end: 12, query: 'chan' });
  assert.ok(match('@CHANNEL'));
  for (const text of ['person@channel', '@here', '@channel-wide', '@channel prose', '`@channel']) {
    assert.equal(match(text), null);
  }
  assert.throws(() => apply({ react: {}, conversation: {} }), /Update Buzz/);
});
