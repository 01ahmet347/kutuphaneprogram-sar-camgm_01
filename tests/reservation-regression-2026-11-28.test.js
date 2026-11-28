import test from 'node:test';
import assert from 'node:assert/strict';
import { createCloudActions } from '../src/cloud-transactions.js';
import { isIstanbulAfterClose, lastConfiguredClosingAt } from '../src/closing-visibility.js';
import { reservationSelection } from '../src/reservation-clock.js';
import { createStudentDeskHandler } from '../server/student-desk.js';

const start = Date.parse('2026-11-28T20:00:00Z'); // 23:00 Istanbul
const response = () => ({ setHeader(){}, status(code){this.code=code;return this;}, json(body){this.body=body;return this;} });
function fixture(deskId) {
  let at=start;
  const rows=new Map([
    ['sgmUsers/u1',{id:'u1',pin:'12345678',specialCode:'87654321',activeDeskId:null,pendingDeskId:null,pendingDeskDeadline:null,breaks:{short:4,long:1,hourly:0},breaksResetDate:'2026-11-28',violationsResetDate:'2026-11-28',strikes:0}],
    [`sgmDesks/${deskId}`,{id:deskId,status:'available',occupant:null,pendingOccupant:null,pendingDeskDeadline:null,qrCode:`QR-${deskId}-original`}]
  ]);
  const actions=createCloudActions({db:{},ref:(bucket,id)=>`${bucket}/${id}`,now:()=>at,dayKey:()=> '2026-11-28',settings:()=>({}),isRestricted:()=>false,lostDeskToday:()=>false,applyViolationPolicy:()=>({}),runTransaction:async(_,fn)=>{
    const writes=[];const result=await fn({async get(key){return {exists:()=>rows.has(key),data:()=>structuredClone(rows.get(key))};},set(key,value){writes.push([key,structuredClone(value)]);}});for(const [k,v] of writes)rows.set(k,v);return result;
  }});
  return {rows,actions,setAt:value=>{at=value;},input:{userId:'u1',deskId,deviceId:'device',qrCode:`QR-${deskId}-original`}};
}
test('overnight opening stays open at 23:00 and 01:59; closes at 02:00',()=>{
  assert.equal(isIstanbulAfterClose(start,'02:00','07:00'),false);
  assert.equal(isIstanbulAfterClose(Date.parse('2026-11-28T22:59:00Z'),'02:00','07:00'),false);
  assert.equal(isIstanbulAfterClose(Date.parse('2026-11-28T23:00:00Z'),'02:00','07:00'),true);
  assert.equal(isIstanbulAfterClose(start,'00:00','07:00'),false);
  assert.equal(isIstanbulAfterClose(start,'00:00','00:00'),false);
  assert.equal(lastConfiguredClosingAt(start,'02:00'),Date.parse('2026-11-27T23:00:00Z'));
});
test('stale automatic closing request cannot cancel or leave during server opening hours',async()=>{
  let mutations=0;
  const handler=createStudentDeskHandler({authenticateStudent:async()=> 'u1',createActions:async()=>({closedNow:()=>false,cancel:async()=>{mutations++;},leaveDesk:async()=>{mutations++;}})});
  for(const action of ['cancel','leave']){const res=response();await handler({method:'POST',body:{action,deskId:4,closingOnly:true,expectedDeadline:start+300000}},res);assert.equal(res.code,200);assert.equal(res.body.result,null);}
  assert.equal(mutations,0);
});
test('manual cancel stays available and real closing forwards expected reservation deadline',async()=>{
  const inputs=[];let closed=false;
  const handler=createStudentDeskHandler({authenticateStudent:async()=> 'u1',createActions:async()=>({closedNow:()=>closed,cancel:async args=>{inputs.push(args);return {desk:{id:2},user:{id:'u1'}};}})});
  await handler({method:'POST',body:{action:'cancel',deskId:2}},response());
  closed=true;await handler({method:'POST',body:{action:'cancel',deskId:2,closingOnly:true,expectedDeadline:start+300000}},response());
  assert.deepEqual(inputs,[{userId:'u1',deskId:2},{userId:'u1',deskId:2,closingOnly:true,expectedDeadline:start+300000}]);
});
test('desk 4 reservation is preserved at 4:59 and can still be claimed',async()=>{
  const f=fixture(4);const r=await f.actions.reserve(f.input);assert.equal(r.deadline,start+300000);assert.equal(r.at,start);
  f.setAt(start+299999);assert.equal(await f.actions.expireDesk(4),null);
  assert.deepEqual(reservationSelection(f.rows.get('sgmUsers/u1'),[f.rows.get('sgmDesks/4')],start+299999),{deskId:4,deadline:r.deadline});
  const claimed=await f.actions.claim(f.input);assert.equal(claimed.desk.status,'occupied');assert.equal(claimed.user.activeDeskId,4);assert.equal(claimed.desk.qrCode,'QR-4-original');assert.equal(claimed.user.pin,'12345678');assert.equal(claimed.user.breaks.short,4);
});
test('desk 2 expires only at 5:00 without violation, preserving credentials and QR',async()=>{
  const f=fixture(2);await f.actions.reserve(f.input);f.setAt(start+299999);assert.equal(await f.actions.expireDesk(2),null);
  f.setAt(start+300000);await assert.rejects(f.actions.claim(f.input),/sona ermiş/);const r=await f.actions.expireDesk(2);assert.equal(r.mode,'reservation');assert.equal(r.desk.pendingOccupant,null);assert.equal(r.user.pendingDeskId,null);assert.equal(r.user.strikes,0);assert.equal(r.user.pin,'12345678');assert.equal(r.desk.qrCode,'QR-2-original');assert.equal(f.rows.has('sgmViolations'),false);assert.ok(![...f.rows.keys()].some(key=>key.startsWith('sgmViolations/')));
});
test('missing reservation link is not reported as elapsed time',async()=>{
  const f=fixture(2);await f.actions.reserve(f.input);f.rows.set('sgmUsers/u1',{...f.rows.get('sgmUsers/u1'),pendingDeskId:null});
  await assert.rejects(f.actions.claim(f.input),/bulunamadı veya iptal/);
  assert.equal(reservationSelection(f.rows.get('sgmUsers/u1'),[f.rows.get('sgmDesks/2')],start),null);
});
