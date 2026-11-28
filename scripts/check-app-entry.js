import { readFileSync, existsSync } from 'node:fs';
import assert from 'node:assert/strict';
import { APP_VERSION, APP_UPDATED_AT } from '../src/version.js';
const read = path => readFileSync(new URL('../'+path, import.meta.url), 'utf8');
export function checkAppEntry() {
  const main=read('main.js'), app=read('App.jsx'), css=read('tailwind.config.js');
  assert.match(main, /import App from ['"]\.\/App\.jsx['"]/);
  assert.match(css, /['"]\.\/App\.jsx['"]/);
  assert.ok(!existsSync(new URL('../kutuphaneprogramıguncell.jsx', import.meta.url)) || !main.includes('kutuphaneprogramıguncell.jsx'));
  for(const [id,label,component,endpoint] of [
    ['activity_history','Faaliyet Geçmişi ve Raporları','ActivityHistory','admin_activity_history'],
    ['audit_center','Sistem Denetim Merkezi','AuditCenter','admin_audit_page'],
    ['activities','Faaliyet Yönetimi','AdminActivities','admin_activity_list']
  ]) {
    assert.ok(app.includes(`id: '${id}'`) && app.includes(`label: '${label}'`), `Menu missing: ${id}`);
    assert.ok(app.includes(`adminTab === '${id}' && <${component} call={runAdminMaintenance}`), `Panel missing: ${id}`);
    assert.ok(read('api/admin-maintenance.js').includes(`'${endpoint}'`), `API missing: ${endpoint}`);
  }
  assert.ok(app.includes('Son Güncelleme: {APP_UPDATED_AT} · Sürüm {APP_VERSION}'));
  assert.match(APP_VERSION, /^\d{4}\.\d{2}\.\d{2}\.\d+$/);
  const [y,m,d]=APP_VERSION.split('.');assert.equal(APP_UPDATED_AT, `${d}.${m}.${y}`);
  assert.ok(app.includes('data-admin-tab={tab.id}'));
  assert.ok(app.includes('FeedbackReply record={record} call={runAdminMaintenance}'));
  assert.ok(app.includes('<FeedbackHistory '));
  return true;
}
checkAppEntry();
console.log('App.jsx entry, version, admin menu, panel and API wiring OK');
