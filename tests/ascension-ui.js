"use strict";
// Presentation-only fixture adapter. Actual ledger/engine integration is
// independently exercised in ascension.test.js, not claimed by this DOM test.
(async()=>{
 const root=document.getElementById("root"),receipt=document.getElementById("receipt"),checks=[];
 const assert=(v,n)=>{if(!v)throw Error(n);checks.push(n)},tick=()=>new Promise(r=>setTimeout(r,0)),F=ASCENSION_FIXTURE;
 let current=null,now=0,commands=0,pending=false,release,closed=false;
 const timing=r=>({elapsedMs:now,catalogCooldownMs:r===F.spent?18000:0,focusCooldownMs:0,chargedThisTurn:false,fixtureLimitReached:false});
 const discover=()=>current?{run:current,timing:timing(current)}:null;
 const adapter={shop:{view:()=>({available:current?{}:F.inventory,activeRun:!!current,pending:null,catalogVersion:1})},run:{
  setConnected:on=>on?(pending?{outcome:"pending"}:closed?{outcome:"confirmed",latest:F.terminal,current:null}:{outcome:"none",current:discover()}):{outcome:"pending"},
  start:input=>{if(input.seed!==777||JSON.stringify(input.loadout)!==JSON.stringify(F.loadout))throw Error("unexpected loadout");current=F.initial;return {outcome:"confirmed",latest:current,current:discover()}},
  command:input=>{commands++;if(input.expectedRevision!==current.revision)throw Error("stale command");if(input.action.type==="abandon"){current=null;closed=true;return {outcome:"confirmed",latest:F.terminal,current:null}}
   pending=true;return new Promise(r=>release=()=>{pending=false;current=F.spent;r({outcome:"confirmed",latest:current,current:discover()})})}}};
 const ui=OMMAscension.createAscension({now:()=>now}),mount=OMMAscensionView.mount(root,ui,{seed:()=>777});
 const preview=new URLSearchParams(location.search).get("preview");
 function capture(name){if(preview!==name)return false;receipt.hidden=true;root.style.width="360px";document.body.dataset.result="preview";document.body.dataset.preview=name;return true}
 const button=label=>[...root.querySelectorAll("button")].find(b=>b.textContent===label&&!b.closest("[hidden]"));
 const select=(id,v)=>{const n=root.querySelector('[data-asc-focus="loadout-'+id+'"]');n.value=v;n.dispatchEvent(new Event("change"))};
 const canvas=()=>root.querySelector("canvas");
 function clickTile(p){const r=canvas().getBoundingClientRect();canvas().dispatchEvent(new MouseEvent("click",{bubbles:true,clientX:r.left+(p.x+.5)*r.width/10,clientY:r.top+(p.y+.5)*r.height/10}))}
 try{
  await ui.setAccess(adapter);
  assert(root.querySelector(".hud-title").textContent==="ONE MOREMOVE"&&getComputedStyle(root.querySelector(".hud-title")).fontWeight==="850","canonical wordmark");
  assert(getComputedStyle(root.querySelector(".omm-ascension")).backgroundColor==="rgb(8, 11, 14)","canonical background");
  assert(button("Start Ascension")&&!button("Start Ascension").disabled,"start available");
  for(const w of [360,768,1200]){root.style.width=w+"px";const p=root.querySelector(".omm-ascension");assert(p.scrollWidth<=p.clientWidth+1,"prepare fits "+w)}
  root.style.width="360px";select(0,"architect-gauntlet");select(1,"demolition");select(2,"snare");
  assert(JSON.stringify(ui.getState().loadout)===JSON.stringify(F.loadout),"loadout selects");assert(getComputedStyle(root.querySelector(".omm-asc-loadout")).gridTemplateColumns.split(" ").length===1,"narrow loadout names have full width");if(capture("prepare"))return;
  assert([...root.querySelectorAll("select,button")].filter(b=>!b.closest("[hidden]")).every(b=>b.getBoundingClientRect().height>=44),"prepare touch controls");
  button("Start Ascension").click();await tick();assert(ui.getState().run.active,"start displays actual canonical snapshot");
  assert(canvas().width===600&&canvas().height===600,"canonical canvas");
  const ctx=canvas().getContext("2d"),p=F.initial.state.player;assert(ctx.getImageData(p.x*60+30,p.y*60+30,1,1).data[2]>150,"canonical blue player pixel");
  assert(root.querySelector("#turns").textContent===String(F.initial.state.turns)&&root.querySelector("#stage").textContent===String(F.initial.state.stage),"canonical HUD");
  assert([...root.querySelectorAll(".omm-asc-charge")].map(x=>x.textContent).join("|")==="3 / 3 charges|1 / 1 charges|1 / 1 charges","three charge slots");
  assert(root.querySelector(".omm-asc-clock").textContent==="Catalog ready","ready state");if(capture("play"))return;
  for(const w of [360,768,1200]){root.style.width=w+"px";const p=root.querySelector(".omm-ascension");assert(p.scrollWidth<=p.clientWidth+1,"play fits "+w)}
  root.style.width="360px";assert([...root.querySelectorAll("button")].filter(b=>!b.closest("[hidden]")).every(b=>b.getBoundingClientRect().height>=44),"game touch controls");
  button("Architect's Gauntlet").focus();button("Architect's Gauntlet").click();assert(document.activeElement===canvas(),"target keyboard focus");
  const from=ui.getState().target.options[0].from;clickTile(from);await tick();assert(!!ui.getState().target.from,"two-stage source then destination");if(capture("target"))return;
  button("Cancel").click();assert(commands===0&&!ui.getState().target,"cancel no command");
  button("Demolition").click();clickTile(F.initial.state.player);await tick();assert(commands===0,"invalid tile no dispatch");
  const legal=ui.getState().target.options[0].position;clickTile(legal);await tick();assert(commands===1&&ui.getState().busy,"one authoritative dispatch");
  assert(button("Snare").disabled,"pending action protects dispatch");release();await tick();
  assert(button("Demolition").disabled&&root.querySelector(".omm-asc-clock").textContent.includes("18s"),"spent and shared cooldown");
  assert(root.querySelectorAll(".omm-asc-clock")[1].textContent==="Focus ready","separate Focus");if(capture("cooldown"))return;
  button("Abandon").click();assert(document.activeElement.textContent==="Continue playing","safe abandon focus");button("Continue playing").click();assert(commands===1,"cancel abandon no dispatch");
  button("Abandon").click();button("Abandon run").click();await tick();assert(button("Prepare new run")&&root.querySelector(".omm-asc-result").textContent.includes("Turns survived"),"terminal summary");if(capture("terminal"))return;
  button("Prepare new run").click();const difficulty=root.querySelector('[data-asc-focus="difficulty"]');difficulty.value="hard";difficulty.dispatchEvent(new Event("change"));assert(button("Start Ascension")&&ui.getState().difficulty==="hard","new-run preparation remains visible after selection");
  // Same mounted component, now exercising the local controller contract.
  // The DOM fixture supplies canonical engine snapshots; actual local SQLite
  // commits and canonical dispatch are independently tested in Node.
  mount.dispose();ui.dispose();
  const localUI=OMMAscension.createAscension({now:()=>now}),localMount=OMMAscensionView.mount(root,localUI,{seed:()=>777});
  try{
   let localView={run:F.initial,timing:timing(F.initial),available:{[F.loadout.equipment]:1},pendingConsumption:0},localCommands=0;
   const local={view:()=>structuredClone(localView),start:()=>{throw Error("unexpected new run")},command:req=>{
    localCommands++;
    if(req.expectedRevision!==localView.run.revision)throw Error("stale local command");
    if(req.action.type==="reward"&&req.action.slot===1){localView={run:F.spent,timing:timing(F.spent),available:{[F.loadout.equipment]:1},pendingConsumption:1}}
    else if(req.action.type==="abandon")localView={run:F.terminal,timing:null,available:{[F.loadout.equipment]:1,snare:1},pendingConsumption:1};
    else throw Error("unexpected local action");
    return {accepted:true,view:structuredClone(localView)};
   }};
   const forbidden=()=>{throw Error("remote call")};
   await localUI.setAccess({local,shop:{view:forbidden,setConnected:forbidden}});
   assert(localUI.getState().status==="local_ready"&&button("Demolition")&&!button("Demolition").disabled,"local adapter restores active board");
   await localUI.connection(false);
   assert(!button("Demolition").disabled,"connection loss leaves owned reward usable");
   button("Demolition").click();clickTile(localUI.getState().target.options[0].position);await tick();
   assert(localCommands===1&&localUI.getState().pendingConsumption===1&&button("Demolition").disabled,"local activation consumes charge before any synchronization");
   assert(localUI.canAct()&&!button("Abandon").disabled&&[...root.querySelectorAll(".omm-asc-controls button")].some(b=>b.textContent==="→"&&!b.disabled),"pending consumption does not disable ordinary controls");
   assert(root.querySelector(".omm-asc-notice").textContent==="Inventory changes saved locally.","quiet local save feedback");
   await localUI.connection(true);assert(localUI.getState().run.revision===F.spent.revision&&localCommands===1,"reconnect does not redispatch gameplay");
   button("Abandon").click();button("Abandon run").click();await tick();
   assert(localUI.getState().run.active===false&&root.querySelector(".omm-asc-result")?.parentElement.textContent.includes("Unused consumables available for the next run"),"local closure does not claim server confirmation");
   button("Prepare new run").click();assert(button("Start Ascension")&&!button("Start Ascension").disabled,"unsettled consumption does not block next run");
  }finally{localMount.dispose();localUI.dispose()}
  receipt.textContent="PASS "+checks.length+" / "+checks.length+" — "+checks.join("; ");document.body.dataset.result="pass";
  // Leave the actual rendered terminal state for the DOM evidence.
 }catch(e){receipt.textContent="FAIL "+checks.length+" — "+e.message;document.body.dataset.result="fail"}
 finally{if(!["pass","preview"].includes(document.body.dataset.result)){mount.dispose();ui.dispose()}}
})();
