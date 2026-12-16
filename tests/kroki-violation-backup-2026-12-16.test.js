import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {mapBounds,fitView,zoomAround,constrainView} from '../src/kroki-viewport.js';
import {issueManualViolation} from '../server/manual-violation.js';
import {backupReminderDue,normalizeAdminPreferences,PANEL_BACKUP_COLLECTIONS} from '../src/admin-preferences.js';
import {validateAdminPreferences,manageAdminPreferences} from '../server/admin-preferences.js';
const at=Date.parse('2026-12-16T11:00:00Z');
const day=86400000;
const src=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
function fixture(userPatch={}){
  const map=new Map(Object.entries({
    'sgmUsers/u':{name:'Test Öğrenci',specialCode:'12345678',pin:'87654321',activeDeskId:1,activeDeskRole:'owner',breaks:{short:3,long:1},strikes:0,violationsResetDate:'2026-12-16',violationHistory:[],...userPatch},
    'sgmUsers/other':{name:'Other',activeDeskId:2,breaks:{short:0},strikes:1},
    'sgmDesks/1':{occupant:'u',status:'on_break',breakEndTime:at+50000,qrCode:'A'},
    'sgmDesks/2':{occupant:'other',status:'occupied',sessionStartTime:at-60000,qrCode:'B'},
    'sgmConfig/maintenance':{frozen:false},
  }));
  const writes=[];
  const snap=k=>({exists:map.has(k),data:()=>structuredClone(map.get(k))});
  const runTransaction=async fn=>{
    const queue=[];
    const result=await fn({
      get:async r=>{assert.equal(queue.length,0);return snap(r.key);},
      set:(r,v,o)=>queue.push({key:r.key,value:v,merge:o?.merge}),
      create:(r,v)=>{if(map.has(r.key))throw new Error('exists');queue.push({key:r.key,value:v});},
    });
    for(const w of queue){map.set(w.key,structuredClone(w.merge?{...map.get(w.key),...w.value}:w.value));writes.push(w);}
    return result;
  };
  const collection=n=>({doc:id=>({key:n+'/'+id,firestore:{runTransaction},get:async()=>snap(n+'/'+id)})});
  const issue=(input={userId:'u',requestId:'1234567890abcdef',reason:'Haksız ihbar kontrol edildi.'},actorId='admin')=>issueManualViolation({collection,input,actorId,now:()=>at,runTransaction});
  return {map,writes,collection,issue};
}
test('map initial fit includes both edges and chair extents; zoom and pan stay bounded at mobile/desktop sizes',()=>{
  const elements=[{type:'desk',x:5,y:10,w:75,h:65,chair:'left'},{type:'desk',x:800,y:875,w:75,h:88,chair:'right'}];
  const before=structuredClone(elements),b=mapBounds(elements);
  assert.ok(b.x<5&&b.y<10&&b.x+b.width>875&&b.y+b.height>963);
  for(const s of [{width:310,height:410},{width:1024,height:750}]){
    const v=fitView(b,s);assert.ok(v.x>=0&&v.y>=0);assert.ok(v.x+b.width*v.scale<=s.width+0.001);assert.ok(v.y+b.height*v.scale<=s.height+0.001);
    const center={x:s.width/2,y:s.height/2},z=zoomAround(v,center,center,v.scale*3,b,s);
    assert.ok(z.scale>v.scale);const moved=constrainView({...z,x:-99999,y:99999},b,s);
    assert.ok(moved.x>=Math.min(0,s.width-b.width*z.scale)-.001);assert.ok(moved.y<=Math.max(0,(s.height-b.height*z.scale)/2)+.001);
    assert.deepEqual(fitView(b,s),v);
  }
  assert.deepEqual(elements,before);
});
test('pinch around a point preserves its world coordinate when not clamped',()=>{
  const b={x:0,y:0,width:900,height:1000},s={width:320,height:500};
  const view={scale:1,x:-200,y:-200},a={x:100,y:150},z=zoomAround(view,a,a,1.5,b,s);
  assert.equal((a.x-view.x)/view.scale,(a.x-z.x)/z.scale);
  assert.equal((a.y-view.y)/view.scale,(a.y-z.y)/z.scale);
});
test('manual violation atomically persists reason, audit, archive and private notice without changing active sessions',async()=>{
  const f=fixture();const other=f.map.get('sgmUsers/other'),desk1=f.map.get('sgmDesks/1'),desk2=f.map.get('sgmDesks/2');
  const result=await f.issue();
  assert.equal(result.notice.reason,'Haksız ihbar kontrol edildi.');assert.equal(f.map.get('sgmUsers/u').strikes,1);
  assert.deepEqual(f.map.get('sgmUsers/u').breaks,{short:3,long:1});assert.equal(f.map.get('sgmUsers/u').activeDeskId,1);
  assert.deepEqual(f.map.get('sgmDesks/1'),desk1);assert.deepEqual(f.map.get('sgmDesks/2'),desk2);assert.deepEqual(f.map.get('sgmUsers/other'),other);
  assert.equal(f.map.get('sgmUsers/u').pin,'87654321');assert.equal(f.map.get('sgmUsers/u').reportDeskWaitUntil,undefined);
  assert.deepEqual(f.writes.map(w=>w.key),['sgmUsers/u','sgmAudit/'+result.id,'sgmViolations/VIOL-'+result.id,'sgmViolationNotices/'+result.id]);
  assert.equal(f.map.get('sgmAudit/'+result.id).actorFirebaseUid,'admin');
  assert.equal(f.map.get('sgmViolations/VIOL-'+result.id).reason,result.notice.reason);
  const again=await f.issue();assert.equal(again.alreadyApplied,true);assert.equal(f.writes.length,4);
});
test('existing weekly rule remains independent; manual reason does not apply desk timeout penalty',async()=>{
  const f=fixture({violationHistory:[at-day],strikes:1,reportDeskWaitUntil:at+60000,lostDeskIds:[1],deskReclaimAllowedAt:at+123});
  await f.issue();
  const u=f.map.get('sgmUsers/u');assert.equal(u.strikes,2);assert.equal(u.restrictedUntil,at+7*day);assert.equal(u.reportDeskWaitUntil,at+60000);assert.deepEqual(u.lostDeskIds,[1]);assert.equal(u.deskReclaimAllowedAt,at+123);
});
test('invalid, deleted, or frozen transactions do not write',async()=>{
  for(const situation of ['empty','deleted','frozen']){
    const f=fixture();
    if(situation==='deleted')f.map.set('sgmDeletedUsers/u',{id:'u'});
    if(situation==='frozen')f.map.set('sgmConfig/maintenance',{frozen:true});
    await assert.rejects(f.issue({userId:'u',requestId:'1234567890abcdef',reason:situation==='empty'?'   ':'valid reason'}));
    assert.equal(f.writes.length,0);
  }
});
test('retry with changed recipient or reason cannot generate a second violation',async()=>{
 const f=fixture();await f.issue();await assert.rejects(f.issue({userId:'other',requestId:'1234567890abcdef',reason:'Haksız ihbar kontrol edildi.'}));await assert.rejects(f.issue({userId:'u',requestId:'1234567890abcdef',reason:'Changed reason'}));assert.equal(f.writes.length,4);
});
test('backup reminder defaults to weekly, can be disabled or rescheduled, and confirms without changing other records',async()=>{
  assert.equal(backupReminderDue({},at),true);
  assert.equal(backupReminderDue({lastBackupConfirmedAt:at},at+7*day-1),false);
  assert.equal(backupReminderDue({lastBackupConfirmedAt:at},at+7*day),true);
  assert.equal(backupReminderDue({backupReminderEnabled:false},at),false);
  assert.equal(backupReminderDue({backupIntervalDays:3,lastBackupConfirmedAt:at},at+3*day),true);
  const f=fixture(),prefs=normalizeAdminPreferences({backupIntervalDays:5});
  await manageAdminPreferences({collection:f.collection,action:'admin_preferences_save',input:prefs,actorId:'admin',now:()=>at});
  const next=await manageAdminPreferences({collection:f.collection,action:'admin_preferences_confirm_backup',actorId:'admin',now:()=>at});
  assert.equal(next.lastBackupConfirmedAt,at);assert.equal(next.backupIntervalDays,5);
  assert.ok(f.writes.every(w=>w.key==='sgmAdminPreferences/preferences'));
  assert.throws(()=>validateAdminPreferences({...prefs,backupIntervalDays:0}));
  assert.throws(()=>validateAdminPreferences({...prefs,backupReminderText:'  '}));
  assert.ok(PANEL_BACKUP_COLLECTIONS.includes('sgmUsers')&&PANEL_BACKUP_COLLECTIONS.includes('sgmDesks')&&PANEL_BACKUP_COLLECTIONS.includes('sgmViolationNotices'));
});
test('client and API paths retain private notice and admin-only preferences boundaries',()=>{
  const rules=src('firestore.rules'),api=src('api/admin-maintenance.js'),app=src('App.jsx'),ui=src('src/admin-safety-ui.jsx');
  assert.match(rules,/sgmViolationNotices\/\{id\}[\s\S]*?allow read: if isAdminFor\(appId\) \|\| isStudent\(resource.data.userId\);[\s\S]*?allow write: if false/);
  assert.match(rules,/'sgmViolationNotices', 'sgmAdminPreferences'/);
  assert.match(api,/else await requireActiveAdmin\(decoded\)/);
  assert.match(app,/KrokiViewport elements=\{visibleLayoutElements\}/);
  assert.match(app,/StudentViolationNotices key=/);
  assert.match(app,/LeaderLiveMap/);
  assert.match(ui,/where\('userId','==',userId\)/);
  assert.match(ui,/getDocsFromServer/);
});

test('old admin counter editor cannot overwrite a newer manual violation',async()=>{
  const {updateAdminAccount}=await import('../server/user-approval.js');
  const f=fixture();
  await f.issue();
  // Existing correction workflow stays available, but new clients send a compare-and-set guard.
  const userRef=f.collection('sgmUsers').doc('u');
  await assert.rejects(updateAdminAccount({id:'u',patch:{strikes:3},expectedStrikes:0,collection:f.collection,runTransaction:userRef.firestore.runTransaction}),/İhlal sayısı başka bir işlemle değişti/);
  assert.equal(f.map.get('sgmUsers/u').strikes,1);
  await updateAdminAccount({id:'u',patch:{strikes:2},expectedStrikes:1,collection:f.collection,runTransaction:userRef.firestore.runTransaction});
  assert.equal(f.map.get('sgmUsers/u').strikes,2);
});
test('registration warning is independently editable and cannot alter student or desk records',async()=>{
  const code=src('server/library-content.js').replace(/^import .*;$/m,'const dataCollection=()=>{throw Error("use test collection")};');
  const {libraryContent,manageLibraryContent}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
  const f=fixture();
  const ref={get:async()=>({data:()=>f.map.get('sgmLibraryContent/published')}),set:async patch=>{f.map.set('sgmLibraryContent/published',{...f.map.get('sgmLibraryContent/published'),...patch});}};
  const collection=name=>{assert.equal(name,'sgmLibraryContent');return {doc:id=>{assert.equal(id,'published');return ref;}};};
  f.map.set('sgmLibraryContent/published',{guide:'old guide',pdfChunks:3,pdfName:'old.pdf'});
  assert.match((await libraryContent(collection)).registrationWarning,/kısıtlama uygulanacaktır/);
  const u=structuredClone(f.map.get('sgmUsers/u')),d=structuredClone(f.map.get('sgmDesks/1'));
  await manageLibraryContent('admin_content_warning',{registrationWarning:'Yeni uyarı'},collection);
  const published=await libraryContent(collection);assert.equal(published.registrationWarning,'Yeni uyarı');assert.equal(published.pdfName,'old.pdf');assert.equal(published.guide,'old guide');
  await assert.rejects(manageLibraryContent('admin_content_warning',{registrationWarning:' '},collection));
  assert.deepEqual(f.map.get('sgmUsers/u'),u);assert.deepEqual(f.map.get('sgmDesks/1'),d);
});
