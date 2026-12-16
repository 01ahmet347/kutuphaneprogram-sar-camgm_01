import { assertNotFrozen } from './maintenance-mode.js';
export async function activatePendingFormAccount({userId,actorId,collection}){
  const fail=(message,status=409)=>Object.assign(new Error(message),{status});
  if(typeof userId!=='string'||!userId||userId.length>180||userId.includes('/'))throw fail('Geçersiz hesap.',400);
  const ref=collection('sgmUsers').doc(userId);
  return ref.firestore.runTransaction(async tx=>{
    await assertNotFrozen(tx,collection);
    const [snap,deleted]=await Promise.all([tx.get(ref),tx.get(collection('sgmDeletedUsers').doc(userId))]);
    const u=snap.data();
    if(!snap.exists||deleted.exists||u.formGateEnabled!==true||u.registrationFormStatus==='verified'||u.pendingApproval!==true||u.blocked||u.formInfoRestricted||Number(u.restrictedUntil||0)>Date.now())throw fail('Yalnızca form doğrulaması bekleyen ve başka kısıtı olmayan hesap etkinleştirilebilir.');
    const at=Date.now();
    const patch={pendingApproval:false,restrictionReason:'',adminManualActivatedAt:at};
    tx.update(ref,patch);
    const audit=collection('sgmAudit').doc();
    tx.create(audit,{id:audit.id,time:at,type:'ADMIN_FORM_MANUEL_ONAY',message:'Form doğrulaması bekleyen hesap YP tarafından etkinleştirildi.',actorId,userId});
    return {userId,...patch};
  });
}
