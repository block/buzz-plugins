// Headless, signed-event fixture; no real relay, account, or notification delivery.
import React, { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { finalizeEvent, getPublicKey, nip44 } from 'nostr-tools';
import { createRelaySession } from '../../src/features/relay/session';
import { pluginUi } from '../../src/features/plugin-ui/service';
import { metadata, roster, profile, message } from '../../src/features/relay/testing';
import { matchesEvent } from '../../src/features/relay/projection';
import '../../src/shared/styles/globals.css';
import { apply } from 'VIP_PLUGIN';
const key = (n: number) => {const secret = new Uint8Array(32).fill(n); return {secret, pubkey:getPublicKey(secret)};};
const viewer=key(1), relay=key(2), alice=key(3), bob=key(4);
const root = message(viewer,'room','My thread',22);
const vipDm=message(alice,'dm','VIP DM preview',20);
const history=[vipDm,message(bob,'dm','Non-VIP DM preview',21),root,
  message(alice,'room','VIP mention preview',23, [['e',root.id,'','reply'],['p',viewer.pubkey]]),
  message(bob,'room','Non-VIP mention preview',24, [['e',root.id,'','reply'],['p',viewer.pubkey]]),
  message(alice,'room','Unrelated VIP backlog',25),
  message(alice,'room','Non-mention VIP reply',26,[['e',root.id,'','reply']])];
const discovery=[roster(relay,'dm',[viewer.pubkey,alice.pubkey,bob.pubkey],10),metadata(relay,'dm','Group DM',10,[['t','dm']]),
  roster(relay,'room',[viewer.pubkey,alice.pubkey,bob.pubkey],10),metadata(relay,'room','Room',10,[['t','stream']]),
  profile(alice,{name:'Alice'},10),profile(bob,{name:'Bob'},10)];
let incoming=(_events:any[])=>{};
const readKey=nip44.v2.utils.getConversationKey(viewer.secret,viewer.pubkey);
const owner=createRelaySession({
 readState:{decode:async events=>events.map(e=>({eventId:e.id,blob:JSON.parse(nip44.v2.decrypt(e.content,readKey))})),
 sign:async intent=>finalizeEvent({kind:30078,created_at:intent.createdAt,content:nip44.v2.encrypt(JSON.stringify(intent.blob),readKey),tags:[['d',`read-state:${intent.slot}`],['t','read-state']]},viewer.secret),publish:async()=>{}},viewer:viewer.pubkey,relayAuthor:relay.pubkey, scope:'https://vip.test',media:()=>undefined,
  query:async filters => [...discovery,...history].filter(e => filters.some(({search, ...f}) => matchesEvent(e,f) && (!search || e.content.toLowerCase().includes(search.toLowerCase())))),
  subscribe(callbacks){incoming=callbacks.receive;return {update(){},retry(){},dispose(){}};},
}, {readStateFloor:()=>0});
owner.session.channels.ensureList();
const listeners=new Set<()=>void>();
let connection={status:'ready',origin:'https://vip.test',scope:`https://vip.test:${viewer.pubkey}`,viewer:viewer.pubkey,generation:1,session:owner.session};
const relayService={snapshot:()=>connection,subscribe:(fn:()=>void)=>{listeners.add(fn);return ()=>listeners.delete(fn)}};
let Page:any;
const opened:any[]=[];
apply({react:React,relay:relayService,reflect:{get:()=>pluginUi},navigation:{open:async target=>{opened.push(target);return {status:'opened'}}},pages:{register:page=>Page=page.component}});
window.vipFixture={viewer:viewer.pubkey,alice:alice.pubkey,bob:bob.pubkey,opened,
  reads:()=>owner.session.unread.snapshot({kind:'channel',channelId:'dm'}).observedCount,
  markRead:()=>owner.session.unread.markMessageRead('dm',vipDm.id),
  revoke:()=>incoming([roster(relay,'room',[bob.pubkey],30)]),
  switchCommunity:()=>{connection={...connection,origin:'https://other.test',scope:`https://other.test:${viewer.pubkey}`,generation:connection.generation+1};for(const fn of listeners)fn()},
  legacyHost:()=>{connection={...connection,status:'ready',generation:connection.generation+1,session:{...owner.session,unread:{...owner.session.unread,inboxView:undefined}}};for(const fn of listeners)fn()},
  disconnect:()=>{connection={...connection,status:'disconnected'};for(const fn of listeners)fn()},
};
createRoot(document.getElementById('root')!).render(<StrictMode><Page/></StrictMode>);
