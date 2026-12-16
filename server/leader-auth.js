// Lider kimlik bilgileri yalnızca sunucu tarafından okunur; Firestore istemci erişimi kapalıdır.
import { createHash } from 'node:crypto';
import { dataCollection } from './firebase-admin.js';
import { normalizeLeaderName,validLeaderUsername,hashLeaderPassword,verifyLeaderPassword } from './leader-password.js';

const fail = (message, status=400) => Object.assign(new Error(message), {status});
export function publicLeader(leader) {
  return {username:leader.username, loginUsername:leader.loginUsername||leader.username, deleted:leader.deleted===true, name:leader.name, active: leader.active === true,
    canRemoveActivities: leader.canRemoveActivities === true, createdAt:leader.createdAt || 0, updatedAt:leader.updatedAt || 0};
}
export async function requireLeader(decoded, collection=dataCollection) {
  if (decoded?.role !== 'leader' || !validLeaderUsername(decoded?.leaderId) ||
      decoded.uid !== `sgm-leader-${decoded.leaderId}` || !Number.isInteger(decoded.leaderVersion)) {
    throw fail('Gençlik lideri yetkisi gerekli.', 403);
  }
  const snap = await collection('sgmLeaders').doc(decoded.leaderId).get();
  const leader = snap.data();
  if (!snap.exists || !leader?.active || Number(leader.version) !== decoded.leaderVersion) {
    throw fail('Lider oturumu kapatılmış veya şifresi değiştirilmiş.', 403);
  }
  return publicLeader(leader);
}
export async function leaderLogin({username,password,collection=dataCollection,createToken,clientAddress='unknown',now=Date.now}) {
  const key = normalizeLeaderName(username);
  if (!validLeaderUsername(key) || typeof password !== 'string' || password.length > 128) throw fail('Kullanıcı adı veya şifre hatalı.',401);
  const attemptId = createHash('sha256').update(`${clientAddress}:${key}`).digest('hex');
  const attemptRef = collection('sgmLeaderLoginAttempts').doc(attemptId);
  const at = now();
  const limited = await attemptRef.firestore.runTransaction(async tx => {
    const snap = await tx.get(attemptRef); const prev = snap.data() || {};
    const windowStart = prev.windowStart > at - 15*60*1000 ? prev.windowStart : at;
    const count = windowStart === prev.windowStart ? (prev.count || 0) + 1 : 1;
    tx.set(attemptRef, {windowStart, count, at}); return count > 8;
  });
  if (limited) throw fail('Çok fazla giriş denemesi. Daha sonra tekrar deneyin.',429);
  const alias = await collection('sgmLeaderLoginAliases').doc(key).get();
  const stableId = alias.data()?.leaderId || key;
  const snap = await collection('sgmLeaders').doc(stableId).get();
  const leader = snap.data();
  if (!snap.exists || leader?.deleted === true || (leader.loginUsername||leader.username)!==key || leader?.active !== true || !verifyLeaderPassword(password, leader?.passwordHash)) {
    throw fail('Kullanıcı adı veya şifre hatalı.',401);
  }
  const token = await createToken(`sgm-leader-${stableId}`, {role:'leader',leaderId:stableId,leaderVersion:leader.version});
  // Başarılı girişte sayaç sıfırlanamazsa geçerli giriş reddedilmez.
  try { await attemptRef.delete(); } catch {}
  return {token,leader:publicLeader(leader)};
}
export async function manageLeader({action,input,collection=dataCollection,now=Date.now}) {
  if (action === 'admin_leader_list') {
    const rows = await collection('sgmLeaders').limit(100).get();
    return {leaders: rows.docs.map(doc=>publicLeader(doc.data())).sort((a,b)=>a.name.localeCompare(b.name,'tr'))};
  }
  const username = normalizeLeaderName(input.username);
  if (!validLeaderUsername(username)) throw fail('Kullanıcı adı 3-48 karakter olmalı; küçük harf, rakam, nokta, tire ve alt çizgi kullanılabilir.');
  const ref = collection('sgmLeaders').doc(username);
  if (action === 'admin_leader_create') {
    const name = String(input.name || '').trim();
    if (!name || name.length > 120) throw fail('Geçerli lider adı girin.');
    const passwordHash = hashLeaderPassword(input.password);
    await ref.firestore.runTransaction(async tx => {
      const [existing,alias] = await Promise.all([tx.get(ref),tx.get(collection('sgmLeaderLoginAliases').doc(username))]);
      if (existing.exists||alias.exists) throw fail('Bu kullanıcı adı zaten kayıtlı.',409);
      tx.create(ref, {username, name, passwordHash, active:true, canRemoveActivities:false, version:1, createdAt:now(),updatedAt:now()});
    });
    return {leader:publicLeader({username,name,active:true,createdAt:now()})};
  }
  if(action==='admin_leader_detail'){
    const snap=await ref.get();if(!snap.exists)throw fail('Lider bulunamadı.',404);
    const [activities,audit,studentAudit]=await Promise.all([
      collection('sgmActivities').where('leaderId','==',username).get(),
      collection('sgmActivityAudit').where('leaderId','==',username).get(),
      collection('sgmLeaderAudit').where('leaderId','==',username).get()]);
    const byTime=(a,b)=>Number(b.at||b.createdAt||b.startTime||0)-Number(a.at||a.createdAt||a.startTime||0);
    return {leader:publicLeader(snap.data()),activities:activities.docs.map(d=>({id:d.id,...d.data()})).sort(byTime),history:[...audit.docs,...studentAudit.docs].map(d=>({id:d.id,...d.data()})).sort(byTime)};
  }
  if(action==='admin_leader_update'){
    const name=String(input.name||'').trim(), loginUsername=normalizeLeaderName(input.loginUsername);
    if(!name||name.length>120||!validLeaderUsername(loginUsername))throw fail('Geçerli ad ve kullanıcı adı girin.');
    const passwordHash=input.password?hashLeaderPassword(input.password):null;
    await ref.firestore.runTransaction(async tx=>{
      const snap=await tx.get(ref);if(!snap.exists||snap.data()?.deleted)throw fail('Lider bulunamadı.',404);
      const old=snap.data(),previous=old.loginUsername||username;
      const aliasRef=collection('sgmLeaderLoginAliases').doc(loginUsername);
      const [occupied,alias]=await Promise.all([tx.get(collection('sgmLeaders').doc(loginUsername)),tx.get(aliasRef)]);
      if(loginUsername!==username&&occupied.exists||alias.exists&&alias.data()?.leaderId!==username)throw fail('Bu kullanıcı adı kullanımda.',409);
      if(loginUsername!==username)tx.set(aliasRef,{leaderId:username});
      if(previous!==username&&previous!==loginUsername)tx.delete(collection('sgmLeaderLoginAliases').doc(previous));
      tx.update(ref,{name,loginUsername,updatedAt:now(),...(passwordHash?{passwordHash}:{}),...((passwordHash||previous!==loginUsername)?{version:Number(old.version||0)+1}:{})});
    });return {updated:true};
  }
  if(action==='admin_leader_delete'){
    await ref.firestore.runTransaction(async tx=>{
      const snap=await tx.get(ref);if(!snap.exists)throw fail('Lider bulunamadı.',404);
      const d=snap.data();tx.update(ref,{active:false,deleted:true,deletedAt:now(),version:Number(d.version||0)+1,pushTokens:[],updatedAt:now()});
    });return {deleted:true};
  }
  if (action === 'admin_leader_password') {
    const passwordHash = hashLeaderPassword(input.password);
    await ref.firestore.runTransaction(async tx=>{
      const snap=await tx.get(ref); if(!snap.exists) throw fail('Lider bulunamadı.',404);
      tx.update(ref,{passwordHash,version:Number(snap.data().version||0)+1,updatedAt:now()});
    });
    return {updated:true};
  }
  if (action === 'admin_leader_activity_remove_permission') {
    if (typeof input.allowed !== 'boolean') throw fail('Geçersiz silme yetkisi.');
    await ref.firestore.runTransaction(async tx=>{
      const snap=await tx.get(ref); if(!snap.exists) throw fail('Lider bulunamadı.',404);
      tx.update(ref,{canRemoveActivities:input.allowed,updatedAt:now()});
      const audit=collection('sgmActivityAudit').doc();
      tx.create(audit,{action:'leader_remove_permission_changed',at:now(),leaderId:username,allowed:input.allowed,actorId:'ADMIN'});
    });
    return {updated:true};
  }
  if (action === 'admin_leader_status') {
    if (typeof input.active !== 'boolean') throw fail('Geçersiz hesap durumu.');
    await ref.firestore.runTransaction(async tx=>{
      const snap=await tx.get(ref); if(!snap.exists||snap.data()?.deleted) throw fail('Lider bulunamadı.',404);
      tx.update(ref,{active:input.active,version:Number(snap.data().version||0)+1,updatedAt:now()});
    });
    return {updated:true};
  }
  throw fail('Geçersiz lider yönetim işlemi.');
}
