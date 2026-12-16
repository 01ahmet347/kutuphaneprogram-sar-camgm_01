import test from 'node:test';
import assert from 'node:assert/strict';
import { createCloudActions } from '../src/cloud-transactions.js';
import { violationPolicyPatch, reportDeskWaitMinutes, reportDeskWaitRemaining, reportDeskWaitPatch } from '../src/restriction-policy.js';
import { validateSettingsPatch, updateSystemSettings } from '../server/settings-update.js';
import { withoutSessionWrites } from '../src/authoritative-session.js';
import { readFileSync } from 'node:fs';

const start = Date.parse('2026-12-16T11:00:00Z');
const dayKey = () => '2026-12-16';
const desk = id => ({ id, status:'available', occupant:null, pendingOccupant:null, qrCode:`QR-${id}`, sessionStartTime:null });
const user = id => ({ id, name:id, pin:'12345678', specialCode:'87654321', strikes:0, breaks:{short:3,long:1,hourly:1}, breaksResetDate:dayKey(), violationsResetDate:dayKey(), violationHistory:[], activeDeskId:null });
function fixture(config = {}, deskPatch = {}) {
  let at = start;
  const rows = new Map(Object.entries({
    'sgmUsers/u':{...user('u'),activeDeskId:1},
    'sgmUsers/other':{...user('other'),activeDeskId:3},
    'sgmDesks/1':{...desk(1),status:'reported',occupant:'u',sessionStartTime:start-3600000,reportIssuedAt:start-300000,reportEndTime:start,...deskPatch},
    'sgmDesks/2':desk(2),
    'sgmDesks/3':{...desk(3),status:'occupied',occupant:'other',sessionStartTime:start-600000},
    'sgmDesks/4':desk(4)
  }));
  const ref = (bucket,id)=>`${bucket}/${id}`;
  const writes=[];
  const runTransaction=async(_db, callback)=>{
    const pending=[];
    const result=await callback({
      get:async key=>{assert.equal(pending.length,0,'reads must precede writes');return {exists:()=>rows.has(key),data:()=>structuredClone(rows.get(key))};},
      set:(key,value,options)=>pending.push({key,value:structuredClone(value),merge:options?.merge}),
      delete:key=>pending.push({key,deleted:true})
    });
    for(const p of pending){if(p.deleted)rows.delete(p.key);else rows.set(p.key,p.merge?{...rows.get(p.key),...p.value}:p.value);writes.push(p);}
    return result;
  };
  const actions=createCloudActions({db:{},ref,runTransaction,now:()=>at,settings:()=>config,dayKey,
    isRestricted:(u,t)=>Number(u.restrictedUntil||0)>t,
    lostDeskToday:(u,id)=>u.lostDeskDate===dayKey()&&u.lostDeskIds.includes(Number(id)),
    applyViolationPolicy:(u,id,t)=>violationPolicyPatch(u,id,t,dayKey)});
  return {actions,rows,writes,setAt:v=>at=v};
}
const input = id => ({userId:'u',deskId:id,deviceId:'device-u',qrCode:`QR-${id}`});

test('confirmed report sets 20 minute all-desk block; same desk stays forbidden and other active sessions are untouched',async()=>{
  const f=fixture();const other=structuredClone(f.rows.get('sgmUsers/other'));const active=structuredClone(f.rows.get('sgmDesks/3'));
  const result=await f.actions.expireDesk(1);
  assert.equal(result.mode,'report_timeout');assert.equal(result.user.reportDeskWaitUntil,start+1200000);
  assert.equal(result.user.strikes,1);assert.deepEqual(result.user.lostDeskIds,[1]);assert.equal(result.user.pin,'12345678');
  assert.equal(result.desk.status,'available');assert.equal(result.desk.qrCode,'QR-1');
  assert.deepEqual(f.rows.get('sgmUsers/other'),other);assert.deepEqual(f.rows.get('sgmDesks/3'),active);
  const before=f.writes.length;
  for(const id of [1,2,4]) {await assert.rejects(f.actions.reserve(input(id)),e=>e.code==='report_desk_wait');await assert.rejects(f.actions.claim(input(id)),e=>e.code==='report_desk_wait');await assert.rejects(f.actions.assign(input(id)),e=>e.code==='report_desk_wait');}
  assert.equal(f.writes.length,before);assert.equal(await f.actions.expireDesk(1),null);
  f.setAt(start+1199999);await assert.rejects(f.actions.reserve(input(2)),e=>e.code==='report_desk_wait');
  f.setAt(start+1200000);await assert.rejects(f.actions.reserve(input(1)),/bugün tekrar alamazsınız/);
  await f.actions.reserve(input(2));await f.actions.claim(input(2));assert.equal(f.rows.get('sgmDesks/2').occupant,'u');
});
test('new YP duration applies to new violations only; existing deadline is not recalculated',async()=>{
  const config={reportDeskWaitMinutes:35};const f=fixture(config);
  await f.actions.expireDesk(1);config.reportDeskWaitMinutes=5;
  assert.equal(f.rows.get('sgmUsers/u').reportDeskWaitUntil,start+35*60000);
  f.setAt(start+20*60000);await assert.rejects(f.actions.reserve(input(2)),e=>e.code==='report_desk_wait');
  const g=fixture(config);await g.actions.expireDesk(1);assert.equal(g.rows.get('sgmUsers/u').reportDeskWaitUntil,start+5*60000);
  assert.equal(reportDeskWaitMinutes({reportDeskWaitMinutes:-1}),20);
  assert.equal(reportDeskWaitRemaining({},start),0);
  assert.equal(reportDeskWaitPatch({reportDeskWaitUntil:start+60*60000},start,config).reportDeskWaitUntil,start+60*60000);
});
test('verified or pending report and normal break expiry do not start all-desk wait',async()=>{
  for(const patch of [{reportVerifiedAt:start-1},{reportEndTime:start+1},{status:'on_break',breakEndTime:start-1}]){
    const f=fixture({},patch);await f.actions.expireDesk(1);assert.equal(f.rows.get('sgmUsers/u').reportDeskWaitUntil,undefined);assert.equal(f.rows.get('sgmUsers/u').strikes,0);
  }
});
test('weekly penalty remains independent of the all-desk wait',async()=>{
  const f=fixture();const u=f.rows.get('sgmUsers/u');u.violationHistory=[start-86400000];
  await f.actions.expireDesk(1);assert.equal(f.rows.get('sgmUsers/u').restrictedUntil,start+7*86400000);
  f.setAt(start+1200000);await assert.rejects(f.actions.reserve(input(2)),/Hesabınız kısıtlı/);
});
test('settings change writes only config, rejects invalid durations, and protects new field from stale client writes',async()=>{
  for(const v of [0,241,1.5,'20',null])assert.throws(()=>validateSettingsPatch({reportDeskWaitMinutes:v}));
  assert.equal(validateSettingsPatch({reportDeskWaitMinutes:20}).reportDeskWaitMinutes,20);
  const writes=[];const config={openTime:'07:00',closeTime:'22:00'};
  await updateSystemSettings({patch:{reportDeskWaitMinutes:45},collection:name=>({doc:id=>`${name}/${id}`}),runTransaction:callback=>callback({get:async ref=>{assert.equal(ref,'sgmConfig/settings');return {exists:true,data:()=>config};},set:(ref,patch)=>writes.push({ref,patch})})});
  assert.deepEqual(writes,[{ref:'sgmConfig/settings',patch:{reportDeskWaitMinutes:45}}]);
  assert.deepEqual(withoutSessionWrites({reportDeskWaitUntil:0,name:'keep'},'users'),{name:'keep'});
  assert.match(readFileSync(new URL('../firestore.rules',import.meta.url),'utf8'),/'reportDeskWaitUntil'/);
});
