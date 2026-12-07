'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const path=require('node:path'),os=require('node:os'),{pathToFileURL}=require('node:url'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'..'),source=fs.readFileSync(path.join(root,'main.js'),'utf8');
const buildFingerprint=(()=>{const h=crypto.createHash('sha256');for(const n of ['index.html','grid.js','ai.js','config.js','generation.js','movement.js','progression.js','state.js','storage.js','presentation.js','game.js','touch-controls.js','desktop-weekly.js','rewards.js','reward-entry.js','reward-entry.css'].map(n=>'app/'+n).concat('rewards/local-play.js','rewards/ui/ascension.js','rewards/ui/ascension-view.js','rewards/ui/ascension.css','rewards/ui/shop.js','rewards/ui/shop.css','main.js')){h.update(n+'\0');h.update(fs.readFileSync(path.join(root,n)));h.update('\0');}return h.digest('hex');})();
const frame={senderFrame:{parent:null,url:pathToFileURL(path.join(root,'app/index.html')).href}};
const challenge={id:'OMM-W001',seed:20261204,difficulty:'standard',kind:'endurance',targetStage:null,closesAt:200000};
const runId='1'.repeat(32),attempt='synthetic-attempt-envelope',token='2'.repeat(64),replacement='3'.repeat(64);
const hud={challenge:challenge.id,runId,seed:challenge.seed,difficulty:challenge.difficulty,turns:4,stage:1,finish:'finished',board:'P'+'.'.repeat(99),defaultTuning:true};
const proof={...hud,replayStatus:'captured',replay:{replayVersion:1,...hud,commands:[{at:1000,type:'move',dx:1,dy:0}]}};
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'omm-journal-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const controls={secure:true,decision:0,failWrite:false,mode:'approve',legacy:false,port:'19991',token,requests:[],clipboard:[]};
 const key=crypto.randomBytes(32);
 const safeStorage={isEncryptionAvailable:()=>controls.secure,encryptString:s=>{
  const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key,iv);const b=Buffer.concat([cipher.update(s),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),b]);
 },decryptString:b=>{
  const decipher=crypto.createDecipheriv('aes-256-gcm',key,b.subarray(0,12));decipher.setAuthTag(b.subarray(12,28));return Buffer.concat([decipher.update(b.subarray(28)),decipher.final()]).toString();
 }};
 const disk={...fs,writeFileSync:(...args)=>{if(controls.failWrite)throw Error('fixture disk full');return fs.writeFileSync(...args);}};
 const app={isPackaged:false,getPath:()=>dir,getVersion:()=>'2.1.1',whenReady:()=>({then(){}}),on(){}};
 const boot=()=>{
  const handlers=new Map(),electron={app,safeStorage,ipcMain:{handle:(k,v)=>handlers.set(k,v)},clipboard:{writeText:s=>controls.clipboard.push(s)},dialog:{showMessageBox:async()=>({response:controls.decision})}};
  const mockFetch=async(url,opt={})=>{
   const route=new URL(url).pathname;controls.requests.push({route,body:opt.body});
   if(route==='/v2/weekly-challenge')return Response.json({challenge,desktopEntry:true,replayEntry:!controls.legacy,replayBuild:controls.wrongBuild?'f'.repeat(64):buildFingerprint});
   if(route==='/v1/weekly-link')return Response.json({token:controls.token});
   if(route==='/v2/weekly-attempt')return Response.json({challenge,runId,attempt,issuedAt:100000,expiresAt:challenge.closesAt});
   if(route.endsWith('weekly-submit')){
    if(controls.mode==='lost')throw Error('fixture lost response');
    if(controls.mode==='hold')return Response.json({status:'held',reason:'ATTEMPT_RELINKED'});
    return Response.json({receipt:'4'.repeat(32),status:'approved',personalRank:{rank:1,score:4,unit:'Turns'}});
   }
   throw Error('unexpected route');
  };
  const asyncDisk={...require('node:fs/promises'),readFile:async(file,...args)=>{
   const bytes=await require('node:fs/promises').readFile(file,...args);
   return controls.driftAsset&&file===path.join(root,controls.driftAsset)?Buffer.concat([bytes,Buffer.from('\n')]):bytes;
 }};
 vm.runInNewContext(source,{require:n=>n==='electron'?electron:n==='node:fs'?disk:n==='node:fs/promises'?asyncDisk:require(n),__dirname:root,process:{platform:'win32',env:{OMM_WEEKLY_TEST_PORT:controls.port}},console,URL,Buffer,fetch:mockFetch,AbortSignal});
  return (name,...args)=>handlers.get('omm:weekly-'+name)(frame,...args);
 };
 return {dir,controls,boot,file:path.join(dir,'weekly-pending.bin')};
}
async function begin(f){
 const call=f.boot();assert.equal((await call('link','a'.repeat(32))).linked,true);
 const start=await call('start');assert(start.challenge);return call;
}
test('encrypted capture is immediately durable; restart and lost response preserve exact request',async t=>{
 const f=fixture(t),call=await begin(f);
 const saved=await call('save',proof);assert.equal(saved.durable,true);assert.equal(saved.pending.turns,4);
 const bytes=fs.readFileSync(f.file);assert(!bytes.includes(Buffer.from(attempt)));assert(!bytes.includes(Buffer.from(token)));assert(!bytes.includes(Buffer.from('commands')));
 assert.equal((await call('start')).challenge,undefined);
 const restarted=f.boot();assert.equal((await restarted('pending')).pending.turns,4);
 f.controls.mode='lost';await assert.rejects(()=>restarted('submit'),/lost response/);assert.deepEqual(fs.readFileSync(f.file),bytes);
 f.controls.mode='approve';assert.equal((await f.boot()('submit')).status,'approved');assert(!fs.existsSync(f.file));
 const bodies=f.controls.requests.filter(r=>r.route==='/v2/weekly-submit').map(r=>r.body);assert.equal(bodies.length,2);assert.equal(bodies[0],bodies[1]);
});
test('relink hold retains encrypted result and copy excludes credentials and commands',async t=>{
 const f=fixture(t),call=await begin(f);await call('save',proof);const bytes=fs.readFileSync(f.file);
 f.controls.token=replacement;await call('link','b'.repeat(32));f.controls.mode='hold';
 assert.match((await f.boot()('submit')).message,/account link changed/);assert.deepEqual(fs.readFileSync(f.file),bytes);
 assert.equal((await call('copy-pending')).ok,true);const text=f.controls.clipboard[0];assert.match(text,/UNVERIFIED/);
 for(const forbidden of [attempt,token,replacement,runId,'commands'])assert(!text.includes(forbidden));
 assert.equal((await call('discard')).discarded,false);assert(fs.existsSync(f.file));
 f.controls.decision=1;assert.equal((await call('discard')).discarded,true);assert(!fs.existsSync(f.file));
});
test('corruption and missing encryption fail closed without replacement or network calls',async t=>{
 const f=fixture(t),call=await begin(f);await call('save',proof);
 fs.writeFileSync(f.file,'damaged synthetic ciphertext');const before=fs.readFileSync(f.file),count=f.controls.requests.length;
 const restart=f.boot();assert.equal((await restart('pending')).blocked,true);assert.equal((await restart('start')).challenge,undefined);
 assert.match((await restart('submit')).message,/storage/);assert.deepEqual(fs.readFileSync(f.file),before);assert.equal(f.controls.requests.length,count);
 f.controls.decision=0;assert.equal((await restart('discard')).discarded,false);assert.deepEqual(fs.readFileSync(f.file),before);
});
test('disk failure retains volatile result and retry commits exactly once; another save cannot replace it',async t=>{
 const f=fixture(t),call=await begin(f);f.controls.failWrite=true;
 const result=await call('save',proof);assert.equal(result.durable,false);assert.equal(result.pending.turns,4);assert(!fs.existsSync(f.file));
 assert.equal((await call('start')).challenge,undefined);f.controls.failWrite=false;
 assert.match((await call('save',{...proof,turns:5})).message,/earlier unsent/);
 assert.equal((await call('save',proof)).durable,true);assert.equal((await call('pending')).pending.turns,4);
});
test('different origin does not transmit saved request; secure storage unavailable prevents ranked start',async t=>{
 const f=fixture(t),call=await begin(f);await call('save',proof);f.controls.port='19992';const count=f.controls.requests.length;
 assert.match((await f.boot()('submit')).message,/another service environment/);assert.equal(f.controls.requests.length,count);
 f.controls.secure=false;assert.equal((await f.boot()('pending')).blocked,true);assert.equal((await f.boot()('start')).challenge,undefined);
});
test('serialized duplicate save and submit create only one outbound request',async t=>{
 const f=fixture(t),call=await begin(f);const results=await Promise.all([call('save',proof),call('save',proof)]);assert(results.every(r=>r.durable));
 const sent=await Promise.all([call('submit'),call('submit')]);assert.equal(sent.filter(r=>r.receipt).length,1);
 assert.equal(f.controls.requests.filter(r=>r.route==='/v2/weekly-submit').length,1);
});

test('no legacy fallback or wrong-build ranked start; saved recovery independent of eligibility',async t=>{
 const f=fixture(t),call=f.boot();await call('link','a'.repeat(32));
 for(const flag of ['legacy','wrongBuild']){f.controls[flag]=true;assert.equal((await call('challenge')).rankedEntry,false);assert.match((await call('start')).message,/unavailable/);f.controls[flag]=false;}
 assert.equal(f.controls.requests.filter(r=>r.route==='/v2/weekly-attempt').length,0);
 assert((await call('start')).challenge);await call('save',proof);const bytes=fs.readFileSync(f.file);f.controls.legacy=true;
 assert.equal((await f.boot()('pending')).pending.turns,4);assert.deepEqual(fs.readFileSync(f.file),bytes);
});

test('ranked fingerprint includes newly mounted reward assets without enabling a new build',async t=>{
 const f=fixture(t),call=f.boot();await call('link','a'.repeat(32));
 for(const asset of ['app/rewards.js','app/reward-entry.js','app/reward-entry.css','rewards/local-play.js','rewards/ui/ascension.js','rewards/ui/ascension-view.js','rewards/ui/ascension.css','rewards/ui/shop.js','rewards/ui/shop.css']){
  f.controls.driftAsset=asset;const restart=f.boot();assert.equal((await restart('challenge')).rankedEntry,false,asset);assert.equal((await restart('start')).challenge,undefined,asset);
 }
 assert.equal(f.controls.requests.filter(r=>r.route==='/v2/weekly-attempt').length,0);
 f.controls.driftAsset=null;assert((await f.boot()('start')).challenge);
});
