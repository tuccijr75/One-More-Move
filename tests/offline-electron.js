"use strict";
// Native restart qualification harness; never packaged. The exact ASAR
// payload is mounted at the same path across processes and versions.
const {app,session}=require("electron"),fs=require("node:fs"),path=require("node:path"),os=require("node:os"),a=require("node:assert/strict"),{pathToFileURL}=require("node:url");
const root=path.resolve(__dirname,".."),work=path.resolve(process.env.OMM_OFFLINE_WORK||""),phase=process.env.OMM_OFFLINE_PHASE,archive=path.join(work,"active.asar"),profile=path.join(work,"profile");
if(path.dirname(work)!==path.resolve(os.tmpdir())||!path.basename(work).startsWith("omm-native-offline-")||!["save","resume","rollback","upgrade","longgap"].includes(phase)||!fs.existsSync(archive))throw Error("ISOLATED_NATIVE_SCOPE");
fs.mkdirSync(profile,{recursive:true});app.setPath("userData",profile);app.setPath("sessionData",profile);app.setName("OMM Offline Qualification");
process.env.OMM_WEEKLY_TEST_PORT="1";
app.commandLine.appendSwitch("disable-background-networking");app.commandLine.appendSwitch("disable-sync");app.commandLine.appendSwitch("disable-component-update");app.commandLine.appendSwitch("host-resolver-rules","MAP * ~NOTFOUND, EXCLUDE 127.0.0.1");
let tested=false;
app.whenReady().then(()=>{
 session.defaultSession.webRequest.onBeforeRequest({urls:["http://*/*","https://*/*"]},(_details,callback)=>callback({cancel:true}));
 session.defaultSession.enableNetworkEmulation({offline:true});
});
app.on("browser-window-created",(_event,win)=>{
 if(tested)return;tested=true;win.hide();
 win.webContents.once("did-finish-load",async()=>{
  try{
   const prefs=win.webContents.getLastWebPreferences();a.equal(prefs.sandbox,true);a.equal(prefs.contextIsolation,true);a.equal(prefs.nodeIntegration,false);
   const evaluate=expression=>win.webContents.executeJavaScript(expression);
   // Apply outage to the actual loaded renderer target, not an assumed
   // global online flag. Independently prove an HTTP request cannot complete.
   win.webContents.debugger.attach("1.3");
   await win.webContents.debugger.sendCommand("Network.emulateNetworkConditions",{offline:true,latency:0,downloadThroughput:-1,uploadThroughput:-1});
   const env=await evaluate("({require:typeof require,process:typeof process,online:navigator.onLine,protocol:location.protocol,weekly:!!document.querySelector('.weekly-launcher'),classic:!!window.__ommGetState?.()})");
   a.deepEqual(env,{require:"undefined",process:"undefined",online:false,protocol:"file:",weekly:true,classic:true});
   a(await evaluate("fetch('http://127.0.0.1:1/omm-offline-probe').then(()=>false,()=>true)"));
   a(await evaluate("!navigator.serviceWorker||navigator.serviceWorker.getRegistrations().then(r=>r.length===0,()=>true)"));
   a(await evaluate("OMMRewardHost.then(x=>!!x)"));a.equal(app.getPath("userData"),profile);
   a.equal(process.versions.electron,"45.5.0");
   a.equal(await evaluate("location.href"),pathToFileURL(path.join(archive,"app/index.html")).href);
   const fixture=fs.readFileSync(path.join(__dirname,"local-worker.js"),"utf8");
   const parts=["grid","ai","config","generation","movement","progression","state","storage","presentation","rewards","game"].map(n=>pathToFileURL(path.join(archive,"app",n+".js")).href).concat(pathToFileURL(path.join(archive,"rewards/local-play.js")).href);
   const worker='"use strict";\nimportScripts('+parts.map(JSON.stringify).join(",")+');\n'+fs.readFileSync(path.join(root,"rewards/browser-local.js"),"utf8")+"\n"+fs.readFileSync(path.join(__dirname,"local-data.generated.js"),"utf8")+"\n"+fixture.slice(fixture.indexOf("let host=null"));
   const initial=await evaluate(fs.readFileSync(path.join(__dirname,"offline-page.js"),"utf8")+"\nofflinePage("+JSON.stringify(worker)+","+(phase==="save")+")");
   let view=initial,uses=await evaluate("offlineTest.call('uses')"),gapWallMs=null;
   const read=n=>JSON.parse(fs.readFileSync(path.join(work,n+".json"),"utf8"));
   if(phase==="save"){a.equal(view.pendingConsumption,1);a.equal(view.run.slots[1].remaining,0);a.equal(uses.length,1)}
   else{
    const saved=read(phase==="resume"?"save":phase==="rollback"?"resume":phase==="upgrade"?"rollback":"upgrade");
    a.deepEqual(initial.run,saved.view.run);a.deepEqual(initial.inventory,saved.view.inventory);a.deepEqual(uses,saved.uses);
    if(phase==="resume"){
     await evaluate("offlineTest.call('clock',{value:1800000002000})");
     view=await evaluate("(async()=>{const before=await offlineTest.local.view(),canvas=document.getElementById('game');canvas.focus();canvas.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}));return offlineTest.wait(async()=>{const v=await offlineTest.local.view();return v.run.revision>before.run.revision?v:false})})()");
     a.equal(view.run.revision,initial.run.revision+1);a.equal(view.pendingConsumption,1);a.deepEqual(await evaluate("offlineTest.call('uses')"),uses)
    }
    if(phase==="longgap"){
     await evaluate("offlineTest.call('clock',{value:1800000000000+30*86400000})");
     const ready=await evaluate("offlineTest.local.view()");a.equal(ready.timing.catalogCooldownMs,0);a.equal(ready.timing.focusCooldownMs,0);
     const t=performance.now();
     const result=await evaluate("(async()=>{const v=await offlineTest.local.view(),s=v.run.state;let target;for(let y=0;y<10&&!target;y++)for(let x=0;x<10&&!target;x++){const t={position:{x,y}};if(OMMRewards.planActivation({...s,runId:v.run.runId,walls:new Set(s.walls)},s.ascension.run,2,t).ok)target=t}if(!target)throw Error('no barricade target');return offlineTest.local.command(offlineTest.wire(v,{type:'reward',slot:2,target}))})()");
     gapWallMs=Math.round(performance.now()-t);a(result.accepted);view=result.view;uses=await evaluate("offlineTest.call('uses')");
     a.equal(view.pendingConsumption,2);a.equal(view.run.slots[2].remaining,0);a.equal(view.run.state.clockMs>=30*86400000,true);a.equal(uses.length,2);a.deepEqual(uses.slice(0,1),saved.uses)
    }
   }
   const receipt={phase,view,uses,gapWallMs,profile,offline:env.online===false,version:process.versions.electron};
   // Commit evidence only after the real IndexedDB transaction has completed.
   fs.writeFileSync(path.join(work,phase+".tmp"),JSON.stringify(receipt));fs.renameSync(path.join(work,phase+".tmp"),path.join(work,phase+".json"));
   console.log("PASS native "+phase+(gapWallMs===null?"":" 30-day continuation wallMs="+gapWallMs));
   if(phase!=="save")app.exit(0); // save phase is forcibly stopped by parent after commit
  }catch(e){console.error(e);app.exit(1)}
 });
});
setTimeout(()=>{console.error("Native offline qualification timeout");app.exit(1)},90000).unref();
require(path.join(archive,"main.js"));
