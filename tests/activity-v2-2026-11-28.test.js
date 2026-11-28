import test from 'node:test';
import assert from 'node:assert/strict';
import { createActivityService } from '../server/activity-module.js';
import { releaseExpiredBreak } from '../server/break-auto-release.js';
import { createCloudActions } from '../src/cloud-transactions.js';
import { verifyFormSignature } from '../server/form-signature.js';
import { createHmac } from 'node:crypto';

const at=Date.parse('2026-11-23T11:00:00.000Z');
const day='2026-11-23';
function fakeFirestore() {
  const rows=new Map([
    ['sgmUsers/u1',{id:'u1',name:'Öğrenci',specialCode:'12345678',activeDeskId:12,
      breaks:{short:5,long:2},breaksResetDate:day,lastActiveTime:at-3600000,violationsResetDate:day}],
    ['sgmDesks/12',{id:12,occupant:'u1',status:'occupied',qrCode:'QR-12-ORIGINAL',sessionStartTime:at-3700000}],
    ['sgmConfig/settings',{shortBreakDuration:15,longBreakDuration:30,breakCooldown:30}]
  ]);
  let clock=at;
  const clone=x=>structuredClone(x);
  const ref=(name,id)=>{
    const r={key:`${name}/${id}`,id:String(id)};
    r.get=async()=>snapshot(r);
    r.create=async data=>{if(rows.has(r.key))throw new Error('duplicate');rows.set(r.key,clone(data));};
    return r;
  };
  const snapshot=r=>({exists:rows.has(r.key),data:()=>clone(rows.get(r.key)),id:r.id,ref:r});
  const firestore={async runTransaction(callback){
    const writes=[];
    const tx={async get(r){return r.query?await r.get():snapshot(r);},
      create(r,v){writes.push(['create',r.key,clone(v)]);},
      update(r,v){writes.push(['update',r.key,clone(v)]);},
      set(r,v,o){writes.push([o?.merge?'update':'set',r.key,clone(v)]);}};
    const result=await callback(tx);
    for(const [type,key,value] of writes){
      if(type==='create'&&rows.has(key))throw new Error('duplicate');
      rows.set(key,type==='update'?{...rows.get(key),...value}:value);
    }
    return result;
  }};
  const docs=(name,filter=()=>true)=>[...rows.entries()]
    .filter(([k,v])=>k.startsWith(name+'/')&&filter(v))
    .map(([k,v])=>({id:k.split('/')[1],ref:ref(name,k.split('/')[1]),data:()=>clone(v)}));
  const collection=name=>({
    firestore,doc:id=>ref(name,id),
    where(field,op,value){return {limit(n){return {query:true,async get(){return {docs:docs(name,v=>v[field]===value).slice(0,n)};}};}};},
    orderBy(field,dir){return {limit(n){return {async get(){return {docs:docs(name).sort((a,b)=>b.data()[field]-a.data()[field]).slice(0,n)};}};}};}
  });
  return {rows,collection,now:()=>clock,setClock:v=>{clock=v;}};
}
const leader={username:'leader-1',name:'Lider 1'};


const minute=60000;
async function setup(extra){
 const f=fakeFirestore();const service=createActivityService({collection:f.collection,now:f.now,dayKey:()=>day,lifecycleEnabled:true});
 const {activity}=await service.create(leader,{title:'Robotik Kodlama',startTime:'14:00'});
 const {application}=await service.apply('u1',{activityId:activity.id});
 await service.decide(leader,{applicationId:application.id},'approve');
 assert.equal(f.rows.get('sgmDesks/12').status,'occupied');
 assert.equal(f.rows.get('sgmUsers/u1').activityUsedDay,undefined);
 await service.start(leader,{activityId:activity.id});
 if(extra)await service.appendBreak('u1',{type:extra});
 return {f,service,activity,application};
}
for(const [duration,extra,remaining] of [[40,'short',15],[60,'long',30],[70,'short',5],[80,'long',10],[100,'long',0],[90,null,0]]){
 test(`V2 ${duration} dakika, ek ${extra}: kalan ${remaining} dakika`,async()=>{
  const {f,service,activity,application}=await setup(extra);
  const before=structuredClone(f.rows.get('sgmUsers/u1'));
  f.setClock(at+duration*minute);
  await service.finish(leader,{activityId:activity.id});
  const d=f.rows.get('sgmDesks/12'),u=f.rows.get('sgmUsers/u1');
  assert.equal(d.breakEndTime-f.now(),(remaining||5)*minute);
  assert.equal(d.breakType,remaining?extra:'activity_return');
  assert.equal(d.qrCode,'QR-12-ORIGINAL');assert.equal(d.occupant,'u1');
  assert.deepEqual(u.breaks,before.breaks);assert.equal(u.mergeCount,before.mergeCount);
  assert.equal(f.rows.get(`sgmActivityApplications/${application.id}`).remainingExtraMs,remaining*minute);
  const state=structuredClone([...f.rows]);await service.finish({role:'admin',uid:'admin'},{activityId:activity.id});assert.deepEqual([...f.rows],state);
 });
}
test('V2 izin: başka lider bitiremez, yönetici bitirebilir; arşiv silmez',async()=>{
 const {f,service,activity}=await setup('short');
 await assert.rejects(service.finish({username:'other'},{activityId:activity.id}),/yetkiniz/);
 f.setClock(at+40*minute);await service.adminRemove({activityId:activity.id,reason:'Test arşivleme'},{role:'admin',uid:'admin'});
 assert.equal(f.rows.get(`sgmActivities/${activity.id}`).status,'removed');assert.equal(f.rows.get('sgmDesks/12').breakEndTime-f.now(),15*minute);
});
test('V2 faaliyet başladıktan sonra başka masa oturumuna dokunmaz',async()=>{
 const {f,service,activity}=await setup(null);
 const replacement={...f.rows.get('sgmDesks/12'),occupant:'other',status:'occupied',breakSessionId:null};f.rows.set('sgmDesks/12',replacement);
 await service.finish(leader,{activityId:activity.id});assert.deepEqual(f.rows.get('sgmDesks/12'),replacement);
});
test('V2 yalnızca yeni oluşturulan faaliyetlerde opt-in',async()=>{
 const f=fakeFirestore(),service=createActivityService({collection:f.collection,now:f.now,dayKey:()=>day,lifecycleEnabled:false});
 const {activity}=await service.create(leader,{title:'Eski akış',startTime:'14:00'});assert.equal(activity.lifecycleVersion,1);
 await assert.rejects(service.start(leader,{activityId:activity.id}),/Eski faaliyet/);
});

function cloud(f){return createCloudActions({db:{},ref:(name,id)=>f.collection(name).doc(String(id)),runTransaction:(_,cb)=>f.collection('sgmDesks').firestore.runTransaction(cb),settings:()=>({shortBreakDuration:15,longBreakDuration:30,breakCooldown:30}),now:f.now,dayKey:()=>day,isRestricted:()=>false,lostDeskToday:()=>false,applyViolationPolicy:()=>({})});}
test('V2 QR dönüşü sadece faaliyet sonrası hemen molaya izin verir',async()=>{
 const {f,service,activity,application}=await setup(null);f.setClock(at+40*minute);await service.finish(leader,{activityId:activity.id});
 const a=cloud(f);await assert.rejects(a.endBreak({userId:'u1',deskId:12,qrCode:'wrong'}),/QR/);
 await a.endBreak({userId:'u1',deskId:12,qrCode:'QR-12-ORIGINAL'});assert.equal(f.rows.get('sgmDesks/12').status,'occupied');assert.equal(f.rows.get(`sgmActivityApplications/${application.id}`).returnedAt,f.now());
 await a.startBreak({userId:'u1',deskId:12,type:'short',requestId:'new-short'});assert.equal(f.rows.get('sgmUsers/u1').breaks.short,4);
});
test('V2 ek mola kullanan öğrenci dönüşte 30 dk çalışır; 10 sn geçiş süresi',async()=>{
 const {f,service,activity}=await setup('short');f.setClock(at+40*minute);await service.finish(leader,{activityId:activity.id});
 f.setClock(at+55*minute+5000);const a=cloud(f);await a.endBreak({userId:'u1',deskId:12,qrCode:'QR-12-ORIGINAL'});await assert.rejects(a.startBreak({userId:'u1',deskId:12,type:'long'}),/aktif çalışma/);
});
test('V2 5 dk dolmadan boşaltılmaz; dolunca ihlalsiz ve QR korunur',async()=>{
 const {f,service,activity,application}=await setup(null);f.setClock(at+80*minute);await service.finish(leader,{activityId:activity.id});
 f.setClock(at+85*minute-1);const opts={deskId:12,collection:f.collection,now:f.now};assert.equal((await releaseExpiredBreak(opts)).released,false);
 f.setClock(at+85*minute);assert.equal((await releaseExpiredBreak(opts)).released,true);const u=f.rows.get('sgmUsers/u1');assert.equal(u.activeDeskId,null);assert.equal(u.deskReclaimAllowedAt,f.now()+30*minute);assert.equal(u.strikes,undefined);assert.equal(f.rows.get('sgmDesks/12').qrCode,'QR-12-ORIGINAL');assert.equal(f.rows.get(`sgmActivityApplications/${application.id}`).releasedAt,f.now());
 assert.equal((await releaseExpiredBreak(opts)).released,false);
});
test('V2 lider bitirmeden süre dolması boşaltma yapmaz',async()=>{
 const {f}=await setup('short');f.setClock(at+100*minute);const result=await releaseExpiredBreak({deskId:12,collection:f.collection,now:f.now});assert.equal(result.released,false);assert.equal(f.rows.get('sgmDesks/12').occupant,'u1');
});
