"use strict";
(async()=>{
 const root=document.getElementById("root"),receipt=document.getElementById("receipt"),checks=[],base=1800000000000;
 const assert=(ok,n)=>{if(!ok)throw Error(n);checks.push(n)},eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b),wire=(v,action)=>({runId:v.run.runId,expectedRevision:v.run.revision,expectedDigest:v.run.digest,action});
 const workers=new Set();
 function worker(){
  const w=new Worker("local-worker.js"),pending=new Map();workers.add(w);let id=0;
  w.onmessage=e=>{const p=pending.get(e.data.id);if(!p)return;pending.delete(e.data.id);e.data.error?p.reject(Error(e.data.error)):p.resolve(e.data.value)};
  w.onerror=e=>{for(const p of pending.values())p.reject(Error(e.message));pending.clear()};
  return {call:(kind,fields={})=>new Promise((resolve,reject)=>{const i=++id;pending.set(i,{resolve,reject});w.postMessage({id:i,kind,...fields})}),stop(){w.terminate();workers.delete(w)}}
 }
 const adapter=w=>({view:()=>w.call("view"),start:value=>w.call("start",{value}),command:value=>w.call("command",{value})});
 try{
  for(const difficulty of ["standard","hard","hardcore"]){
   const f=LOCAL_FIXTURE.runs[difficulty],w=worker();
   await w.call("open",{difficulty,initialize:true});
   let ui,mount,v,shop,confirmed=false;
   if(difficulty==="standard"){
    ui=OMMAscension.createAscension({now:()=>0});shop=OMMShop.createShop();
    // Existing shop controller, isolated synthetic confirmed purchase receipt.
    // The ledger debit/recovery tests are separate Node evidence; this fixture
    // validates the actual worker storage refresh and overlay lifecycle only.
    let wallet=2000,calls=0,release=null,online=true;
    const tick=()=>new Promise(r=>setTimeout(r,0));
    const waitFor=async fn=>{for(let i=0;i<200;i++){if(fn())return;await new Promise(r=>setTimeout(r,5))}throw Error("fixture wait")};
    const shopAdapter={access:()=>online?"connected":"disconnected",async view(){
      const v=await w.call("view");return {balance:wallet,inventory:v.inventory,available:v.available,activeRun:!!v.run?.active,pending:null,catalogVersion:1};
    },async purchase(q){
      if(!online||q.rewardId!=="demolition"||q.quantity!==1||q.total!==200||q.catalogVersion!==1||calls++)throw Error("unexpected fixture purchase");
      await new Promise(r=>release=r);wallet-=q.total;await w.call("refresh");confirmed=true;return {outcome:"confirmed"};
    },checkPurchase:()=>({outcome:"none"}),retryPurchase:()=>({outcome:"none"})};
    await shop.setAccess(shopAdapter);mount=OMMAscensionView.mount(root,ui,{seed:()=>777,shop});
    assert(await ui.setAccess({local:adapter(w)}),"actual worker connected to existing HUD");
    assert(ui.select(f.loadout.equipment,f.loadout.consumables)&&await ui.start(777),"HUD starts actual canonical run");
    v=await w.call("view");assert(eq(ui.getState().run,v.run),"HUD renders committed worker state");
    assert(await ui.connection(false),"local adapter tolerates disconnect notification");
    assert(ui.choose(1)&&await ui.chooseTarget(f.target),"HUD activates actual demolition");
    v=await w.call("view");
    const board=root.querySelector("canvas"),store=root.querySelector('[data-asc-focus="store"]'),dialog=root.querySelector("dialog");
    store.click();await waitFor(()=>dialog.open&&!shop.getState().busy);
    assert(dialog.matches(":modal")&&board.isConnected&&shop.getState().activeRun,"store overlay on actual active worker board");
    assert(shop.getState().items.find(x=>x.id==="demolition").owned===0,"store reflects real worker consumed inventory");
    const saved=v.run;
    assert(shop.quote("demolition")&&shop.getState().quote.total===200,"review exact fixture purchase");
    const buying=shop.confirm();await waitFor(()=>typeof release==="function");
    dialog.querySelector(".omm-shop-dialog-bar button").click();await tick();
    assert(!dialog.open&&shop.getState().busy&&root.querySelector("canvas")===board&&ui.canAct(),"close overlay during purchase; real run usable");
    release();assert(await buying,"confirmed fixture purchase updates actual worker cache");
    v=await w.call("view");assert(eq(v.run,saved)&&v.inventory.demolition===1&&v.pendingConsumption===1&&v.run.slots[1].remaining===0,"late receipt leaves actual board and current loadout unchanged");
    store.click();await waitFor(()=>dialog.open&&!shop.getState().busy);
    assert(shop.getState().balance===1800&&shop.getState().items.find(x=>x.id==="demolition").owned===1&&calls===1,"reopen shows confirmed balance and net inventory");
    dialog.querySelector(".omm-shop-dialog-bar button").click();await tick();
    online=false;await ui.connection(false);
    assert(ui.canAct()&&root.querySelector("canvas")===board,"offline purchase authority does not disable actual gameplay");
   }else{
    v=await w.call("start",{value:{seed:777,difficulty,loadout:f.loadout}});
    assert(eq(v.run.state,f.initial),difficulty+" initial parity");
    const result=await w.call("command",{value:wire(v,{type:"reward",slot:1,target:f.target})});assert(result.accepted,difficulty+" activation");v=result.view;
   }
   assert(eq(v.run.state,f.spent),difficulty+" exact Node reward snapshot");
   assert(v.pendingConsumption===1&&(confirmed?v.inventory.demolition===1:!v.inventory.demolition)&&v.run.slots[1].remaining===0,difficulty+" local debit committed");
   if(ui){mount.dispose();ui.dispose();shop.dispose()}
   // Terminate worker without explicit DB close; a new worker must open the
   // committed record and replay it using canonical RNG and action history.
   w.stop();const restored=worker();const before=await restored.call("open",{difficulty,initialize:false});
   assert(eq(before.run,v.run)&&before.pendingConsumption===1,difficulty+" worker restart restores run and debit");
   await restored.call("clock",{value:base+2000});
   const result=await restored.call("command",{value:wire(before,{type:"move",dx:1,dy:0})});
   assert(result.accepted&&eq(result.view.run.state,f.moved),difficulty+" exact Node continuation parity");
   const refreshed=await restored.call("refresh");
   assert(eq(refreshed.run,result.view.run)&&refreshed.inventory.demolition===1&&refreshed.pendingConsumption===1,difficulty+" refresh preserves local deduction and board");
   const concurrent=worker();await concurrent.call("open",{difficulty,initialize:false});
   const req=wire(refreshed,{type:"abandon"}),out=await Promise.allSettled([restored.call("command",{value:req}),concurrent.call("command",{value:req})]);
   assert(out.filter(x=>x.status==="fulfilled"&&x.value.accepted).length===1&&out.filter(x=>x.status==="rejected").length===1,difficulty+" CAS fences competing gameplay writer");
   const closed=await restored.call("view");assert(!closed.run.active&&closed.pendingConsumption===1&&closed.available.barricade===1,difficulty+" close preserves use and releases unused");
   restored.stop();concurrent.stop()
  }
  receipt.textContent="PASS "+checks.length+" / "+checks.length+" — "+checks.join("; ");document.body.dataset.result="done";
 }catch(e){receipt.textContent="FAIL "+checks.length+" — "+e.message;document.body.dataset.result="fail"}
 finally{for(const w of workers)w.terminate()}
})();
