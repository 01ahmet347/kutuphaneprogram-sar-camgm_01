import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createQrCameraQueue, qrCameraError } from '../src/qr-camera-session.js';
const flush = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((a,b) => { resolve=a; reject=b; }); return { promise, resolve, reject }; };
function fixture({ loadEngine, startGate, timeoutMs=1000 }={}) {
  const events=[], decodes=[], errors=[], scanners=[];
  class Engine {
    constructor(id) { this.id=id; scanners.push(this); events.push(`create:${id}`); }
    async start(camera, config, callback) { this.callback=callback; this.camera=camera; this.config=config; events.push(`start:${this.id}`); if(startGate) await startGate.promise; this.isScanning=true; }
    async stop() { events.push(`stop:${this.id}`); this.isScanning=false; }
    clear() { events.push(`clear:${this.id}`); }
  }
  let n=0;
  const queue=createQrCameraQueue({loadEngine:loadEngine || (async()=>Engine), createHost:()=>{const id=String(++n);return {id,remove:()=>events.push(`remove:${id}`)};}, onStatus:s=>events.push(s), onDecode:s=>decodes.push(s), onError:s=>errors.push(s),timeoutMs});
  return { queue, events, decodes, errors, scanners };
}
test('reads exactly once and preserves the original QR payload; stops camera', async()=>{
  const f=fixture(); f.queue.start(); await flush();
  assert.equal(f.scanners[0].camera.facingMode,'environment');
  assert.deepEqual(f.scanners[0].config.qrbox(160,120),{width:102,height:102});
  f.scanners[0].callback('SGM-4-original-code'); f.scanners[0].callback('SGM-5-other-code'); await flush();
  assert.deepEqual(f.decodes,['SGM-4-original-code']); assert.ok(f.events.includes('stop:1')); assert.ok(f.events.includes('clear:1')); assert.ok(f.events.includes('remove:1'));
});
test('closing before the engine loads prevents camera startup', async()=>{
  const gate=deferred(); const f=fixture({loadEngine:()=>gate.promise}); f.queue.start(); await flush(); f.queue.cancel(); gate.resolve(class {}); await flush(); assert.equal(f.scanners.length,0); assert.equal(f.errors.length,0);
});
test('closing during permission prompt stops old camera before reopening', async()=>{
  const gate=deferred(); const f=fixture({startGate:gate}); f.queue.start(); await flush(); f.queue.cancel(); f.scanners[0].callback('old'); f.queue.start(); await flush(); assert.equal(f.scanners.length,1); gate.resolve(); await flush(); await flush(); assert.equal(f.scanners.length,2); assert.ok(f.events.indexOf('stop:1')<f.events.indexOf('start:2')); assert.deepEqual(f.decodes,[]); f.queue.cancel(); await flush();
});
test('engine failure becomes a visible error and allows retry',async()=>{
  let n=0; const f=fixture({loadEngine:async()=>{n++;throw Error('chunk');}}); f.queue.start(); await flush(); assert.match(f.errors[0],/QR motoru başlatılamadı/); assert.doesNotMatch(f.errors[0],/İnternet bağlantınızı kontrol edin/); f.queue.start(); await flush(); assert.equal(n,2); assert.equal(f.errors.length,2);
});
test('camera permission denial is explained, resources cleaned',async()=>{
  const gate=deferred(); const f=fixture({startGate:gate}); f.queue.start(); await flush(); gate.reject(Object.assign(new Error('Permission denied'),{name:'NotAllowedError'})); await flush(); assert.match(f.errors[0],/Kamera izni/); assert.ok(f.events.includes('clear:1')); assert.ok(f.events.includes('remove:1')); assert.match(qrCameraError('NotReadableError'),/diğer uygulamaları/);
});
test('unresolved startup has a visible timeout; late completion is stopped on close',async()=>{
  const gate=deferred(); const f=fixture({startGate:gate,timeoutMs:15}); f.queue.start(); await new Promise(r=>setTimeout(r,35)); assert.match(f.errors[0],/henüz açılamadı/); f.queue.cancel(); gate.resolve(); await flush(); assert.ok(f.events.includes('stop:1')); assert.deepEqual(f.decodes,[]);
});
test('scanner uses same-origin bundled library and unchanged QR action dispatch',()=>{
  const app=readFileSync(new URL('../App.jsx',import.meta.url),'utf8'); const pkg=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')); const lock=JSON.parse(readFileSync(new URL('../package-lock.json',import.meta.url),'utf8'));
  assert.equal(pkg.dependencies['html5-qrcode'],'2.3.8'); assert.equal(lock.packages['node_modules/html5-qrcode'].version,'2.3.8'); assert.match(app,/import\s+\{\s*Html5Qrcode\s*\}\s+from\s+'html5-qrcode'/); assert.doesNotMatch(app,/import\('html5-qrcode'\)/); assert.match(app,/loadEngine: \(\) => Html5Qrcode/); assert.doesNotMatch(app,/unpkg\.com\/html5-qrcode/); assert.match(app,/Tekrar Dene/);
  for(const [mode,fn] of [['claim','claimDesk'],['verify','handleVerifyImHere'],['return_break','returnFromBreak'],['report','handleReportScan'],['admin_query','handleAdminQueryScan']]) assert.ok(app.includes(`scannerConfig.mode === '${mode}') ${fn}(qrData)`));
});
