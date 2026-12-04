import {randomBytes} from 'node:crypto';
import {digest} from './store.mjs';
import {isLegacy,legacyId} from './harness-directory.mjs';

// A launch ticket is not an account credential. Only the authenticated session of
// the specific live connector can exchange it; the browser passes it once in a POST.
export class HarnessLaunch {
 constructor(store,tunnels){this.store=store;this.tunnels=tunnels;this.grants=new Map();this.sessions=new Map();}
 link(site){return this.tunnels.activeSession(site.owner,site.device);}
 issue(actor,id){
  const site=this.store.sites(actor.id).find(s=>isLegacy(s)&&legacyId(s)===id);
  if(!site)return null;
  const target=this.link(site);if(!target||!this.store.liveSession(target,actor.id))return {offline:true};
  const now=Date.now();let outstanding=0;
  for(const [key,g] of this.grants){if(g.expires<=now)this.grants.delete(key);else if(g.owner===actor.id)outstanding++;}
  if(outstanding>=8||this.grants.size>=2048)return {busy:true};
  const ticket=randomBytes(32).toString('base64url');
  this.grants.set(digest(ticket),{owner:actor.id,source:actor.hash,target,site:site.id,device:site.device,revision:site.revision,slug:site.slug,expires:now+60_000});
  return {slug:site.slug,ticket};
 }
 redeem(actor,input){
  if(typeof input?.ticket!=='string'||! /^[A-Za-z0-9_-]{43}$/.test(input.ticket))return null;
  const key=digest(input.ticket),g=this.grants.get(key);
  if(!g||actor.id!==g.owner||actor.hash!==g.target||input.slug!==g.slug||input.device!==g.device||input.site!==g.site)return null;
  if(g.expires<=Date.now()){this.grants.delete(key);return null;}
  const site=this.store.site(g.site,g.owner);
  if(!this.live(site,g))return null;
  this.grants.delete(key);
  const now=Date.now();
  for(const [k,s] of this.sessions)if(s.expires<=now)this.sessions.delete(k);
  if(this.sessions.size>=2048)return null;
  const session=randomBytes(32).toString('base64url');
  this.sessions.set(digest(session),{...g,expires:now+15*60_000});
  return {owner:g.owner,session};
 }
 live(site,g){return !!site&&isLegacy(site)&&site.id===g.site&&site.owner===g.owner&&site.slug===g.slug&&site.device===g.device&&site.revision===g.revision&&this.link(site)===g.target&&this.store.liveSession(g.source,g.owner)&&this.store.liveSession(g.target,g.owner);}
 authorized(site,session){const g=this.sessions.get(digest(session));return !!g&&g.expires>Date.now()&&this.live(site,g);}
}
