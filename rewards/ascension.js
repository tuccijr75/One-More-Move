"use strict";
// RWD-009 offline authoritative Ascension adapter. No network or ranked access.
// Rebuild from accepted command history, then reauthenticate and CAS commit.
// SQLite transactions never span an await.
const core=require("../app/game.js"),rewards=require("../app/rewards.js");
const {createHash}=require("node:crypto");
const PREFIX="fixture-ascension-v1:",MAX_COMMANDS=256,MAX_MS=6*60*60*1000;
const sha=x=>createHash("sha256").update(x,"utf8").digest("hex");
const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const opOK=x=>typeof x==="string"&&/^op-asc-user-[a-z0-9-]{1,60}$/.test(x);
const hashOK=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
const terminalOp=op=>"op-asc-terminal-"+sha(op);
const abilities=["wall","freeze","phase","time-start","time-end"];
// The existing canonical headless engine is a singleton. Serialize our own
// uses across all adapter handles in this process; no global engine fork.
let tail=Promise.resolve();
function serial(fn){const task=tail.then(fn);tail=task.catch(()=>{});return task}
function attachAscension({ledger,authenticated,requireThat,integer,exact}){
 const need=requireThat;
 function tile(p){need(exact(p,["x","y"])&&integer(p.x,0,9)&&integer(p.y,0,9),"ASCENSION_TARGET");return {x:p.x,y:p.y}}
 function loadout(x){
  need(exact(x,["equipment","consumables"])&&(x.equipment===null||typeof x.equipment==="string"&&Object.hasOwn(rewards.catalog,x.equipment))&&Array.isArray(x.consumables)&&x.consumables.length<=2&&Array.from(x.consumables).every(id=>typeof id==="string"&&Object.hasOwn(rewards.catalog,id)),"ASCENSION_LOADOUT");
  return {equipment:x.equipment,consumables:[...x.consumables]};
 }
 function action(raw){
  need(raw&&typeof raw==="object"&&!Array.isArray(raw),"ASCENSION_ACTION");
  if(raw.type==="move"){
   need(exact(raw,["type","dx","dy"])&&integer(raw.dx,-1,1)&&integer(raw.dy,-1,1)&&(raw.dx!==0||raw.dy!==0),"ASCENSION_ACTION");return {type:"move",dx:raw.dx,dy:raw.dy};
  }
  if(raw.type==="ability"){need(exact(raw,["type","name"])&&abilities.includes(raw.name),"ASCENSION_ACTION");return {type:"ability",name:raw.name}}
  if(raw.type==="abandon"){need(exact(raw,["type"]),"ASCENSION_ACTION");return {type:"abandon"}}
  need(raw.type==="reward"&&exact(raw,["type","slot","target"])&&integer(raw.slot,0,2),"ASCENSION_ACTION");
  const t=raw.target;let target;
  if(exact(t,[]))target={};
  else if(exact(t,["position"]))target={position:tile(t.position)};
  else if(exact(t,["from","position"]))target={from:tile(t.from),position:tile(t.position)};
  else if(exact(t,["enemyId"])&&integer(t.enemyId,0,Number.MAX_SAFE_INTEGER))target={enemyId:t.enemyId};
  else if(exact(t,["direction"])&&["north","south","west","east"].includes(t.direction))target={direction:t.direction};
  else if(exact(t,["action"])&&["mark","return"].includes(t.action))target={action:t.action};
  else need(false,"ASCENSION_TARGET");
  return {type:"reward",slot:raw.slot,target};
 }
 function targetCheck(a,slots){
  if(a.type!=="reward")return;
  const item=rewards.catalog[slots[a.slot]?.id];need(item,"NO_CHARGE");
  const fields={demolition:["position"],barricade:["position"],snare:["position"],shockwave:[],transposition:["enemyId"],"portal-shift":[],"relocate-wall":["from","position"],anchor:["action"],"relocate-portal":["position"],dominion:["direction"]};
  need(exact(a.target,fields[item.effect]),"ASCENSION_TARGET");
 }
 function startRequest(x){
  need(exact(x,["operationId","runId","seed","difficulty","loadout"])&&opOK(x.operationId)&&integer(x.runId,1,Number.MAX_SAFE_INTEGER)&&integer(x.seed,0,0xffffffff)&&["standard","hard","hardcore"].includes(x.difficulty),"ASCENSION_REQUEST");
  return {type:"start",runId:x.runId,seed:x.seed,difficulty:x.difficulty,loadout:loadout(x.loadout)};
 }
 function commandRequest(x){
  need(exact(x,["operationId","runId","expectedRevision","expectedDigest","action"])&&opOK(x.operationId)&&integer(x.runId,1,Number.MAX_SAFE_INTEGER)&&integer(x.expectedRevision,1,Number.MAX_SAFE_INTEGER-2)&&hashOK(x.expectedDigest),"ASCENSION_REQUEST");
  return {type:"command",runId:x.runId,expectedRevision:x.expectedRevision,expectedDigest:x.expectedDigest,action:action(x.action)};
 }
 function decode(r){
  need(r&&typeof r.snapshot==="string"&&r.snapshot.startsWith(PREFIX)&&sha(r.snapshot)===r.digest,"ASCENSION_STATE");
  let d;try{d=JSON.parse(r.snapshot.slice(PREFIX.length))}catch{need(false,"ASCENSION_STATE")}
  need(d?.version===1&&d.runId===r.runId&&Array.isArray(d.commands)&&d.commands.length<=MAX_COMMANDS&&d.state?.seedMode==="ASCENSION"&&eq(d.state.ascension?.run?.slots,r.slots),"ASCENSION_STATE");
  return d;
 }
 function encode(d){
  const s=PREFIX+JSON.stringify(d);need(Buffer.byteLength(s,"utf8")<=32768,"ASCENSION_FIXTURE_LIMIT");return s;
 }
 function view(r,d=decode(r)){
  return {operationId:r.operationId,runId:r.runId,revision:r.revision,digest:r.digest,active:r.active,kind:r.kind,debit:r.debit,slots:r.slots,state:d.state};
 }
 function result(account,r){
  const d=decode(r),v=view(r,d);
  if(d.state.gameOver&&r.kind!=="close"){
   const closed=ledger.recover(account,terminalOp(r.operationId));
   need(closed&&closed.kind==="close"&&closed.runId===r.runId&&closed.revision===r.revision+1&&closed.snapshot===r.snapshot,"ASCENSION_TERMINAL");
   return {...view(closed,d),operationId:r.operationId,debit:r.debit,actionRevision:r.revision};
  }
  return v;
 }
 function retry(account,op,request){
  const prior=ledger.recover(account,op);
  if(!prior)return null;
  const d=decode(prior);
  need(eq(d.last,request),"OPERATION_CONFLICT");
  return result(account,prior);
 }
 function engine(d,inventory){
  return core.createHeadlessRun({seed:d.seed,difficulty:d.difficulty,inputMs:0,ascension:{runId:d.runId,loadout:d.loadout,inventory}});
 }
 async function replay(d){
  const ids=[d.loadout.equipment,...d.loadout.consumables].filter(Boolean),run=engine(d,Object.fromEntries(ids.map(x=>[x,1])));
  let state=run.snapshot();
  for(const entry of d.commands){
   need(exact(entry,["at","action"])&&integer(entry.at,0,MAX_MS)&&entry.at>=state.clockMs&&!state.gameOver,"ASCENSION_HISTORY");
   const a=action(entry.action);need(a.type!=="abandon","ASCENSION_HISTORY");
   targetCheck(a,state.ascension.run.slots);
   state=await step(run,state,entry.at,a);
  }
  need(eq(state,d.state),"ASCENSION_REPLAY_DRIFT");
  return {run,state};
 }
 async function step(run,state,at,a){
  need(integer(at,0,MAX_MS)&&at>=state.clockMs,"ASCENSION_CLOCK");
  let wait=at-state.clockMs;
  while(wait>0){const ms=Math.min(60000,wait);state=(await run.dispatch({type:"wait",ms})).state;wait-=ms}
  const r=await run.dispatch(a);
  need(r.accepted,"ASCENSION_ILLEGAL_ACTION");return r.state;
 }
 function startInside(account,now,op,request){
   const prior=retry(account,op,request);if(prior)return prior;
   need(!ledger.activeRun(account),"ACTIVE_RUN");
   const inv=ledger.wallet(account).inventory,plan=rewards.createRun({mode:"ASCENSION",runId:request.runId,loadout:request.loadout,inventory:inv});
   need(plan.ok,plan.reason);
   const d={version:1,runId:request.runId,seed:request.seed,difficulty:request.difficulty,loadout:request.loadout,startAt:now,commands:[],state:null,last:request};
   d.state=engine(d,inv).snapshot();
   const r=ledger.reserveFixture({account,operationId:op,runId:d.runId,mode:"ASCENSION",catalogVersion:rewards.CATALOG_VERSION,loadout:d.loadout,snapshot:encode(d)});
   need(eq(r.slots,d.state.ascension.run.slots),"ASCENSION_SLOT_DRIFT");return view(r,d);
 }
 async function start(token,x){
  const request=startRequest(x),op=x.operationId;
  return serial(()=>authenticated(token,(account,now)=>startInside(account,now,op,request)));
 }
 // Allocate and reserve inside the same authenticated BEGIN IMMEDIATE.
 // Exact retry reconstructs the original request, not a new run allocation.
 async function startAllocated(token,x){
  need(exact(x,["operationId","seed","difficulty","loadout"])&&opOK(x.operationId),"ASCENSION_REQUEST");
  const validated=startRequest({...x,runId:1}),op=x.operationId;
  return serial(()=>authenticated(token,(account,now)=>{
   const prior=ledger.recover(account,op);
   if(prior){
    const d=decode(prior);need(d.last?.type==="start","OPERATION_CONFLICT");
    return startInside(account,now,op,{...validated,runId:prior.runId});
   }
   need(!ledger.activeRun(account),"ACTIVE_RUN");
   return startInside(account,now,op,{...validated,runId:ledger.nextRunId(account)});
  }));
 }
 async function command(token,x){
  const request=commandRequest(x),op=x.operationId;
  return serial(async()=>{
   const captured=authenticated(token,(account,now)=>{
    const prior=retry(account,op,request);if(prior)return {prior};
    const r=ledger.runState(account,request.runId);need(r&&r.active,"RUN_NOT_ACTIVE");
    need(r.revision===request.expectedRevision&&r.digest===request.expectedDigest,"STALE_RUN");
    const d=decode(r);need(!d.state.gameOver,"RUN_NOT_ACTIVE");return {account,now,r,d};
   });
   if(captured.prior)return captured.prior;
   const {account,now,r,d}=captured,a=request.action;
   const rebuilt=await replay(d);
   let kind="close",slot=null;
   if(a.type!=="abandon"){
    need(d.commands.length<MAX_COMMANDS,"ASCENSION_FIXTURE_LIMIT");
    targetCheck(a,r.slots);
    const at=now-d.startAt;
    d.state=await step(rebuilt.run,rebuilt.state,at,a);
    d.commands.push({at,action:a});kind="checkpoint";
    if(a.type==="reward"&&d.state.ascension.run.slots[a.slot].remaining===r.slots[a.slot].remaining-1){kind="activate";slot=a.slot}
   }
   d.last=request;const snapshot=encode(d);
   return authenticated(token,actual=>{
    need(actual===account,"ASCENSION_ACCOUNT");
    const prior=retry(account,op,request);if(prior)return prior;
    const current=ledger.runState(account,r.runId);
    need(current&&current.active&&current.revision===r.revision&&current.digest===r.digest,"STALE_RUN");
    const applied=ledger.commitFixture({account,operationId:op,runId:r.runId,expectedRevision:r.revision,expectedDigest:r.digest,kind,slot,snapshot});
    need(eq(applied.slots,d.state.ascension.run.slots),"ASCENSION_SLOT_DRIFT");
    if(d.state.gameOver&&kind!=="close"){
     ledger.commitFixture({account,operationId:terminalOp(op),runId:r.runId,expectedRevision:applied.revision,expectedDigest:applied.digest,kind:"close",slot:null,snapshot});
    }
    return result(account,applied);
   });
  });
 }
 function state(token,runId){
  need(integer(runId,1,Number.MAX_SAFE_INTEGER),"BAD_RUN");
  return authenticated(token,account=>{const r=ledger.runState(account,runId);return r?view(r):null});
 }
 function recover(token,op){
  need(opOK(op),"BAD_OPERATION");
  return authenticated(token,account=>{const r=ledger.recover(account,op);return r?result(account,r):null});
 }
 // Read-only discovery. The elapsed sample is advisory display metadata;
 // only command() evaluates the authoritative clock and commits state.
 function discover(token){
  return authenticated(token,(account,now)=>{
   const r=ledger.activeRun(account);if(!r)return null;
   const d=decode(r),elapsed=now-d.startAt;
   // Enemy resolution advances the engine clock beyond the command's
   // trusted arrival sample; immediate readback must not reject that gap.
   // Compare against last accepted arrival, not animation completion.
   need(Number.isSafeInteger(elapsed)&&elapsed>=(d.commands.at(-1)?.at??0),"ASCENSION_CLOCK");
   const a=d.state.ascension;
   return {run:view(r,d),timing:{elapsedMs:elapsed,catalogCooldownMs:Math.max(0,a.readyAt-elapsed),
    focusCooldownMs:Math.max(0,d.state.rewardCooldownUntil-elapsed),
    chargedThisTurn:a.lastSpentTurn===d.state.turns,
    fixtureLimitReached:elapsed>MAX_MS||d.commands.length>=MAX_COMMANDS}};
  });
 }
 // Pure structural normalization for the trusted local pending coordinator.
 // No authorization or gameplay acceptance is conferred by preparation.
 function prepareStart(x){
  need(exact(x,["operationId","seed","difficulty","loadout"])&&opOK(x.operationId),"ASCENSION_REQUEST");
  const r=startRequest({...x,runId:1});
  return {operationId:x.operationId,seed:r.seed,difficulty:r.difficulty,loadout:r.loadout};
 }
 function prepareCommand(x){
  const r=commandRequest(x);
  return {operationId:x.operationId,runId:r.runId,expectedRevision:r.expectedRevision,expectedDigest:r.expectedDigest,action:r.action};
 }
 return Object.freeze({start,startAllocated,command,state,recover,discover,prepareStart,prepareCommand});
}
module.exports=Object.freeze({attachAscension,serialEngine:serial});
