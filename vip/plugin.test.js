import { test } from 'node:test';
import assert from 'node:assert/strict';
import { vipKey, readVips, changeVip, activityRows, activityTarget } from './plugin.js';

const alice = 'a'.repeat(64), bob = 'b'.repeat(64);
function storage() {
  const data = new Map();
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
}
test('VIP additions and removals persist, deduplicate, and isolate accounts and communities', () => {
  const data = storage(), key = vipKey('https://one.test', alice);
  assert.deepEqual(readVips(data, key), []);
  assert.deepEqual(changeVip(data, key, bob, true), [bob]);
  assert.deepEqual(changeVip(data, key, bob, true), [bob]);
  assert.deepEqual(readVips(data, key), [bob]);
  assert.deepEqual(readVips(data, vipKey('https://two.test', alice)), []);
  assert.deepEqual(readVips(data, vipKey('https://one.test', bob)), []);
  assert.deepEqual(changeVip(data, key, bob, false), []);
});
test('bounded lists preserve saved data on corrupt records, failed saves, or overflow', () => {
  const data = storage(), key = 'vips';
  for (const value of ['not json', JSON.stringify({version:1, people:[[alice]]}), '{"version":2,"people":[]}', '{"version":1,"people":["bad"]}']) {
    data.setItem(key, value);
    assert.throws(() => changeVip(data, key, alice, true));
    assert.equal(data.getItem(key), value);
  }
  const people = Array.from({ length: 300 }, (_, n) => n.toString(16).padStart(64, '0'));
  data.setItem(key, JSON.stringify({ version: 1, people }));
  assert.throws(() => changeVip(data, key, alice, true), /300/);
  assert.equal(readVips(data, key).length, 300);
  assert.equal(changeVip(data, key, people[0], false).length, 299);
  const before = data.getItem(key);
  assert.throws(() => changeVip({ ...data, setItem() { throw new Error('disk full'); } }, key, alice, true));
  assert.equal(data.getItem(key), before);
});
test('VIP Activity preserves confirmed mute semantics and the explicit unread filter', () => {
  const mention = { id: 'mention', target: { kind: 'message' }, channelId: 'muted', unreadCount: 1 };
  const dm = { id: 'dm', target: { kind: 'channel' }, channelId: 'dm', unreadCount: 1 };
  const thread = { id: 'thread', target: { kind: 'thread' }, channelId: 'muted', mention };
  const read = { id: 'read', target: { kind: 'message' }, channelId: 'room', unreadCount: 0 };
  const snapshot = { items: [dm, thread, read] };
  assert.deepEqual(activityRows(snapshot, { data: { muted: ['muted', 'dm'] } }, false), [dm, mention, read]);
  assert.deepEqual(activityRows(snapshot, { data: { muted: ['muted'] } }, true), [dm, mention]);
  assert.deepEqual(activityRows(snapshot, { cached: true, data: { muted: ['muted'] } }, false), snapshot.items);
});
test('opens exact selected messages with the host scope and thread boundary', () => {
  const row = { channelId: 'dm', messageId: alice, rootId: bob, target: { kind: 'channel' } };
  assert.deepEqual(activityTarget(row, 'https://one.test', alice), {
    version: 1, kind: 'conversation', scope: { communityOrigin: 'https://one.test', viewer: alice },
    channelId: 'dm', messageId: alice,
  });
  assert.equal(activityTarget({ ...row, threadOnly: true }, 'https://one.test', alice).threadRootId, bob);
  assert.equal(activityTarget({ ...row, target: { kind: 'thread' } }, 'https://one.test', alice).threadRootId, bob);
});
