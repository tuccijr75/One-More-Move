"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const crypto = require("node:crypto");
const cp = require("node:child_process");
const { chromium, webkit } = require("playwright-core");
const root = path.resolve(__dirname, "../../..");
const out = path.join(root, "dist", "release-qa");
fs.mkdirSync(out, { recursive: true });
const revision = cp.execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
const hash = b => crypto.createHash("sha256").update(b).digest("hex");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "dist/web/build-manifest.json")));
const report = { schemaVersion: 1, revision, node: process.version, platform: process.platform,
  scope: "automated browser component and constructed runtime evidence; not manual or physical-device certification",
  sourceHashes: {}, results: [], failures: [] };
const hashPaths = ["package.json","package-lock.json","tests/release/index.html","tests/release/scenarios.js","tests/release/harness.js","tests/release/automation/package-lock.json","tests/release/automation/release.spec.js",...Object.keys(manifest.files).map(n=>"app/"+n)];
for (const name of hashPaths) report.sourceHashes[name]=hash(fs.readFileSync(path.join(root,name)));
const flush = () => fs.writeFileSync(path.join(out,"report.json"),JSON.stringify(report,null,2)+"\n");
const allowed = new Set(["tests/release/index.html","tests/release/style.css","tests/release/scenarios.js","tests/release/harness.js","dist/web/build-manifest.json",...Object.keys(manifest.files).flatMap(n=>["app/"+n,"dist/web/"+n])]);
const urlPath = name => "/" + name.split("/").map(encodeURIComponent).join("/");
// Match exact encoded allowlisted paths; never decode arbitrary input into a filesystem path.
const routes = new Map([...allowed].map(name => [urlPath(name), name]));
const mime = {".html":"text/html", ".js":"text/javascript", ".css":"text/css", ".json":"application/json", ".png":"image/png", ".svg":"image/svg+xml", ".wav":"audio/wav", ".mp3":"audio/mpeg", ".ico":"image/x-icon"};
const server=http.createServer((req,res)=>{
  const name=routes.get(new URL(req.url,"http://localhost").pathname);
  if(req.method!=="GET"||!name){res.writeHead(404);return res.end();}
  const bytes=fs.readFileSync(path.join(root,name));res.writeHead(200,{"Content-Type":mime[path.extname(name)]||"application/octet-stream","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});res.end(bytes);
});
const sleepListen=()=>new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
async function suite(engine,label,options,origin){
  const browser=await engine.launch({headless:true});
  const context=await browser.newContext({...options,acceptDownloads:true});
  const page=await context.newPage();const errors=[];
  page.on("pageerror",e=>errors.push(String(e)));
  await context.route("**/*",route=>route.request().url().startsWith(origin+"/")?route.continue():route.abort());
  const record={label,version:browser.version(),viewport:options.viewport,userAgent:"",portals:[],fixtures:[],profiles:[],runtime:[],scope:"automated; emulated viewport is not physical mobile"};
  report.results.push(record);
  const result=async()=>JSON.parse(await page.locator("#result").textContent());
  async function inspect(kind){await page.selectOption("#kind",kind);await page.click("#run");assert.equal(await page.locator("#board .cell").count(),100);return result();}
  try{
    await context.tracing.start({screenshots:true,snapshots:true,sources:true});
    await page.goto(origin+"/tests/release/index.html");
    record.userAgent=await page.evaluate(()=>navigator.userAgent);
    await page.fill("#revision",revision);
    await page.fill("#device","GitHub Actions "+label+" "+browser.version());
    for(const difficulty of ["standard","hard","hardcore"]){
      await page.selectOption("#difficulty",difficulty);
      await page.selectOption("#kind","portal");
      await page.selectOption("#seed","81001");await page.click("#run");
      for(let seed=81001;seed<=81050;seed++){
        if(seed>81001)await page.click("#next");
        const r=await result();assert.equal(await page.locator("#seed").inputValue(),String(seed));
        assert.equal(r.early,false);assert.equal(r.reachable,true);assert.equal(r.empty,true);assert.equal(r.pass,true);
        assert.equal(await page.locator("#board .portal").count(),1);
        assert.equal(await page.locator("#board .cell").count(),100);
        record.portals.push({seed,difficulty,checks:r});
        await page.screenshot({path:path.join(out,label+"-"+difficulty+"-"+seed+".png")});
      }
      await page.selectOption("#seed","81001");
      for(const kind of ["kill","corridor","intercept","stage 1","stage 10","stage 25","life","movement"]){
        const r=await inspect(kind);
        if(kind.startsWith("stage "))assert.equal(r.stage,Number(kind.slice(6)));
        else if(kind==="life"){assert.equal(r.awarded,true);assert.equal(r.safe,true);assert.equal(r.heldAt30,true);}
        else assert.equal(r.pass,true);
        record.fixtures.push({difficulty,kind,checks:r});
        await page.screenshot({path:path.join(out,label+"-"+difficulty+"-"+kind.replaceAll(" ","-")+".png")});
      }
      // Negative observation test: automation must never populate manual acceptance.
      await page.click("#record");assert.match(await page.locator("#status").textContent(),/Inspect, select outcome/);
      await page.click("#profile");
      await page.waitForFunction(()=>{try{return Number.isFinite(JSON.parse(document.querySelector("#status").textContent).p95);}catch{return false;}},null,{timeout:120000});
    }
    const downloadPromise=page.waitForEvent("download");await page.click("#export");
    const download=await downloadPromise;const file=path.join(out,label+"-harness.json");await download.saveAs(file);
    const envelope=JSON.parse(fs.readFileSync(file));assert.equal(envelope.receipts.length,0);assert.equal(envelope.profiles.length,3);
    for(const [i,p] of envelope.profiles.entries()){
      assert.equal(p.revision,revision);assert.equal(p.difficulty,["standard","hard","hardcore"][i]);assert.equal(p.samples.length,100);
      assert.ok(p.samples.every(s=>Number.isFinite(s.ms)&&s.ms>=0));
      const sorted=p.samples.map(s=>s.ms).sort((a,b)=>a-b);
      assert.equal(p.summary.p50,sorted[49]);assert.equal(p.summary.p95,sorted[94]);assert.equal(p.summary.max,sorted[99]);
      record.profiles.push(p);
    }
    // Production runtime: constructed states through existing test hooks, no shipping source changes.
    await page.goto(origin+"/dist/web/index.html");
    await page.waitForFunction(()=>typeof window.__ommGetState==="function");
    for(const difficulty of ["standard","hard","hardcore"]){
      const setup=await page.evaluate(d=>{
        const api=window;api.__ommCommand("difficulty",d);api.__ommCommand("new");
        const s=api.__ommGetState();s.walls.clear();s.player={x:5,y:5};s.enemies=[{id:0,x:6,y:4,phase:0,stunned:0,intent:null,intentLock:0}];s.hasExtraLife=true;
        return api.__ommMove(1,0);
      },difficulty);assert.equal(setup,true);
      await page.waitForFunction(()=>!window.__ommGetState().inputLocked);
      const life=await page.evaluate(()=>{const s=window.__ommGetState();return {gameOver:s.gameOver,hasExtraLife:s.hasExtraLife,player:s.player};});
      assert.equal(life.gameOver,false);assert.equal(life.hasExtraLife,false);assert.notDeepEqual(life.player,{x:6,y:5});
      record.runtime.push({difficulty,kind:"constructed revival consumption",life});
      const portal=await page.evaluate(()=>{
        window.__ommCommand("new");const s=window.__ommGetState();s.walls.clear();s.enemies=[];s.player={x:5,y:5};s.portal={x:6,y:5};s.turns=20;
        const accepted=window.__ommMove(1,0);return {accepted,stage:s.stage,turns:s.turns,portal:s.portal,inputLocked:s.inputLocked};
      });
      assert.deepEqual(portal,{accepted:true,stage:2,turns:20,portal:null,inputLocked:false});record.runtime.push({difficulty,kind:"legacy portal transition",portal});
      const restart=await page.evaluate(async()=>{
        window.__ommCommand("new");const old=window.__ommGetState();old.walls.clear();old.player={x:5,y:5};old.enemies=[{id:0,x:0,y:0,phase:0,stunned:0,intent:null,intentLock:0}];
        const moved=window.__ommMove(1,0);window.__ommCommand("new");const fresh=window.__ommGetState();await new Promise(r=>setTimeout(r,500));
        return {moved,retained:window.__ommGetState()===fresh,turns:fresh.turns,locked:fresh.inputLocked};
      });
      assert.deepEqual(restart,{moved:true,retained:true,turns:0,locked:false});record.runtime.push({difficulty,kind:"restart during pending turn",restart});
    }
    assert.deepEqual(errors,[]);record.status="pass";
  }catch(e){record.status="fail";record.error=String(e.stack||e);report.failures.push({label,error:record.error});await page.screenshot({path:path.join(out,label+"-failure.png")}).catch(()=>{});throw e;}
  finally{await context.tracing.stop({path:path.join(out,label+"-trace.zip")}).catch(()=>{});await browser.close();flush();}
}
(async()=>{
  await sleepListen();const origin="http://127.0.0.1:"+server.address().port;
  try{
    for(const [name,digest] of Object.entries(manifest.files)){
      const response=await fetch(origin+urlPath("dist/web/"+name));assert.equal(response.status,200,"HTTP status: "+name);assert.equal(hash(Buffer.from(await response.arrayBuffer())),digest,"SHA-256: "+name);
    }
    const manifestResponse=await fetch(origin+urlPath("dist/web/build-manifest.json"));
    assert.equal(manifestResponse.status,200);
    assert.deepEqual(Buffer.from(await manifestResponse.arrayBuffer()),fs.readFileSync(path.join(root,"dist/web/build-manifest.json")));
    assert.equal(Object.keys(manifest.files).length+1,17);
    assert.equal((await fetch(origin+"/dist/web/assets/%2Fcover%20photo.png")).status,404);
    assert.equal((await fetch(origin+"/tests/release/automation/package.json")).status,404);
    report.localWebParity={status:"pass",files:17,scope:"loopback only; not Neocities"};
    await suite(chromium,"chromium-desktop",{viewport:{width:1280,height:900}},origin);
    await suite(chromium,"chromium-mobile-emulated",{viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:2},origin);
    await suite(webkit,"webkit-mobile-emulated",{viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:2},origin);
    report.status="pass";
  }finally{flush();await new Promise(r=>server.close(r));}
})().catch(e=>{report.status="fail";report.failures.push({error:String(e.stack||e)});flush();console.error(e);process.exitCode=1;});
