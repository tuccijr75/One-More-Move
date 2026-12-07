"use strict";
// Test-only binding to the actual shipping entry. The fixture worker uses
// exact cached engine assets; only its synthetic account adapter is injected.
async function offlinePage(workerSource,initialize){
 const host=await OMMRewardHost;if(!host)throw Error("ENTRY_UNAVAILABLE");
 const blob=URL.createObjectURL(new Blob([workerSource],{type:"text/javascript"})),w=new Worker(blob),pending=new Map();let id=0;
 w.onmessage=e=>{const p=pending.get(e.data.id);if(p){pending.delete(e.data.id);e.data.error?p.reject(Error(e.data.error)):p.resolve(e.data.value)}};
 w.onerror=e=>{for(const p of pending.values())p.reject(Error(e.message));pending.clear()};
 const call=(kind,fields={})=>new Promise((resolve,reject)=>{const n=++id;pending.set(n,{resolve,reject});w.postMessage({id:n,kind,...fields})});
 const local={view:()=>call("view"),start:value=>call("start",{value}),command:value=>call("command",{value})};
 const wire=(v,action)=>({runId:v.run.runId,expectedRevision:v.run.revision,expectedDigest:v.run.digest,action});
 const wait=async fn=>{for(let i=0;i<500;i++){const v=await fn();if(v)return v;await new Promise(r=>setTimeout(r,10))}throw Error("FIXTURE_WAIT")};
 let recovering=0;
 const http=async(action,input)=>{const r=await fetch(new URL("fixture/"+action,location.href),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(input??{}),cache:"no-store",credentials:"omit"});if(!r.ok)throw Error("FIXTURE_HTTP");return r.json()};
 const shop={
  async access(){if(!navigator.onLine)return "unavailable";try{await http("probe");return "connected"}catch{return "unavailable"}},
  async view(){const remote=await http("view"),v=await local.view();return {...remote,inventory:v.inventory,available:v.available,activeRun:!!v.run?.active}},
  purchase:q=>http("purchase",q),checkPurchase:()=>http("recover"),retryPurchase:()=>http("recover"),
  async setConnected(value){if(!value)return {outcome:"pending"};const r=await http("recover");
   if(r.outcome==="confirmed"||r.outcome==="none"){
    const v=await http("view");if(v.inventory.demolition!==2||v.inventory.barricade!==1||v.inventory["spatial-anchor"]!==1)throw Error("FIXTURE_VERIFIED_INVENTORY");
    await call("refresh");recovering++;
   }return r
  }
 };
 let v=await call("open",{difficulty:"standard",initialize});
 if(initialize){
  v=await local.start({seed:777,difficulty:"standard",loadout:{equipment:"spatial-anchor",consumables:["demolition","barricade"]}});
  const target=v.run.state.walls.map(k=>{const [x,y]=k.split(",").map(Number);return {position:{x,y}}}).find(t=>OMMRewards.planActivation({...v.run.state,runId:v.run.runId,walls:new Set(v.run.state.walls)},v.run.state.ascension.run,1,t).ok);
  const spent=await local.command(wire(v,{type:"reward",slot:1,target}));if(!spent.accepted)throw Error("INITIAL_REWARD");v=spent.view
 }
 if(!await host.bind({local,shop}))throw Error("BIND_LOCAL");
 document.getElementById("omm-open-ascension").click();
 await wait(()=>document.querySelector("#omm-reward-host .omm-asc-play:not([hidden])"));
 globalThis.offlineTest={call,local,wire,wait,recovered:()=>recovering,stop(){w.terminate();URL.revokeObjectURL(blob)}};
 return v
}
