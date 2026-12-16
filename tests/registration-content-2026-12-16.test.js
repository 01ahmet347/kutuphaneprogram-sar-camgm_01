import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {isFormGatePending} from '../server/form-status.js';
const source=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
test('manual YP activation is distinct from verified Google Form and does not change other users',()=>{
 const waiting={formGateEnabled:true,registrationFormStatus:'awaiting_submission',pendingApproval:true};
 assert.equal(isFormGatePending(waiting),true);
 assert.equal(isFormGatePending({...waiting,pendingApproval:false}),true);
 assert.equal(isFormGatePending({...waiting,pendingApproval:false,adminManualActivatedAt:100}),false);
 assert.equal(isFormGatePending({...waiting,adminManualActivatedAt:100}),true);
 assert.equal(isFormGatePending({...waiting,registrationFormStatus:'verified'}),false);
});
const moduleSource=source('server/library-content.js').replace(/^import .*;$/m,'const dataCollection=()=>{throw Error("use test collection")};');
const {libraryContent,manageLibraryContent,readRulesPdf}=await import('data:text/javascript;base64,'+Buffer.from(moduleSource).toString('base64'));
function mockCollection(){const map=new Map();const snap=k=>({exists:map.has(k),data:()=>structuredClone(map.get(k))});const put=(k,v,o)=>map.set(k,structuredClone(o?.merge?{...map.get(k),...v}:v));const db={runTransaction:async fn=>fn({get:async ref=>snap(ref.key),set:(ref,v,o)=>put(ref.key,v,o),delete:ref=>map.delete(ref.key)})};const collection=n=>({doc:id=>{const key=n+'/'+id;return {key,firestore:db,get:async()=>snap(key),set:async(v,o)=>put(key,v,o)};}});return {collection,map};}
test('PDF upload, replacement, download, invalid upload preservation and deletion do not touch desks or users',async()=>{
 const {collection,map}=mockCollection();map.set('sgmDesks/1',{occupant:'student',qr:'original'});map.set('sgmUsers/student',{activeDeskId:1});
 assert.equal((await libraryContent(collection)).hasPdf,false);
 const pdf=Buffer.concat([Buffer.from('%PDF-1.4\n'),Buffer.alloc(1100000,65)]);
 await manageLibraryContent('admin_content_pdf',{pdf:pdf.toString('base64'),name:'rules.pdf'},collection);assert.deepEqual(await readRulesPdf(collection),pdf);
 await assert.rejects(manageLibraryContent('admin_content_pdf',{pdf:Buffer.from('invalid').toString('base64')},collection));assert.deepEqual(await readRulesPdf(collection),pdf);
 const newer=Buffer.from('%PDF-1.4\nnew');await manageLibraryContent('admin_content_pdf',{pdf:newer.toString('base64'),name:'new.pdf'},collection);assert.deepEqual(await readRulesPdf(collection),newer);assert.equal(map.has('sgmLibraryContent/pdf-1'),false);
 await manageLibraryContent('admin_content_guide',{guide:'Adım 1\nAdım 2'},collection);await manageLibraryContent('admin_content_delete',{},collection);assert.equal((await libraryContent(collection)).guide,'Adım 1\nAdım 2');await assert.rejects(readRulesPdf(collection));assert.deepEqual(map.get('sgmDesks/1'),{occupant:'student',qr:'original'});assert.deepEqual(map.get('sgmUsers/student'),{activeDeskId:1});
});
