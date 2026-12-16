import { normalizeAdminPreferences } from '../src/admin-preferences.js';
const fail=message=>Object.assign(new Error(message),{status:400});
export function validateAdminPreferences(input){
  if(!input||typeof input.backupReminderEnabled!=='boolean'||!Number.isSafeInteger(input.backupIntervalDays)||input.backupIntervalDays<1||input.backupIntervalDays>30||
      typeof input.backupReminderText!=='string'||!input.backupReminderText.trim()||input.backupReminderText.length>300||
      typeof input.defaultViolationReason!=='string'||input.defaultViolationReason.length>300)throw fail('Hatırlatma aralığı 1–30 gün ve metinler en fazla 300 karakter olmalıdır.');
  return {backupReminderEnabled:input.backupReminderEnabled,backupIntervalDays:input.backupIntervalDays,backupReminderText:input.backupReminderText.trim(),defaultViolationReason:input.defaultViolationReason.trim()};
}
export async function manageAdminPreferences({collection,action,input,actorId,now=Date.now}){
  const ref=collection('sgmAdminPreferences').doc('preferences');
  if(action==='admin_preferences_get')return normalizeAdminPreferences((await ref.get()).data());
  const patch=action==='admin_preferences_save'?validateAdminPreferences(input):
    action==='admin_preferences_confirm_backup'?{lastBackupConfirmedAt:now(),lastBackupConfirmedBy:actorId}:null;
  if(!patch)throw fail('Geçersiz YP ayarı.');
  return ref.firestore.runTransaction(async tx=>{
    const old=(await tx.get(ref)).data()||{};
    tx.set(ref,patch,{merge:true});
    return normalizeAdminPreferences({...old,...patch});
  });
}
