import test from 'node:test';
import assert from 'node:assert/strict';
import { createCloudActions } from '../src/cloud-transactions.js';
import { createStudentDeskHandler,getIstanbulDayKey } from '../server/student-desk.js';
import { changeMaintenance,assertNotFrozen,maintenanceStatus } from '../server/maintenance-mode.js';
import { releaseExpiredBreak } from '../server/break-auto-release.js';
import { activeViolationExpiryDates,RESTRICTION_WEEK_MS } from '../src/restriction-policy.js';
const start=Date.parse('2026-12-07T11:00:00Z'), day='2026-12-07';
const user={id:'u1',pin:'12345678',specialCode:'87654321',breaks:{short:4,long:1,hourly:0},breaksResetDate:day,violationsResetDate:day,violationHistory:[start-60000],strikes:1,activeDeskId:null,pendingDeskId:null,pendingDeskDeadline:null};
const desk=id=>({id,status:'available',occupant:null,pendingOccupant:null,pendingDeskDeadline:null,qrCode:`qr-${id}`});
const clone=structuredClone;
function fixture(extra={}){
 const rows=new Map(Object.entries({'sgmUsers/u1':clone(user),'sgmDesks/1':desk(1),'sgmDesks/2':desk(2),...extra})); let at=start; let chain=Promise.resolve();
 const ref=(bucket,id)=>({key:`${bucket}/${id}`,id:String(id),kind:'doc',firestore,get:async()=>snap(ref(bucket,id))});
 const snap=r=>({id:r.id,ref:r,exists:rows.has(r.key),data:()=>clone(rows.get(r.key))});
 const list=(bucket,filter)=>({docs:[...rows.keys()].filter(k=>k.startsWith(bucket+'/')).map(k=>snap(ref(bucket,k.slice(bucket.length+1)))).filter(d=>!filter||filter(d.data()))});
 const firestore={runTransaction(fn){const task=chain.then(async()=>{const writes=[];let writing=false;const tx={get:async r=>{assert.equal(writing,false,'read after write');return r.kind==='doc'?snap(r):list(r.bucket,r.filter);},set:(r,v,opt)=>{writing=true;writes.push(()=>rows.set(r.key,clone(opt?.merge?{...rows.get(r.key),...v}:v)));},update:(r,v)=>{writing=true;assert.ok(rows.has(r.key));writes.push(()=>rows.set(r.key,clone({...rows.get(r.key),...v})));},create:(r,v)=>{writing=true;assert.ok(!rows.has(r.key));writes.push(()=>rows.set(r.key,clone(v)));}};const result=await fn(tx);writes.forEach(w=>w());return result;});chain=task.catch(()=>{});return task;}};
 const collection=bucket=>({bucket,kind:'collection',firestore,doc:id=>ref(bucket,id),where:(field,op,value)=>({bucket,kind:'collection',filter:d=>op==='=='?d[field]===value:Number(d[field])>value})});
 const actions=createCloudActions({db:firestore,runTransaction:(_,fn)=>firestore.runTransaction(async tx=>{await assertNotFrozen(tx,collection);return fn(tx);}),ref,settings:()=>({}),dayKey:d=>getIstanbulDayKey(d||new Date(at)),isRestricted:()=>false,lostDeskToday:()=>false,applyViolationPolicy:()=>({}),now:()=>at,reservationControl:true});
 const input=id=>({userId:'u1',deskId:id,deviceId:'d1',qrCode:`qr-${id}`});
 const expire=async id=>{at+=300000;await actions.expireDesk(id);};
 const actor={id:'admin1',role:'admin',label:'Yönetici'};
 const change=(action,input={},who=actor)=>changeMaintenance({collection,action,input,actor:who,now:()=>at});
 return {rows,actions,input,expire,collection,change,firestore,at:()=>at,setAt:v=>at=v};
}
const logs=f=>[...f.rows].filter(([k])=>k.startsWith('sgmAudit/')).map(([,v])=>v);
test('3 new reservations; duplicate request keeps deadline, 4th only writes rejection audit; other desk does not reset',async()=>{
 const f=fixture();let r=await f.actions.reserve(f.input(1));const repeat=await f.actions.reserve(f.input(1));assert.equal(repeat.deadline,r.deadline);await f.expire(1);
 await f.actions.reserve(f.input(1));await f.expire(1);await f.actions.reserve(f.input(2));await f.expire(2);await f.actions.reserve(f.input(1));await f.expire(1);
 const before=clone(f.rows.get('sgmUsers/u1'));const beforeDesk=clone(f.rows.get('sgmDesks/1'));
 await assert.rejects(f.actions.reserve(f.input(1)),e=>e.code==='reservation_limit'&&!/3/.test(e.message));
 assert.deepEqual(f.rows.get('sgmUsers/u1'),before);assert.deepEqual(f.rows.get('sgmDesks/1'),beforeDesk);assert.equal(logs(f).filter(l=>l.type==='REZERVASYON_LIMITI_ASILDI').length,1);assert.equal(f.rows.get('sgmReservationCounters/u1').counts['1'],3);
});
test('admin adjusts limit without overwriting accounts; leader cannot alter it; active reservations survive lowering',async()=>{
 const f=fixture();await f.actions.reserve(f.input(1));const before=clone(f.rows.get('sgmUsers/u1'));await f.change('limit',{limit:1});assert.deepEqual(f.rows.get('sgmUsers/u1'),before);await f.actions.reserve(f.input(1));await f.expire(1);await assert.rejects(f.actions.reserve(f.input(1)),/rezervasyon yapamazsınız/);await f.change('limit',{limit:4});await f.actions.reserve(f.input(1));await assert.rejects(f.change('limit',{limit:2},{id:'leader1',role:'leader',label:'Lider'}));assert.equal((await maintenanceStatus(f.collection,true)).limit,4);assert.equal((await maintenanceStatus(f.collection,false)).limit,undefined);
});
test('QR claim resets all counters and next Istanbul date starts fresh',async()=>{
 const f=fixture();await f.actions.reserve(f.input(1));await f.expire(1);await f.actions.reserve(f.input(2));await f.actions.claim(f.input(2));assert.deepEqual(f.rows.get('sgmReservationCounters/u1').counts,{});assert.equal(f.rows.get('sgmUsers/u1').pin,user.pin);const g=fixture({'sgmReservationCounters/u1':{day:'2026-12-06',counts:{1:3}}});await g.actions.reserve(g.input(1));assert.equal(g.rows.get('sgmReservationCounters/u1').counts['1'],1);
});
test('legacy active reservation survives deploy and counts once on expiry',async()=>{
 const f=fixture({'sgmUsers/u1':{...user,pendingDeskId:1,pendingDeskDeadline:start+100000},'sgmDesks/1':{...desk(1),pendingOccupant:'u1',pendingDeskDeadline:start+100000}});await f.expire(1);assert.equal(f.rows.get('sgmReservationCounters/u1').counts['1'],1);assert.equal(f.rows.get('sgmUsers/u1').pin,user.pin);
});
test('freeze cancels owner and guest reports without touching user history; retries are idempotent',async()=>{
 const f=fixture({'sgmDesks/1':{...desk(1),status:'reported',occupant:'u1',reportEndTime:start+10000,guestOccupant:'u2',guestReported:true,guestReportEndTime:start+20000},'sgmUsers/u1':{...user,activeDeskId:1}});const before=clone(f.rows.get('sgmUsers/u1'));await f.change('freeze',{reason:'Temizlik'},{id:'leader1',role:'leader',label:'Lider'});assert.deepEqual(f.rows.get('sgmUsers/u1'),before);const d=f.rows.get('sgmDesks/1');assert.equal(d.status,'occupied');assert.equal(d.occupant,'u1');assert.equal(d.guestOccupant,'u2');assert.equal(d.guestReported,false);assert.equal(d.reportEndTime,null);assert.equal(d.qrCode,'qr-1');assert.equal(logs(f).filter(l=>l.type==='IHBAR_DONDURMA_IPTAL').length,1);assert.equal((await f.change('freeze',{reason:'Tekrar'})).alreadyApplied,true);await assert.rejects(f.actions.reportDesk({userId:'u1',deskId:1,targetUserId:'u1'}),e=>e.code==='library_frozen');
});
test('reserve and break timers, reclaim and managed activities are preserved during freeze and shifted once',async()=>{
 const f=fixture({'sgmUsers/u2':{id:'u2',pin:'keep',activeDeskId:2,activeDeskRole:'owner',lastActiveTime:start-120000,breaks:{short:2},lastBreakSession:{status:'active',endAt:start+120000},deskReclaimAllowedAt:start+200000,violationHistory:[1000]},'sgmDesks/2':{...desk(2),status:'on_break',occupant:'u2',breakEndTime:start+120000,breakType:'short'}});await f.actions.reserve(f.input(1));const r=f.rows.get('sgmDesks/1').pendingDeskDeadline;await f.change('freeze',{reason:'Temizlik'});f.setAt(start+600000);const release=await releaseExpiredBreak({deskId:2,collection:f.collection,now:f.at});assert.equal(release.reason,'library_frozen');await assert.rejects(f.actions.claim(f.input(1)),e=>e.code==='library_frozen');await f.change('resume');assert.equal(f.rows.get('sgmDesks/1').pendingDeskDeadline,r+600000);assert.equal(f.rows.get('sgmUsers/u1').pendingDeskDeadline,r+600000);assert.equal(f.rows.get('sgmDeviceLocks/d1').deadline,r+600000);assert.equal(f.rows.get('sgmDesks/2').breakEndTime,start+720000);assert.equal(f.rows.get('sgmUsers/u2').lastBreakSession.endAt,start+720000);assert.equal(f.rows.get('sgmUsers/u2').deskReclaimAllowedAt,start+800000);assert.deepEqual(f.rows.get('sgmUsers/u2').breaks,{short:2});assert.deepEqual(f.rows.get('sgmUsers/u2').violationHistory,[1000]);assert.equal((await f.change('resume')).alreadyApplied,true);await f.actions.claim(f.input(1));
});
test('frozen HTTP handler does not trigger automatic break cleanup',async()=>{
 let calls=0;const handler=createStudentDeskHandler({authenticateStudent:async()=> 'u1',createActions:async()=>({frozenNow:()=>true}),autoReleaseBreak:async()=>{calls++;}});const res={setHeader(){},status(n){this.n=n;return this;},json(b){this.b=b;return this;}};await handler({method:'POST',body:{action:'reserve',deskId:1,deviceId:'d'}},res);assert.equal(res.n,409);assert.equal(calls,0);
});
test('weekly dates respect pardon cutoff and 7-day window without modifying history',()=>{const u={violationHistory:[start-RESTRICTION_WEEK_MS,start-60000,start-30000],restrictionClearedAt:start-45000};const before=clone(u);assert.deepEqual(activeViolationExpiryDates(u,start),[{at:start-30000,expiresAt:start-30000+RESTRICTION_WEEK_MS}]);assert.deepEqual(u,before);});
test('managed activity start clock moves by pause duration, hold sentinel and application history survive',async()=>{
 const hold=4102444800000, appId=`${day}_u1`, f=fixture({'sgmUsers/u1':{...user,activeDeskId:1,activeDeskRole:'owner',lastBreakSession:{status:'active',startedAt:start-120000,endAt:hold}},'sgmDesks/1':{...desk(1),occupant:'u1',status:'on_break',breakType:'activity',activityManaged:true,activityStartedAt:start-120000,activityId:'act',breakSessionId:`activity-${appId}`,breakEndTime:hold},'sgmActivities/act':{day,status:'closed',startedAt:start-120000,finishedAt:null},[`sgmActivityApplications/${appId}`]:{day,userId:'u1',deskId:1,activityId:'act',status:'approved',startedAt:start-120000,endAt:hold}});
 await f.change('freeze',{reason:'Temizlik'});f.setAt(start+300000);await f.change('resume');assert.equal(f.rows.get('sgmActivities/act').startedAt,start+180000);assert.equal(f.rows.get(`sgmActivityApplications/${appId}`).startedAt,start+180000);assert.equal(f.rows.get('sgmDesks/1').activityStartedAt,start+180000);assert.equal(f.rows.get('sgmDesks/1').breakEndTime,hold);assert.equal(f.rows.get('sgmUsers/u1').lastBreakSession.endAt,hold);
});
test('resume after missed normal closing is refused rather than extending yesterday sessions',async()=>{const f=fixture();await f.change('freeze',{reason:'Temizlik'});f.setAt(start+86400000);await assert.rejects(f.change('resume'),/kapanış/);assert.equal(f.rows.get('sgmConfig/maintenance').frozen,true);});
