export const DEFAULT_ADMIN_PREFERENCES=Object.freeze({
  backupReminderEnabled:true,backupIntervalDays:7,
  backupReminderText:'Veri kaybı yaşamamak için kütüphane verilerinizi indirip güvenli bir konumda saklayın.',
  defaultViolationReason:'Yapmış olduğunuz masa ihbarı incelenmiş ve haksız olduğu tespit edilmiştir.',
  lastBackupConfirmedAt:0,
});
export const normalizeAdminPreferences=raw=>{
  const p={...DEFAULT_ADMIN_PREFERENCES,...raw};
  return {
    backupReminderEnabled:p.backupReminderEnabled!==false,
    backupIntervalDays:Number.isSafeInteger(p.backupIntervalDays)&&p.backupIntervalDays>=1&&p.backupIntervalDays<=30?p.backupIntervalDays:7,
    backupReminderText:typeof p.backupReminderText==='string'&&p.backupReminderText.trim()?p.backupReminderText.slice(0,300):DEFAULT_ADMIN_PREFERENCES.backupReminderText,
    defaultViolationReason:typeof p.defaultViolationReason==='string'?p.defaultViolationReason.slice(0,300):DEFAULT_ADMIN_PREFERENCES.defaultViolationReason,
    lastBackupConfirmedAt:Number.isSafeInteger(p.lastBackupConfirmedAt)&&p.lastBackupConfirmedAt>0?p.lastBackupConfirmedAt:0
  };
};
export function backupReminderDue(p,at=Date.now()){
  const prefs=normalizeAdminPreferences(p);
  return prefs.backupReminderEnabled&&(!prefs.lastBackupConfirmedAt||at-prefs.lastBackupConfirmedAt>=prefs.backupIntervalDays*86400000);
}
// Only current server collections readable by the active YP. Full backup also
// includes API-private leader/registration/activity collections via the CLI.
export const PANEL_BACKUP_COLLECTIONS=Object.freeze(['sgmUsers','sgmDesks','sgmConfig','sgmAudit','sgmLogs','sgmViolations','sgmFeedback','sgmMessages','sgmViolationNotices','sgmAdminPreferences','sgmDailyClosures','sgmDeletedUsers','sgmDeletedRecords']);
