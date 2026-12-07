import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const rules = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');

test('Firestore rules grant global access only to admin custom claims', () => {
  assert.match(rules, /request\.auth\.token\.adminSessionId is string/);
  assert.match(rules, /function isAdminFor\(appId\)[\s\S]*?request\.auth\.token\.admin == true/);
  assert.match(rules, /match \/artifacts\/\{appId\}\/public\/data\/sgmUsers\/\{userId\}[\s\S]*?allow list: if isAdminFor\(appId\);[\s\S]*?allow update: if isAdminFor\(appId\) && !libraryFrozen\(appId\) && !userSessionMutation\(\) && !userAccountPermissionMutation\(\);/);
  assert.match(rules, /match \/artifacts\/\{appId\}\/public\/data\/\{collection\}\/\{documentId\}[\s\S]*?allow read, write: if isAdminFor\(appId\) && !protectedApiCollection\(collection\);/);
});

test('student Firestore access is bound to the matching UID and does not grant writes', () => {
  assert.match(rules, /function isStudent\(userId\)[\s\S]*?request\.auth\.token\.role == 'student'[\s\S]*?request\.auth\.uid == userId/);
  assert.match(rules, /match \/artifacts\/\{appId\}\/public\/data\/sgmUsers\/\{userId\}[\s\S]*?allow get: if isAdminFor\(appId\) \|\| isStudent\(userId\);[\s\S]*?allow list: if isAdminFor\(appId\);[\s\S]*?allow update: if isAdminFor\(appId\) && !libraryFrozen\(appId\) && !userSessionMutation\(\) && !userAccountPermissionMutation\(\);/);
  assert.match(rules, /match \/artifacts\/\{appId\}\/public\/data\/sgmMessages\/\{userId\}[\s\S]*?allow get: if isAdminFor\(appId\) \|\| isStudent\(userId\);[\s\S]*?allow write: if isAdminFor\(appId\);/);
  assert.match(rules, /match \/\{document=\*\*\}[\s\S]*?allow read, write: if false;/);
  assert.doesNotMatch(rules, /allow read, write: if request\.auth != null/);
});

test('stale admin browsers cannot mutate Firestore-owned desk sessions', () => {
  assert.match(rules, /function deskSessionMutation\(\)/);
  assert.match(rules, /allow update: if isAdminFor\(appId\) && !libraryFrozen\(appId\) && !deskSessionMutation\(\);/);
  assert.match(rules, /'breakEndTime'[\s\S]*?'breakSessionId'/);
  assert.match(rules, /function userSessionMutation\(\)/);
});

test('old admin tabs cannot overwrite server-approved restrictions', () => {
  assert.match(rules, /function userAccountPermissionMutation\(\)/);
  assert.match(rules, /'restrictionClearedAt'/);
  assert.match(rules, /allow update: if isAdminFor\(appId\) && !libraryFrozen\(appId\) && !userSessionMutation\(\) && !userAccountPermissionMutation\(\);/);
});

test('maintenance and reservation policy are server-owned; counters cannot be read or written by clients',()=>{
  assert.match(rules,/function libraryFrozen\(appId\)/);
  assert.match(rules,/!\(documentId in \['maintenance', 'reservationPolicy'\]\)/);
  assert.match(rules,/documentId != 'reservationPolicy' \|\| isAdminFor\(appId\)/);
  assert.match(rules,/match \/artifacts\/\{appId\}\/public\/data\/sgmReservationCounters\/\{id\} \{ allow read, write: if false; \}/);
  assert.match(rules,/function protectedApiCollection\(bucket\)[\s\S]*?'sgmReservationCounters'/);
});
