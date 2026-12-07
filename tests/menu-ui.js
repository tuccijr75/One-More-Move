"use strict";
// TEST ONLY: exercise the exact shipping index/menu and source-owned entry.
// Bind an actual local worker through the same host contract; account/purchase
// authority is a synthetic fixture, never a public endpoint or shipped script.
(async()=>{
 const checks=[],assert=(v,n)=>{if(!v)throw Error(n);checks.push(n)},eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
 const receipt=document.createElement("p");receipt.id="menu-receipt";receipt.textContent="RUNNING";document.body.append(receipt);
 const wait=async fn=>{for(let i=0;i<300;i++){if(fn())return;await new Promise(r=>setTimeout(r,10))}throw Error("fixture wait")};
 const tick=()=>new Promise(r=>setTimeout(r,0)),worker=new Worker(location.protocol==="file:"?new URL("../tests/local-worker.js",location.href):"/tests/local-worker.js"),pending=new Map();let id=0;
 worker.onmessage=e=>{const p=pending.get(e.data.id);if(p){pending.delete(e.data.id);e.data.error?p.reject(Error(e.data.error)):p.resolve(e.data.value)}};
 worker.onerror=e=>{for(const p of pending.values())p.reject(Error(e.message));pending.clear()};
 const call=(kind,fields={})=>new Promise((resolve,reject)=>{const i=++id;pending.set(i,{resolve,reject});worker.postMessage({id:i,kind,...fields})});
 const local={view:()=>call("view"),start:value=>{if(!Number.isInteger(value.seed)||value.seed<0||value.seed>0xffffffff)throw Error("invalid menu seed");return call("start",{value:{...value,seed:777}})},command:value=>call("command",{value})};
 let host;
 try{
  host=await OMMRewardHost;assert(host,"shipping entry initialized");
  const btn=document.getElementById("omm-open-ascension"),store=document.getElementById("omm-open-rewards"),status=document.getElementById("omm-reward-status"),root=document.getElementById("omm-reward-host"),classic=document.getElementById("game"),hud=document.getElementById("hud");
  const board=()=>document.getElementById("game"),dialog=()=>document.querySelector(".omm-shop-dialog"),oneBoard=()=>document.querySelectorAll("#game").length===1&&document.querySelectorAll("#hud").length===1;
  const state=()=>window.__ommGetState(),view=()=>call("view"),key=(target,k,type="keydown")=>target.dispatchEvent(new KeyboardEvent(type,{key:k,bubbles:true,cancelable:true}));
  const closeStore=async()=>{dialog().querySelector(".omm-shop-dialog-bar button").click();await wait(()=>!dialog().open);await tick()};
  assert(oneBoard()&&!btn.disabled&&!store.disabled&&root.hidden,"existing menu has both actions and one Classic board");
  const first=state();btn.click();await tick();
  assert(root.hidden&&state()===first&&status.textContent.includes("not connected"),"no verified adapter fails closed without blocking Classic");
  store.click();await wait(()=>dialog().open);
  assert(dialog().matches(":modal")&&dialog().textContent.includes("Reward account not connected.")&&board()===classic,"disconnected store opens in game without synthetic balance");
  key(dialog(),"n");key(document.body,"r");await tick();assert(state()===first&&state().turns===0,"modal blocks Classic shortcuts without resetting run");
  await closeStore();await wait(()=>document.activeElement===store);assert(document.activeElement===store,"store returns focus to menu");
  await call("open",{difficulty:"standard",initialize:true});
  let online=true,recoveries=0,networkEvents=[],wallet=2000,release;
  const purchaseAdapter={access:()=>online?"connected":"disconnected",async view(){const v=await view();return {balance:wallet,inventory:v.inventory,available:v.available,activeRun:!!v.run?.active,pending:null,catalogVersion:1}},
   async purchase(q){if(!online||q.rewardId!=="demolition"||q.total!==200)throw Error("fixture purchase");await new Promise(r=>release=r);wallet-=q.total;await call("refresh");return {outcome:"confirmed"}},
   checkPurchase:()=>({outcome:"none"}),retryPurchase:()=>({outcome:"none"}),async setConnected(v){networkEvents.push(v);online=v;if(v)recoveries++;return {outcome:"none"}}};
  assert(await host.bind({local,shop:purchaseAdapter}),"actual local worker bound through shipping host contract");
  // Existing ranked preload announces a pending start. No attempt is made.
  const launcher=document.createElement("button");launcher.className="weekly-launcher";launcher.dataset.ommStarting="true";hud.querySelector(".hud-title").append(launcher);
  btn.click();await tick();assert(root.hidden&&state()===first,"pending Weekly allocation prevents mode switch");
  delete launcher.dataset.ommStarting;
  // Select a fixed seed using the actual existing Seed dialog.
  document.querySelector('[data-command="manual"]').click();const seedDialog=document.querySelector(".seed-dialog");seedDialog.querySelector('input[name="seed"]').value="777";seedDialog.querySelector('button[type="submit"]').click();await tick();
  // Play one genuine Classic move; selection must not silently abandon it.
  const p=state().player,delta=[[1,0],[-1,0],[0,1],[0,-1]].find(([x,y])=>p.x+x>=0&&p.x+x<10&&p.y+y>=0&&p.y+y<10&&!state().walls.has((p.x+x)+","+(p.y+y))&&!state().enemies.some(e=>e.x===p.x+x&&e.y===p.y+y));
  if(!delta)throw Error("fixture seed lacks adjacent move");
  key(classic,delta[0]===1?"ArrowRight":delta[0]===-1?"ArrowLeft":delta[1]===1?"ArrowDown":"ArrowUp");
  await wait(()=>state().turns>0||state().gameOver);const progressed=state();assert(!progressed.gameOver,"natural Classic move");
  btn.click();await tick();assert(root.hidden&&state()===progressed,"active Classic progress not silently interrupted");
  // Store remains available during active gameplay.
  store.click();await wait(()=>dialog().open);assert(state()===progressed&&board()===classic,"active Classic store leaves same board");await closeStore();
  // User explicitly starts a new Classic seed, then selects the mode at the
  // untouched boundary. No canonical runtime function is replaced.
  document.querySelector('[data-command="new"]').click();const untouched=state();assert(untouched!==progressed&&untouched.turns===0,"existing New control still works");
  btn.click();await wait(()=>!root.hidden&&root.querySelector("canvas"));assert(oneBoard()&&board()!==classic&&!classic.isConnected&&!hud.isConnected,"actual mode switch retains detached original board and unique IDs");
  key(document.body,"n");await tick();assert(state()===untouched,"out-of-root shortcut cannot restart Classic");
  const selects=root.querySelectorAll("select");const pick=[...selects].find(s=>[...s.options].some(o=>o.value==="demolition"));
  assert(pick,"existing Ascension loadout control available");pick.value="demolition";pick.dispatchEvent(new Event("change",{bubbles:true}));
  const start=[...root.querySelectorAll("button")].find(b=>b.textContent==="Start Ascension");start.click();await wait(()=>root.querySelector(".omm-asc-play:not([hidden])"));
  let v=await view();assert(v.run.active&&v.run.slots[1].id==="demolition"&&oneBoard(),"actual shipping menu starts canonical Ascension with selected reward");
  const ascBoard=board(),savedClassic=state();
  // Prefer a legal visible direction; ensure keyboard dispatch in the real
  // view is independent of all Classic global listeners.
  const d=[[1,0,"ArrowRight"],[-1,0,"ArrowLeft"],[0,1,"ArrowDown"],[0,-1,"ArrowUp"]].find(([x,y])=>OMMAscension.moveAllowed(v.run,{type:"move",dx:x,dy:y},{focus:0,catalog:0,turn:false}));
  if(!d)throw Error("fixture Ascension has no legal move");
  const rev=v.run.revision;ascBoard.focus();key(ascBoard,d[2]);await wait(()=>Number(root.querySelector("#turns").textContent)>0||root.querySelector(".omm-asc-result"));
  v=await view();assert(v.run.revision===rev+1&&state()===savedClassic&&state().turns===0,"Ascension keyboard advances only the worker run");
  if(!v.run.active)throw Error("fixture ended unexpectedly");
  const reward=[...root.querySelectorAll("button")].find(b=>b.textContent==="Demolition"&&!b.disabled);assert(reward,"owned reward available in actual menu");
  reward.click();await wait(()=>root.querySelector(".omm-asc-target")?.textContent.length>0);
  const target=v.run.state.walls.map(k=>{const [x,y]=k.split(",").map(Number);return {x,y}}).find(p=>OMMRewards.planActivation({...v.run.state,runId:v.run.runId,walls:new Set(v.run.state.walls)},v.run.state.ascension.run,1,{position:p}).ok);
  if(!target)throw Error("fixture demolition target");
  const rect=ascBoard.getBoundingClientRect();ascBoard.dispatchEvent(new MouseEvent("click",{bubbles:true,clientX:rect.left+(target.x+.5)*rect.width/10,clientY:rect.top+(target.y+.5)*rect.height/10}));
  await wait(()=>root.querySelector(".omm-asc-notice")?.textContent.includes("saved locally"));
  v=await view();assert(v.pendingConsumption===1&&v.run.slots[1].remaining===0,"actual board targeting commits local consumable");
  const open=root.querySelector('[data-asc-focus="store"]');open.click();await wait(()=>dialog().open&&dialog().querySelector(".omm-shop").getAttribute("aria-busy")==="false"&&dialog().querySelector(".omm-shop-balance").textContent==="2,000 MC"&&!dialog().querySelector('[data-shop-focus="buy-demolition"]')?.disabled);
  assert(board()===ascBoard&&oneBoard(),"same in-game Store overlay mounted on Ascension");
  const before=v.run;const buy=dialog().querySelector('[data-shop-focus="buy-demolition"]');buy.click();dialog().querySelector('[data-shop-focus="confirm"]').click();await wait(()=>typeof release==="function");
  await closeStore();assert(board()===ascBoard,"can close store with purchase pending");
  release();await wait(()=>root.querySelector('[data-asc-focus="store"]'));v=await view();await wait(()=>!dialog().open);
  // Wait for worker cache publication rather than a fixed network delay.
  for(let i=0;i<100&&v.inventory.demolition!==1;i++){await new Promise(r=>setTimeout(r,10));v=await view()}
  assert(v.inventory.demolition===1&&v.pendingConsumption===1&&eq(v.run,before),"late purchase preserves fixed run and local deductions");
  window.dispatchEvent(new Event("offline"));await wait(()=>networkEvents.includes(false));assert(board()===ascBoard,"offline event retains actual worker board");
  window.dispatchEvent(new Event("online"));await wait(()=>recoveries===1);assert(board()===ascBoard,"reconnect recovers purchase authority independently");
  // Returning is not abandonment; the active worker run is kept and re-read.
  await wait(()=>!root.querySelector(".omm-return-classic").disabled);root.querySelector(".omm-return-classic").click();await wait(()=>root.hidden);
  assert(board()===classic&&document.getElementById("hud")===hud&&oneBoard()&&state()===untouched,"return restores exact original Classic elements");
  btn.click();await wait(()=>!root.hidden&&root.querySelector(".omm-asc-play:not([hidden])"));
  assert(eq((await view()).run,before)&&oneBoard(),"re-enter resumes same saved Ascension run");
  await wait(()=>!root.querySelector(".omm-return-classic").disabled);root.querySelector(".omm-return-classic").click();await wait(()=>root.hidden);
  // Real canonical DOM weekly-start listener with a local synthetic challenge,
  // no IPC, no actual ranking or server attempt.
  window.dispatchEvent(new CustomEvent("omm:weekly-start",{detail:JSON.stringify({id:"OMM-W001",runId:"a".repeat(32),seed:777,difficulty:"standard",kind:"endurance"})}));
  const weekly=state();assert(weekly.weekly&&weekly.turns===0,"canonical Weekly event still starts");
  btn.click();await tick();assert(root.hidden&&state()===weekly&&oneBoard(),"active ranked run cannot be switched or paused");
  await host.bind(null);assert(root.hidden&&oneBoard()&&state()===weekly,"account detach does not change Classic/ranked state");
  receipt.textContent="PASS "+checks.length+" / "+checks.length+" — "+checks.join("; ");document.body.dataset.menuResult="pass";
 }catch(e){receipt.textContent="FAIL "+checks.length+" — "+e.message+"; "+checks.join("; ");document.body.dataset.menuResult="fail"}
 finally{worker.terminate()}
})();
