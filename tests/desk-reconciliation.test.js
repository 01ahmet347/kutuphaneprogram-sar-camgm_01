import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { userLinkPatch, releasedDeskUserPatch, deskNeedsClosing } from '../server/desk-integrity.js';
import { preventClosedHoursSessionWrites } from '../src/session-write-guard.js';
import { closingDay, istanbulClock, nextDay, previousDay, parseMinutes } from '../src/closing-schedule.js';
import { istanbulDayKey, allowedBreakCount, isHourlyBreakAvailable } from '../src/break-policy.js';

const now = Date.parse('2026-10-15T16:00:00.000Z');
const baseUser = { id: 'u1', pin: '12345678', specialCode: '87654321', strikes: 2, violationHistory: [111], activeDeskId: 9 };

test('a desk marked available cannot leave a user showing active desk 9', () => {
  const patch = userLinkPatch(baseUser, 'u1', new Map([['9', { id: 9, status: 'available', occupant: null }]]), now);
  assert.deepEqual(patch, {
    activeDeskId: null, activeDeskRole: null,
    adminDeskOverrideDeskId: null, adminDeskOverrideSessionStart: null
  });
  const merged = { ...baseUser, ...patch };
  assert.equal(merged.activeDeskId, null);
  assert.equal(merged.pin, baseUser.pin);
  assert.equal(merged.specialCode, baseUser.specialCode);
  assert.equal(merged.strikes, 2);
  assert.deepEqual(merged.violationHistory, [111]);
});

test('valid owner and valid guest keep their active desk; other student does not', () => {
  const desks = new Map([['9', { id: 9, occupant: 'owner', guestOccupant: 'guest' }]]);
  assert.deepEqual(userLinkPatch({ activeDeskId: 9 }, 'owner', desks, now), {});
  assert.deepEqual(userLinkPatch({ activeDeskId: 9 }, 'guest', desks, now), {});
  assert.equal(userLinkPatch({ activeDeskId: 9 }, 'other', desks, now).activeDeskId, null);
});

test('valid reservation is preserved; missing/expired reservations are repaired', () => {
  const desks = new Map([['9', { id: 9, pendingOccupant: 'u1', pendingDeskDeadline: now + 60000 }]]);
  assert.deepEqual(userLinkPatch({ pendingDeskId: 9 }, 'u1', desks, now), {});
  assert.equal(userLinkPatch({ pendingDeskId: 9 }, 'u2', desks, now).pendingDeskId, null);
  assert.equal(userLinkPatch({ pendingDeskId: 13 }, 'u1', desks, now).pendingDeskId, null);
  assert.equal(userLinkPatch({ pendingDeskId: 9 }, 'u1', desks, now + 61000).pendingDeskId, null);
});

test('releasing an already available desk also repairs orphaned users', () => {
  assert.equal(deskNeedsClosing({ status: 'available', occupant: null }), false);
  assert.equal(releasedDeskUserPatch({ ...baseUser, pendingDeskId: 9 }, 9).activeDeskId, null);
  assert.equal(releasedDeskUserPatch({ activeDeskId: 8 }, 9).activeDeskId, undefined);
  assert.equal(deskNeedsClosing({ status: 'occupied', occupant: null }), true);
  assert.equal(deskNeedsClosing({ status: 'disabled', guestOccupant: 'u1' }), true);
});

test('a stale client cannot write active desks or reservations after closing or before opening', () => {
  for (const closedAt of ['2026-10-15T19:05:00Z', '2026-10-16T03:00:00Z']) {
    const desk = preventClosedHoursSessionWrites({ occupant: 'u1', status: 'occupied', qrCode: 'ORIGINAL' }, 'desks', Date.parse(closedAt));
    assert.deepEqual(desk, { qrCode: 'ORIGINAL' });
    const user = preventClosedHoursSessionWrites({ activeDeskId: 9, activeDeskRole: 'owner', name: 'Deneme' }, 'users', Date.parse(closedAt));
    assert.deepEqual(user, { name: 'Deneme' });
    assert.deepEqual(preventClosedHoursSessionWrites({ activeDeskId: null, activeDeskRole: null }, 'users', Date.parse(closedAt)), { activeDeskId: null, activeDeskRole: null });
  }
  assert.equal(preventClosedHoursSessionWrites({ activeDeskId: 9 }, 'users', Date.parse('2026-10-15T12:00:00Z')).activeDeskId, 9);
});

// Load production closing logic with only the Firebase import replaced. No
// package installation or live Firebase connection is needed for this test.
const source = await readFile(new URL('../server/daily-close.js', import.meta.url), 'utf8');
const stripped = source.replace(/^import [^\n]+;\n/gm, '').replace(/^export \{[^\n]+\} from [^\n]+;\n/gm, '');
const prelude = `
const dataCollection = () => { throw new Error('Pass mock collection'); };
const getIstanbulDayKey = date => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
const deskNeedsClosing = ${deskNeedsClosing.toString()};
const istanbulDayKey = ${istanbulDayKey.toString()};
const istanbulClock = ${istanbulClock.toString()};
const parseMinutes = ${parseMinutes.toString()};
const nextDay = ${nextDay.toString()};
const previousDay = ${previousDay.toString()};
const closingDay = ${closingDay.toString()};
const isHourlyBreakAvailable = ${isHourlyBreakAvailable.toString()};
const allowedBreakCount = ${allowedBreakCount.toString()};
`;
const { closeLibraryDay } = await import('data:text/javascript;base64,' + Buffer.from(prelude + stripped).toString('base64'));

function mockFirestore() {
  const items = new Map();
  const db = {
    runTransaction: async execute => {
      const tx = {
        async get(target) {
          if (target.kind === 'collection') {
            const prefix = `${target.name}/`;
            return { docs: [...items].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => {
              const id = key.slice(prefix.length);
              return { id, ref: { kind: 'doc', key }, data: () => structuredClone(value) };
            }) };
          }
          const value = items.get(target.key);
          return { exists: value !== undefined, data: () => structuredClone(value) };
        },
        set(ref, value, options = {}) {
          items.set(ref.key, structuredClone(options.merge ? { ...items.get(ref.key), ...value } : value));
        },
        create(ref, value) {
          assert.equal(items.has(ref.key), false);
          items.set(ref.key, structuredClone(value));
        }
      };
      return execute(tx);
    }
  };
  const collection = name => ({
    kind: 'collection', name, firestore: db,
    doc(id) { return { kind: 'doc', key: `${name}/${id}`, id }; }
  });
  return { collection, items };
}

test('22:00 server closing clears orphaned users, preserves credentials/QR; rechecks marker', async () => {
  const { items, collection } = mockFirestore();
  items.set('sgmDesks/9', { id: 9, status: 'available', occupant: null, qrCode: 'ORIGINAL' });
  items.set('sgmDesks/14', { id: 14, status: 'occupied', occupant: 'u2', qrCode: 'OTHER' });
  items.set('sgmUsers/u1', { ...baseUser });
  items.set('sgmUsers/u2', { id: 'u2', activeDeskId: 14, pin: '09876543' });
  const at = Date.parse('2026-10-15T19:01:00Z');
  const before = await closeLibraryDay({ collection, at: at - 61000, settings: {openTime:'07:00',closeTime:'22:00'} });
  assert.equal(before.reason, 'before_close');
  const first = await closeLibraryDay({ collection, at, settings: {openTime:'07:00',closeTime:'22:00'} });
  assert.equal(first.deskCount, 1);
  assert.equal(first.userCount, 2);
  assert.equal(items.get('sgmUsers/u1').activeDeskId, null);
  assert.equal(items.get('sgmUsers/u1').pin, '12345678');
  assert.equal(items.get('sgmUsers/u1').strikes, 0);
  assert.deepEqual(items.get('sgmUsers/u1').violationHistory, [111]);
  assert.equal(items.get('sgmDesks/14').qrCode, 'OTHER');
  assert.equal((await closeLibraryDay({ collection, at: at + 1000, settings: {openTime:'07:00',closeTime:'22:00'} })).reason, 'already_closed');
  items.set('sgmUsers/u1', { ...baseUser }); // a late legacy client writes the stale link
  const again = await closeLibraryDay({ collection, at: at + 3000, settings: {openTime:'07:00',closeTime:'22:00'} });
  assert.equal(again.recovered, true);
  assert.equal(again.userCount, 1);
  assert.equal(items.get('sgmUsers/u1').activeDeskId, null);
});

test('normal close ends maintenance and preserves existing credentials and violations',async()=>{
 const {items,collection}=mockFirestore();const at=Date.parse('2026-12-07T19:00:00Z');
 items.set('sgmConfig/maintenance',{frozen:true,startedAt:at-600000,reason:'Temizlik'});items.set('sgmDesks/9',{id:9,status:'occupied',occupant:'u1',qrCode:'OLD-QR'});items.set('sgmUsers/u1',{...baseUser});
 const result=await closeLibraryDay({at,collection,settings:{openTime:'07:00',closeTime:'22:00'}});assert.equal(result.closed,true);assert.equal(items.get('sgmConfig/maintenance').frozen,false);assert.equal(items.get('sgmUsers/u1').pin,baseUser.pin);assert.deepEqual(items.get('sgmUsers/u1').violationHistory,baseUser.violationHistory);assert.equal(items.get('sgmDesks/9').qrCode,'OLD-QR');assert.equal(items.get('sgmDesks/9').occupant,null);
});
test('missed closing is recovered after opening only when still frozen',async()=>{
 const {items,collection}=mockFirestore();const at=Date.parse('2026-12-08T05:00:00Z');items.set('sgmConfig/maintenance',{frozen:true,startedAt:Date.parse('2026-12-07T18:30:00Z')});items.set('sgmDesks/9',{id:9,status:'occupied',occupant:'u1',qrCode:'QR'});items.set('sgmUsers/u1',{...baseUser});const result=await closeLibraryDay({at,collection,settings:{openTime:'07:00',closeTime:'22:00'}});assert.equal(result.day,'2026-12-07');assert.equal(items.get('sgmConfig/maintenance').frozen,false);assert.equal(items.get('sgmUsers/u1').pin,baseUser.pin);
});

test('large closing safely chunks over 500 users; daytime retry leaves new session unchanged',async()=>{
 const {items,collection}=mockFirestore(),at=Date.parse('2026-12-16T19:00:00Z'),settings={openTime:'07:00',closeTime:'22:00'};
 for(let i=0;i<720;i++)items.set(`sgmUsers/u${i}`,{id:`u${i}`,pin:'12345678',specialCode:'87654321',strikes:1,violationHistory:[1],breaks:{short:0,long:0}});
 items.set('sgmDesks/1',{id:1,status:'occupied',occupant:'u0',qrCode:'ORIGINAL'});items.get('sgmUsers/u0').activeDeskId=1;
 const first=await closeLibraryDay({at,collection,settings});assert.equal(first.partial,true);assert.equal(items.get('sgmDesks/1').occupant,null);assert.equal(items.get('sgmUsers/u0').activeDeskId,null);
 assert.equal(items.get('sgmDailyClosures/2026-12-16').status,'partial');
 const second=await closeLibraryDay({at:at+1000,collection,settings});assert.equal(second.partial,false);assert.equal(items.get('sgmDailyClosures/2026-12-16').status,'completed');
 for(let i=0;i<720;i++){const u=items.get(`sgmUsers/u${i}`);assert.equal(u.breaksResetDate,'2026-12-17');assert.equal(u.pin,'12345678');assert.deepEqual(u.violationHistory,[1]);}
 const newDesk={id:1,status:'occupied',occupant:'u2',qrCode:'ORIGINAL',sessionStartTime:Date.parse('2026-12-17T05:00:00Z')};items.set('sgmDesks/1',newDesk);items.get('sgmUsers/u2').activeDeskId=1;
 const before=await closeLibraryDay({at:Date.parse('2026-12-17T05:01:00Z'),collection,settings});assert.equal(before.reason,'before_close');assert.deepEqual(items.get('sgmDesks/1'),newDesk);assert.equal(items.get('sgmUsers/u2').activeDeskId,1);
});
