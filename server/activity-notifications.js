// Separate outbox; no existing student messages or break push jobs are overwritten.
export function queueNotice(tx,collection,id,job){tx.create(collection('sgmActivityNotices').doc(id),{...job,status:'pending',attempts:0,leaseUntil:0});}
export async function saveLeaderNoticeToken(collection,leader,input){
 const token=input.token;if(typeof token!=='string'||token.length<20||token.length>4096)throw Object.assign(new Error('Geçersiz bildirim anahtarı.'),{status:400});
 await collection('sgmLeaders').doc(leader.username).update({activityPushToken:token});return {saved:true};
}
export async function sendActivityNotices({collection,sendMulticast,now=Date.now}){
 const col=collection('sgmActivityNotices'),at=now();const snap=await col.where('status','in',['pending','sending']).limit(200).get();
 const result={sent:0,skipped:0,errors:[]};
 for(const row of snap.docs){const seed=row.data();if(seed.dueAt>at||seed.leaseUntil>at)continue;
  const ref=col.doc(row.id);try{
   const claimed=await col.firestore.runTransaction(async tx=>{const fresh=await tx.get(ref),j=fresh.data();if(!fresh.exists||!['pending','sending'].includes(j.status)||j.dueAt>at||j.leaseUntil>at)return null;
    const recipient=await tx.get(collection(j.role==='leader'?'sgmLeaders':'sgmUsers').doc(j.recipient));
    const activity=j.activityId?await tx.get(collection('sgmActivities').doc(j.activityId)):null;
    const deleted=j.role==='student'?await tx.get(collection('sgmDeletedUsers').doc(j.recipient)):null;
    const u=recipient.data()||{};const tokens=j.role==='leader'?[u.activityPushToken]:u.pushTokens||[];
    if(!recipient.exists||deleted?.exists||j.role==='leader'&&(!u.active||!activity?.exists||activity.data().endedAt)||at>j.expiresAt||!tokens.filter(Boolean).length){tx.update(ref,{status:'skipped',finishedAt:at,leaseUntil:0});return {skipped:true};}
    tx.update(ref,{status:'sending',attempts:Number(j.attempts||0)+1,leaseUntil:at+120000});return {...j,tokens:[...new Set(tokens.filter(Boolean))].slice(0,5),attempts:Number(j.attempts||0)+1};});
   if(!claimed)continue;if(claimed.skipped){result.skipped++;continue;}
   let accepted=0;try{const r=await sendMulticast({tokens:claimed.tokens,notification:{title:claimed.title,body:claimed.body},webpush:{notification:{title:claimed.title,body:claimed.body,tag:`sgm-${row.id}`},headers:{TTL:String(Math.max(0,Math.floor((claimed.expiresAt-at)/1000))) }},data:{type:'SGM_ACTIVITY_NOTICE',userId:claimed.role==='student'?claimed.recipient:`sgm-leader-${claimed.recipient}`,logId:row.id,url:'/'}});accepted=r.successCount||0;}catch{}
   await col.firestore.runTransaction(async tx=>{const fresh=await tx.get(ref),j=fresh.data();if(!fresh.exists||j.status!=='sending'||j.attempts!==claimed.attempts)return;const status=accepted?'sent':claimed.attempts>=3?'failed':'pending';tx.update(ref,{status,leaseUntil:accepted?0:at+60000,finishedAt:now()});if(accepted){const id=`activity-notice-${row.id}`;tx.set(collection('sgmAudit').doc(id),{id,time:now(),type:'FAALIYET_BILDIRIMI',message:'Firebase bildirim servisi gönderimi kabul etti (okunduğu doğrulanmadı).',actorRole:'system',actorId:'SYSTEM',activityId:claimed.activityId||null,leaderId:claimed.role==='leader'?claimed.recipient:null,userId:claimed.role==='student'?claimed.recipient:null});}});
   if(accepted)result.sent++;else result.errors.push({id:row.id,code:'push_not_accepted'});
  }catch(e){result.errors.push({id:row.id,code:e.code||'notice_failed'});}
 }return result;
}
