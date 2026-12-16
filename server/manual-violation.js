import { countRecentUnpardonedViolations, RESTRICTION_WEEK_MS } from '../src/restriction-policy.js';
import { istanbulDayKey } from '../src/break-policy.js';
import { assertNotFrozen } from './maintenance-mode.js';

const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const validId=id=>typeof id==='string'&&id.length>0&&id.length<=180&&!id.includes('/');
export async function issueManualViolation({collection,input,actorId,now=Date.now,runTransaction,guard=assertNotFrozen}) {
  const {userId,requestId}=input||{};
  const reason=typeof input?.reason==='string'?input.reason.trim():'';
  if(!validId(userId)||!validId(actorId)||typeof requestId!=='string'||!/^[-a-zA-Z0-9]{16,80}$/.test(requestId)||!reason||reason.length>300)
    throw fail('Öğrenci, işlem kimliği ve 1–300 karakterlik ihlal gerekçesi gerekli.');
  const id=`manual-violation-${requestId}`;
  const userRef=collection('sgmUsers').doc(userId);
  const auditRef=collection('sgmAudit').doc(id), violationRef=collection('sgmViolations').doc(`VIOL-${id}`), noticeRef=collection('sgmViolationNotices').doc(id);
  const tombstoneRef=collection('sgmDeletedUsers').doc(userId);
  const transact=runTransaction|| (callback=>userRef.firestore.runTransaction(callback));
  return transact(async tx=>{
    const [userSnap,tombstone,existing]=await Promise.all([tx.get(userRef),tx.get(tombstoneRef),tx.get(noticeRef)]);
    if(!userSnap.exists||tombstone.exists)throw fail('Öğrenci hesabı bulunamadı.',409);
    // Idempotent across retries, including a lost HTTP response.
    if(existing.exists){
      const prior=existing.data();
      if(prior.userId!==userId||prior.actorId!==actorId||prior.reason!==reason)throw fail('İşlem kimliği başka bir ihlale ait.',409);
      return {id,alreadyApplied:true,notice:prior};
    }
    await guard(tx,collection);
    const user=userSnap.data(),at=now(),day=istanbulDayKey(at);
    const history=[...(Array.isArray(user.violationHistory)?user.violationHistory:[]),at];
    const recent=countRecentUnpardonedViolations({...user,violationHistory:history},at);
    const strikes=((!user.violationsResetDate||user.violationsResetDate===day)?Math.max(0,Number(user.strikes)||0):0)+1;
    const patch={strikes,violationsResetDate:day,violationHistory:history};
    // Use the existing weekly penalty (2 violations/7 days). A manually
    // issued false-report violation is not a desk timeout: never mutate desks,
    // their sessions, QR codes, reclaim cooldowns or active break rights.
    if(recent>=2){
      patch.restrictedUntil=Math.max(Number(user.restrictedUntil||0),at+RESTRICTION_WEEK_MS);
      patch.restrictionReason='Son 7 gün içinde iki ihlal: 7 gün kısıtlama';
    }
    const notice={id,userId,time:at,type:'ADMIN_IHLAL_BILDIRIMI',reason,message:reason,actorId,weeklyCount:recent};
    const event={id,time:at,type:'IHLAL_ADMIN',message:`Yönetici tarafından 1 ihlal verildi. Gerekçe: ${reason}`,reason,userId,userInfo:`${user.name||'Öğrenci'} (GM: ${user.specialCode||'-'})`,deskId:null,actorId,actorFirebaseUid:actorId,actorInfo:'Yönetici',actorRole:'admin',notificationTitle:'İhlal Bildirimi',notificationBody:'Hesabınıza 1 ihlal işlenmiştir. Gerekçeyi sistemde İhlal Bildirimleri bölümünde görüntüleyebilirsiniz.'};
    tx.set(userRef,patch,{merge:true});
    tx.create(auditRef,event);
    tx.create(violationRef,{...event,id:`VIOL-${id}`,sourceLogId:id});
    tx.create(noticeRef,notice);
    return {id,alreadyApplied:false,notice};
  });
}
