import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createCloudActions } from '../src/cloud-transactions.js';
import { prepareTrackedReport,writeTrackedReport,readLinkedReview,recordReportTimeout,reviewReport,cancelLinkedReport } from '../server/report-review.js';
import { reportTrackingMinutes,addReportEntry } from '../src/report-tracking.js';
import { violationPolicyPatch } from '../src/restriction-policy.js';
import { validateSettingsPatch,updateSystemSettings } from '../server/settings-update.js';
import { compareCodes,previewCodeComparison,applyCodeComparison,comparisonBackup } from '../server/code-comparison.js';
import { parseCodeText,extractCodeColumn } from '../src/code-import.js';
import { logMatches,filteredLogsPage } from '../server/filtered-logs.js';
const start=Date.parse('2026-12-18T11:00:00Z'),day='2026-12-18',mins=n=>n*60000;
function fake(initial={}){
 const rows=new Map(Object.entries(structuredClone(initial))),writes=[];
 const snapshot=(ref)=>({ref,id:ref.id,exists:rows.has(ref.key),data:()=>structuredClone(rows.get(ref.key))});
 const apply=(next,w)=>{
  if(w.operation==='delete'){next.delete(w.key);return;}
  if(w.operation==='create'&&next.has(w.key))throw Error('duplicate create: '+w.key);
  if(w.operation==='update'&&!next.has(w.key))throw Error('missing update: '+w.key);
  next.set(w.key,w.merge||w.operation==='update'?{...next.get(w.key),...structuredClone(w.value)}:structuredClone(w.value));
 };
 const firestore={runTransaction:async callback=>{
  const pending=[];const write=(operation,ref,value,opts)=>pending.push({operation,key:ref.key,value:structuredClone(value),merge:opts?.merge});
  const result=await callback({get:async ref=>{assert.equal(pending.length,0,'transaction reads before writes');return ref.get();},set:(...args)=>write('set',...args),update:(...args)=>write('update',...args),create:(...args)=>write('create',...args),delete:ref=>write('delete',ref)});
  const next=new Map(rows);for(const w of pending)apply(next,w);
  rows.clear();for(const [k,v] of next)rows.set(k,v);writes.push(...pending);return result;
 }};
 const ref=(bucket,id)=>{const r={key:bucket+'/'+id,id:String(id),firestore,get:async()=>snapshot(r),create:async v=>{const w={operation:'create',key:r.key,value:v};apply(rows,w);writes.push(w);}};return r;};
 const collection=bucket=>{
  const query=(constraints=[],order=null,max=Infinity,cursor=null)=>({
   firestore,doc:id=>ref(bucket,id),where:(f,op,v)=>query([...constraints,{f,op,v}],order,max,cursor),orderBy:(f,dir)=>query(constraints,{f,dir},max,cursor),limit:n=>query(constraints,order,n,cursor),startAfter:s=>query(constraints,order,max,s.id),
   get:async()=>{let docs=[...rows.keys()].filter(k=>k.startsWith(bucket+'/')).map(k=>snapshot(ref(bucket,k.slice(bucket.length+1))));docs=docs.filter(s=>constraints.every(({f,op,v})=>{const x=s.data()[f];return op==='=='?x===v:op==='>='?x>=v:op==='<'?x<v:false;}));if(order)docs.sort((a,b)=>(a.data()[order.f]-b.data()[order.f])*(order.dir==='desc'?-1:1)||a.id.localeCompare(b.id));if(cursor)docs=docs.slice(docs.findIndex(d=>d.id===cursor)+1);docs=docs.slice(0,max);return {docs,size:docs.length};}
  });
  return query();
 };
 return {rows,writes,ref,collection,firestore};
}
const person=(id,desk=null,code='12345678')=>({id,name:id,specialCode:code,pin:'87654321',activeDeskId:desk,activeDeskRole:desk?'owner':null,pendingDeskId:null,violationsResetDate:day,strikes:0,violationHistory:[],breaksResetDate:day,breaks:{short:3,long:1,hourly:1},formGateEnabled:true,registrationFormStatus:'awaiting_submission',createdAt:start-mins(120)});
const desk=(id,occupant=null)=>({id,status:occupant?'occupied':'available',occupant,pendingOccupant:null,guestOccupant:null,qrCode:'QR-'+id,sessionStartTime:occupant?start-mins(60):null});
const cfg={reportsEnabled:true,openTime:'07:00',closeTime:'22:00',reportDeskWaitMinutes:20};
function fixture(config={}){
 const f=fake({'sgmConfig/settings':{...cfg,...config},'sgmUsers/a':person('a',1),'sgmUsers/b':person('b',2,'23456789'),'sgmUsers/c':person('c',3,'34567890'),'sgmUsers/d':person('d',4,'45678901'),'sgmDesks/1':desk(1,'a'),'sgmDesks/2':desk(2,'b'),'sgmDesks/3':desk(3,'c'),'sgmDesks/4':desk(4,'d')});
 let at=start;
 const actions=createCloudActions({db:f.firestore,runTransaction:(_db,cb)=>f.firestore.runTransaction(cb),ref:f.ref,now:()=>at,settings:()=>f.rows.get('sgmConfig/settings'),dayKey:()=>day,isRestricted:()=>false,lostDeskToday:()=>false,applyViolationPolicy:(u,i,t)=>violationPolicyPatch(u,i,t,()=>day),reportTracking:{prepare:prepareTrackedReport,write:writeTrackedReport,readLinked:readLinkedReview,recordTimeout:recordReportTimeout}});
 return {...f,actions,at:t=>{at=t;},review:(id,decision,version=1)=>reviewReport({collection:f.collection,input:{id,decision,version,reason:'Yetkili incelemesi sonucu'},actor:{id:'leader-A',role:'leader',name:'Lider A'},now:()=>at})};
}
const report=(f,from='b',target='a',deskId=1)=>f.actions.reportDesk({userId:from,deskId,targetUserId:target});
const verify=(f,uid='a',id=1)=>f.actions.verifyPresence({userId:uid,deskId:id,qrCode:'QR-'+id});
test('old active desks have no tracking entry until a new report; first report keeps QR verification and all other sessions',async()=>{
 const f=fixture(),other=structuredClone(f.rows.get('sgmUsers/b')),otherDesk=structuredClone(f.rows.get('sgmDesks/2'));
 assert.equal(f.writes.length,0);const first=await report(f);
 assert.equal(first.immediate,false);assert.equal(first.waitMinutes,5);assert.equal(first.desk.status,'reported');assert.equal(first.desk.reportEndTime,start+mins(5));
 assert.equal(f.rows.get('sgmReportTracking/a').entries[0].until,start+mins(30));
 assert.deepEqual(f.rows.get('sgmUsers/b'),other);assert.deepEqual(f.rows.get('sgmDesks/2'),otherDesk);
 f.at(start+mins(1));await verify(f);assert.equal(f.rows.get('sgmDesks/1').status,'occupied');
});
test('second accepted report within 30 minutes drops only target, preserves QR and old restrictions',async()=>{
 const f=fixture(),other=structuredClone(f.rows.get('sgmUsers/b')),otherDesk=structuredClone(f.rows.get('sgmDesks/2'));
 await report(f);f.at(start+mins(1));await verify(f);f.at(start+mins(10));const r=await report(f,'c');
 assert.equal(r.immediate,true);assert.equal(f.rows.get('sgmDesks/1').occupant,null);assert.equal(f.rows.get('sgmDesks/1').qrCode,'QR-1');assert.equal(f.rows.get('sgmUsers/a').activeDeskId,null);
 assert.equal(f.rows.get('sgmUsers/a').reportDeskWaitUntil,start+mins(30));assert.equal(f.rows.get('sgmUsers/a').deskReclaimAllowedAt,start+mins(40));assert.equal(f.rows.get('sgmUsers/a').strikes,1);
 assert.deepEqual(f.rows.get('sgmUsers/a').breaks,{short:3,long:1,hourly:1});assert.deepEqual(f.rows.get('sgmUsers/b'),other);assert.deepEqual(f.rows.get('sgmDesks/2'),otherDesk);
 assert.match(f.rows.get('sgmViolationNotices/'+r.eventId+'-penalty').reason,/ikinci ihbar/);
});
test('exact boundary does not count previous report; changing setting does not extend prior deadline',async()=>{
 const f=fixture();await report(f);f.at(start+mins(1));await verify(f);f.rows.get('sgmConfig/settings').secondReportTrackingMinutes=60;
 f.at(start+mins(30));const r=await report(f,'c');assert.equal(r.immediate,false);assert.equal(f.rows.get('sgmReportTracking/a').entries[0].until,start+mins(90));
});
test('proven false report transfers first window, clears current QR prompt, leaves both desks active',async()=>{
 const f=fixture({falseReportTrackingMinutes:45});const r=await report(f);
 f.at(start+mins(2));await f.review(r.eventId,'false');
 assert.equal(f.rows.get('sgmDesks/1').status,'occupied');assert.equal(f.rows.get('sgmUsers/a').activeDeskId,1);assert.equal(f.rows.get('sgmUsers/b').activeDeskId,2);
 assert.deepEqual(f.rows.get('sgmReportTracking/a').entries,[]);assert.equal(f.rows.get('sgmReportTracking/b').entries[0].until,start+mins(47));
 assert.equal(f.rows.get('sgmReportReviews/'+r.eventId).reviewerRole,'leader');
 await assert.rejects(f.review(r.eventId,'false'),/güncellendi/);
 // A subsequent incoming accepted report triggers C on the false reporter.
 f.at(start+mins(3));const next=await report(f,'c','b',2);assert.equal(next.immediate,true);assert.equal(f.rows.get('sgmDesks/2').occupant,null);assert.equal(f.rows.get('sgmDesks/1').occupant,'a');
});
test('second proven false report triggers C; undo reverses only safe penalty fields, never restores ownership',async()=>{
 const f=fixture();const r=await report(f);f.at(start+mins(1));await f.review(r.eventId,'false');
 f.at(start+mins(2));const r2=await report(f,'b','c',3);f.at(start+mins(3));await f.review(r2.eventId,'false');
 assert.equal(f.rows.get('sgmUsers/b').activeDeskId,null);assert.equal(f.rows.get('sgmDesks/2').occupant,null);assert.equal(f.rows.get('sgmDesks/3').occupant,'c');
 const current=await f.review(r2.eventId,'undo',2);assert.equal(current.reversed,true);assert.equal(f.rows.get('sgmUsers/b').strikes,0);
 assert.equal(f.rows.get('sgmUsers/b').activeDeskId,null);assert.equal(f.rows.get('sgmDesks/2').occupant,null);assert.equal(f.rows.get('sgmReportTracking/b').entries.length,1);
});
test('false first report discovered after automatic second drop reverses dependent penalty without retaking desk',async()=>{
 const f=fixture();const first=await report(f);f.at(start+mins(1));await verify(f);f.at(start+mins(2));const second=await report(f,'c');
 f.at(start+mins(3));const r=await f.review(first.eventId,'false');
 assert.equal(r.reversed,true);assert.equal(f.rows.get('sgmUsers/a').strikes,0);assert.equal(f.rows.get('sgmUsers/a').activeDeskId,null);assert.equal(f.rows.get('sgmReportReviews/'+second.eventId).penaltyReversed,true);
});
test('false decision after timeout reverses own penalty safely; new unrelated restriction is not overwritten',async()=>{
 const f=fixture(),r=await report(f);f.at(start+mins(5));await f.actions.expireDesk(1);assert.equal(f.rows.get('sgmUsers/a').strikes,1);
 f.at(start+mins(6));const result=await f.review(r.eventId,'false');assert.equal(result.reversed,true);assert.equal(f.rows.get('sgmUsers/a').strikes,0);
 const g=fixture(),q=await report(g);g.at(start+mins(5));await g.actions.expireDesk(1);g.rows.get('sgmUsers/a').restrictionReason='Unrelated decision';g.rows.get('sgmUsers/a').restrictedUntil=start+mins(600);
 g.at(start+mins(6));const safe=await g.review(q.eventId,'false');assert.equal(safe.needsManual,true);assert.equal(g.rows.get('sgmUsers/a').restrictionReason,'Unrelated decision');
});
test('cancel and freeze do not create new penalties; old untracked reported desk is untouched by new tracking',async()=>{
 const f=fixture(),r=await report(f);f.at(start+mins(1));
 await f.firestore.runTransaction(async tx=>{const d=f.rows.get('sgmDesks/1');await cancelLinkedReport(tx,f.ref,d,start+mins(1));tx.update(f.ref('sgmDesks',1),{status:'occupied',reportEndTime:null,reportIssuedAt:null});});
 assert.equal(f.rows.get('sgmReportReviews/'+r.eventId).status,'cancelled');assert.equal(f.rows.get('sgmReportTracking/a').entries.length,0);
 f.at(start+mins(2));assert.equal((await report(f,'c')).immediate,false);
 const g=fixture();await report(g);g.at(start+mins(1));await verify(g);g.rows.set('sgmConfig/maintenance',{frozen:false,startedAt:start+mins(2)});g.at(start+mins(3));assert.equal((await report(g,'c')).immediate,false);
});
test('settings validation and write only new configuration fields, not users or desks',async()=>{
 const f=fixture();for(const v of [0,-1,241,1.2,'30'])assert.throws(()=>validateSettingsPatch({secondReportTrackingMinutes:v}));
 assert.equal(reportTrackingMinutes({}),30);
 await updateSystemSettings({patch:{secondReportTrackingMinutes:35,falseReportTrackingMinutes:45},collection:f.collection,runTransaction:f.firestore.runTransaction});
 assert.deepEqual(f.writes.map(w=>w.key),['sgmConfig/settings']);
});
function comparisonFixture(){
 const users=[person('matched',null,'12345678'),person('missing',null,'23456789'),person('active',2,'34567890'),{...person('manual',null,'45678901'),formGateEnabled:false},{...person('verified',null,'56789012'),registrationFormStatus:'verified'},{...person('new',null,'67890123'),createdAt:start-mins(5)},person('pending',null,'78901234'),{...person('old',null,'89012345'),formGateEnabled:undefined},{...person('leader',null,'11111111'),role:'leader'},{...person('admin',null,'22222222'),role:'admin'},person('invalid',null,'bad-code')];
 const init=Object.fromEntries(users.map(u=>['sgmUsers/'+u.id,u]));for(let i=1;i<=35;i++)init['sgmDesks/'+i]=desk(i,i===2?'active':null);init['sgmDesks/4'].pendingOccupant='pending';return fake(init);
}
test('comparison exact match, duplicate codes, form-only and safety categories',async()=>{
 const f=comparisonFixture(),r=await previewCodeComparison(f.collection,{codes:['12345678','12345678','99999999']},'admin',()=>start);
 assert.equal(r.duplicates,1);assert.equal(r.counts.matched,1);assert.deepEqual(r.onlyForm,['99999999']);assert.equal(r.rows.filter(x=>!x.matched&&!x.protection).length,8);
 assert.equal(r.rows.find(x=>x.id==='manual').manual,true);assert.equal(r.rows.find(x=>x.id==='pending').active,true);assert.equal(r.rows.find(x=>x.id==='pending').protection,'');
 assert.equal(r.rows.find(x=>x.id==='verified').protection,'');assert.ok(r.rows.find(x=>x.id==='verified').warnings.length);assert.ok(r.rows.find(x=>x.id==='leader').protection);assert.ok(!('pin' in r.rows[0]));
 assert.deepEqual(f.writes.map(w=>w.key),['sgmCodeComparisonRuns/'+r.id]);
});
test('deletion is backed up atomically with marker and touches no desk or unrelated user',async()=>{
 const f=comparisonFixture();const snapshot=structuredClone(f.rows.get('sgmUsers/missing')),other=structuredClone(f.rows.get('sgmUsers/active'));
 const r=await previewCodeComparison(f.collection,{codes:['12345678']},'admin',()=>start);
 const a=await applyCodeComparison(f.collection,{runId:r.id,operation:'delete',ids:['missing'],confirmation:'TAM FORM LISTESI'},'admin',()=>start+1);
 assert.equal(a.results[0].ok,true);assert.ok(!f.rows.has('sgmUsers/missing'));assert.deepEqual(f.rows.get('sgmUsers/active'),other);
 assert.deepEqual(f.rows.get('sgmCodeComparisonBackups/'+r.id+'-missing').user,snapshot);assert.ok(f.rows.has('sgmDeletedUsers/missing'));
 assert.ok(!f.writes.some(w=>w.key.startsWith('sgmDesks/')));
 assert.deepEqual((await comparisonBackup(f.collection,{runId:r.id},'admin2')).users,[snapshot]);
 assert.equal((await comparisonBackup(f.collection,{},'admin2')).backups[0].count,1);
});
const compare=(f,codes=['12345678'])=>previewCodeComparison(f.collection,{codes},'admin',()=>start);
const apply=(f,r,ids,extra={})=>applyCodeComparison(f.collection,{runId:r.id,operation:'delete',ids,confirmation:'TAM FORM LISTESI',...extra},'admin',()=>start+1);
const ack=ids=>({activeConfirmation:'AKTIF OTURUMLARI ONAYLIYORUM',activeConfirmedIds:ids});
test('empty/no-match lists and matched or privileged accounts cannot be deleted',async()=>{
 const f=comparisonFixture();await assert.rejects(compare(f,[]),/boş/);
 const wrong=await compare(f,['99999999']);await assert.rejects(apply(f,wrong,['missing']),/geçersiz/);
 const r=await compare(f);
 for(const id of ['matched','leader','admin'])await assert.rejects(apply(f,r,[id]),/güvenli/);
 assert.equal(r.counts.active,2);assert.equal(r.counts.protected,2);
});
test('manual, verified, new, old and invalid-code students absent from form can be selected and deleted',async()=>{
 const f=comparisonFixture(),r=await compare(f);
 const ids=['manual','verified','new','old','invalid'];
 const a=await apply(f,r,ids);
 assert.equal(a.results.length,ids.length);assert.ok(a.results.every(x=>x.ok));
 for(const id of ids){assert.ok(!f.rows.has('sgmUsers/'+id));assert.ok(f.rows.has('sgmDeletedUsers/'+id));}
 assert.ok(f.rows.has('sgmUsers/active'));assert.ok(f.rows.has('sgmUsers/leader'));assert.ok(f.rows.has('sgmUsers/matched'));
});
test('active and reservation warnings require explicit acknowledgement; after confirmation release only selected links',async()=>{
 const f=comparisonFixture();
 f.rows.set('sgmDesks/3',{...desk(3,'matched')});
 f.rows.set('sgmDesks/2',{...f.rows.get('sgmDesks/2'),status:'on_break',breakEndTime:start+mins(10),breakSessionId:'active-mola'});
 f.rows.get('sgmUsers/active').lastBreakSession={id:'active-mola',status:'active',deskId:2};
 f.rows.get('sgmDesks/4').pendingDeskDeadline=start+mins(5);
 f.rows.get('sgmDesks/4').pendingDeviceId='test';
 const before=structuredClone(f.rows.get('sgmUsers/active')),other=structuredClone(f.rows.get('sgmDesks/3'));
 const r=await compare(f);
 const no=await apply(f,r,['active','pending']);assert.ok(no.results.every(x=>x.confirmationRequired&&!x.ok));
 assert.ok(f.rows.has('sgmUsers/active'));assert.ok(!f.rows.has('sgmDeletedUsers/active'));
 const yes=await apply(f,r,['active','pending'],ack(['active','pending']));
 assert.ok(yes.results.every(x=>x.ok));assert.equal(f.rows.get('sgmDesks/2').occupant,null);assert.equal(f.rows.get('sgmDesks/2').breakEndTime,null);
 assert.equal(f.rows.get('sgmDesks/4').pendingOccupant,null);assert.equal(f.rows.get('sgmDesks/4').pendingDeskDeadline,null);
 assert.equal(f.rows.get('sgmDesks/2').qrCode,'QR-2');assert.equal(f.rows.get('sgmDesks/4').qrCode,'QR-4');assert.deepEqual(f.rows.get('sgmDesks/3'),other);
 const original=f.rows.get('sgmCodeComparisonBackups/'+r.id+'-active').user;assert.deepEqual(original,before);
 const recovered=(await comparisonBackup(f.collection,{runId:r.id},'admin')).users.find(u=>u.id==='active');
 assert.equal(recovered.activeDeskId,null);assert.equal(recovered.lastBreakSession.status,'cancelled');
});
test('reservation or new session created after preview needs a new warning and explicit confirmation',async()=>{
 const f=comparisonFixture(),r=await compare(f);
 f.rows.get('sgmDesks/5').pendingOccupant='missing';
 let a=await apply(f,r,['missing'],ack(['missing']));assert.equal(a.results[0].confirmationRequired,true);
 f.rows.get('sgmDesks/2').sessionStartTime=start+1;
 a=await apply(f,r,['active'],ack(['active']));assert.equal(a.results[0].confirmationRequired,true);
 const fresh=await compare(f);a=await apply(f,fresh,['missing','active'],ack(['missing','active']));
 assert.ok(a.results.every(x=>x.ok));
});
test('preserve independently reserved seat, shared guest break and guest session when selected owner deleted',async()=>{
 const f=comparisonFixture();
 f.rows.get('sgmUsers/matched').activeDeskId=2;f.rows.get('sgmUsers/matched').activeDeskRole='guest';
 f.rows.get('sgmUsers/matched').lastBreakSession={id:'guest-break',status:'active',startedAt:start-mins(3),type:'short'};
 Object.assign(f.rows.get('sgmDesks/2'),{guestOccupant:'matched',guestSessionStartTime:start-mins(10),guestBreakEndTime:start+mins(12),pendingOccupant:'pending',pendingDeskDeadline:start+mins(5),pendingDeviceId:'pending-device'});
 const old=structuredClone(f.rows.get('sgmUsers/matched')),r=await compare(f);
 const a=await apply(f,r,['active'],ack(['active']));assert.equal(a.results[0].ok,true);
 const d=f.rows.get('sgmDesks/2');assert.equal(d.occupant,'matched');assert.equal(d.guestOccupant,null);assert.equal(d.status,'on_break');assert.equal(d.breakEndTime,start+mins(12));assert.equal(d.sessionStartTime,start-mins(10));assert.equal(d.breakSessionId,'guest-break');assert.equal(d.pendingOccupant,'pending');assert.equal(d.pendingDeskDeadline,start+mins(5));assert.equal(d.qrCode,'QR-2');
 assert.deepEqual(f.rows.get('sgmUsers/matched'),{...old,activeDeskRole:'owner'});
});
test('deleting only guest does not alter existing owner; deleting both clears both',async()=>{
 for(const both of [false,true]){
  const f=comparisonFixture();Object.assign(f.rows.get('sgmDesks/2'),{guestOccupant:'missing',guestSessionStartTime:start-mins(10),guestBreakEndTime:start+mins(5)});
  Object.assign(f.rows.get('sgmUsers/missing'),{activeDeskId:2,activeDeskRole:'guest'});
  const old=structuredClone(f.rows.get('sgmUsers/active')),r=await compare(f),ids=both?['active','missing']:['missing'];
  const a=await apply(f,r,ids,ack(ids));assert.ok(a.results.every(x=>x.ok));const d=f.rows.get('sgmDesks/2');
  assert.equal(d.guestOccupant,null);assert.equal(d.occupant,both?null:'active');assert.equal(d.qrCode,'QR-2');if(!both)assert.deepEqual(f.rows.get('sgmUsers/active'),old);
 }
});
test('only actual desk owners are cleared; stale user pointer must not affect someone else',async()=>{
 const f=comparisonFixture();f.rows.get('sgmUsers/missing').activeDeskId=2;
 const old=structuredClone(f.rows.get('sgmDesks/2')),r=await compare(f);
 const a=await apply(f,r,['missing'],ack(['missing']));assert.equal(a.results[0].ok,true);
 assert.deepEqual(f.rows.get('sgmDesks/2'),old);
});
test('form verification after preview is not protection; missing desk data still stops mutations',async()=>{
 const f=comparisonFixture(),r=await compare(f);
 f.rows.get('sgmUsers/missing').registrationFormStatus='verified';
 const a=await apply(f,r,['missing'],{operation:'restrict'});assert.equal(a.results[0].ok,true);assert.equal(f.rows.get('sgmUsers/missing').blocked,true);
 f.rows.delete('sgmDesks/35');await assert.rejects(apply(f,r,['missing']),/35 masa/);
});
test('active restriction needs acknowledgement but does not directly release the seat',async()=>{
 const f=comparisonFixture(),r=await compare(f),d=structuredClone(f.rows.get('sgmDesks/2'));
 const no=await apply(f,r,['active'],{operation:'restrict'});assert.equal(no.results[0].confirmationRequired,true);
 const yes=await apply(f,r,['active'],{operation:'restrict',...ack(['active'])});assert.equal(yes.results[0].ok,true);
 assert.equal(f.rows.get('sgmUsers/active').blocked,true);assert.deepEqual(f.rows.get('sgmDesks/2'),d);
});
test('paste and CSV only accept explicit code column, reject empty and malformed rows',()=>{
 assert.deepEqual(parseCodeText('12345678\n 23456789\n12345678'),['12345678','23456789','12345678']);
 assert.deepEqual(parseCodeText('Ad;GM Özel Kod;Telefon\nAli;12345678;23456789'),['12345678']);
 assert.deepEqual(parseCodeText('Ad,GM Özel Kod,Telefon\n"Ad, soyad",12345678,23456789'),['12345678']);
 for(const v of ['', '1234567','Ad;Telefon\nAli;12345678','Ad;GM Özel Kod\nAli;','12345678\nnot-a-code'])assert.throws(()=>parseCodeText(v));
});
test('filtered logs match exact desk, GM code and type, include old records and exclude deletion marker',async()=>{
 const f=fake({'sgmAudit/a':{time:start,deskId:1,type:'İHBAR',userInfo:'A (GM: 12345678)'},'sgmAudit/b':{time:start-1,deskId:10,type:'İHBAR',userInfo:'A (GM: 12345678)'},'sgmAudit/c':{time:start-2,deskId:1,type:'MOLA',userInfo:'A (GM: 12345678)'},'sgmAudit/d':{time:start-3,deskId:1,type:'İHBAR',userId:'uid'},'sgmAudit/e':{time:start-4,deskId:1,type:'İHBAR',userInfo:'A (GM: 12345678)'},'sgmDeletedRecords/logs-e':{id:'e'},'sgmAuthCodes/12345678':{userId:'uid'},'sgmLogs/l':{time:start-100,deskId:1,type:'İHBAR',userId:'uid'}});
 const input={deskId:'1',gmCode:'12345678',type:'ihbar',from:day,to:day};const a=await filteredLogsPage(f.collection,input);assert.deepEqual(a.rows.map(x=>x.id),['a','d']);
 const b=await filteredLogsPage(f.collection,{...input,bucket:'legacy'});assert.deepEqual(b.rows.map(x=>x.id),['l']);assert.ok(!logMatches({deskId:10},{deskId:1}));assert.equal(f.writes.length,0);
});
test('UI, role API and rules wiring; original gesture controls preserved',()=>{
 const read=p=>readFileSync(new URL(p,import.meta.url),'utf8');
 assert.match(read('../api/admin-maintenance.js'),/if\(isLeaderAction\) leader=await requireLeader\(decoded\)/);
 assert.match(read('../api/admin-maintenance.js'),/else await requireActiveAdmin\(decoded\)/);
 for(const name of ['sgmReportTracking','sgmReportReviews','sgmCodeComparisonRuns','sgmCodeComparisonBackups'])assert.ok(read('../firestore.rules').includes("'"+name+"'"));
 assert.match(read('../App.jsx'),/<CodeComparisonPanel call=\{runAdminMaintenance\}/);assert.match(read('../src/leader-ui.jsx'),/<ReportReviewPanel leader/);
 assert.doesNotMatch(read('../src/kroki-viewport.jsx'),/İki parmakla yakınlaştırın/);assert.match(read('../src/kroki-viewport.jsx'),/Tamamını Gör/);
});

test('undo false-report transfer also reverses a later solely dependent received penalty without restoring seat',async()=>{
 const f=fixture(),first=await report(f);f.at(start+mins(1));await f.review(first.eventId,'false');f.at(start+mins(2));const second=await report(f,'c','b',2);
 assert.equal(second.immediate,true);f.at(start+mins(3));const r=await f.review(first.eventId,'undo',2);
 assert.equal(r.reversed,true);assert.equal(f.rows.get('sgmUsers/b').strikes,0);assert.equal(f.rows.get('sgmUsers/b').activeDeskId,null);assert.equal(f.rows.get('sgmReportReviews/'+second.eventId).penaltyReversed,true);
});
test('undo first false transfer reverses later solely dependent false-report penalty',async()=>{
 const f=fixture(),first=await report(f);f.at(start+mins(1));await f.review(first.eventId,'false');f.at(start+mins(2));const second=await report(f,'b','c',3);
 f.at(start+mins(3));await f.review(second.eventId,'false');f.at(start+mins(4));const r=await f.review(first.eventId,'undo',2);
 assert.equal(r.reversed,true);assert.equal(f.rows.get('sgmUsers/b').strikes,0);assert.equal(f.rows.get('sgmReportReviews/'+second.eventId).transferPenaltyReversed,true);
});

test('tracking is per account, survives a move to a different desk without reclaiming old seat',async()=>{
 const f=fixture();await report(f);f.at(start+mins(1));await verify(f);
 f.rows.set('sgmDesks/1',desk(1,'d'));f.rows.get('sgmUsers/d').activeDeskId=1;
 f.rows.set('sgmDesks/4',desk(4,'a'));f.rows.get('sgmUsers/a').activeDeskId=4;
 f.at(start+mins(10));const r=await report(f,'c','a',4);
 assert.equal(r.immediate,true);assert.equal(f.rows.get('sgmDesks/4').occupant,null);assert.equal(f.rows.get('sgmDesks/1').occupant,'d');assert.equal(f.rows.get('sgmUsers/d').activeDeskId,1);
});
test('late false report before new desk session does not clear the current occupant',async()=>{
 const f=fixture(),r=await report(f);f.at(start+mins(1));
 f.rows.set('sgmDesks/1',{...desk(1,'d'),sessionStartTime:start+mins(1)});f.rows.get('sgmUsers/d').activeDeskId=1;
 f.rows.set('sgmDesks/4',desk(4,'a'));f.rows.get('sgmUsers/a').activeDeskId=4;
 const old=structuredClone(f.rows.get('sgmDesks/1'));f.at(start+mins(2));await f.review(r.eventId,'false');
 assert.deepEqual(f.rows.get('sgmDesks/1'),old);assert.equal(f.rows.get('sgmUsers/a').activeDeskId,4);assert.equal(f.rows.get('sgmDesks/4').occupant,'a');
});

test('legacy report screen cannot silently apply second report and claim a five-minute grace',async()=>{
 const f=fixture();await report(f);f.at(start+mins(1));await verify(f);f.at(start+mins(2));
 const count=f.writes.length;
 await assert.rejects(f.actions.reportDesk({userId:'c',deskId:1,targetUserId:'a',supportsImmediate:false}),/İkinci ihbar henüz uygulanmadı/);
 assert.equal(f.writes.length,count);assert.equal(f.rows.get('sgmDesks/1').occupant,'a');assert.equal(f.rows.get('sgmUsers/a').strikes,0);
 const result=await f.actions.reportDesk({userId:'c',deskId:1,targetUserId:'a',supportsImmediate:true});
 assert.equal(result.immediate,true);assert.equal(f.rows.get('sgmDesks/1').occupant,null);
});
test('first report from legacy screen preserves normal five-minute warning',async()=>{
 const f=fixture(),r=await f.actions.reportDesk({userId:'b',deskId:1,targetUserId:'a',supportsImmediate:false});
 assert.equal(r.immediate,false);assert.equal(r.waitMinutes,5);assert.equal(r.desk.status,'reported');
});
