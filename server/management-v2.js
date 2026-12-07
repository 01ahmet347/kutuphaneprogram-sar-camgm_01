import { readMaintenance } from './maintenance-mode.js';
import { randomUUID, createHash } from 'node:crypto';
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const validId=id=>typeof id==='string'&&id.length>0&&id.length<=180&&!id.includes('/');
export async function adminAuditPage(collection,input={}){
  const bucket=input.bucket==='leader'?'sgmLeaderAudit':input.bucket==='legacy'?'sgmLogs':'sgmAudit',field=bucket==='sgmLeaderAudit'?'at':'time';
  let q=collection(bucket).orderBy(field,'desc');
  // Tarih filtreleri sunucu sorgusuna uygulanır, böylece eski kayıtlar da bulunabilir.
  if(/^\d{4}-\d{2}-\d{2}$/.test(input.from||''))q=q.where(field,'>=',Date.parse(input.from+'T00:00:00+03:00'));
  if(/^\d{4}-\d{2}-\d{2}$/.test(input.to||''))q=q.where(field,'<',Date.parse(input.to+'T00:00:00+03:00')+86400000);
  if(input.cursor){if(!validId(input.cursor))throw fail('Geçersiz sayfa.');const snap=await collection(bucket).doc(input.cursor).get();if(snap.exists)q=q.startAfter(snap);}
  const rows=await q.limit(100).get();
  // Explicit allowlist: never return credentials, tokens, identity numbers or device IDs.
  return {rows:rows.docs.map(d=>{const a=d.data();return {id:d.id,time:a.time||a.at||0,type:a.type||a.action||'',message:a.message||a.reason||'',actorRole:a.actorRole||(bucket==='sgmLeaderAudit'?'leader':a.actorId==='SYSTEM'?'system':a.actorId==='ADMIN'?'admin':a.actorId&&a.actorId===a.userId?'student':'unknown'),actorId:a.actorFirebaseUid||a.actorId||a.leaderId||'',userId:a.userId||'',userInfo:a.userInfo||a.studentName||'',deskId:a.deskId??null,activityId:a.activityId||'',detail:a.detail||'',success:a.success??(a.violationApplied===false?true:null),previousStatus:a.previousStatus||'',status:a.status||'',verified:a.verified===true,affected:a.affected??null};}),cursor:rows.docs.length===100?rows.docs.at(-1).id:null};
}
export async function studentFeedbackHistory(collection,uid){
  const [user,deleted,rows]=await Promise.all([collection('sgmUsers').doc(uid).get(),collection('sgmDeletedUsers').doc(uid).get(),collection('sgmFeedback').where('userId','==',uid).get()]);
  if(!user.exists||deleted.exists)throw fail('Öğrenci hesabı bulunamadı.',403);
  return {records:rows.docs.map(d=>{const a=d.data();return {id:d.id,time:a.time,type:a.type,message:a.message,status:a.status||'waiting',reply:a.reply||'',repliedAt:a.repliedAt||null};}).sort((a,b)=>b.time-a.time)};
}
export async function replyFeedback(collection,input,adminId){
  const {id,status}=input,reply=String(input.reply||'').trim();
  if(!validId(id)||!['waiting','reviewing','answered','resolved'].includes(status)||reply.length>2000||(['answered','resolved'].includes(status)&&!reply))throw fail('Geçerli durum ve yanıt giriniz.');
  const ref=collection('sgmFeedback').doc(id),at=Date.now();
  return ref.firestore.runTransaction(async tx=>{const snap=await tx.get(ref);if(!snap.exists)throw fail('Kayıt bulunamadı.',404);const a=snap.data();if(a.status===status&&(a.reply||'')===reply)return {alreadyApplied:true};const eventId=`feedback-${randomUUID()}`;const changedReply=reply&&reply!==a.reply;
    tx.update(ref,{status,reply,repliedAt:changedReply?at:a.repliedAt||null,repliedBy:adminId,updatedAt:at});
    tx.create(collection('sgmAudit').doc(eventId),{id:eventId,time:at,type:'ADMIN_GERIBILDIRIM_YANIT',actorId:adminId,actorRole:'admin',userId:a.userId||null,userInfo:a.name||'',message:'Dilek / şikayet durumu güncellendi.',feedbackId:id,previousStatus:a.status||'waiting',status});
    if(changedReply&&a.userId)tx.create(collection('sgmBreakPushOutbox').doc(eventId),{eventId,userId:a.userId,deskId:0,releasedAt:at,status:'pending',attempts:0,leaseUntil:0,nextAttemptAt:at,customTitle:'Dilek / şikayetinize yanıt geldi',customBody:'Yanıtınızı öğrenci panelinden görüntüleyebilirsiniz.'});return {updated:true};});
}
export async function registerLeaderPush(collection,leader,input){const token=input.token;if(typeof token!=='string'||token.length<20||token.length>4096)throw fail('Geçersiz bildirim anahtarı.');const r=collection('sgmLeaders').doc(leader.username);await r.firestore.runTransaction(async tx=>{const s=await tx.get(r);if(!s.exists||!s.data().active)throw fail('Lider hesabı kapalı.',403);tx.update(r,{pushTokens:[token,...(s.data().pushTokens||[]).filter(t=>t!==token)].slice(0,5)});});return {registered:true};}
export async function queueLeaderReminders(collection,now=Date.now,maintenanceGuard=false){
  const at=now(),day=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Istanbul'}).format(new Date(at));
  const col=collection('sgmActivities'),rows=await col.where('day','==',day).get();let queued=0;
  for(const row of rows.docs){const a=row.data();if(a.lifecycleVersion!==2||!a.startedAt||a.finishedAt||a.status!=='closed')continue;
    const due=[50,55,60,70].filter(m=>at>=a.startedAt+m*60000).at(-1);if(!due||(a.reminderMinutes||[]).includes(due))continue;
    const eventId=`activity-reminder-${row.id}-${due}`;
    const didQueue=await col.firestore.runTransaction(async tx=>{if(maintenanceGuard&&(await readMaintenance(tx,collection)).frozen===true)return false;const fresh=await tx.get(col.doc(row.id)),v=fresh.data();if(!fresh.exists||v.finishedAt||v.status!=='closed'||(v.reminderMinutes||[]).includes(due))return false;
      tx.update(col.doc(row.id),{reminderMinutes:[...new Set([...(v.reminderMinutes||[]),...[50,55,60,70].filter(m=>m<=due)])]});
      tx.create(collection('sgmBreakPushOutbox').doc(eventId),{eventId,userId:v.leaderId,targetRole:'leader',activityId:row.id,deskId:0,releasedAt:at,status:'pending',attempts:0,leaseUntil:0,nextAttemptAt:at,customTitle:v.title,customBody:due===50?'Faaliyetin bitmesine 10 dakika kaldı.':due===55?'Faaliyetin bitmesine 5 dakika kaldı.':due===60?'60 dakika doldu. Faaliyeti bitirmeyi unutmayınız.':'Faaliyet 10 dakika uzadı. Faaliyeti bitirmeyi unutmayınız.'});return true;});if(didQueue)queued++;
  }return {queued};
}

// Sunucu onayıyla gerçekleşen işlemler. Mevcut audit kayıtlarını değiştirmez.
export async function recordServerOperation(collection,{action,actorId,actorRole,userId,deskId,activityId,success=true,at=Date.now(),reference,detail}){
  if(!['admin','leader','student','system'].includes(actorRole)||!actorId||typeof action!=='string')return;
  const id='server-op-'+createHash('sha256').update([action,actorId,userId||'',deskId||'',activityId||'',reference||at,success].join('|')).digest('hex').slice(0,40);
  try{await collection('sgmAudit').doc(id).create({id,time:at,type:'SUNUCU_'+action.toUpperCase().replace(/[^A-Z0-9_-]/g,'_'),message:`Sunucu ${success?'onayladı':'reddetti'}: ${action}`,actorId:String(actorId).slice(0,180),actorRole,userId:typeof userId==='string'?userId.slice(0,180):null,deskId:Number.isInteger(deskId)?deskId:null,activityId:typeof activityId==='string'?activityId.slice(0,160):null,success,verified:true,detail:detail||null});}catch(e){if(e.code!==6&&e.code!=='already-exists')console.error('Server audit failed:',e.code||'unknown');}
}
