// Legacy logs often only contain the GM code in userInfo/message. Scan a bounded,
// date-ordered page on demand, without introducing new composite-index requirements.
const validDate=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+'T00:00:00+03:00'));
const normalize=s=>String(s||'').toLocaleLowerCase('tr').replace(/ı/g,'i').normalize('NFD').replace(/[\u0300-\u036f]/g,'');
const fail=message=>Object.assign(new Error(message),{status:400});
const safeId=s=>typeof s==='string'&&s.length<=180&&!!s&&!s.includes('/');
export function logMatches(row,{deskId,gmCode,type,userIds=[]}){
  if(deskId&&Number(row.deskId)!==Number(deskId))return false;
  if(type&&!normalize(row.type||row.action).includes(normalize(type)))return false;
  if(gmCode){
    const same=v=>String(v||'')===gmCode;
    const codeMatch=new RegExp('(?:^|[^0-9])'+gmCode+'(?:$|[^0-9])');
    if(![row.specialCode,row.studentCode,row.actorInfo].some(same)&&!userIds.includes(row.userId)&&!userIds.includes(row.actorId)&&!userIds.includes(row.actorFirebaseUid)&&!codeMatch.test([row.userInfo,row.message,row.studentCode,row.specialCode].join(' ')))return false;
  }
  return true;
}
export async function filteredLogsPage(collection,input={}){
  const {deskId='',gmCode='',type='',from='',to='',cursor=null,bucket='audit'}=input;
  if(deskId!==''&&(!Number.isInteger(Number(deskId))||Number(deskId)<1||Number(deskId)>35)||gmCode!==''&&!/^\d{8}$/.test(gmCode)||typeof type!=='string'||type.length>100||from&&!validDate(from)||to&&!validDate(to)||from&&to&&from>to||!['audit','legacy'].includes(bucket)||cursor!==null&&!safeId(cursor))throw fail('Geçersiz kayıt filtresi.');
  if(!deskId&&!gmCode&&!type&&!from&&!to)throw fail('En az bir filtre girin.');
  const col=collection(bucket==='audit'?'sgmAudit':'sgmLogs');
  let q=col.orderBy('time','desc');
  if(from)q=q.where('time','>=',Date.parse(from+'T00:00:00+03:00'));
  if(to)q=q.where('time','<',Date.parse(to+'T00:00:00+03:00')+86400000);
  if(cursor){const s=await col.doc(cursor).get();if(!s.exists)throw fail('Arşiv sayfası değişti; sorguyu yeniden başlatın.');q=q.startAfter(s);}
  const ids=[];
  if(gmCode){
    const [current,code]=await Promise.all([collection('sgmUsers').where('specialCode','==',gmCode).get(),collection('sgmAuthCodes').doc(gmCode).get()]);
    for(const u of current.docs)ids.push(u.id);
    if(code.exists&&code.data().userId)ids.push(code.data().userId);
  }
  const rows=await q.limit(250).get(),matched=[];
  for(const s of rows.docs){
    const r=s.data();
    if(!logMatches(r,{deskId,gmCode,type,userIds:ids}))continue;
    matched.push({id:s.id,time:r.time||0,type:r.type||r.action||'',deskId:r.deskId??null,userId:r.userId||'',userInfo:r.userInfo||'',actorId:r.actorId||'',actorInfo:r.actorInfo||'',message:r.message||'',deviceInfo:r.deviceInfo||'',locationInfo:r.locationInfo||''});
  }
  // Filter deletion markers just as the existing audit UI does.
  const markers=await Promise.all(matched.map(r=>collection('sgmDeletedRecords').doc('logs-'+r.id).get()));
  return {rows:matched.filter((r,i)=>!markers[i].exists),cursor:rows.docs.length===250?rows.docs.at(-1).id:null,scanned:rows.docs.length};
}
