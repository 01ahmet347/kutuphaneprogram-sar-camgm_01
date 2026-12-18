import { previewCodeComparison, applyCodeComparison, comparisonBackup } from '../server/code-comparison.js';
import { filteredLogsPage } from '../server/filtered-logs.js';
import { listReportReviews, reviewReport, prepareTrackedReport, writeTrackedReport, readLinkedReview, recordReportTimeout } from '../server/report-review.js';
import { issueManualViolation } from '../server/manual-violation.js';
import { manageAdminPreferences } from '../server/admin-preferences.js';
import { manageLibraryContent } from '../server/library-content.js';
import { activatePendingFormAccount } from '../server/manual-form-approval.js';
import { assertNotFrozen, changeMaintenance, maintenanceStatus } from '../server/maintenance-mode.js';
import { getAuth } from 'firebase-admin/auth';
import { adminApp, dataCollection } from '../server/firebase-admin.js';
import { requireActiveAdmin } from '../server/admin-session.js';
import { createCloudActions } from '../src/cloud-transactions.js';
import { getIstanbulDayKey } from '../server/student-desk.js';
import { approveAccounts, validApprovalIds, updateAdminAccount, restoreReportPermission } from '../server/user-approval.js';
import { violationPolicyPatch } from '../src/restriction-policy.js';
import { updateSystemSettings } from '../server/settings-update.js';
import { requireLeader, manageLeader } from '../server/leader-auth.js';
import { leaderQueue, leaderHistory, adminLeaderHistory, reviewStudent, saveLeaderFormLinks } from '../server/leader-review.js';
import { adminAuditPage, replyFeedback, registerLeaderPush, recordServerOperation } from '../server/management-v2.js';
import { createActivityService } from '../server/activity-module.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ ok: false });
  const { action, userId, userIds, deskId, patch, expectedPermission, expectedStrikes } = req.body || {};
  const newActions = ['admin_report_list','admin_report_review','leader_report_list','leader_report_review','admin_compare_preview','admin_compare_apply','admin_compare_backup','admin_filtered_logs','admin_issue_violation','admin_preferences_get','admin_preferences_save','admin_preferences_confirm_backup','admin_content_warning','admin_content_get','admin_content_guide','admin_content_pdf','admin_content_delete','admin_form_activate','admin_leader_update','admin_leader_delete','admin_leader_detail','admin_maintenance_status','leader_maintenance_status','admin_maintenance_freeze','leader_maintenance_freeze','admin_maintenance_resume','leader_maintenance_resume','admin_maintenance_limit','admin_leader_list','admin_leader_create','admin_leader_password','admin_leader_status','admin_leader_activity_remove_permission','admin_leader_history','admin_leader_config','admin_leader_links','leader_queue','leader_history','leader_check','leader_restrict','leader_unrestrict',
    'leader_activity_list','leader_activity_create','leader_activity_decide','leader_activity_close','leader_activity_remove_request','leader_activity_remove','admin_activity_list','admin_activity_remove_decide','admin_activity_remove','leader_activity_start','leader_activity_finish','admin_activity_finish','admin_activity_history','admin_activity_detail','admin_activity_student_history','admin_audit_page','admin_feedback_reply','leader_push_register','leader_activity_bulk'];
  if (newActions.includes(action)) return handleNewAction(req, res, action);
  if (!['delete_user', 'expire', 'approve_user', 'approve_users', 'update_user', 'restore_report_permission','update_settings','close_history'].includes(action) ||
      action === 'approve_user' && !validApprovalIds([userId]) ||
      action === 'approve_users' && !validApprovalIds(userIds) ||
      ['update_user','restore_report_permission'].includes(action) && !validApprovalIds([userId]) ||
      action === 'delete_user' && (typeof userId !== 'string' || !userId || userId.includes('/') || userId.length > 180) ||
      action === 'expire' && (!Number.isInteger(deskId) || deskId < 1 || deskId > 35)) {
    return res.status(400).json({ ok: false, message: 'Geçersiz işlem.' });
  }
  try {
    const token = /^Bearer\s+(.+)$/i.exec(req.headers?.authorization || '')?.[1];
    if (!token) return res.status(401).json({ ok: false });
    const admin = await getAuth(adminApp()).verifyIdToken(token);
    await requireActiveAdmin(admin);
    if (action === 'update_settings') {
      const result = await updateSystemSettings({
        patch, collection: dataCollection,
        runTransaction: callback => dataCollection('sgmConfig').firestore.runTransaction(async tx=>{await assertNotFrozen(tx,dataCollection);return callback(tx);})
      });
      await recordServerOperation(dataCollection,{action,actorId:admin.uid,actorRole:'admin'});
      return res.status(200).json({ ok: true, result });
    }
    if (action === 'close_history') {
      const [snapshot,health] = await Promise.all([dataCollection('sgmDailyClosures').orderBy('closedAt', 'desc').limit(14).get(),dataCollection('sgmConfig').doc('closingHealth').get()]);
      return res.status(200).json({ ok: true, result: { history: snapshot.docs.map(doc => ({ day: doc.id, ...doc.data() })), health:health.data()||{} } });
    }
    if (action === 'approve_user' || action === 'approve_users') {
      const ids = action === 'approve_user' ? [userId] : userIds;
      const users = await approveAccounts({
        ids, collection: dataCollection,
        runTransaction: callback => dataCollection('sgmUsers').firestore.runTransaction(async tx=>{await assertNotFrozen(tx,dataCollection);return callback(tx);})
      });
      for(const id of ids)await recordServerOperation(dataCollection,{action,actorId:admin.uid,actorRole:'admin',userId:id});
      return res.status(200).json({ ok: true, result: { users } });
    }
    if (action === 'update_user' || action === 'restore_report_permission') {
      const base = {
        id: userId,
        collection: dataCollection,
        runTransaction: callback => dataCollection('sgmUsers').firestore.runTransaction(async tx=>{await assertNotFrozen(tx,dataCollection);return callback(tx);})
      };
      const user = action === 'update_user'
        ? await updateAdminAccount({ ...base, patch, expectedPermission, expectedStrikes })
        : await restoreReportPermission(base);
      await recordServerOperation(dataCollection,{action,actorId:admin.uid,actorRole:'admin',userId});
      return res.status(200).json({ ok: true, result: { user } });
    }
    const firestore = dataCollection('sgmDesks').firestore;
    const settings = (await dataCollection('sgmConfig').doc('settings').get()).data() || {};
    const dayKey = at => getIstanbulDayKey(at ? new Date(at) : new Date());
    const actions = createCloudActions({
      reportTracking:{prepare:prepareTrackedReport,write:writeTrackedReport,readLinked:readLinkedReview,recordTimeout:recordReportTimeout},
      db: firestore,
      runTransaction: (_db, callback) => firestore.runTransaction(async tx=>{await assertNotFrozen(tx,dataCollection);return callback(tx);}),
      ref: (bucket, id) => dataCollection(bucket).doc(String(id)),
      reservationControl: true,
      settings: () => settings, dayKey,
      isRestricted: (user, at) => user?.formInfoRestricted || user?.blocked || user?.pendingApproval || Number(user?.restrictedUntil || 0) > at,
      lostDeskToday: () => false,
      applyViolationPolicy: (user, id, at) => violationPolicyPatch(user, id, at, dayKey)
    });
    let result;
    if (action === 'delete_user') {
      const snapshot = await dataCollection('sgmDesks').get();
      const desks = snapshot.docs.map(d => ({ ...d.data(), id: Number(d.id) }));
      result = await actions.deleteUser(userId, desks);
      await recordServerOperation(dataCollection,{action,actorId:admin.uid,actorRole:'admin',userId});
    } else {
      result = await actions.expireDesk(deskId);
    }
    if (result?.user) {
      const { pin: _pin, pushTokens: _tokens, ...user } = result.user;
      result = { ...result, user };
    }
    return res.status(200).json({ ok: true, result });
  } catch (error) {
    console.error('Admin maintenance error:', error.code || error.message);
    return res.status(error.status || 503).json({ ok: false, message:
      error.status && ['update_user','update_settings'].includes(action) ? error.message :
      error.status === 409 && (action === 'approve_user' || action === 'approve_users')
        ? 'Seçilen kullanıcılardan biri bulunamadı veya silinmiş. Listeyi yenileyin.'
        : 'Yönetici sunucu işlemi tamamlanamadı.' });
  }
}

async function handleNewAction(req,res,action) {
  try {
    const token=/^Bearer\s+(.+)$/i.exec(String(req.headers?.authorization||''))?.[1];
    if(!token) return res.status(401).json({ok:false,message:'Oturum gerekli.'});
    const decoded=await getAuth(adminApp()).verifyIdToken(token);
    const isLeaderAction=action.startsWith('leader_');
    let leader;
    if(isLeaderAction) leader=await requireLeader(decoded);
    else await requireActiveAdmin(decoded);
    const input=req.body||{};
    let result;
    const activityService=createActivityService({collection:dataCollection,maintenanceGuard:true});
    if(['admin_report_list','leader_report_list'].includes(action))result=await listReportReviews(dataCollection,input);
    else if(['admin_report_review','leader_report_review'].includes(action))result=await reviewReport({collection:dataCollection,input,actor:{id:decoded.uid,role:isLeaderAction?'leader':'admin',name:isLeaderAction?leader.name:'Yönetici'}});
    else if(action==='admin_compare_preview') result=await previewCodeComparison(dataCollection,input,decoded.uid);
    else if(action==='admin_compare_apply') result=await applyCodeComparison(dataCollection,input,decoded.uid);
    else if(action==='admin_compare_backup') result=await comparisonBackup(dataCollection,input,decoded.uid);
    else if(action==='admin_filtered_logs') result=await filteredLogsPage(dataCollection,input);
    else if(action==='admin_issue_violation') result=await issueManualViolation({collection:dataCollection,input,actorId:decoded.uid});
    else if(action.startsWith('admin_preferences_')) result=await manageAdminPreferences({collection:dataCollection,action,input,actorId:decoded.uid});
    else if(action.startsWith('admin_content_')) result=await manageLibraryContent(action,input);
    else if(action==='admin_form_activate') result=await activatePendingFormAccount({userId:input.userId,actorId:decoded.uid,collection:dataCollection});
    else if(action.includes('_maintenance_')) {
      const operation=action.split('_').at(-1);
      result=operation==='status'?await maintenanceStatus(dataCollection,!isLeaderAction):await changeMaintenance({collection:dataCollection,action:operation,input,actor:{id:decoded.uid,role:isLeaderAction?'leader':'admin',label:isLeaderAction?(leader.name||leader.username):'Yönetici'}});
    }
    else if(action==='leader_activity_list') result=await activityService.leaderList(leader);
    else if(action==='leader_activity_create') result=await activityService.create(leader,input);
    else if(action==='leader_activity_decide') result=await activityService.decide(leader,input,input.decision);
    else if(action==='leader_activity_start') result=await activityService.start(leader,input);
    else if(action==='leader_activity_finish'||action==='admin_activity_finish') result=await activityService.finish(leader,input);
    else if(action==='admin_activity_history') result=await activityService.adminHistory(input);
    else if(action==='admin_activity_detail') result=await activityService.adminDetail(input);
    else if(action==='admin_activity_student_history') result=await activityService.studentHistory(input);
    else if(action==='admin_audit_page') result=await adminAuditPage(dataCollection,input);
    else if(action==='admin_feedback_reply') result=await replyFeedback(dataCollection,input,decoded.uid);
    else if(action==='leader_push_register') result=await registerLeaderPush(dataCollection,leader,input);
    else if(action==='leader_activity_bulk') {if(!Array.isArray(input.applicationIds)||input.applicationIds.length>35||!['approve','reject'].includes(input.decision))throw Object.assign(new Error('Geçersiz toplu işlem.'),{status:400});const results=[];for(const applicationId of [...new Set(input.applicationIds)]){try{await activityService.decide(leader,{applicationId},input.decision);results.push({applicationId,ok:true});}catch(e){results.push({applicationId,ok:false,message:e.status?e.message:'İşlem başarısız.'});}}result={results};}
    else if(action==='leader_activity_close') result=await activityService.close(leader,input);
    else if(action==='admin_activity_list') result=await activityService.adminList();
    else if(action==='leader_activity_remove') result=await activityService.leaderRemove(leader,input);
    else if(action==='leader_activity_remove_request') result=await activityService.requestRemoval(leader,input);
    else if(action==='admin_activity_remove_decide') result=await activityService.resolveRemoval(decoded,input);
    else if(action==='admin_activity_remove') result=await activityService.adminRemove(input);
    else if(action==='leader_queue') result=await leaderQueue({});
    else if(action==='leader_history') result=await leaderHistory({leaderId:leader.username});
    else if(['leader_check','leader_restrict','leader_unrestrict'].includes(action)) {
      result=await reviewStudent({action,userId:input.userId,reason:input.reason,leader,maintenanceGuard:true});
    } else if(action==='admin_leader_history') result=await adminLeaderHistory({});
    else if(action==='admin_leader_config') {
      const [settings,list]=await Promise.all([dataCollection('sgmConfig').doc('settings').get(),dataCollection('sgmLeaderConfig').doc('forms').get()]);
      result={formUrl:settings.data()?.registrationFormUrl||'',codeListUrl:list.data()?.gmCodeListUrl||''};
    }
    else if(action==='admin_leader_links') result=await saveLeaderFormLinks(input);
    else {result=await manageLeader({action,input});if(['admin_leader_create','admin_leader_password','admin_leader_status','admin_leader_activity_remove_permission','admin_leader_update','admin_leader_delete'].includes(action))await recordServerOperation(dataCollection,{action,actorRole:'admin',actorId:decoded.uid,userId:String(input.username||'')});}
    return res.status(200).json({ok:true,result});
  } catch(error) {
    if(!error.status) console.error('Leader maintenance error:',error.code||error.message);
    return res.status(error.status||503).json({ok:false,message:error.status?error.message:'Lider işlemi tamamlanamadı.'});
  }
}
