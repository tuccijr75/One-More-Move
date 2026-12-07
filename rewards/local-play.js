"use strict";
// Isolated local Ascension execution. Same canonical Node engine, no service
// calls in the gameplay path. Replay history restores RNG without editing
// protected engine sources. Browser entry and live settlement are not here.
const core=require("../app/game.js"),domain=require("../app/rewards.js");
const {serialEngine}=require("./ascension.js");
const {createHash,randomUUID}=require("node:crypto");
const fs=require("node:fs"),path=require("node:path");
const sha=x=>createHash("sha256").update(x).digest("hex");
const engineHash=createHash("sha256");
for(const name of ["grid","ai","config","generation","movement","progression","state","storage","presentation","game","rewards"])engineHash.update(name+"\0").update(fs.readFileSync(path.join(__dirname,"../app",name+".js")));
const ENGINE=engineHash.digest("hex"),eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const requireLocal=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code})};
const int=(v,min=0,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
const exact=(x,keys)=>x&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const copy=structuredClone;
function normalizeInventory(raw){
 requireLocal(raw&&typeof raw==="object"&&!Array.isArray(raw),"LOCAL_INVENTORY");
 const v={};for(const [id,n] of Object.entries(raw)){
  requireLocal(Object.hasOwn(domain.catalog,id)&&int(n,1,domain.catalog[id].kind==="equipment"?1:10000),"LOCAL_INVENTORY");v[id]=n
 }return v
}
function normalizeAction(a){
 if(exact(a,["type","dx","dy"])&&a.type==="move"&&int(a.dx,-1,1)&&int(a.dy,-1,1)&&(a.dx||a.dy))return {type:"move",dx:a.dx,dy:a.dy};
 if(exact(a,["type","name"])&&a.type==="ability"&&["wall","freeze","phase","time-start","time-end"].includes(a.name))return {type:a.type,name:a.name};
 if(exact(a,["type"])&&a.type==="abandon")return {type:"abandon"};
 requireLocal(exact(a,["type","slot","target"])&&a.type==="reward"&&int(a.slot,0,2),"LOCAL_ACTION");
 const t=a.target,tile=p=>exact(p,["x","y"])&&int(p.x,0,9)&&int(p.y,0,9);
 requireLocal(exact(t,[])||exact(t,["position"])&&tile(t.position)||exact(t,["from","position"])&&tile(t.from)&&tile(t.position)||exact(t,["enemyId"])&&int(t.enemyId)||exact(t,["direction"])&&["north","south","west","east"].includes(t.direction)||exact(t,["action"])&&["mark","return"].includes(t.action),"LOCAL_TARGET");
 return {type:"reward",slot:a.slot,target:copy(t)};
}
function validate(data){
 requireLocal(data?.version===1&&int(data.sequence)&&Array.isArray(data.uses),"LOCAL_VERSION");
 normalizeInventory(data.inventory);
 const seen=new Set();
 for(const u of data.uses){
  requireLocal(exact(u,["operationId","runId","revision","rewardId","quantity"])&&/^op-local-use-[a-f0-9-]{36}$/.test(u.operationId)&&!seen.has(u.operationId)&&int(u.runId,1,data.sequence)&&int(u.revision,2)&&domain.catalog[u.rewardId]?.kind==="consumable"&&u.quantity===1,"LOCAL_USE");
  seen.add(u.operationId);
 }
 const r=data.run;
 if(r!==null){
  requireLocal(r?.engine===ENGINE&&r.runId===data.sequence&&int(r.runId,1)&&int(r.seed,0,0xffffffff)&&["standard","hard","hardcore"].includes(r.difficulty)&&int(r.startedAt)&&Array.isArray(r.commands)&&typeof r.active==="boolean"&&r.state?.seedMode==="ASCENSION"&&r.state.ascension?.run?.runId===r.runId&&int(r.revision,1)&&r.revision===1+r.commands.length+(!r.active&&!r.state.gameOver?1:0)&&(!r.active||!r.state.gameOver),"LOCAL_CHECKPOINT");
 }
 return data
}
function encodeLocal(account,data){
 validate(data);const body=JSON.stringify(data);return {body,digest:sha(account+"\n"+body)}
}
function decodeLocal(account,row){
 requireLocal(row.digest===sha(account+"\n"+row.body),"LOCAL_CHECKSUM");
 let data;try{data=JSON.parse(row.body)}catch{requireLocal(false,"LOCAL_CHECKPOINT")}
 return validate(data)
}
function effective(data){
 const inventory=copy(data.inventory);
 for(const u of data.uses)if(inventory[u.rewardId]>0){if(--inventory[u.rewardId]===0)delete inventory[u.rewardId]}
 return inventory
}
function available(data){
 const inventory=effective(data);
 if(data.run?.active)for(const slot of data.run.state.ascension.run.slots.slice(1))if(slot?.remaining&&inventory[slot.id]>0){if(--inventory[slot.id]===0)delete inventory[slot.id]}
 return inventory
}
function inventoryProjection(data){return {inventory:effective(data),available:available(data),activeRun:!!data.run?.active}}
function createLocalPlay({read,commit,now}){
 let cached=null,disposed=false;
 function record(){requireLocal(!disposed,"LOCAL_DETACHED");const r=read();requireLocal(r,"LOCAL_NOT_VERIFIED");return r}
 function time(){const n=now();requireLocal(int(n),"LOCAL_CLOCK");return n}
 function elapsed(r){return Math.max(r.state.clockMs,time()-r.startedAt)}
 function projection(data){
  const r=data.run;
  const current=r?{runId:r.runId,revision:r.revision,digest:sha(JSON.stringify(r.state)),active:r.active,kind:r.active?"checkpoint":"close",slots:copy(r.state.ascension.run.slots),state:copy(r.state)}:null;
  const t=r?.active?elapsed(r):0;
  return {inventory:effective(data),available:available(data),pendingConsumption:data.uses.length,run:current,timing:r?.active?{elapsedMs:t,catalogCooldownMs:Math.max(0,r.state.ascension.readyAt-t),focusCooldownMs:Math.max(0,r.state.rewardCooldownUntil-t),chargedThisTurn:r.state.ascension.lastSpentTurn===r.state.turns}:null}
 }
 function make(r){
  const ids=[r.loadout.equipment,...r.loadout.consumables].filter(Boolean);
  return core.createHeadlessRun({seed:r.seed,difficulty:r.difficulty,inputMs:0,ascension:{runId:r.runId,loadout:r.loadout,inventory:Object.fromEntries(ids.map(id=>[id,1]))}})
 }
 async function advance(run,s,at,a){
  requireLocal(int(at)&&at>=s.clockMs,"LOCAL_CLOCK");
  let remaining=at-s.clockMs;
  while(remaining){const ms=Math.min(remaining,60000);s=(await run.dispatch({type:"wait",ms})).state;remaining-=ms}
  return run.dispatch(a)
 }
 async function engine(r){
  if(cached&&cached.runId===r.runId&&cached.revision===r.revision){
   try{if(eq(cached.handle.snapshot(),r.state))return cached.handle}catch{}
  }
  const handle=make(r);let s=handle.snapshot();
  for(const e of r.commands){
   requireLocal(exact(e,["at","action"])&&!s.gameOver,"LOCAL_HISTORY");
   const a=normalizeAction(e.action);requireLocal(a.type!=="abandon","LOCAL_HISTORY");
   const next=await advance(handle,s,e.at,a);requireLocal(next.accepted,"LOCAL_REPLAY");s=next.state
  }
  requireLocal(eq(s,r.state),"LOCAL_REPLAY_DRIFT");
  return handle
 }
 function persist(old,data,handle){
  requireLocal(!disposed,"LOCAL_DETACHED");
  // Compute the public view before the durable commit: an invalid local clock
  // must not turn an already committed action into an apparent failure.
  const view=projection(data);
  try{const saved=commit(old.digest,data,old.data);cached=handle?{runId:data.run.runId,revision:data.run.revision,handle}:null;
   // A concurrent verified-inventory refresh may merge only inventory,
   // never gameplay/uses. Project inventory from that actual committed row.
   return {...view,...inventoryProjection(saved.data)}
  }
  catch(e){cached=null;throw e}
 }
 function start(input){
  const request=copy(input);
  return serialEngine(()=>{
   const old=record(),d=old.data;
   requireLocal(!d.run?.active,"LOCAL_ACTIVE");
   requireLocal(exact(request,["seed","difficulty","loadout"])&&int(request.seed,0,0xffffffff)&&["standard","hard","hardcore"].includes(request.difficulty)&&exact(request.loadout,["equipment","consumables"]),"LOCAL_START");
   const runId=d.sequence+1;requireLocal(int(runId,1),"LOCAL_SEQUENCE");
   const plan=domain.createRun({mode:"ASCENSION",runId,loadout:request.loadout,inventory:available(d)});
   requireLocal(plan.ok,plan.reason);
   const r={engine:ENGINE,runId,revision:1,seed:request.seed,difficulty:request.difficulty,loadout:request.loadout,startedAt:time(),commands:[],active:true,state:null};
   const handle=make(r);r.state=handle.snapshot();
   return persist(old,{...d,sequence:runId,run:r},handle)
  })
 }
 function command(input){
  const request=copy(input);
  return serialEngine(async()=>{
   const old=record(),d=old.data,r=d.run;
   requireLocal(r?.active,"LOCAL_NO_RUN");
   requireLocal(exact(request,["runId","expectedRevision","expectedDigest","action"])&&request.runId===r.runId&&request.expectedRevision===r.revision&&request.expectedDigest===sha(JSON.stringify(r.state)),"LOCAL_STALE");
   const a=normalizeAction(request.action),revision=r.revision+1;
   requireLocal(int(revision,2),"LOCAL_SEQUENCE");
   if(a.type==="abandon")return {accepted:true,view:persist(old,{...d,run:{...r,revision,active:false}},null)};
   const at=elapsed(r),handle=await engine(r);
   let next;try{next=await advance(handle,r.state,at,a)}catch(e){cached=null;throw e}
   if(!next.accepted){cached=null;return {accepted:false,view:projection(d)}}
   const uses=d.uses.slice();
   if(a.type==="reward"){
    const before=r.state.ascension.run.slots[a.slot],after=next.state.ascension.run.slots[a.slot];
    if(before&&domain.catalog[before.id].kind==="consumable"&&after?.remaining===before.remaining-1){
     requireLocal(effective(d)[before.id]>0,"LOCAL_OWNERSHIP_CONFLICT");
     uses.push({operationId:"op-local-use-"+randomUUID(),runId:r.runId,revision,rewardId:before.id,quantity:1})
    }
   }
   const saved={...r,revision,active:!next.state.gameOver,state:next.state,commands:[...r.commands,{at,action:a}]};
   return {accepted:true,view:persist(old,{...d,uses,run:saved},saved.active?handle:null)}
  })
 }
 return Object.freeze({start,command,view:()=>projection(record().data),
  // Host-only settlement input; no acknowledgment or live authority granted.
  pendingUses:()=>copy(record().data.uses),dispose(){disposed=true;cached=null}});
}
module.exports=Object.freeze({createLocalPlay,encodeLocal,decodeLocal,inventoryProjection});
