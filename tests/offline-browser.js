"use strict";
// Real Chromium transport and process restart on a disposable loopback origin.
// No production traffic; no fixture files in release cache or distribution.
const fs=require("node:fs"),path=require("node:path"),os=require("node:os"),http=require("node:http"),a=require("node:assert/strict"),crypto=require("node:crypto"),{spawn,execFileSync}=require("node:child_process");
const {openLedger}=require("../rewards/ledger.js"),{openPurchaseJournal}=require("../rewards/ui/shop-access.js");
const root=path.resolve(__dirname,".."),sleep=ms=>new Promise(r=>setTimeout(r,ms)),tmp=fs.mkdtempSync(path.join(os.tmpdir(),"omm-offline-")),profile=path.join(tmp,"edge");
const edge=process.env.OMM_TEST_EDGE||"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const checks=[],pass=(ok,n)=>{a(ok,n);checks.push(n);console.log("PASS "+n)},json=x=>JSON.stringify(x),hash=x=>crypto.createHash("sha256").update(x).digest("hex");
const until=async(fn,n,ms=15000)=>{const end=Date.now()+ms;let last;while(Date.now()<end){try{last=await fn();if(last)return last}catch(e){last=e}await sleep(100)}throw Error(n+": "+String(last))};
function fixture(){
 const now=1800000000000,keys=crypto.generateKeyPairSync("ed25519"),issuer={issuer:"fixture-competition",audience:"fixture-rewards",scope:"fixture-scope",keyId:"fixture-key",publicKey:keys.publicKey};
 const l=openLedger(path.join(tmp,"ledger.db"),{fixtureIssuer:issuer,clock:()=>now}),j=openPurchaseJournal(path.join(tmp,"pending.db"));
 const c=l.accounts.issueChallenge(),body=json({version:1,environment:"fixture",issuer:issuer.issuer,audience:issuer.audience,scope:issuer.scope,keyId:issuer.keyId,purpose:"link",eventId:"fixture-event-"+crypto.randomUUID(),issuedAt:now,expiresAt:now+1000,challenge:c.challenge,browserProofHash:c.browserProofHash,subject:"fixture-sub-"+hash("offline")});
 const x=l.accounts.completeLink({challenge:c.challenge,browserProof:c.browserProof,envelope:{body,signature:crypto.sign(null,Buffer.from(body),keys.privateKey).toString("hex")}});
 l.grantFixture({account:x.accountId,operationId:"op-grant-offline",awardRef:"fixture-grant-offline",amount:6900});
 const shop=j.bind(l.accounts,x.token);for(const [rewardId,total] of [["demolition",200],["barricade",200],["spatial-anchor",4500]])a.equal(shop.purchase({rewardId,quantity:1,catalogVersion:1,total}).outcome,"confirmed");
 let dispatches=0;
 const lost=j.bind({...l.accounts,purchase(token,req){dispatches++;l.accounts.purchase(token,req);throw Error("lost upstream receipt")}},x.token);
 return {shop,lost,dispatches:()=>dispatches,close(){j.close();l.close()}}
}
async function launch(url,paid=true){
 const child=spawn(edge,["--headless","--disable-gpu","--no-first-run","--disable-background-networking","--disable-sync","--disable-component-update","--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1","--remote-debugging-port=0","--remote-debugging-address=127.0.0.1","--user-data-dir="+profile,"about:blank"],{stdio:"ignore"});
 let ws;
 try{
  const debug=await until(async()=>{const p=fs.readFileSync(path.join(profile,"DevToolsActivePort"),"utf8").split(/\r?\n/)[0];const info=await(await fetch("http://127.0.0.1:"+p+"/json/version")).json();return info.webSocketDebuggerUrl&&p},"CDP startup");
  const target=await until(async()=>{const targets=await(await fetch("http://127.0.0.1:"+debug+"/json/list")).json();return targets.find(t=>t.type==="page")},"page target");
  ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.addEventListener("open",r,{once:true});ws.addEventListener("error",j,{once:true})});
  let id=0;const call=(method,params={})=>new Promise((r,j)=>{
   const n=++id,finish=()=>{clearTimeout(timer);ws.removeEventListener("message",handler)},handler=e=>{const v=JSON.parse(e.data);if(v.id!==n)return;finish();v.error?j(Error(json(v.error))):r(v.result)};
   const timer=setTimeout(()=>{finish();j(Error("CDP timeout "+method))},30000);
   ws.addEventListener("message",handler);ws.send(json({id:n,method,params}));
  });
  const evaluate=async expression=>{const v=await call("Runtime.evaluate",{expression,awaitPromise:true,returnByValue:true});if(v.exceptionDetails)throw Error(v.exceptionDetails.exception?.description||v.exceptionDetails.text);return v.result.value};
  const network=offline=>call("Network.emulateNetworkConditions",{offline,latency:0,downloadThroughput:-1,uploadThroughput:-1});
  const navigate=async()=>{await call("Page.navigate",{url});await until(()=>evaluate("location.href==="+json(url)+"&&document.readyState==='complete'&&typeof window.__ommGetState==='function'"),"shipping document");if(paid){await until(()=>evaluate("typeof OMMRewardHost!=='undefined'"),"paid host");a(await evaluate("OMMRewardHost.then(x=>!!x)"))}};
  return {evaluate,network,navigate,async close(){try{await call("Browser.close")}catch{}ws.close();await until(()=>child.exitCode!==null||child.signalCode!==null,"Edge exit");await sleep(250)},child}
 }catch(e){ws?.close();child.kill();throw e}
}
async function main(){
 execFileSync(process.execPath,[path.join(root,"scripts/build-web.js"),"--check"],{cwd:root,stdio:"inherit"});
 execFileSync(process.execPath,[path.join(__dirname,"local-data.js")],{cwd:root,stdio:"inherit"});
 const freeDist=path.join(root,"dist/web"),dist=require("./reward-shell.js").rewardFixture(root),manifest=JSON.parse(fs.readFileSync(path.join(dist,"build-manifest.json"),"utf8")),names=new Set(Object.keys(manifest.files));
 // A second complete build is generated from a separate source directory.
 // Only a neutral test CSS source comment changes; never patch built files.
 const nextRoot=path.join(tmp,"next");for(const n of ["app","rewards","scripts","package.json"])fs.cpSync(path.join(root,n),path.join(nextRoot,n),{recursive:true});
 fs.appendFileSync(path.join(nextRoot,"app/reward-entry.css"),"\n/* isolated qualification generation */\n");
 execFileSync(process.execPath,[path.join(nextRoot,"scripts/build-web.js")],{cwd:nextRoot,stdio:"inherit"});
 const next=require("./reward-shell.js").rewardFixture(nextRoot),nextManifest=JSON.parse(fs.readFileSync(path.join(next,"build-manifest.json"),"utf8"));
 let transport=true,build=dist,corrupt=false,purchases=0,requests=0,networkFailures=0,servedNames=names;
 const f=fixture(),server=http.createServer(async(req,res)=>{
  requests++;if(!transport){networkFailures++;req.socket.destroy();return}
  let name;try{name=decodeURIComponent(req.url.slice(1))}catch{res.writeHead(400);return res.end()}
  if(name.startsWith("omm/fixture/")&&req.method==="POST"){
   const chunks=[];for await(const chunk of req)chunks.push(chunk);const input=JSON.parse(Buffer.concat(chunks).toString());
   try{
    let value;switch(name.slice(12)){
     case "probe":value={ok:true};break;
     case "view":value=f.shop.view();break;
     case "recover":value=f.shop.setConnected(true);break;
     case "purchase":purchases++;try{f.lost.purchase(input)}catch(e){if(e.message!=="lost upstream receipt")throw e}transport=false;networkFailures++;req.socket.destroy();return;
     default:res.writeHead(404);return res.end();
    }
    res.writeHead(200,{"Content-Type":"application/json","Cache-Control":"no-store"});return res.end(json(value))
   }catch(e){console.error("fixture route",e.message);res.writeHead(500);return res.end()}
  }
  const key=name==="omm/"?"index.html":name.startsWith("omm/")?name.slice(4):"";
  if(req.method!=="GET"||!servedNames.has(key)){res.writeHead(404);return res.end()}
  let bytes=fs.readFileSync(path.join(build,key));if(corrupt&&key==="reward-entry.css")bytes=Buffer.concat([bytes,Buffer.from("\n/* corrupt upload */")]);
  res.writeHead(200,{"Content-Type":key.endsWith(".html")?"text/html":key.endsWith(".css")?"text/css":key.endsWith(".png")?"image/png":"text/javascript","Cache-Control":"no-store"});res.end(bytes)
 });
 let b;
 try{
  await new Promise((r,j)=>{server.once("error",j);server.listen(0,"127.0.0.1",r)});
  const origin="http://127.0.0.1:"+server.address().port,scope=origin+"/omm/",url=scope+"index.html";
  const script=fs.readFileSync(path.join(__dirname,"local-worker.js"),"utf8"),parts=["grid","ai","config","generation","movement","progression","state","storage","presentation","rewards","game"].map(n=>scope+n+".js").concat(scope+"rewards/local-play.js");
  const worker='"use strict";\nimportScripts('+parts.map(json).join(",")+');\n'+fs.readFileSync(path.join(root,"rewards/browser-local.js"),"utf8")+"\n"+fs.readFileSync(path.join(__dirname,"local-data.generated.js"),"utf8")+"\n"+script.slice(script.indexOf("let host=null"));
  const setup=fs.readFileSync(path.join(__dirname,"offline-page.js"),"utf8");
  const seedWorker=async initialize=>b.evaluate(setup+"\nofflinePage("+json(worker)+","+initialize+")");
  const cacheInfo=async()=>b.evaluate("(async()=>{const names=(await caches.keys()).filter(x=>x.startsWith('omm-shell-v1:'));const result={};for(const n of names){const c=await caches.open(n);result[n]=(await c.keys()).length}return result})()");
  b=await launch(url);await b.navigate();
  await until(()=>b.evaluate("navigator.serviceWorker.getRegistration().then(r=>r?.active?.state==='activated')"),"static cache install");
  pass(Object.values(await cacheInfo())[0]===names.size-1,"complete hashed static shell acquired");
  await b.navigate();await until(()=>b.evaluate("!!navigator.serviceWorker.controller"),"controlled document");
  const generation=Object.keys(await cacheInfo())[0];
  await b.evaluate("caches.open('omm-unrelated-fixture').then(()=>true)");
  // Verify all bytes against the source-generated build manifest; no credentials,
  // test code or private API response may appear in the static cache.
  const verified=await b.evaluate("(async()=>{const c=await caches.open("+json(generation)+"),out={};for(const r of await c.keys()){const v=await c.match(r);out[decodeURIComponent(new URL(r.url).pathname).slice(5)]=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await v.arrayBuffer())),b=>b.toString(16).padStart(2,'0')).join('')}return out})()");
  const expected={...manifest.files};delete expected["sw.js"];a.deepEqual(verified,expected);pass(true,"every precached asset equals exact source build manifest");
  const spent=await seedWorker(true);a.equal(spent.pendingConsumption,1);a.equal(spent.run.slots[1].remaining,0);pass(true,"real worker committed initial consumable in shipping game");
  await b.evaluate("document.querySelector('[data-asc-focus=store]').click();true");
  await until(()=>b.evaluate("document.querySelector('.omm-shop')?.getAttribute('aria-busy')==='false'&&document.querySelector('.omm-shop-balance')?.textContent==='2,000 MC'"),"shop initial verified wallet");
  await b.evaluate("document.querySelector('[data-shop-focus=buy-demolition]').click();document.querySelector('[data-shop-focus=confirm]').click();true");
  await until(()=>!transport,"server drops committed purchase response");
  a.equal(f.dispatches(),1);a.equal(f.shop.view().balance,1800);a(f.shop.view().pending);
  pass(true,"actual loopback transport lost after committed debit; existing pending journal retained");
  await b.network(true);await until(()=>b.evaluate("!navigator.onLine"),"real browser offline signal");
  pass(await b.evaluate("fetch('/omm/fixture/probe',{method:'POST',body:'{}'}).then(()=>false,()=>true)"),"network request fails while game remains open");
  await b.evaluate("document.querySelector('.omm-shop-dialog-bar button').click();true");
  await b.evaluate("offlineTest.call('clock',{value:1800000002000})");
  const moved=await b.evaluate("(async()=>{const v=await offlineTest.local.view();return offlineTest.local.command(offlineTest.wire(v,{type:'move',dx:1,dy:0}))})()");
  a(moved.accepted);a.equal(moved.view.pendingConsumption,1);a.equal(moved.view.run.revision,spent.run.revision+1);
  pass(true,"canonical action commits during actual transport loss");
  const saved=moved.view,uses=await b.evaluate("offlineTest.call('uses')");a.equal(uses.length,1);
  const beforeRestart=Date.now();await b.close();b=null;
  b=await launch(url);await b.network(true);await b.navigate();
  pass(await b.evaluate("!navigator.onLine&&!!navigator.serviceWorker.controller&&document.querySelectorAll('#game').length===1"),"cold browser process opens cached shipping game with origin unavailable");
  a.deepEqual(await cacheInfo(),{[generation]:names.size-1});
  const restored=await seedWorker(false);a.deepEqual(restored.run,saved.run);a.equal(restored.pendingConsumption,1);a.deepEqual(await b.evaluate("offlineTest.call('uses')"),uses);
  pass(true,"new browser process reopens same durable run and spent charge without inventory admission");
  const restartedAt=Date.now()-beforeRestart;
  pass(await b.evaluate("(async()=>{try{await offlineTest.local.command("+json({runId:spent.run.runId,expectedRevision:spent.run.revision,expectedDigest:spent.run.digest,action:{type:"move",dx:1,dy:0}})+");return false}catch(e){return e.message==='LOCAL_STALE'}})()"),"stale pre-restart action cannot overwrite committed board");
  transport=true;await b.network(false);await until(()=>b.evaluate("navigator.onLine&&offlineTest.recovered()===1"),"automatic reconnect");
  const resumed=await b.evaluate("offlineTest.local.view()");a.deepEqual(resumed.run,saved.run);a.equal(resumed.inventory.demolition,1);a.equal(resumed.pendingConsumption,1);a.deepEqual(await b.evaluate("offlineTest.call('uses')"),uses);
  a.equal(f.shop.view().balance,1800);a.equal(f.shop.view().pending,null);a.equal(purchases,1);a.equal(f.dispatches(),1);
  pass(true,"actual reconnect recovers original purchase exactly once and preserves local consumption");
  // Eviction must not accept a newer/corrupt byte, but exact network repair
  // remains possible when the original source comes back.
  await b.evaluate("caches.open("+json(generation)+").then(c=>c.delete('/omm/reward-entry.css'))");
  corrupt=true;
  pass(await b.evaluate("fetch('/omm/reward-entry.css').then(()=>false,()=>true)"),"missing cache asset refuses mismatched network bytes");
  corrupt=false;
  a.equal(hash(await b.evaluate("fetch('/omm/reward-entry.css').then(r=>r.text())")),manifest.files["reward-entry.css"]);
  a.deepEqual(await cacheInfo(),{[generation]:names.size-1});pass(true,"exact original asset repairs evicted cache without reset");
  // Cache generation remains stable during a corrupted non-atomic deployment.
  build=next;corrupt=true;
  await b.evaluate("(async()=>{const r=await navigator.serviceWorker.getRegistration();await r.update();const w=r.installing;if(!w)throw Error('no candidate');await new Promise((resolve,reject)=>{const end=()=>{if(w.state==='redundant')resolve();else if(w.state==='installed')reject(Error('corrupt generation installed'))};w.addEventListener('statechange',end);end()});return true})()");
  a.deepEqual(await cacheInfo(),{[generation]:names.size-1});
  pass(true,"corrupt candidate install rejected; prior complete cache retained");
  corrupt=false;
  await b.evaluate("(async()=>{const r=await navigator.serviceWorker.getRegistration();await r.update();return true})()");
  await until(()=>b.evaluate("navigator.serviceWorker.getRegistration().then(r=>r.waiting?.state==='installed')"),"complete update waiting");
  pass(Object.keys(await cacheInfo()).length===2,"complete new generation waits while old game is open");
  const oldCss=await b.evaluate("fetch('/omm/reward-entry.css').then(r=>r.text())");
  a.equal(hash(oldCss),manifest.files["reward-entry.css"]);pass(true,"active document continues serving exact old assets");
  await b.close();b=null;transport=false;
  b=await launch(url);await b.network(true);await b.navigate();
  const updated=await b.evaluate("fetch('/omm/reward-entry.css').then(r=>r.text())");a.equal(hash(updated),nextManifest.files["reward-entry.css"]);
  pass(Object.keys(await cacheInfo()).length===1,"new generation cold starts offline after old client closes");
  const afterUpdate=await seedWorker(false);a.deepEqual(afterUpdate.run,saved.run);a.equal(afterUpdate.inventory.demolition,1);a.equal(afterUpdate.pendingConsumption,1);a.deepEqual(await b.evaluate("offlineTest.call('uses')"),uses);
  pass(true,"shell update preserves same engine checkpoint, inventory and consumption");
  // Roll back shell only; unchanged engine/schema. This is not installer rollback.
  transport=true;build=dist;await b.network(false);
  await b.evaluate("(async()=>{const r=await navigator.serviceWorker.getRegistration();await r.update();return true})()");
  await until(()=>b.evaluate("navigator.serviceWorker.getRegistration().then(r=>r.waiting?.state==='installed')"),"rollback waiting");
  await b.close();b=null;transport=false;b=await launch(url);await b.network(true);await b.navigate();
  a.equal(hash(await b.evaluate("fetch('/omm/reward-entry.css').then(r=>r.text())")),manifest.files["reward-entry.css"]);
  const rollback=await seedWorker(false);a.deepEqual(rollback.run,saved.run);a.equal(rollback.pendingConsumption,1);a.equal(rollback.inventory.demolition,1);a.deepEqual(await b.evaluate("offlineTest.call('uses')"),uses);
  pass(true,"same-engine shell rollback preserves checkpoint and use ledger");
  pass(await b.evaluate("caches.has('omm-unrelated-fixture')"),"cache cleanup leaves other origin storage untouched");
  // The release is now free-only. A test origin previously running the
  // paid fixture switches to the real free shell without deleting saves.
  const freeManifest=JSON.parse(fs.readFileSync(path.join(freeDist,"build-manifest.json"),"utf8"));
  transport=true;build=freeDist;servedNames=new Set(Object.keys(freeManifest.files));await b.network(false);
  await b.evaluate("(async()=>{const r=await navigator.serviceWorker.getRegistration();await r.update();return true})()");
  await until(()=>b.evaluate("navigator.serviceWorker.getRegistration().then(r=>r.waiting?.state==='installed')"),"free shell waiting");
  await b.close();b=null;transport=false;b=await launch(url,false);await b.network(true);await b.navigate();
  pass(await b.evaluate("!navigator.onLine&&!!navigator.serviceWorker.controller&&!!window.__ommGetState()"),"actual free Classic cold-starts offline");
  pass(await b.evaluate("!document.querySelector('#omm-open-ascension,#omm-open-rewards,#omm-reward-host,#omm-reward-status')&&typeof OMMRewardHost==='undefined'&&typeof OMMRewards==='undefined'&&typeof OMMLocalPlay==='undefined'&&typeof OMMAscension==='undefined'&&typeof OMMShop==='undefined'"),"free document has no reward controls or runtime globals");
  const freeCache=await b.evaluate("(async()=>{const names=(await caches.keys()).filter(x=>x.startsWith('omm-shell-v1:'));if(names.length!==1)return null;const c=await caches.open(names[0]);const out={};for(const req of await c.keys()){const r=await c.match(req);out[decodeURIComponent(new URL(req.url).pathname).slice(5)]=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await r.arrayBuffer())),x=>x.toString(16).padStart(2,'0')).join('')}return out})()");
  const freeExpected={...freeManifest.files};delete freeExpected["sw.js"];a.deepEqual(freeCache,freeExpected);
  pass(true,"free cache contains exact free assets only; earlier paid fixture cache retired");
  pass(await b.evaluate("Promise.all(['rewards.js','reward-entry.js','rewards/local-play.js','rewards/ui/shop.js'].map(n=>fetch('/omm/'+n).then(r=>!r.ok,()=>true))).then(a=>a.every(Boolean))"),"free offline cache cannot serve reward assets");
  const classic=await b.evaluate("(async()=>{document.querySelector('[data-command=manual]').click();const d=document.querySelector('.seed-dialog');d.querySelector('input[name=seed]').value='777';d.querySelector('button[type=submit]').click();const s=window.__ommGetState(),p=s.player,delta=[[1,0],[-1,0],[0,1],[0,-1]].find(([x,y])=>p.x+x>=0&&p.x+x<10&&p.y+y>=0&&p.y+y<10&&!s.walls.has((p.x+x)+','+(p.y+y))&&!s.enemies.some(e=>e.x===p.x+x&&e.y===p.y+y));if(!delta)return false;document.getElementById('game').dispatchEvent(new KeyboardEvent('keydown',{key:delta[0]===1?'ArrowRight':delta[0]===-1?'ArrowLeft':delta[1]===1?'ArrowDown':'ArrowUp',bubbles:true,cancelable:true}));for(let i=0;i<100;i++){if(window.__ommGetState().turns>0)return true;await new Promise(r=>setTimeout(r,10))}return false})()");
  pass(classic,"free Classic genuine offline move and existing Seed control");
  pass(await b.evaluate("caches.has('omm-unrelated-fixture')"),"free transition preserves unrelated origin cache");
  transport=true;await b.network(false);
  pass(await b.evaluate("Promise.all(['rewards.js','reward-entry.js','rewards/local-play.js','rewards/ui/shop.js'].map(n=>fetch('/omm/'+n).then(r=>r.status===404))).then(a=>a.every(Boolean))"),"free online distribution returns 404 for reward assets");
  fs.writeFileSync(path.join(root,"offline-browser.json"),json({checks,networkFailures,requests,purchases,dispatches:f.dispatches(),restartWallMs:restartedAt,cacheFiles:names.size-1,profile,mode:rollback.run.state.seedMode,fixtureManifest:hash(fs.readFileSync(path.join(dist,"build-manifest.json"))),freeManifest:hash(fs.readFileSync(path.join(freeDist,"build-manifest.json")))}));
  a.equal(checks.length,26);console.log("PASS "+checks.length+" / "+checks.length+" offline browser checks");
 }finally{if(b)await b.close().catch(()=>{b.child.kill()});await new Promise(r=>server.close(r));f.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1});
