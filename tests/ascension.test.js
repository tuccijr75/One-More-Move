"use strict";
const {test}=require("node:test"),a=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path"),{DatabaseSync}=require("node:sqlite");
const {generateKeyPairSync,sign,createHash,randomUUID}=require("node:crypto"),{spawn}=require("node:child_process");
const core=require("../app/game.js"),rewards=require("../app/rewards.js"),{openLedger}=require("../rewards/ledger.js");
const BASE=1800000000000,keys=generateKeyPairSync("ed25519");
const config={issuer:"fixture-competition",audience:"fixture-rewards",scope:"fixture-scope",keyId:"fixture-key",publicKey:keys.publicKey};
const hash=x=>createHash("sha256").update(x).digest("hex"),subject=n=>"fixture-sub-"+hash(String(n));
const reject=(fn,code)=>a.rejects(fn,e=>e.code===code),dir={L:[-1,0],R:[1,0],U:[0,-1],D:[0,1]};
const move=k=>{const [dx,dy]=dir[k];return {type:"move",dx,dy}};
const path777="R L R L R D L D D R D R R U U U L L L L L".split(" ");
const deathPath="L D L D F D R R L R L R L R".split(" ");
const deathTimes=[1000,2250,3500,4750,6000,7000,8250,9500,10750,12000,13250,14500,15750,17000];
const reward=(slot,target)=>({type:"reward",slot,target});
const coords=Array.from({length:100},(_,i)=>({x:i%10,y:Math.floor(i/10)}));
const asTile=k=>{const [x,y]=k.split(",").map(Number);return {x,y}};
const game=s=>({...s,walls:new Set(s.walls),runId:s.ascension.run.runId});
const itemLoad=id=>rewards.catalog[id].kind==="equipment"?{equipment:id,consumables:[]}:{equipment:null,consumables:[id]};
function head(id,seed=777){return core.createHeadlessRun({seed,inputMs:1000,traceEnemyTurns:true,ascension:{runId:1,loadout:itemLoad(id),inventory:{[id]:1}}})}
function targets(id,s){
 const effect=rewards.catalog[id].effect;
 if(effect==="demolition")return s.walls.map(k=>({position:asTile(k)}));
 if(["barricade","snare","relocate-portal"].includes(effect))return coords.map(position=>({position}));
 if(effect==="relocate-wall")return s.walls.flatMap(k=>coords.map(position=>({from:asTile(k),position})));
 if(effect==="transposition")return s.enemies.map(e=>({enemyId:e.id}));
 if(effect==="dominion")return ["north","south","west","east"].map(direction=>({direction}));
 return [{}];
}
async function findActivation(id){
 const slot=rewards.catalog[id].kind==="equipment"?0:1;
 for(const [seed,steps] of [[777,path777],[20789,deathPath]]){
  const run=head(id,seed);
  for(const k of [...steps,null]){
   const s=run.snapshot();if(s.gameOver)break;
   for(const target of targets(id,s)){
    const plan=rewards.planActivation(game(s),s.ascension.run,slot,target);
    if(plan.ok)return {run,s,plan,slot,target};
   }
   if(k===null)break;
   const r=await run.dispatch(k==="F"?{type:"ability",name:"phase"}:move(k));if(!r.accepted)break;
  }
 }
 throw Error("No natural activation "+id);
}
for(const id of Object.keys(rewards.catalog).filter(x=>x!=="spatial-anchor"))test("canonical effect integration: "+id,async()=>{
 const {run,s,plan,slot,target}=await findActivation(id),r=await run.dispatch(reward(slot,target));
 a.equal(r.accepted,true);a.equal(r.state.ascension.run.slots[slot].remaining,s.ascension.run.slots[slot].remaining-1);
 a.equal(r.state.rewardCooldownUntil,s.rewardCooldownUntil);
 a.equal(r.state.ascension.readyAt,s.clockMs+1000+30000);
 if(plan.turn==="portal"){a.equal(r.state.stage,s.stage+1);a.equal(r.state.turns,s.turns);a.equal(r.enemyTurn,null);a.equal(r.state.ascension.run.stage,r.state.stage);a.equal(r.state.ascension.run.snare,null);return}
 a(r.enemyTurn,"normal enemy response");
 for(const [k,v] of Object.entries(plan.patch)){a.deepEqual(r.enemyTurn.before[k],v instanceof Set?[...v].sort():v,k)}
 if(!r.state.gameOver)a.equal(r.state.turns,s.turns+1);
});
test("free Anchor mark and return; mark has no turn, debit or cooldown",async()=>{
 const run=head("spatial-anchor"),s=run.snapshot(),mark=await run.dispatch(reward(0,{action:"mark"}));
 a(mark.accepted);a.equal(mark.state.turns,0);a.equal(mark.state.ascension.run.slots[0].remaining,1);a.equal(mark.state.ascension.readyAt,0);a.equal(mark.enemyTurn,null);
 a.deepEqual(mark.state.ascension.run.anchor.position,s.player);
 a((await run.dispatch(move("R"))).accepted);
 const r=await run.dispatch(reward(0,{action:"return"}));a(r.accepted);a.deepEqual(r.enemyTurn.before.player,s.player);a.equal(r.state.ascension.run.slots[0].remaining,0);a.equal(r.state.ascension.run.anchor,null);
});
test("normal enemy movement onto snare triggers stun, not a pre-move relocation",async()=>{
 const run=head("snare");
 for(const k of path777){
  const s=run.snapshot();if(s.gameOver)break;
  const predicted=core.planEnemyMovesForState(game(s)).resolvedMoves;
  const entry=predicted.find(e=>!s.enemies.some(b=>b.x===e.x&&b.y===e.y)&&!(e.x===s.player.x&&e.y===s.player.y)&&rewards.planActivation(game(s),s.ascension.run,1,{position:{x:e.x,y:e.y}}).ok);
  if(entry){
   const r=await run.dispatch(reward(1,{position:{x:entry.x,y:entry.y}}));a(r.accepted);
   a(!r.state.gameOver);a.equal(r.state.ascension.run.snare,null);a.equal(r.state.enemies.find(e=>e.id===entry.id).stunned,3);return;
  }
  a((await run.dispatch(move(k))).accepted);
 }
 a.fail("No natural snare entry");
});
test("LAB cannot use catalog rewards; Ascension cannot arm over active Focus",async()=>{
 const classic=core.createHeadlessRun({seed:777,inputMs:0}),before=classic.snapshot();
 const rejected=await classic.dispatch(reward(1,{position:{x:1,y:1}}));a.equal(rejected.accepted,false);a.deepEqual(rejected.state,before);
 const run=head("demolition"),s=run.snapshot();a((await run.dispatch({type:"ability",name:"phase"})).accepted);
 const r=await run.dispatch(reward(1,{position:asTile(s.walls[0])}));a.equal(r.accepted,false);a.equal(r.state.ascension.run.slots[1].remaining,1);
});
function setup(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"omm-ascension-")),file=path.join(dir,"ledger.db");let now=BASE;const handles=new Set();
 const open=()=>{const l=openLedger(file,{fixtureIssuer:config,fixtureEntitlements:true,fixtureSettlement:true,fixtureAscension:true,clock:()=>now,busyMs:5000});handles.add(l);return l};
 const close=l=>{l.close();handles.delete(l)};t.after(()=>{for(const l of handles)l.close();fs.rmSync(dir,{recursive:true,force:true})});
 return {file,open,close,l:open(),at:x=>{now=BASE+x},now:()=>now};
}
function link(f,n=1,l=f.l){
 const c=l.accounts.issueChallenge(),body=JSON.stringify({version:1,environment:"fixture",issuer:config.issuer,audience:config.audience,scope:config.scope,keyId:config.keyId,purpose:"link",eventId:"fixture-event-"+randomUUID(),issuedAt:f.now(),expiresAt:f.now()+1000,challenge:c.challenge,browserProofHash:c.browserProofHash,subject:subject(n)});
 return l.accounts.completeLink({challenge:c.challenge,browserProof:c.browserProof,envelope:{body,signature:sign(null,Buffer.from(body),keys.privateKey).toString("hex")}});
}
function equip(f,x,ids){
 f.l.grantFixture({account:x.accountId,operationId:"op-fund-"+x.accountId,awardRef:"fixture-fund-"+x.accountId,amount:50000});
 for(const id of ids)f.l.accounts.purchase(x.token,{operationId:"op-buy-"+id+"-"+x.accountId,rewardId:id,quantity:1,catalogVersion:1});
}
const begin=(f,x,loadout={equipment:null,consumables:["demolition"]},seed=777,runId=1,l=f.l)=>l.ascension.start(x.token,{operationId:"op-asc-user-start-"+runId,runId,seed,difficulty:"standard",loadout});
const cmd=(f,x,r,action,id="move",l=f.l)=>l.ascension.command(x.token,{operationId:"op-asc-user-"+id,runId:r.runId,expectedRevision:r.revision,expectedDigest:r.digest,action});
function raw(f,fn){const db=new DatabaseSync(f.file);try{return fn(db)}finally{db.close()}}
test("authenticated start, legal debit and exact replay; invalid action leaves reservation unchanged",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["demolition"]);const r=await begin(f,x);a.equal(r.state.seedMode,"ASCENSION");a.deepEqual(await begin(f,x),r);
 a.deepEqual(f.l.accounts.availableInventory(x.token),{});a.equal(f.l.accounts.wallet(x.token).inventory.demolition,1);
 await reject(()=>cmd(f,x,r,reward(1,{position:r.state.player}),"invalid"),"ASCENSION_ILLEGAL_ACTION");a.deepEqual(f.l.ascension.state(x.token,1),r);
 const target=asTile(r.state.walls[0]),next=await cmd(f,x,r,reward(1,{position:target}),"debit");
 a.equal(next.revision,2);a.equal(next.debit.rewardId,"demolition");a.equal(next.state.walls.includes(r.state.walls[0]),false);a.deepEqual(f.l.accounts.wallet(x.token).inventory,{});
 a.deepEqual(await cmd(f,x,r,reward(1,{position:target}),"debit"),next);
 await reject(()=>cmd(f,x,r,move("R"),"stale"),"STALE_RUN");
 const l=f.open();a.deepEqual(l.ascension.recover(x.token,"op-asc-user-debit"),next);
 f.at(1000);const close=await cmd(f,x,next,{type:"abandon"},"abandon",l);a.equal(close.active,false);
});
test("unowned loadout, extra fields and another account fail closed",async t=>{
 const f=setup(t),x=link(f),y=link(f,2);
 await reject(()=>begin(f,x),"NOT_OWNED");equip(f,x,["demolition"]);const r=await begin(f,x);
 a.equal(f.l.ascension.state(y.token,1),null);await reject(()=>cmd(f,y,r,move("R"),"foreign"),"RUN_NOT_ACTIVE");
 await reject(()=>f.l.ascension.command(x.token,{operationId:"op-asc-user-spoof",runId:1,expectedRevision:1,expectedDigest:r.digest,action:move("R"),snapshot:"forged"}),"ASCENSION_REQUEST");
 await reject(()=>cmd(f,x,r,{...reward(1,{position:asTile(r.state.walls[0])}),amount:0},"spoof"),"ASCENSION_ACTION");
 a.equal(f.l.accounts.reserveFixture,undefined);
});
test("free mark checkpoint, equipment return and persistent replay after restart",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["spatial-anchor"]);const r=await begin(f,x,itemLoad("spatial-anchor"));
 const mark=await cmd(f,x,r,reward(0,{action:"mark"}),"mark");a.equal(mark.kind,"checkpoint");a.equal(mark.slots[0].remaining,1);
 f.at(1000);const m=await cmd(f,x,mark,move("R"),"move");f.close(f.l);const l=f.open();
 f.at(2000);const ret=await cmd(f,x,m,reward(0,{action:"return"}),"return",l);a.equal(ret.kind,"activate");a.equal(ret.debit,null);a.equal(ret.slots[0].remaining,0);
 a.equal(l.accounts.wallet(x.token).inventory["spatial-anchor"],1);
});
test("canonical death closes run and releases unused reservations atomically",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["demolition"]);let r=await begin(f,x,undefined,20789);
 for(const [i,k] of deathPath.entries()){f.at(deathTimes[i]);r=await cmd(f,x,r,k==="F"?{type:"ability",name:"phase"}:move(k),"death-"+i)}
 a.equal(r.state.gameOver,true);a.equal(r.active,false);a.equal(r.state.turns,12);a.equal(r.actionRevision,r.revision-1);a.equal(f.l.accounts.availableInventory(x.token).demolition,1);
 a.deepEqual(f.l.ascension.recover(x.token,"op-asc-user-death-13"),r);
});
test("failed SQL debit rolls back board and inventory; retry works",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["demolition"]);const r=await begin(f,x),act=reward(1,{position:asTile(r.state.walls[0])});
 raw(f,db=>db.exec("CREATE TRIGGER fixture_fail AFTER INSERT ON reward_run_event WHEN NEW.kind='activate' BEGIN SELECT RAISE(ABORT,'forced failure'); END;"));
 await a.rejects(()=>cmd(f,x,r,act,"rollback"),/forced failure/);a.deepEqual(f.l.ascension.state(x.token,1),r);a.equal(f.l.accounts.wallet(x.token).inventory.demolition,1);
 raw(f,db=>db.exec("DROP TRIGGER fixture_fail"));const next=await cmd(f,x,r,act,"rollback");a.equal(next.debit.rewardId,"demolition");
});
test("concurrent commands on same revision only commit once; revoked token cannot act",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["demolition"]);const r=await begin(f,x),act=reward(1,{position:asTile(r.state.walls[0])});
 const out=await Promise.allSettled([cmd(f,x,r,act,"race-a"),cmd(f,x,r,act,"race-b")]);a.equal(out.filter(x=>x.status==="fulfilled").length,1);a.equal(out.find(x=>x.status==="rejected").reason.code,"STALE_RUN");
 const next=out.find(x=>x.status==="fulfilled").value;f.at(1000);f.l.accounts.logout(x.token);await reject(()=>cmd(f,x,next,move("R"),"revoked"),"SESSION_UNAVAILABLE");
});

test("catalog cooldown blocks another charge until 30 seconds and a completed turn",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["demolition","barricade"]);const r=await begin(f,x,{equipment:null,consumables:["demolition","barricade"]});
 const first=await cmd(f,x,r,reward(1,{position:asTile(r.state.walls[0])}),"first");
 const g=game(first.state),target=coords.find(position=>rewards.planActivation(g,first.state.ascension.run,2,{position}).ok);
 a(target);f.at(29999);await reject(()=>cmd(f,x,first,reward(2,{position:target}),"early"),"ASCENSION_ILLEGAL_ACTION");
 a.equal(f.l.accounts.wallet(x.token).inventory.barricade,1);a.deepEqual(f.l.ascension.state(x.token,1),first);
 f.at(30000);const second=await cmd(f,x,first,reward(2,{position:target}),"ready");a.equal(second.debit.rewardId,"barricade");a.equal(second.state.rewardCooldownUntil,first.state.rewardCooldownUntil);
});
test("portal shift persists canonical zero-turn stage transition and consumes only once",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["portal-shift"]);let r=await begin(f,x,itemLoad("portal-shift"));
 for(const [i,k] of path777.entries()){
  if(r.state.portal)break;f.at((i+1)*1250);r=await cmd(f,x,r,move(k),"portal-"+i)
 }
 a(r.state.portal);const old=r;f.at(r.state.clockMs+1000);r=await cmd(f,x,r,reward(1,{}),"shift");
 a.equal(r.state.stage,old.state.stage+1);a.equal(r.state.turns,old.state.turns);a.equal(r.debit.rewardId,"portal-shift");a.deepEqual(f.l.accounts.wallet(x.token).inventory,{});
 a.deepEqual(await cmd(f,x,old,reward(1,{}),"shift"),r);
});
test("terminal reward consumes once and closes atomically; injected close failure rolls all back",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["demolition"]);
 // Find a natural legal position where a wall demolition receives a fatal
 // normal enemy response; derive it from canonical play, not a forced board.
 let selected=null;
 for(const [seed,steps] of [[20789,deathPath],[777,path777]]){
  for(let n=0;n<steps.length&&!selected;n++){
   const run=core.createHeadlessRun({seed,inputMs:1000,ascension:{runId:1,loadout:itemLoad("demolition"),inventory:{demolition:1}}});
   let state=run.snapshot(),ok=true;
   for(const k of steps.slice(0,n)){if(state.gameOver){ok=false;break}const r=await run.dispatch(k==="F"?{type:"ability",name:"phase"}:move(k));if(!r.accepted){ok=false;break}state=r.state}
   if(!ok||state.gameOver)continue;
   const wall=state.walls.find(k=>rewards.planActivation(game(state),state.ascension.run,1,{position:asTile(k)}).ok);
   if(!wall)continue;
   const r=await run.dispatch(reward(1,{position:asTile(wall)}));
   if(r.accepted&&r.state.gameOver)selected={seed,steps:steps.slice(0,n),wall};
  }
  if(selected)break;
 }
 a(selected,"natural fatal activation");
 let r=await begin(f,x,undefined,selected.seed);
 for(const [i,k] of selected.steps.entries()){f.at(r.state.clockMs+1000);r=await cmd(f,x,r,k==="F"?{type:"ability",name:"phase"}:move(k),"fatal-"+i)}
 f.at(r.state.clockMs+1000);const act=reward(1,{position:asTile(selected.wall)});
 raw(f,db=>db.exec("CREATE TRIGGER fixture_close_fail BEFORE INSERT ON reward_run_event WHEN NEW.kind='close' BEGIN SELECT RAISE(ABORT,'forced close failure'); END;"));
 await a.rejects(()=>cmd(f,x,r,act,"fatal"),/forced close failure/);a.deepEqual(f.l.ascension.state(x.token,1),r);a.equal(f.l.accounts.wallet(x.token).inventory.demolition,1);
 raw(f,db=>db.exec("DROP TRIGGER fixture_close_fail"));const end=await cmd(f,x,r,act,"fatal");a(end.state.gameOver);a.equal(end.active,false);a.equal(end.debit.rewardId,"demolition");a.equal(end.revision,r.revision+2);a.deepEqual(f.l.accounts.wallet(x.token).inventory,{});
 a.deepEqual(await cmd(f,x,r,act,"fatal"),end);
});
function childCommand(f,x,r,action,id){
 const modulePath=path.resolve(__dirname,"../rewards/ledger.js");
 const code='const {openLedger}=require(process.argv[1]),{createPublicKey}=require("node:crypto");let s="";process.stdin.on("data",x=>s+=x);process.stdin.on("end",async()=>{const x=JSON.parse(s);let l;try{l=openLedger(x.file,{fixtureIssuer:{...x.config,publicKey:createPublicKey(x.config.publicKey)},fixtureEntitlements:true,fixtureSettlement:true,fixtureAscension:true,clock:()=>x.now,busyMs:5000});const r=await l.ascension.command(x.token,x.input);console.log(JSON.stringify({ok:true,r}))}catch(e){console.log(JSON.stringify({ok:false,code:e.code||"UNEXPECTED"}))}finally{l?.close()}})';
 return new Promise((resolve,rejectPromise)=>{const proc=spawn(process.execPath,["-e",code,modulePath],{stdio:["pipe","pipe","pipe"],windowsHide:true});let out="",err="";proc.stdout.on("data",b=>out+=b);proc.stderr.on("data",b=>err+=b);proc.on("error",rejectPromise);proc.on("close",c=>{try{a.equal(c,0,err);resolve(JSON.parse(out))}catch(e){rejectPromise(e)}});proc.stdin.end(JSON.stringify({file:f.file,now:f.now(),config:{...config,publicKey:keys.publicKey.export({type:"spki",format:"pem"})},token:x.token,input:{operationId:"op-asc-user-"+id,runId:r.runId,expectedRevision:r.revision,expectedDigest:r.digest,action}}))});
}
test("independent process CAS prevents duplicate debit and exact retries recover receipt",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["demolition"]);const r=await begin(f,x),act=reward(1,{position:asTile(r.state.walls[0])});
 const results=await Promise.all([childCommand(f,x,r,act,"process-a"),childCommand(f,x,r,act,"process-b")]);
 a.equal(results.filter(x=>x.ok).length,1);a.equal(results.filter(x=>x.code==="STALE_RUN").length,1);
 const winner=results.find(x=>x.ok).r;const again=await childCommand(f,x,r,act,winner.operationId.slice("op-asc-user-".length));a.deepEqual(again.r,winner);
 a.deepEqual(f.l.accounts.wallet(x.token).inventory,{});
});

test("zero-turn portal shift cannot chain another charge in the same completed turn",async()=>{
 const run=core.createHeadlessRun({seed:777,inputMs:1000,ascension:{runId:1,loadout:{equipment:null,consumables:["portal-shift","demolition"]},inventory:{"portal-shift":1,demolition:1}}});
 for(const k of path777){if(run.snapshot().portal)break;a((await run.dispatch(move(k))).accepted)}
 const before=run.snapshot();a(before.portal);
 const shifted=await run.dispatch(reward(1,{}));a(shifted.accepted);a.equal(shifted.state.turns,before.turns);
 await run.dispatch({type:"wait",ms:30000});const s=run.snapshot();const target=asTile(s.walls[0]);
 a(rewards.planActivation(game(s),s.ascension.run,2,{position:target}).ok);
 const denied=await run.dispatch(reward(2,{position:target}));a.equal(denied.accepted,false);a.equal(denied.state.ascension.run.slots[2].remaining,1);
});

test("allocated start and active discovery are account-scoped and durable across sessions",async t=>{
 const f=setup(t),x=link(f),y=link(f,2);equip(f,x,["demolition"]);equip(f,y,["demolition"]);
 a.equal(f.l.ascension.discover(x.token),null);
 const input={operationId:"op-asc-user-allocated-x",seed:777,difficulty:"standard",loadout:itemLoad("demolition")};
 const first=await f.l.ascension.startAllocated(x.token,input);a.equal(first.runId,1);
 a.deepEqual(await f.l.ascension.startAllocated(x.token,input),first);
 a.equal(f.l.ascension.discover(y.token),null);
 const yr=await f.l.ascension.startAllocated(y.token,{...input,operationId:"op-asc-user-allocated-y"});a.equal(yr.runId,1);
 await reject(()=>f.l.ascension.startAllocated(x.token,{...input,operationId:"op-asc-user-allocated-other"}),"ACTIVE_RUN");
 await reject(()=>f.l.ascension.startAllocated(x.token,{...input,seed:778}),"OPERATION_CONFLICT");
 await reject(()=>f.l.ascension.startAllocated(x.token,{...input,runId:20}),"ASCENSION_REQUEST");
 f.close(f.l);const l=f.open(),fresh=link(f,1,l);
 a.deepEqual(l.ascension.discover(fresh.token).run,first);
 const end=await cmd(f,fresh,first,{type:"abandon"},"allocated-close",l);a.equal(end.active,false);
 a.equal(l.ascension.discover(fresh.token),null);
 a.deepEqual(await l.ascension.startAllocated(fresh.token,input),first);
 const next=await l.ascension.startAllocated(fresh.token,{...input,operationId:"op-asc-user-allocated-next"});a.equal(next.runId,2);
 a.equal(l.ascension.discover(y.token).run.runId,1);
});
test("allocated start rejects unowned draft without burning run ID and serializes concurrent starts",async t=>{
 const f=setup(t),x=link(f);
 const input={operationId:"op-asc-user-alloc-a",seed:777,difficulty:"hard",loadout:itemLoad("demolition")};
 await reject(()=>f.l.ascension.startAllocated(x.token,input),"NOT_OWNED");equip(f,x,["demolition"]);
 const rival=f.open(),out=await Promise.allSettled([f.l.ascension.startAllocated(x.token,input),rival.ascension.startAllocated(x.token,{...input,operationId:"op-asc-user-alloc-b"})]);
 a.equal(out.filter(v=>v.status==="fulfilled").length,1);a.equal(out.find(v=>v.status==="rejected").reason.code,"ACTIVE_RUN");
 a.equal(f.l.ascension.discover(x.token).run.runId,1);a.deepEqual(f.l.accounts.availableInventory(x.token),{});
});
test("discovery samples server clock without changing revision, charges or Focus",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["demolition"]);const first=await begin(f,x);
 const spent=await cmd(f,x,first,reward(1,{position:asTile(first.state.walls[0])}),"discover-debit");
 f.at(12000);let v=f.l.ascension.discover(x.token);a.deepEqual(v.run,spent);
 a.equal(v.timing.elapsedMs,12000);a.equal(v.timing.catalogCooldownMs,18000);a.equal(v.timing.focusCooldownMs,0);a.equal(v.timing.fixtureLimitReached,false);
 f.at(30000);v=f.l.ascension.discover(x.token);a.equal(v.timing.catalogCooldownMs,0);a.deepEqual(v.run,spent);
 f.at(6*60*60*1000+1);v=f.l.ascension.discover(x.token);a.equal(v.timing.fixtureLimitReached,true);
 f.l.accounts.logout(x.token);a.throws(()=>f.l.ascension.discover(x.token),e=>e.code==="SESSION_UNAVAILABLE");
});

const {openPurchaseJournal}=require("../rewards/ui/shop-access.js");
function localJournal(t,f){const dir=fs.mkdtempSync(path.join(os.tmpdir(),"omm-asc-pending-")),filename=path.join(dir,"pending.db"),handles=[];
 const open=()=>{const j=openPurchaseJournal(filename);handles.push(j);return j};
 t.after(()=>{for(const j of handles)j.close();fs.rmSync(dir,{recursive:true,force:true})});return {filename,open,j:open()}}
const entry={seed:777,difficulty:"standard",loadout:itemLoad("demolition")};
const wire=(r,action)=>({runId:r.runId,expectedRevision:r.revision,expectedDigest:r.digest,action});
test("E2 local start persists offline and reconnect automatically dispatches exact request",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["demolition"]);const s=localJournal(t,f),b=s.j.bindAscension(f.l.accounts,f.l.ascension,x.token);
 a.deepEqual(await b.start(entry),{outcome:"pending",pending:{kind:"start"}});
 a.equal(f.l.ascension.discover(x.token),null);
 a.throws(()=>b.start(entry),e=>e.code==="PENDING_ASCENSION");
 s.j.close();const fresh=link(f),c=s.open().bindAscension(f.l.accounts,f.l.ascension,fresh.token);
 const out=await c.setConnected(true);a.equal(out.outcome,"confirmed");a.equal(out.current.run.runId,1);a.equal(Object.hasOwn(out.current.run,"operationId"),false);a.equal(c.pending(),null);
 a.equal((await c.setConnected(true)).outcome,"none");a.deepEqual(f.l.accounts.availableInventory(fresh.token),{});
});
test("E2 committed command lost response recovers after restart without duplicate consumption",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["demolition"]);const s=localJournal(t,f),r=await begin(f,x);
 let exactRequest;const lost={...f.l.ascension,async command(token,input){exactRequest=structuredClone(input);await f.l.ascension.command(token,input);throw Error("lost response")}};
 const b=s.j.bindAscension(f.l.accounts,lost,x.token);await b.setConnected(true);
 a.equal((await b.command(wire(r,reward(1,{position:asTile(r.state.walls[0])})))).outcome,"pending");
 a.deepEqual(f.l.accounts.wallet(x.token).inventory,{});s.j.close();
 const fresh=link(f),retry={...f.l.ascension,command(token,input){a.deepEqual(input,exactRequest);return f.l.ascension.command(token,input)}};
 const c=s.open().bindAscension(f.l.accounts,retry,fresh.token),out=await c.setConnected(true);
 a.equal(out.outcome,"confirmed");a.equal(out.latest.revision,2);a.equal(out.latest.slots[1].remaining,0);a.equal(c.pending(),null);
 a.deepEqual(f.l.accounts.wallet(fresh.token).inventory,{});
});
test("E2 pending scope, conflicting revision and purchase exclusion",async t=>{
 const f=setup(t),x=link(f),y=link(f,2);equip(f,x,["demolition"]);equip(f,y,["demolition"]);const s=localJournal(t,f),r=await begin(f,x);
 const b=s.j.bindAscension(f.l.accounts,f.l.ascension,x.token),other=s.j.bindAscension(f.l.accounts,f.l.ascension,y.token);
 await b.command(wire(r,reward(1,{position:asTile(r.state.walls[0])})));
 a.equal(other.pending(),null);a.equal((await other.setConnected(true)).outcome,"none");
 a.throws(()=>s.j.bind(f.l.accounts,x.token).purchase({rewardId:"snare",quantity:1,catalogVersion:1,total:300}),e=>e.code==="PENDING_ASCENSION");
 await cmd(f,x,r,{type:"abandon"},"external-close");
 a.equal((await b.setConnected(true)).outcome,"conflict");a.deepEqual(b.pending(),{kind:"command"});a.equal(f.l.accounts.wallet(x.token).inventory.demolition,1);
});
test("E2 receipt never replaces newer authoritative state; no stale account publication after dispose",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["demolition"]);const s=localJournal(t,f),r=await begin(f,x);
 let release;const delay={...f.l.ascension,async command(token,input){const receipt=await f.l.ascension.command(token,input);await new Promise(r=>{release=r});return receipt}};
 const b=s.j.bindAscension(f.l.accounts,delay,x.token);await b.setConnected(true);
 const task=b.command(wire(r,reward(1,{position:asTile(r.state.walls[0])})));
 while(!release)await new Promise(r=>setTimeout(r,1));
 const latest=f.l.ascension.discover(x.token).run;f.at(latest.state.clockMs);await cmd(f,x,latest,{type:"abandon"},"external-terminal");
 b.dispose();release();a.deepEqual(await task,{outcome:"detached"});
 const c=s.j.bindAscension(f.l.accounts,f.l.ascension,x.token);a.equal((await c.setConnected(true)).outcome,"none");a.equal(c.pending(),null);
});
test("E2 old purchase journal migrates without losing pending purchase",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["demolition"]);
 const filename=path.join(path.dirname(f.file),"legacy-pending.db"),db=new DatabaseSync(filename);
 db.exec("CREATE TABLE pending_purchase(account TEXT PRIMARY KEY, op TEXT NOT NULL UNIQUE, reward_id TEXT NOT NULL, quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 100), version INTEGER NOT NULL, total INTEGER NOT NULL CHECK(total>0)) STRICT; PRAGMA application_id="+0x4f4d4d50+"; PRAGMA user_version=1;");
 db.prepare("INSERT INTO pending_purchase VALUES(?,?,?,?,?,?)").run(x.accountId,"op-legacy-purchase","snare",1,1,300);db.close();
 const j=openPurchaseJournal(filename);try{
 const b=j.bindAscension(f.l.accounts,f.l.ascension,x.token);a.throws(()=>b.start(entry),e=>e.code==="PENDING_PURCHASE");
 a.deepEqual(j.bind(f.l.accounts,x.token).view().pending,{rewardId:"snare",quantity:1,catalogVersion:1,total:300});
 a.equal(j.bind(f.l.accounts,x.token).setConnected(false).outcome,"pending");a.equal(j.bind(f.l.accounts,x.token).setConnected(true).outcome,"confirmed");a.equal((await b.start(entry)).outcome,"pending");
 }finally{j.close()}
});

test("E2 immediate discovery after turn is valid but actual arrival clock rollback fails",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["demolition"]);const r=await begin(f,x);
 f.at(1000);const next=await cmd(f,x,r,reward(1,{position:asTile(r.state.walls[0])}),"instant-read");
 a(next.state.clockMs>=1000);const view=f.l.ascension.discover(x.token);
 a.deepEqual(view.run,next);a.equal(view.timing.elapsedMs,1000);a.equal(view.timing.catalogCooldownMs,30000);
 f.at(999);a.throws(()=>f.l.ascension.discover(x.token),e=>e.code==="AUTH_CLOCK_ROLLBACK");
});
test("E2 historic receipt recovery returns latest terminal state, not old board",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["demolition"]);const s=localJournal(t,f),r=await begin(f,x);
 const lost={...f.l.ascension,async command(token,input){await f.l.ascension.command(token,input);throw Error("lost")}};
 const b=s.j.bindAscension(f.l.accounts,lost,x.token);await b.setConnected(true);
 await b.command(wire(r,reward(1,{position:asTile(r.state.walls[0])})));
 const next=f.l.ascension.discover(x.token).run;f.at(next.state.clockMs);const end=await cmd(f,x,next,{type:"abandon"},"terminal-latest");
 const c=s.j.bindAscension(f.l.accounts,f.l.ascension,x.token),out=await c.setConnected(true);
 a.equal(out.outcome,"confirmed");a.equal(out.latest.revision,end.revision);a.equal(out.latest.active,false);a.equal(out.current,null);
});

const UI=require("../rewards/ui/ascension.js");
function bindUI(f,j,x,service=f.l.ascension){return {shop:j.bind(f.l.accounts,x.token),run:j.bindAscension(f.l.accounts,service,x.token)}}
test("E3 actual authenticated loadout, reservation, target validation, cooldown and terminal readback",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["demolition","barricade","repulsion-core","shockwave","portal-shift","rift-manipulator"]);
 const s=localJournal(t,f),ui=UI.createAscension({now:()=>f.now()-BASE});t.after(()=>ui.dispose());
 a(await ui.setAccess(bindUI(f,s.j,x)));a.equal(ui.getState().inventory.demolition,1);
 a.equal(ui.select("repulsion-core",["shockwave"]),false);
 a.equal(ui.select("rift-manipulator",["portal-shift"]),false);
 a(ui.select("repulsion-core",["demolition","barricade"]));a(await ui.start(777));
 let state=ui.getState(),r=state.run;a.equal(r.slots[0].remaining,2);a.equal(r.slots[1].remaining,1);
 a.equal(f.l.accounts.availableInventory(x.token).demolition,undefined);a.equal(Object.hasOwn(r,"operationId"),false);
 a(ui.choose(1));const options=ui.getState().target.options;a(options.length);a(options.every(o=>r.state.walls.includes(o.position.x+","+o.position.y)));
 a.equal(await ui.point(r.state.player),false);a.equal(f.l.ascension.discover(x.token).run.revision,r.revision);
 ui.cancel();a.equal(ui.getState().target,null);a.equal(f.l.accounts.wallet(x.token).inventory.demolition,1);
 a(ui.choose(1));a(await ui.chooseTarget(options[0]));state=ui.getState();a.equal(state.run.slots[1].remaining,0);a.equal(ui.clock().catalog,30000);a.equal(ui.clock().focus,0);
 a.equal(ui.choose(2),false);a.equal(await ui.dispatch({type:"reward",slot:2,target:{position:{x:1,y:1}}}),false);
 f.at(30000);a.equal(ui.clock().catalog,0);a(await ui.refresh());a(ui.choose(2));ui.cancel();
 a.equal(await ui.dispatch({type:"abandon"}),false);ui.abandon();a(await ui.dispatch({type:"abandon"}));
 a.equal(ui.getState().run.active,false);a.equal(ui.getState().inventory.barricade,1);a.equal(ui.getState().inventory.demolition,undefined);a.equal(ui.getState().inventory["repulsion-core"],1);
});
test("E3 free mark and return use the canonical planner, not a second reward rule",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["spatial-anchor","demolition"]);const s=localJournal(t,f),ui=UI.createAscension({now:()=>f.now()-BASE});t.after(()=>ui.dispose());
 a(await ui.setAccess(bindUI(f,s.j,x)));a(ui.select("spatial-anchor",["demolition"]));a(await ui.start(777));
 const r=ui.getState().run;a(ui.choose(0));a.deepEqual(ui.getState().target.options,[{action:"mark"}]);a(await ui.chooseTarget({action:"mark"}));a.equal(ui.getState().run.state.turns,r.state.turns);a.equal(ui.getState().run.slots[0].remaining,1);a.equal(ui.clock().catalog,0);
 f.at(1000);a(await ui.dispatch(move("R")));f.at(2000);a(ui.choose(0));a.deepEqual(ui.getState().target.options,[{action:"return"}]);a(await ui.chooseTarget({action:"return"}));a.equal(ui.getState().run.slots[0].remaining,0);a.equal(ui.clock().catalog,30000);
 a.equal(f.l.accounts.wallet(x.token).inventory["spatial-anchor"],1);
});
test("E3 architect two-stage advisory choices, no mutation on preview and invalid movement",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["architect-gauntlet"]);const s=localJournal(t,f),ui=UI.createAscension({now:()=>f.now()-BASE});t.after(()=>ui.dispose());
 await ui.setAccess(bindUI(f,s.j,x));a(ui.select("architect-gauntlet",[]));a(await ui.start(777));const r=ui.getState().run;
 a.equal(await ui.dispatch({type:"move",dx:9,dy:0}),false);a(ui.choose(0));const from=ui.getState().target.options[0];a(from.from);a(await ui.chooseTarget(from));const dest=ui.getState().target.options[0];a(dest.position);a.deepEqual(dest.from,from.from);a.equal(f.l.ascension.discover(x.token).run.revision,r.revision);
 a(await ui.chooseTarget(dest));a.equal(ui.getState().run.slots[0].remaining,2);a.equal(ui.getState().run.state.walls.includes(from.from.x+","+from.from.y),false);a(ui.getState().run.state.walls.includes(dest.position.x+","+dest.position.y));
});
test("E3 uncertain response preserves board and exact coordinator recovery; stale session completion ignored",async t=>{
 const f=setup(t),x=link(f),y=link(f,2);equip(f,x,["demolition"]);equip(f,y,["snare"]);const s=localJournal(t,f);
 let lost=true;const service={...f.l.ascension,async command(token,input){const r=await f.l.ascension.command(token,input);if(lost)throw Error("response lost");return r}};
 const ui=UI.createAscension({now:()=>f.now()-BASE});t.after(()=>ui.dispose());await ui.setAccess(bindUI(f,s.j,x,service));a(ui.select(null,["demolition"]));a(await ui.start(777));const r=ui.getState().run;
 a(ui.choose(1));const target=ui.getState().target.options[0];a.equal(await ui.chooseTarget(target),false);a.equal(ui.getState().pending,true);a.equal(ui.getState().run.revision,r.revision);
 a.equal(await ui.dispatch(move("R")),false);lost=false;a(await ui.connection(true));a.equal(ui.getState().run.slots[1].remaining,0);a.equal(ui.getState().pending,false);a.deepEqual(f.l.accounts.wallet(x.token).inventory,{});
 let release;const delayed={shop:{view:()=>({available:{},activeRun:false,pending:null,catalogVersion:1})},run:{start:()=>{},command:()=>{},setConnected:()=>new Promise(resolve=>release=resolve)}};
 const p=ui.setAccess(delayed);a(await ui.setAccess(bindUI(f,s.j,y)));release({outcome:"none",current:null});a.equal(await p,false);a.equal(ui.getState().inventory.snare,1);a.equal(ui.getState().run,null);
});
test("E3 server-derived completed-turn lock cannot be bypassed by display clock; free anchor remains selectable",async()=>{
 const r=head("spatial-anchor").snapshot(),view={runId:1,active:true,revision:1,digest:"a".repeat(64),slots:r.ascension.run.slots,state:r};
 const clock={catalog:18000,focus:0,turn:true};
 a.deepEqual(UI.choices(view,0,null,clock),[{action:"mark"}]);
 const s=head("demolition").snapshot(),other={...view,slots:s.ascension.run.slots,state:s};
 a.deepEqual(UI.choices(other,1,null,{catalog:0,focus:0,turn:true}),[]);a(UI.choices(other,1,null,{catalog:0,focus:1000,turn:false}).length);
});

test("E3 reconnect during an in-flight operation queues one recovery after completion",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["demolition"]);const s=localJournal(t,f),ui=UI.createAscension({now:()=>f.now()-BASE});t.after(()=>ui.dispose());
 let release,attempts=0;const service={...f.l.ascension,async command(token,input){attempts++;const receipt=await f.l.ascension.command(token,input);if(attempts===1){await new Promise(r=>release=r);throw Error("lost response")}return receipt}};
 await ui.setAccess(bindUI(f,s.j,x,service));a(ui.select(null,["demolition"]));a(await ui.start(777));a(ui.choose(1));const p=ui.chooseTarget(ui.getState().target.options[0]);
 while(!release)await new Promise(r=>setTimeout(r,1));
 await ui.connection(false);await ui.connection(true);await ui.connection(true);release();a.equal(await p,false);
 for(let i=0;i<100&&(ui.getState().busy||ui.getState().pending);i++)await new Promise(r=>setTimeout(r,5));
 a.equal(attempts,2);a.equal(ui.getState().pending,false);a.equal(ui.getState().run.slots[1].remaining,0);a.deepEqual(f.l.accounts.wallet(x.token).inventory,{});
});

test("E3 all catalog effect target shapes agree with natural canonical activation fixtures",async()=>{
 for(const id of Object.keys(rewards.catalog)){
  if(id==="spatial-anchor")continue;
  const {s,slot,target}=await findActivation(id);
  const view={runId:s.ascension.run.runId,active:true,state:s,slots:s.ascension.run.slots};
  const clock={catalog:0,focus:0,turn:false};
  const options=UI.choices(view,slot,target.from??null,clock);
  a(options.some(t=>JSON.stringify(t)===JSON.stringify(target)),id+" target");
  a(UI.plan(view,slot,target,clock),id+" plan");
  a(!UI.plan(view,slot,target,{...clock,turn:true}),id+" turn lock");
 }
});
test("E3 unavailable or malformed inventory does not fabricate balance or enable start",async()=>{
 const ui=UI.createAscension({now:()=>0});
 const bad={shop:{view:()=>({available:{demolition:-1},activeRun:false,pending:null,catalogVersion:1})},run:{start:()=>{throw Error("unexpected")},command:()=>{},setConnected:()=>({outcome:"none",current:null})}};
 a.equal(await ui.setAccess(bad),false);a.equal(ui.getState().status,"unavailable");a.equal(ui.getState().inventory,null);a.equal(await ui.start(777),false);
 await ui.setAccess(null);a.equal(ui.getState().status,"disconnected");a.equal(ui.getState().inventory,null);ui.dispose();
});

test("E3 store purchase during active run changes ownership but not the run or loadout",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["demolition"]);const s=localJournal(t,f),ui=UI.createAscension({now:()=>f.now()-BASE});t.after(()=>ui.dispose());
 await ui.setAccess(bindUI(f,s.j,x));a(ui.select(null,["demolition"]));a(await ui.start(777));
 const r=f.l.ascension.discover(x.token).run,shop=s.j.bind(f.l.accounts,x.token),before=shop.view();
 a.equal(shop.purchase({rewardId:"snare",quantity:1,catalogVersion:1,total:300}).outcome,"confirmed");
 const after=shop.view();a.equal(after.balance,before.balance-300);a.equal(after.available.snare,1);
 a.deepEqual(f.l.ascension.discover(x.token).run,r);a.deepEqual(ui.getState().run.slots,r.slots);
 a.equal(ui.select(null,["snare"]),false);
});

function localWire(view,action){const r=view.run;return {runId:r.runId,expectedRevision:r.revision,expectedDigest:r.digest,action}}
test("F local execution continues after connection loss and restart without any account call",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["demolition","barricade","spatial-anchor"]);const j=localJournal(t,f);
 let calls=0,offline=false;
 const accounts={shopContext(token){calls++;if(offline)throw Error("network unavailable");return f.l.accounts.shopContext(token)}};
 const local=j.j.bindLocal(accounts,x.token,{now:()=>f.now()});offline=true;const count=calls;
 let v=await local.start({seed:777,difficulty:"standard",loadout:{equipment:"spatial-anchor",consumables:["demolition","barricade"]}});
 a.equal(v.available.demolition,undefined);a.equal(v.inventory.demolition,1);
 const mark=await local.command(localWire(v,reward(0,{action:"mark"})));a(mark.accepted);v=mark.view;a.equal(v.pendingConsumption,0);a.equal(v.run.slots[0].remaining,1);
 f.at(1000);const result=await local.command(localWire(v,reward(1,{position:asTile(v.run.state.walls[0])})));a(result.accepted);v=result.view;
 a.equal(v.pendingConsumption,1);a.equal(v.inventory.demolition,undefined);a.equal(v.run.slots[1].remaining,0);a.equal(v.timing.catalogCooldownMs,30000- (v.run.state.clockMs-1000));
 const use=local.pendingUses()[0],before=v.run;local.dispose();j.j.close();
 const reopened=j.open().resumeLocal(x.accountId,{now:()=>f.now()});a.deepEqual(reopened.view().run,before);a.deepEqual(reopened.pendingUses(),[use]);
 f.at(2000);const invalid=await reopened.command(localWire(reopened.view(),reward(2,{position:{x:5,y:5}})));a.equal(invalid.accepted,false);a.deepEqual(reopened.pendingUses(),[use]);
 f.at(3000);const moved=await reopened.command(localWire(reopened.view(),move("R")));a(moved.accepted);a.equal(moved.view.run.revision,before.revision+1);
 a.equal(calls,count);a.equal(f.l.accounts.wallet(x.token).inventory.demolition,1); // no remote debit
 a.equal(reopened.view().pendingConsumption,1);reopened.dispose();
});
test("F cache refresh never restores unsettled consumables; next run and equipment ownership survive",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["demolition","barricade","repulsion-core"]);const j=localJournal(t,f),local=j.j.bindLocal(f.l.accounts,x.token,{now:()=>f.now()});
 let v=await local.start({seed:777,difficulty:"standard",loadout:{equipment:"repulsion-core",consumables:["demolition","barricade"]}});
 v=(await local.command(localWire(v,reward(1,{position:asTile(v.run.state.walls[0])})))).view;
 const first=local.pendingUses();a.equal(first.length,1);
 j.j.cacheVerified(f.l.accounts,x.token);a.deepEqual(local.pendingUses(),first);a.equal(local.view().inventory.demolition,undefined);a.deepEqual(local.view().run,v.run);
 const shop=j.j.bind(f.l.accounts,x.token);a.equal(shop.purchase({rewardId:"demolition",quantity:1,catalogVersion:1,total:200}).outcome,"confirmed");
 j.j.cacheVerified(f.l.accounts,x.token);a.equal(local.view().inventory.demolition,1);a.equal(local.view().run.slots[1].remaining,0);
 v=(await local.command(localWire(local.view(),{type:"abandon"}))).view;a.equal(v.run.active,false);a.equal(v.available.barricade,1);a.equal(v.inventory["repulsion-core"],1);
 v=await local.start({seed:777,difficulty:"standard",loadout:{equipment:"repulsion-core",consumables:["demolition"]}});a.equal(v.run.runId,2);a.equal(v.run.slots[0].remaining,2);
 v=(await local.command(localWire(v,reward(1,{position:asTile(v.run.state.walls[0])})))).view;a.equal(v.inventory.demolition,undefined);a.equal(v.pendingConsumption,2);
 a.notEqual(local.pendingUses()[0].operationId,local.pendingUses()[1].operationId);local.dispose()
});
test("F local replay reproduces canonical RNG, state and timing after each reopen",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["demolition"]);const j=localJournal(t,f);let local=j.j.bindLocal(f.l.accounts,x.token,{now:()=>f.now()});
 const loadout=itemLoad("demolition"),input={seed:777,difficulty:"standard",loadout};
 let v=await local.start(input),entries=[];
 for(let i=0;i<path777.length;i++){
  if(!v.run.active)break;
  const at=Math.max((i+1)*1500,v.run.state.clockMs);f.at(at);
  const action=move(path777[i]),next=await local.command(localWire(v,action));if(!next.accepted)break;
  entries.push({at,action});v=next.view;local.dispose();local=j.j.resumeLocal(x.accountId,{now:()=>f.now()});
  a.deepEqual(local.view().run,v.run);
 }
 a(entries.length>=15);
 const direct=core.createHeadlessRun({seed:777,difficulty:"standard",inputMs:0,ascension:{runId:1,loadout,inventory:{demolition:1}}});
 let state=direct.snapshot();for(const e of entries){if(e.at>state.clockMs)state=(await direct.dispatch({type:"wait",ms:e.at-state.clockMs})).state;const r=await direct.dispatch(e.action);a(r.accepted);state=r.state}
 a.deepEqual(v.run.state,state);local.dispose()
});
test("F local account scope, stale command, corrupt checkpoint and legacy exclusion",async t=>{
 const f=setup(t),x=link(f),y=link(f,2);equip(f,x,["demolition"]);equip(f,y,["snare"]);const j=localJournal(t,f);
 const l=j.j.bindLocal(f.l.accounts,x.token,{now:()=>f.now()});
 a.throws(()=>j.j.resumeLocal(y.accountId),e=>e.code==="LOCAL_NOT_VERIFIED");
 const other=j.j.bindLocal(f.l.accounts,y.token,{now:()=>f.now()});a.equal(other.view().inventory.demolition,undefined);
 const v=await l.start({seed:777,difficulty:"standard",loadout:itemLoad("demolition")}),stale=localWire(v,move("R"));
 const next=await l.command(stale);a(next.accepted);await a.rejects(l.command(stale),e=>e.code==="LOCAL_STALE");
 a.equal(other.view().run,null);a.equal(other.view().pendingConsumption,0);
 const old=j.j.bindAscension(f.l.accounts,f.l.ascension,x.token);a.throws(()=>old.start(entry),e=>e.code==="LOCAL_EXECUTION_EXISTS");
 const db=new DatabaseSync(j.filename);db.prepare("UPDATE local_ascension SET digest=? WHERE account=?").run("0".repeat(64),x.accountId);db.close();
 a.throws(()=>l.view(),e=>e.code==="LOCAL_CHECKSUM");a.equal(other.view().inventory.snare,1);l.dispose();other.dispose()
});

test("F failed durable commit does not advance saved board, consume charge or duplicate the retry",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["demolition"]);const j=localJournal(t,f),l=j.j.bindLocal(f.l.accounts,x.token,{now:()=>f.now()});
 const v=await l.start({seed:777,difficulty:"standard",loadout:itemLoad("demolition")});
 const req=localWire(v,reward(1,{position:asTile(v.run.state.walls[0])}));
 // Test-only fault injection into this isolated local database, not production
 // schema. Remove the trigger before reopen; real migration rejects drift.
 const db=new DatabaseSync(j.filename);db.exec("CREATE TRIGGER fail_local BEFORE UPDATE ON local_ascension BEGIN SELECT RAISE(ABORT,'injected commit failure'); END;");
 try{
  await a.rejects(l.command(req),/injected commit failure/);
  a.deepEqual(l.view().run,v.run);a.equal(l.view().inventory.demolition,1);a.deepEqual(l.pendingUses(),[]);
 }finally{db.exec("DROP TRIGGER fail_local");db.close()}
 const out=await l.command(req);a(out.accepted);a.equal(out.view.run.slots[1].remaining,0);a.equal(out.view.pendingConsumption,1);
 await a.rejects(l.command(req),e=>e.code==="LOCAL_STALE");a.equal(l.pendingUses().length,1);l.dispose();
});
test("F v2 journal migration preserves purchase and legacy Ascension pending rows",async t=>{
 const f=setup(t),x=link(f),y=link(f,2);equip(f,x,["demolition"]);equip(f,y,["snare"]);
 const j=localJournal(t,f),old=j.j.bindAscension(f.l.accounts,f.l.ascension,x.token);
 await old.start(entry);j.j.close();
 const db=new DatabaseSync(j.filename);db.exec("DROP TABLE local_ascension; PRAGMA user_version=2;");
 db.prepare("INSERT INTO pending_purchase VALUES(?,?,?,?,?,?)").run(y.accountId,"op-f-v2-purchase","snare",1,1,300);db.close();
 const fresh=j.open();a.deepEqual(fresh.bindAscension(f.l.accounts,f.l.ascension,x.token).pending(),{kind:"start"});
 a.throws(()=>fresh.bindLocal(f.l.accounts,x.token),e=>e.code==="LEGACY_RUN_PENDING");
 a.deepEqual(fresh.bind(f.l.accounts,y.token).view().pending,{rewardId:"snare",quantity:1,catalogVersion:1,total:300});
 const local=fresh.bindLocal(f.l.accounts,y.token,{now:()=>f.now()});
 a.equal(local.view().inventory.snare,1);a.equal(local.view().pendingConsumption,0);
 a((await local.start({seed:777,difficulty:"standard",loadout:itemLoad("snare")})).run.active);local.dispose()
});
test("F conflicting cache refresh is retained for review, not applied over the active run",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["demolition","barricade"]);const j=localJournal(t,f),l=j.j.bindLocal(f.l.accounts,x.token,{now:()=>f.now()});
 const v=await l.start({seed:777,difficulty:"standard",loadout:{equipment:null,consumables:["demolition","barricade"]}});
 const spent=await l.command(localWire(v,reward(1,{position:asTile(v.run.state.walls[0])})));a(spent.accepted);
 const conflicting={shopContext:token=>({...f.l.accounts.shopContext(token),available:{}})};
 a.throws(()=>j.j.cacheVerified(conflicting,x.token),e=>e.code==="LOCAL_INVENTORY_CONFLICT");
 a.deepEqual(l.view().run,spent.view.run);a.equal(l.pendingUses().length,1);a.equal(l.view().inventory.barricade,1);
 f.at(1000);a((await l.command(localWire(l.view(),move("R")))).accepted);l.dispose()
});

test("G existing controller uses local persistence without any account or legacy command calls",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["demolition","barricade"]);const j=localJournal(t,f);
 const local=j.j.bindLocal(f.l.accounts,x.token,{now:()=>f.now()});
 const ui=UI.createAscension({now:()=>f.now()-BASE});t.after(()=>ui.dispose());
 const forbidden=()=>{throw Error("remote call in local gameplay")};
 a(await ui.setAccess({local,shop:{view:forbidden,setConnected:forbidden},run:{dispose(){}}}));
 a.equal(ui.getState().status,"local_ready");a(ui.select(null,["demolition","barricade"]));a(await ui.connection(false));a(await ui.start(777));
 a(ui.choose(1));a(await ui.chooseTarget(ui.getState().target.options[0]));
 a.equal(ui.getState().pendingConsumption,1);a.equal(ui.getState().run.slots[1].remaining,0);
 a(ui.canAct());f.at(2000);a(await ui.dispatch(move("R")));const saved=ui.getState().run;
 a(await ui.connection(true));a.deepEqual(ui.getState().run,saved);a(ui.canAct());
 ui.abandon();a(await ui.dispatch({type:"abandon"}));a(ui.canStart());a.equal(ui.getState().inventory.demolition,undefined);a.equal(ui.getState().inventory.barricade,1);
 a(ui.select(null,["barricade"]));a(await ui.start(777));a.equal(ui.getState().run.runId,2);a.equal(ui.getState().pendingConsumption,1);
});
test("G local controller restores saved run and fences detached asynchronous reads",async t=>{
 const f=setup(t),x=link(f),y=link(f,2);equip(f,x,["demolition"]);equip(f,y,["snare"]);const j=localJournal(t,f);
 let local=j.j.bindLocal(f.l.accounts,x.token,{now:()=>f.now()});const ui=UI.createAscension({now:()=>f.now()-BASE});t.after(()=>ui.dispose());
 await ui.setAccess({local});a(ui.select(null,["demolition"]));a(await ui.start(777));a(ui.choose(1));a(await ui.chooseTarget(ui.getState().target.options[0]));
 const saved=ui.getState().run;await ui.setAccess(null);local=j.j.resumeLocal(x.accountId,{now:()=>f.now()});a(await ui.setAccess({local}));a.deepEqual(ui.getState().run,saved);a(ui.canAct());
 let release;const delayed={view:()=>new Promise(r=>release=r),start:()=>{},command:()=>{}};
 const wait=ui.setAccess({local:delayed});const other=j.j.bindLocal(f.l.accounts,y.token,{now:()=>f.now()});a(await ui.setAccess({local:other}));
 release({run:saved,available:{},pendingConsumption:1,timing:null});a.equal(await wait,false);a.equal(ui.getState().run,null);a.equal(ui.getState().inventory.snare,1);
});
test("G local refresh requested during commit reads saved state after completion",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["demolition"]);const j=localJournal(t,f);
 const handle=j.j.bindLocal(f.l.accounts,x.token,{now:()=>f.now()});let release;
 const local={...handle,async command(req){const result=await handle.command(req);await new Promise(r=>release=r);return result}};
 const ui=UI.createAscension({now:()=>f.now()-BASE});t.after(()=>ui.dispose());await ui.setAccess({local});a(ui.select(null,["demolition"]));a(await ui.start(777));a(ui.choose(1));
 const action=ui.chooseTarget(ui.getState().target.options[0]);while(!release)await new Promise(r=>setTimeout(r,1));
 a(await ui.connection(false));a(await ui.connection(true));release();a(await action);
 for(let i=0;i<100&&ui.getState().busy;i++)await new Promise(r=>setTimeout(r,5));
 a.equal(ui.getState().pendingConsumption,1);a.equal(ui.getState().run.slots[1].remaining,0);a(ui.canAct());
});

test("G exact purchase reconnect refreshes effective local ownership without restoring spent items",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["demolition","barricade"]);const j=localJournal(t,f);
 const local=j.j.bindLocal(f.l.accounts,x.token,{now:()=>f.now()});
 const ui=UI.createAscension({now:()=>f.now()-BASE});t.after(()=>ui.dispose());await ui.setAccess({local});
 a(ui.select(null,["demolition","barricade"]));a(await ui.start(777));a(ui.choose(1));a(await ui.chooseTarget(ui.getState().target.options[0]));
 const saved=ui.getState().run,balance=f.l.accounts.wallet(x.token).balance;
 let calls=0;const lost={...f.l.accounts,purchase(token,req){calls++;f.l.accounts.purchase(token,req);throw Error("lost purchase response")}};
 const interrupted=j.j.bind(lost,x.token);
 a.throws(()=>interrupted.purchase({rewardId:"demolition",quantity:1,catalogVersion:1,total:200}),/lost purchase/);
 const before=interrupted.view();a.equal(before.activeRun,true);a.equal(before.inventory.demolition,undefined);a(before.pending);
 a(ui.canAct());f.at(2000);a(await ui.dispatch(move("R")));const latest=ui.getState().run;
 const shop=j.j.bind(f.l.accounts,x.token);a.equal(shop.setConnected(true).outcome,"confirmed");
 const synced=shop.view();a.equal(synced.activeRun,true);a.equal(synced.inventory.demolition,1);a.equal(synced.available.barricade,undefined);a.equal(synced.available.demolition,1);
 a.equal(synced.balance,balance-200);a.equal(synced.pending,null);a.equal(shop.setConnected(true).outcome,"none");
 a.equal(calls,1);a.equal(local.pendingUses().length,1);a.deepEqual(local.view().run,latest);a.equal(local.view().run.slots[1].remaining,0);a(latest.revision>saved.revision);
 a(await ui.connection(true));a.deepEqual(ui.getState().run,latest);a(ui.canAct());
 ui.abandon();a(await ui.dispatch({type:"abandon"}));a.equal(ui.getState().inventory.demolition,1);a.equal(ui.getState().inventory.barricade,1);
});
test("G cache refresh during canonical command merges only new verified inventory",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["demolition"]);const j=localJournal(t,f),local=j.j.bindLocal(f.l.accounts,x.token,{now:()=>f.now()});
 const v=await local.start({seed:777,difficulty:"standard",loadout:itemLoad("demolition")});
 // Schedule purchase/refresh from the clock callback after command reads
 // the prior record but before it commits. No timer/race guess.
 let once=true;const hook=j.j.resumeLocal(x.accountId,{now:()=>{
  if(once){once=false;const shop=j.j.bind(f.l.accounts,x.token);a.equal(shop.purchase({rewardId:"snare",quantity:1,catalogVersion:1,total:300}).outcome,"confirmed");shop.view()}
  return f.now()
 }});
 const out=await hook.command(localWire(v,reward(1,{position:asTile(v.run.state.walls[0])})));
 a(out.accepted);a.equal(out.view.inventory.snare,1);a.equal(out.view.inventory.demolition,undefined);a.equal(out.view.pendingConsumption,1);a.equal(out.view.run.revision,2);
 a.deepEqual(hook.view().run,out.view.run);a.equal(local.view().inventory.snare,1);a.equal(local.pendingUses().length,1);hook.dispose();local.dispose()
});
test("G revoked purchase credential does not block already verified local play",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["demolition"]);const j=localJournal(t,f),local=j.j.bindLocal(f.l.accounts,x.token,{now:()=>f.now()});
 const v=await local.start({seed:777,difficulty:"standard",loadout:itemLoad("demolition")});
 f.l.accounts.logout(x.token);const shop=j.j.bind(f.l.accounts,x.token);a.throws(()=>shop.setConnected(true),e=>e.code==="SESSION_UNAVAILABLE");
 const out=await local.command(localWire(v,reward(1,{position:asTile(v.run.state.walls[0])})));
 a(out.accepted);a.equal(out.view.pendingConsumption,1);a.equal(out.view.inventory.demolition,undefined);local.dispose()
});

test("G exact previous loader fingerprint checkpoint remains readable and replays into current engine",async t=>{
 const f=setup(t),x=link(f);equip(f,x,["demolition"]);const j=localJournal(t,f),l=j.j.bindLocal(f.l.accounts,x.token,{now:()=>f.now()});
 let v=await l.start({seed:777,difficulty:"standard",loadout:itemLoad("demolition")});
 v=(await l.command(localWire(v,reward(1,{position:asTile(v.run.state.walls[0])})))).view;
 l.dispose();j.j.close();
 const db=new DatabaseSync(j.filename),row=db.prepare("SELECT body FROM local_ascension WHERE account=?").get(x.accountId),data=JSON.parse(row.body);
 data.run.engine="6e6c719ca5922437c585a688e8842431db8f47b42f89cc988d6101ca20f38588";const body=JSON.stringify(data);
 db.prepare("UPDATE local_ascension SET body=?,digest=? WHERE account=?").run(body,hash(x.accountId+"\n"+body),x.accountId);db.close();
 const restored=j.open().resumeLocal(x.accountId,{now:()=>f.now()});a.deepEqual(restored.view().run,v.run);f.at(2000);
 const next=await restored.command(localWire(restored.view(),move("R")));a(next.accepted);a.equal(next.view.pendingConsumption,1);
 const read=new DatabaseSync(j.filename);a.equal(JSON.parse(read.prepare("SELECT body FROM local_ascension WHERE account=?").get(x.accountId).body).run.engine,"ba3e069cb304a8d8dc47c5814af2fb283b687a6a8ee9c96c196aebed5da2687e");read.close();restored.dispose()
});
