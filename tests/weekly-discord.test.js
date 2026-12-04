'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {test} = require('node:test');
const handlers = new Map(), opened = [], copied = [];
const root = path.resolve(__dirname, '..');
let failOpen = false;
const mockElectron = {
  app:{whenReady:()=>({then(){}}),on(){},isPackaged:true},
  ipcMain:{handle:(k,v)=>handlers.set(k,v)},
  shell:{openExternal:async url=>{if(failOpen)throw Error('offline');opened.push(url);}},
  clipboard:{writeText:text=>copied.push(text)}
};
vm.runInNewContext(fs.readFileSync(path.join(root,'main.js'),'utf8'),{
 require:name=>name==='electron'?mockElectron:require(name),__dirname:root,
 process,console,URL
});
const call=handlers.get('omm:weekly-discord');
const frame={senderFrame:{parent:null,url:pathToFileURL(path.join(root,'app','index.html')).href}};
test('exact approved invite and status destinations',async()=>{
 await call(frame,'join');await call(frame,'status');await call(frame,'copy');
 assert.deepEqual(opened,['https://discord.gg/6VUpJrGMh5','https://discord.com/channels/1465431517420454145/1465651623341723809']);
 assert.deepEqual(copied,['/omm-status']);
});
test('reject arbitrary destination, extra argument, subframe and unrelated origin',async()=>{
 for(const args of [[frame,'https://example.invalid'],[frame,'join','https://example.invalid'],[frame,{}],[frame,'__proto__']]){
  await assert.rejects(()=>call(...args));
 }
 assert.throws(()=>call({senderFrame:{...frame.senderFrame,parent:{}}},'join'));
 assert.throws(()=>call({senderFrame:{parent:null,url:'https://example.invalid/'}},'status'));
 assert.throws(()=>call({senderFrame:null},'copy'));
 assert.equal(opened.length,2);assert.equal(copied.length,1);
});
test('shell failure surfaces instead of reporting success',async()=>{
 failOpen=true;await assert.rejects(()=>call(frame,'join'),/offline/);failOpen=false;
});
test('preload does not expose unrestricted renderer bridge',()=>{
 const source=fs.readFileSync(path.join(root,'main.js'),'utf8');
 assert.match(source,/contextIsolation: true/);
 assert.match(source,/nodeIntegration: false/);
 assert.match(source,/sandbox: true/);
 assert.match(source,/setWindowOpenHandler\(\(\) => \(\{ action: "deny" \}\)\)/);
 assert.match(source,/will-navigate/);
 assert.doesNotMatch(source,/ipcMain\.handle\([^\n]*openExternal/);
});
