export const inject = ['react', 'conversation'];

function audience(session, channelId) {
  const channel = session.channels.list().channels.find((entry) => entry.id === channelId);
  if (!channel || ['dm', 'solo', 'system'].includes(channel.channelType)) return;
  if (channel.archived || channel.readOnly) return;
  const recipients = [];
  let disabled;
  if (channel.cached || channel.metadataCached || channel.metadataPending || !channel.members) {
    disabled = 'Channel membership is not confirmed. Retry before notifying everyone.';
  } else {
    const profiles = session.profiles.snapshot();
    const agents = new Set(session.agentChoices.snapshot().identities.map((agent) => agent.pubkey));
    const archived = new Set(session.archives.snapshot().archived);
    for (const pubkey of new Set(channel.members)) {
      if (pubkey === session.viewer || agents.has(pubkey) || archived.has(pubkey)) continue;
      const profile = profiles.get(pubkey);
      if (profile?.isAgent || profile?.ownerPubkey) continue;
      // A missing profile must never turn an unknown agent into a recipient.
      if (!/^[0-9a-f]{64}$/.test(pubkey) || !profile?.name?.trim() || profile.nameIsFallback) {
        disabled = 'Some member profiles are unavailable. Retry before notifying everyone.';
        continue;
      }
      recipients.push({ pubkey, name: profile.name });
    }
  }
  if (!disabled && recipients.length > 32) disabled = 'Buzz allows at most 32 recipients. No one was added.';
  if (!disabled && !recipients.length) disabled = 'There are no other people to notify.';
  return { recipients, disabled };
}

/** A completion expands to visible, exact recipients, never a new broadcast tag. */
export function channelMention(session, channelId) {
  const current = audience(session, channelId);
  if (!current) return { items: [] };
  const { recipients, disabled } = current;
  return {
    holdAutoSelect: true,
    items: [{
      id: 'channel',
      label: '@channel',
      detail: disabled ?? `Notify ${recipients.length} ${recipients.length === 1 ? 'person' : 'people'} · Excludes agents and you`,
      disabled,
      edit: disabled ? { text: '@channel' } : { mentions: recipients },
      canSelect: () => {
        const latest = audience(session, channelId);
        return !!latest && !latest.disabled && JSON.stringify(latest.recipients) === JSON.stringify(recipients);
      },
    }],
  };
}

export function apply(ctx) {
  if (typeof ctx.conversation.registerCompletionSupplement !== 'function') {
    throw new Error('Channel mentions needs a newer Buzz with completion supplements. Update Buzz first.');
  }
  const React = ctx.react;
  ctx.conversation.registerCompletionSupplement({
    id: 'channel',
    title: 'Notify people',
    order: -20,
    match: ({ text, start, end }) => {
      if (start !== end) return null;
      const match = /(?:^|[\s([{])@([a-z]*)$/i.exec(text.slice(0, start));
      if (!match || !'channel'.startsWith(match[1].toLowerCase())) return null;
      return { start: start - match[1].length - 1, end: start, query: match[1] };
    },
    component: function ChannelMentions({ session, channelId, publish }) {
      const channels = React.useSyncExternalStore(session.channels.subscribeList, session.channels.list);
      const profiles = React.useSyncExternalStore(session.profiles.subscribe, session.profiles.snapshot);
      const agents = React.useSyncExternalStore(session.agentChoices.subscribe, session.agentChoices.snapshot);
      const archives = React.useSyncExternalStore(session.archives.subscribe, session.archives.snapshot);
      const [attempt, retry] = React.useState(0);
      const [loading, setLoading] = React.useState(true);
      const members = channels.channels.find((entry) => entry.id === channelId)?.members ?? [];
      const memberKey = members.join(':');
      React.useEffect(() => {
        session.channels.ensureList();
        session.archives.ensure();
        const release = session.agentChoices.retain();
        session.agentChoices.ensure();
        return release;
      }, [session]);
      React.useEffect(() => {
        let active = true;
        setLoading(true);
        session.profiles.ensure(memberKey.split(':').filter(Boolean)).catch(() => {}).finally(() => {
          if (active) setLoading(false);
        });
        return () => { active = false; };
      }, [session, memberKey, attempt]);
      React.useEffect(() => {
        const result = channelMention(session, channelId);
        const withdraw = publish({
          ...result,
          ...(result.items[0]?.disabled ? {
            status: loading ? 'Checking channel members…' : result.items[0].disabled,
            retry: () => {
              session.channels.refreshList();
              retry((value) => value + 1);
            },
          } : {}),
        });
        return () => { if (withdraw) withdraw(); };
      }, [session, channelId, publish, channels, profiles, agents, archives, attempt, loading]);
      return null;
    },
  });
}
