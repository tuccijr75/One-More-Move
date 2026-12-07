"use strict";
// Isolated paid desktop menu Chromium gate. No production endpoints, credentials, or service
// mutation. The allowlist is test-only; never package this server/worker.
const fs=require("node:fs"),path=require("node:path"),os=require("node:os"),http=require("node:http"),{spawn,execFileSync}=require("node:child_process");
const root=path.resolve(__dirname,".."),sleep=ms=>new Promise(r=>setTimeout(r,ms));
const testFiles=new Set(["tests/menu-ui.js","tests/local-worker.js","tests/local-data.generated.js","rewards/local-play.js","rewards/browser-local.js",...["grid","ai","config","generation","movement","progression","state","storage","presentation","game","rewards"].map(n=>"app/"+n+".js")]);
async function main(){
 execFileSync(process.execPath,[path.join(root,"scripts/build-web.js"),"--check"],{cwd:root,stdio:"inherit"});
 execFileSync(process.execPath,[path.join(__dirname,"local-data.js")],{cwd:root,stdio:"inherit"});
 const dist=require("./reward-shell.js").rewardFixture(root),manifest=JSON.parse(fs.readFileSync(path.join(dist,"build-manifest.json"),"utf8")),allowed=new Set(Object.keys(manifest.files));
 const edge=process.env.OMM_TEST_EDGE||"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
 if(!fs.existsSync(edge))throw Error("Set OMM_TEST_EDGE to installed Edge executable");
 const profile=fs.mkdtempSync(path.join(os.tmpdir(),"omm-local-edge-"));
 const server=http.createServer((req,res)=>{
  let key;try{key=decodeURIComponent(req.url.slice(1))}catch{res.writeHead(400);return res.end()}
  const file=key.startsWith("omm/")&&allowed.has(key.slice(4))?path.join(dist,key.slice(4)):testFiles.has(key)?path.join(root,key):null;
  if(req.method!=="GET"||!file){res.writeHead(404);return res.end()}
  res.writeHead(200,{"Content-Type":key.endsWith(".html")?"text/html":key.endsWith(".css")?"text/css":key.endsWith(".png")?"image/png":"text/javascript","Cache-Control":"no-store"});
  res.end(fs.readFileSync(file));
 });
 let browser,ws;
 try{
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve)});
  const url="http://127.0.0.1:"+server.address().port+"/omm/index.html";
  browser=spawn(edge,["--headless","--disable-gpu","--no-first-run","--disable-background-networking","--disable-sync","--disable-component-update","--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1","--remote-debugging-port=0","--remote-debugging-address=127.0.0.1","--user-data-dir="+profile,url],{stdio:"ignore"});
  let debug;for(let i=0;i<100;i++){try{debug=fs.readFileSync(path.join(profile,"DevToolsActivePort"),"utf8").split(/\r?\n/)[0];break}catch{}await sleep(100)}
  if(!debug)throw Error("CDP port unavailable");
  let page;for(let i=0;i<100;i++){const targets=await (await fetch("http://127.0.0.1:"+debug+"/json/list")).json();page=targets.find(t=>t.type==="page"&&t.url===url);if(page)break;await sleep(100)}
  if(!page)throw Error("Page unavailable");
  ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.addEventListener("open",r,{once:true});ws.addEventListener("error",j,{once:true})});
  let id=0;const call=(method,params={})=>new Promise((r,j)=>{
   const n=++id,finish=()=>{clearTimeout(timer);ws.removeEventListener("message",handler)},handler=e=>{const v=JSON.parse(e.data);if(v.id!==n)return;finish();v.error?j(Error(JSON.stringify(v.error))):r(v.result)};
   const timer=setTimeout(()=>{finish();j(Error("CDP command timeout: "+method))},5000);
   ws.addEventListener("message",handler);ws.send(JSON.stringify({id:n,method,params}));
  });
  // CDP may report a navigating target before its new document exists.
  let ready;for(let i=0;i<150;i++){ready=(await call("Runtime.evaluate",{expression:"document.readyState==='complete'&&typeof OMMRewardHost!=='undefined'&&location.pathname==='/omm/index.html'",returnByValue:true})).result.value;if(ready)break;await sleep(100)}
  if(!ready)throw Error("shipping document unavailable");
  const loaded=await call("Runtime.evaluate",{expression:"new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='/tests/menu-ui.js';script.onload=()=>resolve(true);script.onerror=()=>reject(Error('fixture script load'));document.head.append(script)})",awaitPromise:true,returnByValue:true});
  if(loaded.exceptionDetails)throw Error("menu test script failed to load: "+JSON.stringify(loaded.exceptionDetails));
  let status;for(let i=0;i<450;i++){status=(await call("Runtime.evaluate",{expression:"document.body?.dataset.menuResult",returnByValue:true})).result.value;if(status)break;await sleep(100)}
  const html=(await call("Runtime.evaluate",{expression:"document.documentElement.outerHTML",returnByValue:true})).result.value;
  fs.writeFileSync(path.join(root,"menu-browser.html"),html);
  const receipt=(await call("Runtime.evaluate",{expression:"document.getElementById('menu-receipt').textContent",returnByValue:true})).result.value;
  console.log(receipt);
  if(status!=="pass"||!receipt.startsWith("PASS 29 / 29"))throw Error("Menu gate "+status);
 }finally{if(ws)ws.close();if(browser)browser.kill();await new Promise(r=>server.close(r))}
}
main().catch(e=>{console.error(e);process.exitCode=1});
