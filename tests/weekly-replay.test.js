"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {verifyReplay,LIMITS}=require("../scripts/weekly-replay.js");

// Fixed terminal expectations captured from canonical headless runs for each profile;
// not physical-device evidence.
const deathBoard="...........................#....................#....#........#..#........#.....#...#.......#.EP..#.";
const portalBoard="....##.#....................................#...............#.#P.#...###....................E......E";
const direction={L:[-1,0],R:[1,0],U:[0,-1],D:[0,1]};
const commands=(keys,times)=>keys.split(" ").map((key,i)=>key==="F"
  ? {at:times[i],type:"ability",name:"phase"}
  : {at:times[i],type:"move",dx:direction[key][0],dy:direction[key][1]});
const times={
  standard:[1000,2250,3500,4750,6000,7000,8250,9500,10750,12000,13250,14500,15750,17000],
  hard:[1000,2220,3440,4660,5880,6880,8100,9320,10540,11760,12980,14200,15420,16640],
  hardcore:[1000,2080,3160,4240,5320,6320,7400,8480,9560,10640,11720,12800,13880,14960]
};
const terminal={standard:17250,hard:16860,hardcore:15040};
function death(difficulty="standard",objective="endurance"){
  const challenge={id:"OMM-W001",seed:20789,difficulty,objective};
  return {challenge,elapsedBudgetMs:60000,proof:{replayVersion:1,challenge:challenge.id,runId:"a".repeat(32),
    seed:challenge.seed,difficulty,defaultTuning:true,finish:"finished",turns:12,stage:1,board:deathBoard,
    commands:commands("L D L D F D R R L R L R L R",times[difficulty])}};
}
function arrival(){
  const challenge={id:"OMM-W002",seed:777,difficulty:"standard",objective:"portal-rush",target:2};
  return {challenge,elapsedBudgetMs:60000,proof:{replayVersion:1,challenge:challenge.id,runId:"b".repeat(32),
    seed:777,difficulty:"standard",defaultTuning:true,finish:"first-arrival",turns:20,stage:2,board:portalBoard,
    commands:commands("R L R L R D L D D R D R R U U U L L L L L",Array.from({length:21},(_,i)=>1000+1250*i))}};
}
async function reason(input,status,code){
  const out=await verifyReplay(input);
  assert.equal(out.status,status,JSON.stringify(out)); assert.equal(out.reason,code); return out;
}
for(const d of Object.keys(times))test("finished Phase trace reproduces "+d,async()=>{
  const x=death(d);const out=await reason(x,"reproduced","CANONICAL_REPLAY");
  assert.equal(out.turns,12);assert.equal(out.stage,1);assert.equal(out.score,12);
  assert.equal(out.board,deathBoard);assert.equal(out.commands,14);
  assert.equal(out.elapsedMs,terminal[d]);
  assert.deepEqual(await verifyReplay(x),out);
});
test("deep-run derives stage rather than turns",async()=>{
  assert.equal((await reason(death("standard","deep-run"),"reproduced","CANONICAL_REPLAY")).score,1);
});
test("natural first arrival preserves zero-turn portal entry",async()=>{
  const out=await reason(arrival(),"reproduced","CANONICAL_REPLAY");
  assert.equal(out.turns,20);assert.equal(out.stage,2);assert.equal(out.score,20);assert.equal(out.elapsedMs,26000);
});
test("post-arrival and post-death commands rejected",async()=>{
  for(const x of [death(),arrival()]){
    x.proof.commands.push({at:50000,type:"move",dx:1,dy:0});
    await reason(x,"rejected","AFTER_TERMINAL");
  }
});
test("truncated and incorrect objective rejected",async()=>{
  const x=death();x.proof.commands.pop();await reason(x,"rejected","INCOMPLETE_OBJECTIVE");
  const y=arrival();y.challenge.target=3;await reason(y,"rejected","INCOMPLETE_OBJECTIVE");
});
test("claimed results never determine derived score or board",async()=>{
  for(const [key,value] of [["turns",999],["stage",2],["board","P"+".".repeat(99)]]){
    const x=death();x.proof[key]=value;await reason(x,"rejected","RESULT_MISMATCH");
  }
});
test("trusted official rules override client claims",async()=>{
  for(const [key,value] of [["seed",1],["difficulty","hard"],["defaultTuning",false],["challenge","OMM-W999"],["finish","first-arrival"]]){
    const x=death();x.proof[key]=value;await reason(x,"rejected","CHALLENGE_MISMATCH");
  }
  const x=death();x.challenge.difficulty="__proto__";await reason(x,"held","TRUSTED_RULES_UNAVAILABLE");
});
test("unknown command, extra field, non-unit move and backwards time rejected",async()=>{
  for(const command of [{at:1000,type:"wait",ms:30000},{at:1000,type:"move",dx:2,dy:0},
    {at:1000,type:"move",dx:1,dy:0,enemyPolicy:"baseline"},{at:1000,type:"move",dx:0,dy:0}]){
    const x=death();x.proof.commands[0]=command;await reason(x,"rejected","MALFORMED_COMMAND");
  }
  const x=death();x.proof.commands[1].at=999;await reason(x,"rejected","MALFORMED_COMMAND");
});
test("illegal abilities and diagonals cannot be replayed",async()=>{
  for(const command of [{at:1000,type:"ability",name:"wall"},{at:1000,type:"ability",name:"freeze"},
    {at:1000,type:"ability",name:"time-start"},{at:1000,type:"ability",name:"time-end"},
    {at:1000,type:"move",dx:1,dy:1}]){
    const x=death();x.proof.commands[0]=command;await reason(x,"rejected","ILLEGAL_COMMAND");
  }
});
test("time envelope, inter-command delay and explicit wait bounds",async()=>{
  const x=death();delete x.elapsedBudgetMs;await reason(x,"held","TIME_BOUND_UNAVAILABLE");
  const y=death();y.elapsedBudgetMs=16999;await reason(y,"rejected","TIME_BOUND_EXCEEDED");
  const z=death();z.elapsedBudgetMs=17000;await reason(z,"held","TERMINAL_TIME_BOUND");
  const t=death();t.proof.commands[1].at=1000;await reason(t,"held","TIMING_CONFLICT");
  const w=death();w.elapsedBudgetMs=200000;for(const c of w.proof.commands)c.at+=100000;
  assert.equal((await reason(w,"reproduced","CANONICAL_REPLAY")).elapsedMs,117250);
});
test("unsupported or over-limit replay is held, not disqualified",async()=>{
  const x=death();x.proof.replayVersion=3;await reason(x,"held","UNSUPPORTED_REPLAY");
  const y=death();y.proof.commands=Array.from({length:LIMITS.commands+1},()=>y.proof.commands[0]);await reason(y,"held","COMMAND_LIMIT");
  const z=death();z.elapsedBudgetMs=LIMITS.elapsedMs+100000;z.proof.commands[0].at=LIMITS.elapsedMs+1;
  await reason(z,"held","ELAPSED_LIMIT");
});
test("singleton engine is isolated from concurrent verification",async()=>{
  const first=verifyReplay(death());
  await reason(arrival(),"held","VERIFIER_BUSY");
  assert.equal((await first).status,"reproduced");
  await reason(arrival(),"reproduced","CANONICAL_REPLAY");
});

function v2(input){
  const x=structuredClone(input);
  x.proof.replayVersion=2;
  x.proof.commands=x.proof.commands.map(c=>({...c,at:c.at*1024,
    ...(c.type==="ability"&&c.name!=="time-end"||c.type==="move"&&c.dx&&c.dy?{cooldownAt:c.at*1024}:{})}));
  return x;
}
test("v2 exact ticks preserve legacy terminal and portal results",async()=>{
  for(const x of [death("standard"),death("hard"),death("hardcore"),arrival()]){
    const old=await verifyReplay(x),next=await verifyReplay(v2(x));
    assert.deepEqual(next,old);
  }
});
test("v2 separate start sample is consumed before subsequent movement",async()=>{
  const x=v2(death());const c=x.proof.commands.find(c=>c.name==="phase");
  c.cooldownAt+=257;
  await reason(x,"reproduced","CANONICAL_REPLAY");
  const {createHeadlessRun}=require("../app/game.js");
  const run=createHeadlessRun({seed:20789,difficulty:"standard",inputMs:0,clockScale:1024});
  const started=await run.dispatch({type:"ability",name:"phase",cooldownAt:257/1024});
  assert.equal(started.accepted,true);
  assert.equal(started.state.clockMs,257/1024);
  assert.equal(started.state.rewardCooldownUntil,30000+257/1024);
  assert.equal(started.state.cooldownMs,30000);
});
test("v2 rejects missing, surplus, fractional and out-of-order clock fields",async()=>{
  for(const mutate of [
    c=>delete c.cooldownAt,
    c=>c.cooldownAt=c.at-1,
    c=>c.cooldownAt=c.at+0.5,
    c=>c.at+=0.5,
    c=>c.cooldownAt="6144000",
    c=>c.cooldownAt=7001*1024
  ]){
    const x=v2(death());mutate(x.proof.commands[4]);
    await reason(x,"rejected","MALFORMED_COMMAND");
  }
  const x=v2(death());x.proof.commands[0].cooldownAt=x.proof.commands[0].at;
  await reason(x,"rejected","MALFORMED_COMMAND");
});
test("v2 bounds both sampled clock fields and retains the legacy parser",async()=>{
  const x=v2(death());x.proof.commands[4].cooldownAt=x.proof.commands[4].at+1;
  x.proof.commands=x.proof.commands.slice(0,5);x.elapsedBudgetMs=6000;
  await reason(x,"rejected","TIME_BOUND_EXCEEDED");
  const y=death();y.proof.commands[4].cooldownAt=y.proof.commands[4].at;
  await reason(y,"rejected","MALFORMED_COMMAND");
  const z=v2(death());z.proof.commands=z.proof.commands.slice(0,5);
  z.proof.commands[4].cooldownAt=LIMITS.elapsedMs*1024+1;z.elapsedBudgetMs=LIMITS.elapsedMs+1;
  await reason(z,"held","ELAPSED_LIMIT");
});
