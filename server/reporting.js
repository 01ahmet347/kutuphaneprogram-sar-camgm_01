import {queueNotice} from './activity-notifications.js';
import {randomUUID} from 'node:crypto';
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
export async function auditPage(collection,input={}) {
  const col=collection('sgmAudit');
  let q=col.orderBy('time','desc');
  if(input.cursor){if(typeof input.cursor!=='string'||input.cursor.includes('/'))throw fail('Geçersiz kayıt.');const cursor=await col.doc(input.cursor).get();if(!cursor.exists)throw fail('Kayıt bulunamadı.');q=q.startAfter(cursor);}
  const snap=await q.limit(101).get();const docs=snap.docs.slice(0,100);
  // Whitelist: never export credentials or raw arbitrary snapshots.
  return {rows:docs.map(d=>{const a=d.data();return {id:d.id,time:a.time||null,type:a.type||'',message:a.message||'',actorId:a.actorId||'',actorRole:a.actorRole||'',userId:a.userId||'',userInfo:a.userInfo||'',deskId:a.deskId??null,activityId:a.activityId||'',leaderId:a.leaderId||''};}),next:snap.docs.length>100?docs.at(-1).id:null};
}
export async function replyFeedback(collection,actor,input,now=Date.now){
 const id=input.id,reply=String(input.reply||'').trim(),status=input.status||'answered';
 if(typeof id!=='string'||!id||id.includes('/')||id.length>180||reply.length>2000||!['reviewing','answered','resolved'].includes(status)||status==='answered'&&!reply)throw fail('Geçerli cevap ve durum giriniz.');
 const col=collection('sgmFeedback'),ref=col.doc(id),at=now();
 return col.firestore.runTransaction(async tx=>{const snap=await tx.get(ref);if(!snap.exists)throw fail('Kayıt bulunamadı.',404);const a=snap.data();const logId=randomUUID();tx.update(ref,{reply:reply||a.reply||'',replyStatus:status,repliedAt:at,repliedBy:actor});tx.create(collection('sgmAudit').doc(logId),{id:logId,time:at,type:'GERIBILDIRIM_YANIT',message:'Yönetici geri bildirimi güncelledi.',actorId:actor,actorRole:'admin',userId:a.userId||null,feedbackId:id});if(a.userId&&reply)queueNotice(tx,collection,`feedback-${logId}`,{role:'student',recipient:a.userId,dueAt:at,expiresAt:at+86400000,title:'Yeni yönetici yanıtı',body:'Dilek ve şikayetlerim bölümünden yanıtınızı okuyabilirsiniz.'});return {updated:true};});
}
export async function studentFeedback(collection,uid){const rows=await collection('sgmFeedback').where('userId','==',uid).limit(100).get();return {rows:rows.docs.map(d=>{const a=d.data();return {id:d.id,time:a.time,type:a.type,message:a.message,reply:a.reply||'',status:a.replyStatus||'waiting',repliedAt:a.repliedAt||null};}).sort((a,b)=>b.time-a.time)};}
