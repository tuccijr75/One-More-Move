"use strict";
const {test}=require("node:test"),a=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),os=require("node:os"),{spawnSync}=require("node:child_process");
const builder=require("../scripts/build-web.js"),root=path.resolve(__dirname,"..");
const pkg=require("../package.json");
test("free shell includes canonical Classic engine but no paid modules or markup",()=>{
 const assets=builder.freeAssets(root),output=builder.assembleShell(root,assets),html=assets.get("index.html").toString();
 a.equal([...assets.keys()].filter(n=>!n.startsWith("assets/")).length,14);
 a.equal([...html.matchAll(/data-command="[^"]+"/g)].length,9);
 a(!/omm-reward|Ascension|Reward Store|Move Credits|rewards\.js|rewards\//i.test(html));
 for(const [name,bytes] of assets)if(name!=="index.html")a.deepEqual(bytes,builder.sourceBytes(root,name),name);
 a(![...output.keys()].some(n=>/reward|ascension|shop/i.test(n)));
 a(!/reward-entry|rewards\/|rewards\.js|ascension/i.test(output.get("sw.js").toString()));
 a(html.includes('src="web-offline.js"'));
});
test("paid desktop retains full reward menu and allowlist without web service worker",()=>{
 const html=builder.sourceBytes(root,"index.html").toString();
 for(const s of ["omm-open-ascension","omm-open-rewards","omm-reward-host","reward-entry.css","rewards.js","reward-entry.js"])a(html.includes(s),s);
 const paid=pkg.build.files.filter(n=>/^app\/(?:rewards\.js|reward-entry\.(?:js|css))$|^rewards\//.test(n));
 a.equal(paid.length,9);a(!pkg.build.files.some(n=>/web-offline|offline-worker|fixture|tests\/|browser-local/.test(n)));
 a.equal(pkg.build.appId,"com.tucci.onemoremove");a.equal(pkg.nsis,undefined);a.equal(pkg.build.nsis.deleteAppDataOnUninstall,false);
});
test("public CLI cannot select paid web; isolated fixture cannot pass deployment preflight",t=>{
 const cmd=(script,args=[],cwd=root)=>spawnSync(process.execPath,[script,...args],{cwd,encoding:"utf8"});
 a.notEqual(cmd(path.join(root,"scripts/build-web.js"),["--paid"]).status,0);
 // Separate temporary source tree and distribution. Do not replace actual
 // release outputs or invoke any upload with a valid artifact.
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),"omm-edition-gate-"));t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
 for(const n of ["app","rewards","scripts","package.json"])fs.cpSync(path.join(root,n),path.join(temp,n),{recursive:true});
 const fixture=require("./reward-shell.js").rewardFixture(temp),target=path.join(temp,"dist/web");
 fs.mkdirSync(path.dirname(target),{recursive:true});fs.cpSync(fixture,target,{recursive:true});
 const check=cmd(path.join(temp,"scripts/neocities.js"),[],temp);a.notEqual(check.status,0);a.match(check.stderr,/Unexpected or missing web files|parity mismatch/);
 const built=cmd(path.join(temp,"scripts/build-web.js"),[],temp);a.equal(built.status,0,built.stderr);
 a.equal(cmd(path.join(temp,"scripts/neocities.js"),[],temp).status,0);
 // Self-consistent bytes and recomputed hashes are not enough to pass.
 const manifest=JSON.parse(fs.readFileSync(path.join(target,"build-manifest.json"),"utf8")),bytes=Buffer.from("fixture");
 fs.writeFileSync(path.join(target,"rewards.js"),bytes);manifest.files["rewards.js"]=require("node:crypto").createHash("sha256").update(bytes).digest("hex");
 fs.writeFileSync(path.join(target,"build-manifest.json"),JSON.stringify(manifest));
 a.notEqual(cmd(path.join(temp,"scripts/neocities.js"),[],temp).status,0);
});
