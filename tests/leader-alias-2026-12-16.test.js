import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../server/leader-auth.js',import.meta.url),'utf8').replace("import { dataCollection } from './firebase-admin.js';",'const dataCollection=()=>{throw Error("use test collection")};').replace("'./leader-password.js'",JSON.stringify(new URL('../server/leader-password.js',import.meta.url).href));
const {manageLeader,leaderLogin,requireLeader}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
function mock(){const map=new Map();const snap=k=>({exists:map.has(k),data:()=>structuredClone(map.get(k))});const db={runTransaction:async fn=>fn({get:async r=>snap(r.key),set:(r,v)=>map.set(r.key,structuredClone(v)),create:(r,v)=>{assert(!map.has(r.key));map.set(r.key,structuredClone(v));},update:(r,v)=>map.set(r.key,{...map.get(r.key),...v}),delete:r=>map.delete(r.key)})};const collection=n=>({doc:id=>{const key=n+'/'+id;return{key,firestore:db,get:async()=>snap(key),delete:async()=>map.delete(key)};}});return {map,collection};}
test('leader rename keeps internal id and activity ownership, archives instead of deleting history',async()=>{
 const {map,collection}=mock();const password='TestPassword!2026';const now=()=>Date.now();
 await manageLeader({action:'admin_leader_create',input:{username:'old.leader',name:'Old Name',password},collection,now});
 map.set('sgmActivities/a',{leaderId:'old.leader',title:'Historical activity'});
 const createToken=async(uid,claims)=>({uid,...claims});
 const old=await leaderLogin({username:'old.leader',password,collection,createToken,now});
 await manageLeader({action:'admin_leader_update',input:{username:'old.leader',loginUsername:'new.leader',name:'New Name'},collection,now});
 await assert.rejects(leaderLogin({username:'old.leader',password,collection,createToken,now}));
 await assert.rejects(requireLeader(old.token,collection));
 const fresh=await leaderLogin({username:'new.leader',password,collection,createToken,now});assert.equal(fresh.token.leaderId,'old.leader');assert.equal(fresh.leader.loginUsername,'new.leader');assert.equal((await requireLeader(fresh.token,collection)).name,'New Name');
 await assert.rejects(manageLeader({action:'admin_leader_create',input:{username:'new.leader',name:'Duplicate',password},collection,now}));
 await manageLeader({action:'admin_leader_delete',input:{username:'old.leader'},collection,now});await assert.rejects(requireLeader(fresh.token,collection));assert.equal(map.get('sgmLeaders/old.leader').deleted,true);assert.equal(map.get('sgmActivities/a').leaderId,'old.leader');
});
