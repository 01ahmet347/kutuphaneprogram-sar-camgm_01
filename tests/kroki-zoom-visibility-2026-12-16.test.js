import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import path from 'node:path';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {build} from 'esbuild';
import {validateSettingsPatch,updateSystemSettings} from '../server/settings-update.js';

const src=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8');

test('zoom visibility is an independent boolean patch, preserving stored settings',()=>{
  const old={openTime:'07:00',closeTime:'22:00',shortBreakCount:5,registrationFormUrl:'https://forms.gle/test',customFlag:'preserved'};
  assert.deepEqual(validateSettingsPatch({showKrokiZoomControls:true},old),{...old,showKrokiZoomControls:true});
  assert.deepEqual(validateSettingsPatch({showKrokiZoomControls:false},{...old,showKrokiZoomControls:true}),{...old,showKrokiZoomControls:false});
  for(const v of [undefined,null,0,1,'true','false',{}])assert.throws(()=>validateSettingsPatch({showKrokiZoomControls:v},old));
});

test('opening/closing controls reads and writes only the config settings document; no active user/desk/balance write',async()=>{
  let config={openTime:'07:00',closeTime:'22:00',shortBreakCount:5,longBreakCount:2,hourlyBreakCount:1,reportDeskWaitMinutes:20,registrationFormUrl:'https://forms.gle/test'};
  const previous={...config};
  const records={student:{activeDeskId:8,breaks:{short:3,long:1},specialCode:'12345678',pin:'87654321'},desk:{id:8,occupant:'student',status:'on_break',breakEndTime:123456,qrCode:'unchanged'}};
  const before=structuredClone(records);
  const reads=[],writes=[];
  for(const value of [true,false]) {
    const result=await updateSystemSettings({patch:{showKrokiZoomControls:value},
      collection:name=>({doc:id=>name+'/'+id}),
      runTransaction:callback=>callback({
        get:async ref=>{reads.push(ref);assert.equal(ref,'sgmConfig/settings');return {exists:true,data:()=>config};},
        set:(ref,patch,options)=>{writes.push({ref,patch,options});assert.equal(ref,'sgmConfig/settings');config={...config,...patch};}
      })
    });
    assert.equal(result.settings.showKrokiZoomControls,value);
    assert.deepEqual(result.updatedBalances,[]);assert.equal(result.usersAdjusted,0);
  }
  assert.deepEqual(config,{...previous,showKrokiZoomControls:false});
  assert.deepEqual(reads,['sgmConfig/settings','sgmConfig/settings']);
  assert.deepEqual(writes,[{ref:'sgmConfig/settings',patch:{showKrokiZoomControls:true},options:{merge:true}},{ref:'sgmConfig/settings',patch:{showKrokiZoomControls:false},options:{merge:true}}]);
  assert.deepEqual(records,before);
});

test('viewport renders reset in every state, only explicitly enabled zoom controls are visible',async()=>{
  const root=fileURLToPath(new URL('..',import.meta.url));
  const temp=await mkdtemp(path.join(root,'.zoom-visibility-test-'));
  try{
    const output=path.join(temp,'viewport.mjs');
    await build({entryPoints:[path.join(root,'src/kroki-viewport.jsx')],outfile:output,bundle:true,platform:'node',format:'esm',external:['react'],logLevel:'silent'});
    const {KrokiViewport}=await import(pathToFileURL(output).href);
    const fixture=[{type:'desk',x:100,y:100,w:90,h:80}];
    const render=props=>renderToStaticMarkup(React.createElement(KrokiViewport,{elements:fixture,...props},React.createElement('button',null,'Masa 1')));
    for(const props of [{},{showZoomControls:false},{showZoomControls:'true'}]){
      const html=render(props);
      assert.doesNotMatch(html,/aria-label="(?:Yakınlaştır|Uzaklaştır)"/);
      assert.doesNotMatch(html,/aria-live="polite"/);
      assert.match(html,/Tamamını Gör/);
      assert.match(html,/Masa 1/);
    }
    const enabled=render({showZoomControls:true});
    assert.match(enabled,/aria-label="Yakınlaştır"/);assert.match(enabled,/aria-label="Uzaklaştır"/);
    assert.match(enabled,/aria-live="polite"/);assert.match(enabled,/Tamamını Gör/);
  }finally{await rm(temp,{recursive:true,force:true});}
});

test('default is hidden; shared student/public/YP viewport and leader live settings use the same visibility field',()=>{
  const app=src('App.jsx');
  assert.match(app,/showKrokiZoomControls: false/);
  assert.match(app,/KrokiViewport elements=\{visibleLayoutElements\} showZoomControls=\{showZoomControls\}/);
  assert.equal((app.match(/showZoomControls=\{settings.showKrokiZoomControls === true\}/g)||[]).length,2);
  assert.match(app,/showZoomControls=\{live.settings.showKrokiZoomControls === true\}/);
  assert.match(app,/runAdminMaintenance\('update_settings', \{ patch: \{ showKrokiZoomControls: nextValue \} \}\)/);
  assert.match(app,/aria-checked=\{settings.showKrokiZoomControls === true\}/);
  assert.match(app,/onSnapshot\(getLiveSettingsDoc\(\), snap =>/);
});
