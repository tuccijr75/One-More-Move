"use strict";
// Run with installed Electron executable, not Node. Uses exact main.js and
// index.html, disposable profile and synthetic menu adapter. No live calls.
const {app,BrowserWindow,session}=require("electron"),fs=require("node:fs"),path=require("node:path"),os=require("node:os"),assert=require("node:assert/strict"),{execFileSync}=require("node:child_process");
const root=path.resolve(__dirname,".."),profile=fs.mkdtempSync(path.join(os.tmpdir(),"omm-menu-native-"));
app.setPath("userData",profile);app.setPath("sessionData",profile);
app.setName("OMM Menu Qualification");
process.env.OMM_WEEKLY_TEST_PORT="1";
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("disable-sync");
app.commandLine.appendSwitch("disable-component-update");
app.commandLine.appendSwitch("host-resolver-rules","MAP * ~NOTFOUND, EXCLUDE 127.0.0.1");
let tested=false;
app.whenReady().then(()=>{
 session.defaultSession.webRequest.onBeforeRequest({urls:["http://*/*","https://*/*"]},(_details,callback)=>callback({cancel:true}));
});
app.on("browser-window-created",(_event,win)=>{
 if(tested)return;tested=true;win.hide();
 win.webContents.once("did-finish-load",async()=>{
  try{
   const prefs=win.webContents.getLastWebPreferences();
   assert.equal(prefs.sandbox,true);assert.equal(prefs.contextIsolation,true);assert.equal(prefs.nodeIntegration,false);
   // Electron omits preload from getLastWebPreferences; verify the actual
   // existing preload-created launcher and dialog, not a private field.
   assert(await win.webContents.executeJavaScript("!!document.querySelector('.weekly-launcher')&&!!document.querySelector('.weekly-dialog')"),"actual Weekly preload mounted");
   const env=await win.webContents.executeJavaScript("({require:typeof require,process:typeof process,secure:isSecureContext,protocol:location.protocol})");
   assert.deepEqual(env,{require:"undefined",process:"undefined",secure:true,protocol:"file:"});
   const ready=await win.webContents.executeJavaScript("OMMRewardHost.then(x=>!!x)");
   assert(ready,"file-origin shipping entry");
   console.log("PASS actual sandboxed Electron "+process.versions.electron+" shipping entry and preload");
   await win.webContents.executeJavaScript(fs.readFileSync(path.join(__dirname,"menu-ui.js"),"utf8"));
   const result=await win.webContents.executeJavaScript("({status:document.body.dataset.menuResult,receipt:document.getElementById('menu-receipt').textContent,html:document.documentElement.outerHTML})");
   fs.writeFileSync(path.join(root,"menu-native.html"),result.html);console.log(result.receipt);
   assert.equal(result.status,"pass");assert(result.receipt.startsWith("PASS 29 / 29"));
   app.exit(0)
  }catch(e){console.error(e);app.exit(1)}
 });
});
setTimeout(()=>{console.error("Native menu qualification timed out");app.exit(1)},45000).unref();
require("../main.js");
