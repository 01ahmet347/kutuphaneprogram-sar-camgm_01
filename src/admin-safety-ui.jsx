import React,{useEffect,useRef,useState} from 'react';
import { collection as firestoreCollection, query, where, onSnapshot, getDocsFromServer } from 'firebase/firestore';
import { normalizeAdminPreferences, backupReminderDue, PANEL_BACKUP_COLLECTIONS } from './admin-preferences.js';
const dateTime=at=>at?new Date(at).toLocaleString('tr-TR',{timeZone:'Europe/Istanbul'}):'Henüz onaylanmadı';
const button='px-4 py-2.5 rounded-xl font-bold text-sm disabled:opacity-50';
const input='w-full border border-slate-300 rounded-xl p-3 mt-1';

export function ManualViolationForm({user,initialReason,onIssue,onBack}){
  const pendingKey='sgm_manual_violation_pending_'+user.id;
  const [savedOperation]=useState(()=>{try{return JSON.parse(sessionStorage.getItem(pendingKey)||'null');}catch{return null;}});
  const [reason,setReason]=useState(savedOperation?.reason||initialReason||''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[done,setDone]=useState(false);
  const operation=useRef(savedOperation),inFlight=useRef(false);
  const submit=async e=>{
    e.preventDefault();
    if(inFlight.current||done||!reason.trim())return;
    // Keep the same key and reason after uncertain delivery, even on retry.
    if(!operation.current) {
      const bytes=new Uint8Array(16);globalThis.crypto.getRandomValues(bytes);
      operation.current={requestId:Array.from(bytes,v=>v.toString(16).padStart(2,'0')).join(''),reason:reason.trim()};
      if(!window.confirm(user.name+' adlı öğrenciye 1 ihlal verilecek. Mevcut haftalık ihlal cezası kuralları geçerlidir. Onaylıyor musunuz?')){operation.current=null;return;}
    }
    try{sessionStorage.setItem(pendingKey,JSON.stringify(operation.current));}catch{}
    inFlight.current=true;setBusy(true);setError('');
    try{await onIssue({userId:user.id,...operation.current});try{sessionStorage.removeItem(pendingKey);}catch{}setDone(true);}
    catch(e){setError(e.message||'İşlem doğrulanamadı. Aynı işlemle tekrar deneyebilirsiniz.');}
    finally{inFlight.current=false;setBusy(false);}
  };
  return <form onSubmit={submit} className="space-y-4">
    <div className="rounded-xl bg-slate-50 p-3"><b>{user.name}</b><p className="text-xs text-slate-600">GM Özel Kod: {user.specialCode||'—'}</p></div>
    {done?<div role="status" className="bg-green-50 text-green-800 p-4 rounded-xl">İhlal ve gerekçesi sunucuda kaydedildi. Öğrenci hesabında görüntülenebilir.</div>:<>
      <label className="block font-bold text-red-900">İhlal gerekçesi<textarea className={input} value={reason} maxLength={300} rows={5} required disabled={busy||!!operation.current} onChange={e=>setReason(e.target.value)} placeholder="Neden ihlal verildiğini yazın."/></label>
      <p className="text-xs text-slate-600">1 ihlal kaydı oluşturulur. Son 7 gün içindeki ikinci ihlalde mevcut 7 günlük kısıtlama kuralı uygulanır. Bu işlem doğrudan masa boşaltmaz veya QR kodlarını değiştirmez.</p>
      {error&&<p role="alert" className="bg-red-50 text-red-800 p-3 rounded-xl">{error} İşlem belirsizse aynı butonla tekrar deneyin; ikinci ihlal oluşturulmaz.</p>}
      <button type="submit" disabled={busy||!reason.trim()} className={`${button} w-full bg-red-600 text-white`}>{busy?'Sunucu doğrulanıyor…':operation.current?'Aynı İşlemi Tekrar Kontrol Et':'İhlal Ver ve Bildir'}</button>
    </>}
    <button type="button" disabled={busy} className={`${button} w-full bg-slate-100 text-slate-800`} onClick={onBack}>Kullanıcı Bilgilerine Dön</button>
  </form>;
}

export function StudentViolationNotices({db,appId,userId,authUid}){
  const [rows,setRows]=useState([]),[error,setError]=useState('');
  useEffect(()=>{
    setRows([]);setError('');
    if(!db||!userId||authUid!==userId)return;
    const source=query(firestoreCollection(db,'artifacts',appId,'public','data','sgmViolationNotices'),where('userId','==',userId));
    return onSnapshot(source,{includeMetadataChanges:true},snap=>{
      if(snap.metadata.fromCache)return;
      setRows(snap.docs.map(d=>({...d.data(),id:d.id})).filter(r=>r.userId===userId).sort((a,b)=>Number(b.time)-Number(a.time)));
      setError('');
    },()=>setError('İhlal bildirimleri şu anda getirilemedi.'));
  },[db,appId,userId,authUid]);
  if(!rows.length)return error?<p role="status" className="text-xs text-slate-500">{error}</p>:null;
  return <section className="border border-red-200 bg-white rounded-2xl p-4 space-y-3">
    <h2 className="font-black text-red-800">İhlal Bildirimleri ({rows.length})</h2>
    <div role="status" className="rounded-xl bg-red-50 p-3 border border-red-100">
      <div className="text-xs font-bold text-red-700">{dateTime(rows[0].time)} · {rows[0].type==='IHBAR_TAKIP_BILDIRIMI'?'İhbar bilgilendirmesi':'1 ihlal verildi'}</div>
      <p className="mt-2 break-words whitespace-pre-wrap text-slate-800">{rows[0].reason}</p>
    </div>
    {rows.length>1&&<details className="space-y-2"><summary className="font-bold text-sm cursor-pointer">Önceki ihlal bildirimleri</summary>{rows.slice(1).map(row=><div key={row.id} className="rounded-xl border p-3"><p className="text-xs text-slate-500">{dateTime(row.time)} · {row.type==='IHBAR_TAKIP_BILDIRIMI'?'İhbar bilgilendirmesi':'1 ihlal'}</p><p className="break-words whitespace-pre-wrap">{row.reason}</p></div>)}</details>}
    {error&&<p role="status" className="text-xs text-amber-700">{error}</p>}
  </section>;
}

export function BackupReminder({preferences,now,onOpen}){
  if(!preferences||!backupReminderDue(preferences,now))return null;
  return <section role="status" className="mb-4 flex flex-wrap items-center justify-between gap-3 p-4 bg-amber-50 border-2 border-amber-300 rounded-2xl">
    <div className="flex-1 min-w-[180px]"><h2 className="font-black text-amber-950">Haftalık Veri Yedekleme Hatırlatması</h2><p className="text-sm text-amber-900 mt-1 break-words">{preferences.backupReminderText}</p><p className="mt-1 text-xs text-amber-800">Son onaylı yedek: {dateTime(preferences.lastBackupConfirmedAt)}</p></div>
    <button type="button" onClick={onOpen} className={`${button} bg-amber-700 text-white`}>Yedekleme İşlemlerine Git</button>
  </section>;
}

export function AdminBackupPanel({preferences,onSave,confirmBackup,db,appId,authorize,currentUid,onTab}){
  const [draft,setDraft]=useState(()=>normalizeAdminPreferences(preferences)),[busy,setBusy]=useState(''),[status,setStatus]=useState(''),[error,setError]=useState(''),[downloadStarted,setDownloadStarted]=useState(false);
  const locked=useRef(false);
  useEffect(()=>setDraft(normalizeAdminPreferences(preferences)),[preferences]);
  const set=(key,value)=>setDraft(prev=>({...prev,[key]:value}));
  const run=async(kind,fn)=>{
    if(locked.current)return;
    locked.current=true;setBusy(kind);setError('');setStatus('');
    try{await fn();}catch(e){setError(e.message||'İşlem tamamlanamadı.');}finally{locked.current=false;setBusy('');}
  };
  const download=()=>run('download',async()=>{
    setDownloadStarted(false);
    if(!db||!appId)throw new Error('Canlı Firebase bağlantısı gerekli.');
    await authorize();
    const uid=currentUid();
    if(!uid)throw new Error('YP oturumu gerekli.');
    const startedAt=new Date().toISOString(),collections={};
    // Never substitute cached/partial rows for a failed server read.
    for(const name of PANEL_BACKUP_COLLECTIONS){
      if(currentUid()!==uid)throw new Error('Yönetici oturumu değişti. Dosya oluşturulmadı.');
      const snap=await getDocsFromServer(firestoreCollection(db,'artifacts',appId,'public','data',name));
      collections[name]=snap.docs.map(d=>({id:d.id,data:d.data()}));
    }
    if(currentUid()!==uid)throw new Error('Yönetici oturumu değişti.');
    const blob=new Blob([JSON.stringify({format:'sgm-yp-core-readonly-backup',version:1,appId,startedAt,completedAt:new Date().toISOString(),collections},null,2)],{type:'application/json;charset=utf-8'});
    const url=URL.createObjectURL(blob),a=document.createElement('a');
    a.href=url;a.download=`SGM_Haftalik_Veriler_${new Date().toISOString().slice(0,10)}.json`;
    document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),10000);
    setDownloadStarted(true);setStatus('Dosya indirmeye gönderildi. Dosyanın açıldığını ve güvenli bir yerde saklandığını kontrol edip onaylayın.');
  });
  return <div className="max-w-3xl space-y-4 mx-auto">
    <section className="p-5 bg-white border rounded-2xl space-y-3">
      <h2 className="text-xl font-black text-slate-900">Haftalık Veri Yedekleme</h2>
      <p className="text-sm text-slate-700">Son onaylanan yedek: <b>{dateTime(preferences?.lastBackupConfirmedAt)}</b></p>
      <p className="text-sm text-slate-600">Kullanıcılar, masalar, QR bilgileri, sistem ayarları, mesajlar ve arşiv kayıtlarının güncel sunucu kopyasını indirir. Kaynak belgelere yazılmaz.</p>
      <p className="text-xs text-amber-900 bg-amber-50 rounded-lg p-3">Dosya kişisel bilgiler ve giriş bilgileri içerir. Güvenli, erişimi sınırlı bir yerde saklayın. Bu panel yedeği tam Firestore yedeği değildir; API'ye özel lider, faaliyet ve kayıt verileri için mevcut tam yedekleme komutunu kullanın. Dosya farklı anlarda okunan koleksiyonları içerir, canlı sistemin tek bir andaki görüntüsü değildir.</p>
      <button type="button" disabled={!!busy||!db} onClick={download} className={`${button} w-full bg-blue-600 text-white`}>{busy==='download'?'Sunucudan veriler okunuyor…':'Haftalık Verileri İndir (JSON)'}</button>
      <button type="button" disabled={!!busy} onClick={()=>run('confirm',async()=>{if(!window.confirm('Yedek dosyasını açıp güvenli konuma kaydettiğinizi onaylıyor musunuz?'))return;await confirmBackup();setDownloadStarted(false);setStatus('Yedekleme tarihi kaydedildi.');})} className={`${button} w-full ${downloadStarted?'bg-emerald-700 text-white':'bg-slate-100 text-slate-800'}`}>Yedek Aldığımı Onayla</button>
      <div className="flex flex-wrap gap-2">{[['users','Kullanıcı Yedeği'],['violations','İhlal Arşivi'],['logs','Sistem Kayıtları'],['qr_backup','QR Yedekleri']].map(([id,label])=><button type="button" key={id} onClick={()=>onTab(id)} className="px-3 py-2 bg-slate-100 rounded-lg text-xs font-bold">{label}</button>)}</div>
    </section>
    <form onSubmit={e=>{e.preventDefault();run('save',async()=>{await onSave(draft);setStatus('YP tercihleri kaydedildi.');});}} className="bg-white rounded-2xl border p-5 space-y-4">
      <h2 className="text-lg font-black">Hatırlatma ve Mesaj Ayarları</h2>
      <label className="flex gap-2 items-center font-bold"><input type="checkbox" checked={draft.backupReminderEnabled} onChange={e=>set('backupReminderEnabled',e.target.checked)}/> Yedekleme hatırlatmasını göster</label>
      <label className="block font-semibold">Hatırlatma aralığı (gün)<input className={input} type="number" min={1} max={30} step={1} required value={draft.backupIntervalDays} onChange={e=>set('backupIntervalDays',Number(e.target.value))}/></label>
      <label className="block font-semibold">Hatırlatma metni<textarea className={input} rows={3} required maxLength={300} value={draft.backupReminderText} onChange={e=>set('backupReminderText',e.target.value)}/></label>
      <label className="block font-semibold">Varsayılan haksız ihbar gerekçesi<textarea className={input} rows={3} maxLength={300} value={draft.defaultViolationReason} onChange={e=>set('defaultViolationReason',e.target.value)}/></label>
      <p className="text-xs text-slate-500">Gerekçe her ihlal işleminde ayrıca düzenlenebilir. Kaydedilmiş eski ihlal mesajları değişmez.</p>
      <button disabled={!!busy||!preferences} className={`${button} w-full bg-slate-900 text-white`}>{busy==='save'?'Kaydediliyor…':'Tercihleri Kaydet'}</button>
    </form>
    {status&&<p role="status" className="rounded-xl p-3 bg-green-50 text-green-800">{status}</p>}
    {error&&<p role="alert" className="rounded-xl p-3 bg-red-50 text-red-800">{error}</p>}
  </div>;
}
