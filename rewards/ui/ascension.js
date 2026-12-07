"use strict";
// Isolated presentation/controller. Canonical planner and movement are used
// only on copies for advisory input; the bound coordinator owns all dispatch.
// F/G must supply continuous local execution and reconciliation before release.
const OMMAscension=(()=>{
 const node=typeof module!=="undefined"&&module.exports;
 const domain=node?require("../../app/rewards.js"):OMMRewards;
 const grid=node?require("../../app/grid.js"):OMMGrid;
 const movement=node?require("../../app/movement.js"):OMMMovement;
 const {catalog,createRun,planActivation,CATALOG_VERSION}=domain;
 const {GRID_SIZE,posKey}=grid;
 const int=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
 const tile=p=>p&&int(p.x,0,9)&&int(p.y,0,9);
 const same=(a,b)=>a&&b&&a.x===b.x&&a.y===b.y;
 const tiles=Array.from({length:100},(_,i)=>({x:i%10,y:Math.floor(i/10)}));
 const directions=["north","south","west","east"];
 const copy=x=>structuredClone(x);
 const freeze=x=>{if(x&&typeof x==="object"&&!Object.isFrozen(x)){for(const v of Object.values(x))freeze(v);Object.freeze(x)}return x};
 const empty=()=>({status:"disconnected",busy:false,run:null,timing:null,sampled:0,inventory:null,loadout:{equipment:null,consumables:[]},difficulty:"standard",pending:false,pendingConsumption:0,notice:null,target:null,abandon:false});
 function checkedRun(r){
  if(!r||!int(r.runId,1,Number.MAX_SAFE_INTEGER)||!int(r.revision,1,Number.MAX_SAFE_INTEGER)||!(/^[a-f0-9]{64}$/).test(r.digest)||typeof r.active!=="boolean")throw Error("INVALID_RUN");
  const s=r.state,a=s?.ascension?.run;
  if(!s||s.seedMode!=="ASCENSION"||s.weekly||!["standard","hard","hardcore"].includes(s.difficulty)||!int(s.seed,0,0xffffffff)||!int(s.stage,1,Number.MAX_SAFE_INTEGER)||!int(s.turns,0,Number.MAX_SAFE_INTEGER)||!tile(s.player)||s.portal!==null&&!tile(s.portal)||!Array.isArray(s.walls)||s.walls.some(k=>!(/^[0-9],[0-9]$/).test(k))||!Array.isArray(s.enemies)||s.enemies.some(e=>!tile(e)||!int(e.id,0,Number.MAX_SAFE_INTEGER))||!s.tokens||!s.tuning||!a||a.runId!==r.runId||a.mode!=="ASCENSION"||a.catalogVersion!==CATALOG_VERSION||a.stage!==s.stage||!Array.isArray(r.slots)||r.slots.length!==3||JSON.stringify(a.slots)!==JSON.stringify(r.slots)||r.active&&s.gameOver)throw Error("INVALID_RUN");
  for(const [i,v] of r.slots.entries())if(v&&(!Object.hasOwn(catalog,v.id)||!int(v.remaining,0,catalog[v.id].uses)||(i===0)!==(catalog[v.id].kind==="equipment")))throw Error("INVALID_SLOT");
  // Explicit projection excludes operation IDs and arbitrary adapter fields.
  return freeze(copy({runId:r.runId,revision:r.revision,digest:r.digest,active:r.active,kind:r.kind,slots:r.slots,state:s}));
 }
 function checkedDiscovery(v){
  if(v===null)return null;
  const r=checkedRun(v.run),t=v.timing;
  if(!r.active||!t||!["elapsedMs","catalogCooldownMs","focusCooldownMs"].every(k=>int(t[k],0,Number.MAX_SAFE_INTEGER))||typeof t.chargedThisTurn!=="boolean"||typeof t.fixtureLimitReached!=="boolean")throw Error("INVALID_TIMING");
  return {run:r,timing:freeze(copy(t))};
 }
 function inventoryView(v){
  if(!v||v.catalogVersion!==CATALOG_VERSION||!v.available||typeof v.available!=="object"||Array.isArray(v.available)||typeof v.activeRun!=="boolean")throw Error("INVALID_INVENTORY");
  const inventory={};
  for(const [id,n] of Object.entries(v.available)){if(!Object.hasOwn(catalog,id)||!int(n,1,catalog[id].kind==="equipment"?1:10000))throw Error("INVALID_INVENTORY");inventory[id]=n}
  return {inventory:freeze(inventory),purchasePending:v.pending!==null,activeRun:v.activeRun};
 }
 function gameOf(r){const g=copy(r.state);g.runId=r.runId;g.walls=new Set(g.walls);return g}
 function cooldown(t,sampled,now){return t?{catalog:Math.max(0,t.catalogCooldownMs-Math.max(0,now-sampled)),focus:Math.max(0,t.focusCooldownMs-Math.max(0,now-sampled)),turn:t.chargedThisTurn}:null}
 function plan(r,slot,target,clock){
  if(!r?.active||!clock)return false;
  const p=planActivation(gameOf(r),r.state.ascension.run,slot,target);
  if(!p.ok)return false;
  const spent=p.run.slots[slot].remaining<r.slots[slot].remaining;
  return !spent||clock.catalog===0&&!clock.turn;
 }
 function choices(r,slot,from,clock){
  const item=catalog[r?.slots?.[slot]?.id];if(!item||!r.active||!clock)return [];
  // Avoid expensive board scans if a charged item is globally locked.
  if(item.effect!=="anchor"&&(clock.catalog>0||clock.turn))return [];
  const ok=t=>plan(r,slot,t,clock), effect=item.effect;
  if(effect==="relocate-wall"){
   if(from)return tiles.filter(position=>ok({from,position})).map(position=>({from,position}));
   return r.state.walls.map(k=>{const [x,y]=k.split(",").map(Number);return {x,y}}).filter(from=>tiles.some(position=>ok({from,position}))).map(from=>({from}));
  }
  if(["demolition","barricade","snare","relocate-portal"].includes(effect))return tiles.map(position=>({position})).filter(ok);
  if(effect==="transposition")return r.state.enemies.map(e=>({enemyId:e.id})).filter(ok);
  if(effect==="dominion")return directions.map(direction=>({direction})).filter(ok);
  if(effect==="anchor")return ["mark","return"].map(action=>({action})).filter(ok);
  return ok({})?[{}]:[];
 }
 function moveAllowed(r,action,clock){
  if(!r?.active||!clock)return false;
  const g=gameOf(r),now=Math.max(g.clockMs,g.rewardCooldownUntil-clock.focus);
  const noop=()=>{};
  const m=movement.createMovement({getState:()=>g,performanceNow:()=>now,setStatus:noop,updateHud:noop,playMoveSound:noop,handleDeath:noop,advanceStage:noop,queueTurn:noop});
  if(action.type==="move")return m.attemptMove(action.dx,action.dy);
  if(action.type!=="ability")return false;
  const methods={wall:"activateWallIgnore",freeze:"activateFreezeTurn",phase:"activatePhaseStep","time-start":"beginTimeFreeze","time-end":"endTimeFreeze"};
  return Object.hasOwn(methods,action.name)&&m[methods[action.name]]();
 }
 function createAscension({now=()=>performance.now()}={}){
  let state=freeze(empty()),access=null,generation=0,disposed=false,reconnectQueued=false;
  const listeners=new Set(),current=g=>!disposed&&g===generation;
  const publish=s=>{state=freeze(s);for(const fn of [...listeners])try{fn(state)}catch{}};
  const clock=()=>cooldown(state.timing,state.sampled,now());
  const ready=()=>state.status==="local_ready"||state.status==="connected"&&!state.pending;
  const canAct=()=>ready()&&!state.busy&&state.run?.active&&state.timing&&!state.timing.fixtureLimitReached;
  const canStart=()=>ready()&&!state.busy&&!state.run?.active&&state.inventory!==null;
  function newer(r){
   const old=state.run;
   if(old&&r&&r.runId<old.runId)throw Error("STALE_VIEW");
   if(old&&r&&r.runId===old.runId&&(r.revision<old.revision||r.revision===old.revision&&r.digest!==old.digest))throw Error("STALE_VIEW");
   return r;
  }
  async function work(fn,readInventory=false){
   if(disposed||!access||state.busy)return false;
   const g=generation,b=access;
   publish({...state,busy:true,notice:null,target:null,abandon:false});
   try{
    if(!current(g))return false;
    const v=await fn(b);if(!current(g))return false;
    if(!v||!["confirmed","none","pending","conflict","detached"].includes(v.outcome))throw Error("INVALID_OUTCOME");
    if(v.outcome==="detached"){publish(empty());return false}
    if(v.outcome==="pending"||v.outcome==="conflict"){
     publish({...state,busy:false,pending:true,notice:v.outcome==="conflict"?"Action conflict — saved for review.":"Synchronizing…"});return false;
    }
    const discovery=checkedDiscovery(v.current),latest=v.outcome==="confirmed"?checkedRun(v.latest):null;
    if(latest?.active&&(!discovery||discovery.run.runId!==latest.runId||discovery.run.revision<latest.revision))throw Error("STALE_VIEW");
    if(discovery&&latest&&discovery.run.runId===latest.runId&&discovery.run.revision===latest.revision&&discovery.run.digest!==latest.digest)throw Error("STALE_VIEW");
    // Never discard an active board on an unexplained null discovery.
    const r=newer(discovery?.run??latest??(state.run?.active?null:state.run));
    if(!r&&state.run?.active)throw Error("RUN_UNCONFIRMED");
    let inventory=state.inventory,loadout=state.loadout,pending=false;
    if(readInventory||!r?.active){
     const inv=inventoryView(await b.shop.view());if(!current(g))return false;
     if(inv.activeRun!==!!r?.active)throw Error("STALE_INVENTORY");
     inventory=inv.inventory;pending=inv.purchasePending;
     if(!createRun({mode:"ASCENSION",runId:1,inventory,loadout}).ok)loadout={equipment:null,consumables:[]};
    }
    publish({...state,status:"connected",busy:false,run:r,timing:discovery?.timing??null,sampled:now(),inventory,loadout,pending,notice:pending?"Purchase synchronization pending.":null});return true;
   }catch(e){if(current(g))publish({...state,busy:false,status:e?.code==="SESSION_UNAVAILABLE"?"reauthentication_required":"unavailable",notice:"State not confirmed. Saved requests are preserved."});return false}
   finally{if(current(g)&&reconnectQueued){reconnectQueued=false;void work(reconnect,true)}}
  }
  // The local adapter owns durable gameplay, not account settlement. All
  // calls in this path are local; connectivity notifications read the cache
  // only. Host synchronization is independent and must not set busy.
  async function localWork(fn){
   if(disposed||!access?.local||state.busy)return false;
   const g=generation,b=access.local;
   publish({...state,busy:true,notice:null,target:null,abandon:false});
   try{
    const result=await fn(b);if(!current(g))return false;
    const v=result.view;
    if(!v||typeof result.accepted!=="boolean"||!int(v.pendingConsumption,0,Number.MAX_SAFE_INTEGER))throw Error("INVALID_LOCAL_VIEW");
    const r=newer(v.run===null?null:checkedRun(v.run));
    if(!r&&state.run)throw Error("RUN_UNCONFIRMED");
    const discovery=r?.active?checkedDiscovery({run:r,timing:{...v.timing,fixtureLimitReached:false}}):null;
    if(!r?.active&&v.timing!==null)throw Error("INVALID_TIMING");
    const inv=inventoryView({available:v.available,activeRun:!!r?.active,pending:null,catalogVersion:CATALOG_VERSION});
    let loadout=state.loadout;
    if(!r?.active&&!createRun({mode:"ASCENSION",runId:1,inventory:inv.inventory,loadout}).ok)loadout={equipment:null,consumables:[]};
    publish({...state,status:"local_ready",busy:false,run:r,timing:discovery?.timing??null,sampled:now(),inventory:inv.inventory,loadout,pending:false,pendingConsumption:v.pendingConsumption,notice:result.accepted?null:"Action not available."});
    return result.accepted;
   }catch(e){
    if(current(g))publish({...state,status:"unavailable",busy:false,notice:"Local state could not be saved or read. Saved progress is preserved."});
    return false;
   }finally{if(current(g)&&reconnectQueued){reconnectQueued=false;void localWork(async local=>({accepted:true,view:await local.view()}))}}
  }
  const localRefresh=()=>state.busy?(reconnectQueued=true,Promise.resolve(true)):localWork(async local=>({accepted:true,view:await local.view()}));
  async function reconnect(b){
   // Only the existing purchase coordinator can resolve its own pending row.
   if(typeof b.shop.setConnected==="function")await b.shop.setConnected(true);
   return b.run.setConnected(true);
  }
  function setAccess(next){
   if(disposed)return Promise.resolve(false);
   if(next!==null&&(next.local?!["view","start","command"].every(k=>typeof next.local[k]==="function"):(!next.shop||typeof next.shop.view!=="function"||!next.run||!["start","command","setConnected"].every(k=>typeof next.run[k]==="function"))))throw TypeError("Ascension adapter");
   generation++;reconnectQueued=false;access?.local?.dispose?.();access?.run?.dispose?.();access=next;publish({...empty(),status:next?"unavailable":"disconnected"});
   return next?(next.local?localRefresh():work(reconnect,true)):Promise.resolve(false);
  }
  function select(equipment,consumables){
   if(!canStart()||!Array.isArray(consumables))return false;
   const l={equipment,consumables:[...consumables]};
   if(!createRun({mode:"ASCENSION",runId:1,loadout:l,inventory:state.inventory}).ok){publish({...state,notice:"Loadout not available or duplicate capability."});return false}
   publish({...state,loadout:l,notice:null});return true;
  }
  function start(seed){
   if(!canStart()||!int(seed,0,0xffffffff)||!createRun({mode:"ASCENSION",runId:1,loadout:state.loadout,inventory:state.inventory}).ok)return Promise.resolve(false);
   const request={seed,difficulty:state.difficulty,loadout:copy(state.loadout)};
   return access?.local?localWork(async b=>({accepted:true,view:await b.start(request)})):work(b=>b.run.start(request));
  }
  function dispatch(action){
   if(!canAct())return Promise.resolve(false);
   if(action.type==="abandon"){if(!state.abandon)return Promise.resolve(false)}
   else if(action.type==="reward"){if(!plan(state.run,action.slot,action.target,clock()))return Promise.resolve(false)}
   else if(!moveAllowed(state.run,action,clock()))return Promise.resolve(false);
   const {runId,revision,digest}=state.run;
   const request={runId,expectedRevision:revision,expectedDigest:digest,action:copy(action)};
   return access?.local?localWork(b=>b.command(request)):work(b=>b.run.command(request));
  }
  function choose(slot){
   if(!canAct()||!int(slot,0,2))return false;
   const options=choices(state.run,slot,null,clock());
   if(!options.length){publish({...state,target:null,notice:"No eligible target or charge."});return false}
   publish({...state,target:{slot,from:null,options},notice:null,abandon:false});return true;
  }
  function chooseTarget(target){
   const t=state.target;
   if(!canAct()||!t||!t.options.some(o=>JSON.stringify(o)===JSON.stringify(target)))return Promise.resolve(false);
   if(target.from&&!target.position){
    const options=choices(state.run,t.slot,target.from,clock());if(!options.length)return Promise.resolve(false);
    publish({...state,target:{slot:t.slot,from:copy(target.from),options}});return Promise.resolve(true);
   }
   return dispatch({type:"reward",slot:t.slot,target});
  }
  function point(p){
   if(!tile(p)||!state.run?.active)return Promise.resolve(false);
   if(state.target){
    const t=state.target,o=t.options.find(o=>same(o.position??o.from,p)||Object.hasOwn(o,"enemyId")&&state.run.state.enemies.some(e=>e.id===o.enemyId&&same(e,p)));
    return o?chooseTarget(o):Promise.resolve(false);
   }
   const player=state.run.state.player,dx=p.x-player.x,dy=p.y-player.y;
   if(state.run.state.phaseArmed&&(Math.abs(dx)+Math.abs(dy)===2)&&(dx===0||dy===0))return dispatch({type:"move",dx:dx/2,dy:dy/2});
   return dispatch({type:"move",dx,dy});
  }
  return Object.freeze({getState:()=>state,clock,canAct,canStart,setAccess,select,start,dispatch,choose,chooseTarget,point,
   subscribe(fn){listeners.add(fn);fn(state);return()=>listeners.delete(fn)},
   difficulty(value){if(canStart()&&["standard","hard","hardcore"].includes(value)){publish({...state,difficulty:value});return true}return false},
   refresh(){return access?.local?localRefresh():work(reconnect,true)},
   connection(value){if(!access||disposed)return Promise.resolve(false);if(access.local)return value?localRefresh():Promise.resolve(true);if(value){if(state.busy){reconnectQueued=true;return Promise.resolve(true)}return work(reconnect,true)}
    reconnectQueued=false;const g=generation;try{Promise.resolve(access.run.setConnected(false)).catch(()=>{})}catch{}if(current(g))publish({...state,notice:"Synchronizing…"});return Promise.resolve(true)},
   cancel(){if(!state.busy)publish({...state,target:null,abandon:false,notice:null})},
   abandon(){if(canAct())publish({...state,target:null,abandon:true})},
   dispose(){generation++;disposed=true;access?.local?.dispose?.();access?.run?.dispose?.();access=null;listeners.clear();state=freeze(empty())}
  });
 }
 return Object.freeze({createAscension,choices,plan,moveAllowed});
})();
if(typeof module!=="undefined"&&module.exports)module.exports=OMMAscension;
