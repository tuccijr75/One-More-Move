"use strict";
// Exact allowlisted payload qualification, not an NSIS installation. Uses
// pinned local Electron and ASAR tooling and a disposable Windows profile.
const fs=require("node:fs"),path=require("node:path"),os=require("node:os"),crypto=require("node:crypto"),a=require("node:assert/strict"),{spawn,execFileSync}=require("node:child_process");
const root=path.resolve(__dirname,".."),work=fs.mkdtempSync(path.join(os.tmpdir(),"omm-native-offline-"));
const electron=process.env.OMM_TEST_ELECTRON||require("electron"),asar=require(process.env.OMM_TEST_ASAR||"@electron/asar");
const prior=process.env.OMM_TEST_ROLLBACK_ROOT;if(!prior)throw Error("Set OMM_TEST_ROLLBACK_ROOT to exact previous qualified source");
const hash=b=>crypto.createHash("sha256").update(b).digest("hex"),sleep=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,label,ms=30000)=>{const end=Date.now()+ms;while(Date.now()<end){const x=fn();if(x)return x;await sleep(100)}throw Error(label)};
function walk(dir,base=""){return fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>{const n=base+e.name;if(e.isSymbolicLink())throw Error("symlink");return e.isDirectory()?walk(path.join(dir,e.name),n+"/"):[n]})}
async function pack(src,label){
 const pkg=JSON.parse(fs.readFileSync(path.join(src,"package.json"),"utf8"));
 a.equal(pkg.build.appId,"com.tucci.onemoremove");a.equal(pkg.devDependencies.electron,"45.5.0");
 const files=pkg.build.files.flatMap(n=>n==="app/assets/**/*"?walk(path.join(src,"app/assets"),"app/assets/"):[n]).sort();
 a(files.every(n=>!n.includes("*")&&!n.includes("..")&&!/fixture|tests\/|browser-local|local-worker/.test(n)));
 const stage=path.join(work,label),archive=stage+".asar";fs.mkdirSync(stage);
 for(const n of files){const b=fs.readFileSync(path.join(src,n)),dest=path.join(stage,n);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,b)}
 await asar.createPackage(stage,archive);
 const entries=asar.listPackage(archive).map(n=>n.replaceAll("\\","/").replace(/^\/+/, ""));
 for(const n of entries)a(files.includes(n)||files.some(f=>f.startsWith(n+"/")),"unexpected ASAR entry "+n);
 for(const n of files){a(entries.includes(n),"missing "+n);a.equal(hash(asar.extractFile(archive,path.normalize(n))),hash(fs.readFileSync(path.join(src,n))),n)}
 return {archive,files:files.length,sha:hash(fs.readFileSync(archive))}
}
async function phase(name,archive){
 fs.copyFileSync(archive,path.join(work,"active.asar"));
 const log=fs.openSync(path.join(work,name+".log"),"w"),child=spawn(electron,[path.join(__dirname,"offline-electron.js")],{env:{...process.env,OMM_OFFLINE_WORK:work,OMM_OFFLINE_PHASE:name},stdio:["ignore",log,log]});
 try{
  const receipt=path.join(work,name+".json");
  await until(()=>{if(fs.existsSync(receipt))return true;if(child.exitCode!==null||child.signalCode!==null)throw Error(name+" exited: "+fs.readFileSync(path.join(work,name+".log"),"utf8"));return false},name+" durable receipt",90000);
  if(name==="save"){
   // Only the child tree created by this harness; never the owner's running
   // game or browser. Abrupt process termination after committed transaction.
   execFileSync("taskkill.exe",["/PID",String(child.pid),"/T","/F"],{stdio:"pipe"});
  }
  await until(()=>child.exitCode!==null||child.signalCode!==null,name+" process exit");
  if(name!=="save")a.equal(child.exitCode,0);else a(child.exitCode!==0||child.signalCode!==null);
  const result=JSON.parse(fs.readFileSync(receipt,"utf8"));a(result.offline);console.log("PASS "+name+(name==="save"?" committed checkpoint survived forced process-tree termination":name==="longgap"?" 30-day gap wallMs="+result.gapWallMs:" offline archive/profile recovery"));
  return result
 }finally{if(child.exitCode===null&&child.signalCode===null)try{execFileSync("taskkill.exe",["/PID",String(child.pid),"/T","/F"],{stdio:"ignore"})}catch{}fs.closeSync(log)}
}
(async()=>{
 execFileSync(process.execPath,[path.join(__dirname,"local-data.js")],{cwd:root,stdio:"inherit"});
 const current=await pack(root,"current"),old=await pack(prior,"previous");a.equal(current.files,old.files);
 console.log("PASS exact allowlisted ASAR bytes "+current.files+" current and "+old.files+" previous");
 const saved=await phase("save",current.archive),resumed=await phase("resume",current.archive);
 a.equal(resumed.view.run.revision,saved.view.run.revision+1);a.deepEqual(resumed.uses,saved.uses);
 // Known-answer canonical Node snapshot from prior qualified seed777 vector.
 const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,"local-data.generated.js"),"utf8").trim().slice("const LOCAL_FIXTURE=".length,-1));
 a.deepEqual(resumed.view.run.state,fixture.runs.standard.moved);
 const rollback=await phase("rollback",old.archive);a.deepEqual(rollback.view.run,resumed.view.run);a.deepEqual(rollback.uses,resumed.uses);
 const upgraded=await phase("upgrade",current.archive);a.deepEqual(upgraded.view.run,rollback.view.run);a.deepEqual(upgraded.uses,rollback.uses);
 const longgap=await phase("longgap",current.archive);
 a.equal(longgap.uses.length,2);a.deepEqual(longgap.uses.slice(0,1),saved.uses);
 fs.writeFileSync(path.join(root,"offline-native.json"),JSON.stringify({current,previous:old,profile:work,phases:["save","resume","rollback","upgrade","longgap"],gapWallMs:longgap.gapWallMs,electron:longgap.version}));
 console.log("PASS native payload recovery, same-path rollback and 30-day continuation")
})().catch(e=>{console.error(e);process.exitCode=1});
