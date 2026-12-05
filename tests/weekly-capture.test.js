"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),vm=require("node:vm");
const {verifyReplay,LIMITS}=require("../scripts/weekly-replay.js");

function fixture(){
  let clock=100000,serial=0;
  const timers=[],events=[],listeners=new Map();
  const window={addEventListener:(name,fn)=>listeners.set(name,fn)};
  const document={querySelector:s=>s===".weekly-launcher"?{}:null,
    dispatchEvent:e=>events.push(JSON.parse(e.detail))};
  const sandbox=vm.createContext({window,document,CustomEvent:class{constructor(type,options){this.type=type;this.detail=options.detail;}},
    performance:{now:()=>clock},crypto:{getRandomValues:a=>{a[0]=1;return a;}},
    console, setTimeout:(fn,ms)=>{timers.push({fn,at:clock+ms,serial:serial++});},
    clearTimeout:()=>{}});
  for(const name of ["grid","ai","config","generation","movement","progression","state","storage"]){
    vm.runInContext(fs.readFileSync(require.resolve("../app/"+name+".js"),"utf8"),sandbox);
  }
  // Presentation is intentionally inert; this fixture exercises the real DOM
  // branch of game.js with controlled time and canonical movement/AI modules.
  vm.runInContext('const OMMPresentation={createPresentation:()=>Object.fromEntries("cacheUI bindUI openSettings updateHud emitEffect setStatus showStageBanner showOverlay hideOverlay render startAnimationLoop playMoveSound playEnemySound playDeathSound focusCanvas".split(" ").map(k=>[k,()=>{}]))}',sandbox);
  // The storage module expects a browser storage object. Absent storage must
  // remain supported; supply a disposable store without touching owner data.
  window.localStorage={getItem:()=>null,setItem:()=>{}};
  vm.runInContext(fs.readFileSync(require.resolve("../app/game.js"),"utf8"),sandbox);
  const start=(seed=20789,kind="endurance",difficulty="standard",targetStage=null,id="a".repeat(32))=>{
    listeners.get("omm:weekly-start")({detail:JSON.stringify({id:"OMM-W001",runId:id,seed,kind,difficulty,targetStage})});
    return window.__ommGetState();
  };
  async function advance(ms){
    const end=clock+ms;
    for(;;){
      timers.sort((a,b)=>a.at-b.at||a.serial-b.serial);
      if(!timers.length||timers[0].at>end)break;
      const timer=timers.shift();clock=timer.at;timer.fn();
      for(let i=0;i<5;i++)await Promise.resolve();
    }
    clock=end;
    for(let i=0;i<5;i++)await Promise.resolve();
  }
  return {window,events,start,advance,get state(){return window.__ommGetState();}};
}
const directions={L:[-1,0],R:[1,0],U:[0,-1],D:[0,1]};
async function natural(f,keys){
  for(const key of keys.split(" ")){
    await f.advance(1000);
    const accepted=key==="F"?f.window.__ommCommand("phase"):f.window.__ommMove(...directions[key]);
    assert.equal(accepted,true,key);
    await f.advance(300);
  }
}
const verify=(proof,objective="endurance",target)=>verifyReplay({challenge:{id:proof.challenge,seed:proof.seed,difficulty:proof.difficulty,objective,target},proof,elapsedBudgetMs:100000});
function controlled(f,kind="endurance"){
  const s=f.start(777,kind,"standard",2);
  s.walls.clear();s.enemies=[];s.player={x:5,y:5};s.portal=null;
  return s;
}
test("natural death capture replays all three production policies",async()=>{
  for(const d of ["standard","hard","hardcore"]){
    const f=fixture();f.start(20789,"endurance",d);
    assert.equal(f.window.__ommMove(2,0),false);
    await natural(f,"L D L D F D R R L R L R L R");
    assert.equal(f.events.length,1);
    const result=f.events[0];
    assert.equal(result.replayStatus,"captured");assert.equal(result.replay.replayVersion,2);assert.equal(result.turns,12);
    assert.equal(result.replay.commands.length,14);
    assert.equal(result.replay.commands.filter(c=>c.name==="phase").length,1);
    assert.deepEqual(result.replay.commands.at(-1),{at:17900*1024,type:"move",dx:1,dy:0});
    assert.equal((await verify(result.replay)).status,"reproduced");
    assert.equal(f.window.__ommMove(1,0),false);assert.equal(f.events.length,1);
  }
});
test("natural first arrival includes the portal command and zero-turn transition",async()=>{
  const f=fixture();f.start(777,"portal-rush","standard",2);
  await natural(f,"R L R L R D L D D R D R R U U U L L L L L");
  assert.equal(f.events.length,1);const {replay}=f.events[0];
  assert.equal(replay.commands.length,21);assert.equal(replay.turns,20);assert.equal(replay.stage,2);
  assert.equal((await verify(replay,"portal-rush",2)).status,"reproduced");
  assert.equal(f.state.gameOver,false);
  await f.advance(1000);f.window.__ommMove(1,0);await f.advance(300);
  assert.equal(f.events.length,1);
});
test("direct terminal collision captures synchronous final action",()=>{
  const f=fixture(),s=controlled(f);
  s.enemies=[{id:0,x:6,y:5,stunned:0}];
  assert.equal(f.window.__ommMove(1,0),true);
  assert.equal(f.events.length,1);assert.equal(f.events[0].replay.commands.length,1);
  assert.deepEqual(f.events[0].replay.commands[0],{at:0,type:"move",dx:1,dy:0});
});
test("controlled Time Freeze auto release does not become an external command",async()=>{
  const f=fixture(),s=controlled(f);s.tokens.timeFreeze=1;
  assert.equal(f.window.__ommCommand("time-start"),true);
  assert.equal(f.window.__ommMove(1,0),true);assert.equal(f.window.__ommMove(1,0),true);
  assert.equal(s.holdSpace,false);assert.equal(f.window.__ommCommand("time-end"),false);
  await f.advance(300);s.enemies=[{id:0,x:8,y:5,stunned:0}];
  assert.equal(f.window.__ommMove(1,0),true);
  const trace=f.events[0].replay.commands;
  assert.deepEqual(trace.map(c=>c.name||c.type),["time-start","move","move","move"]);
});
test("controlled explicit release, cooldown, wall, freeze and diagonal capture",async()=>{
  const f=fixture(),s=controlled(f);s.tokens.timeFreeze=1;s.tokens.wall=1;s.tokens.freeze=1;s.tokens.diag=1;
  assert.equal(f.window.__ommCommand("time-start"),true);
  assert.equal(f.window.__ommMove(1,0),true);
  assert.equal(f.window.__ommCommand("time-end"),true);
  await f.advance(300);assert.equal(f.window.__ommCommand("wall"),false);
  await f.advance(29700);assert.equal(f.window.__ommCommand("wall"),true);
  s.walls.add("7,5");assert.equal(f.window.__ommMove(1,0),true);
  await f.advance(300);await f.advance(29700);
  assert.equal(f.window.__ommCommand("freeze"),true);
  assert.equal(f.window.__ommMove(0,1),true);
  await f.advance(300);await f.advance(29700);
  s.enemies=[{id:0,x:8,y:7,stunned:0}];
  assert.equal(f.window.__ommMove(1,1),true);
  assert.deepEqual(f.events[0].replay.commands.map(c=>c.name||c.type),["time-start","move","time-end","wall","move","freeze","move","move"]);
});
test("restart abandons trace and pending async results",async()=>{
  const f=fixture();f.start();assert.equal(f.window.__ommMove(-1,0),true);
  assert.equal(f.window.__ommCommand("new"),true);await f.advance(500);
  assert.equal(f.events.length,0);
  const s=controlled(f);s.enemies=[{id:0,x:6,y:5,stunned:0}];
  assert.equal(f.window.__ommMove(1,0),true);assert.equal(f.events[0].replay.commands.length,1);
});
test("bounded capture holds overflow without interrupting play",async()=>{
  const f=fixture(),s=controlled(f);
  // Forced fixture holds canonical movement safe; no claim of naturally surviving 513 actions.
  for(let i=0;i<LIMITS.commands;i++){
    s.player={x:5,y:5};s.enemies=[];s.portal=null;s.nextSpawnTurn=999999;s.nextPortalAtTurn=999999;
    assert.equal(f.window.__ommMove(1,0),true);await f.advance(300);
  }
  s.player={x:5,y:5};s.enemies=[{id:0,x:6,y:5,stunned:0}];
  assert.equal(f.window.__ommMove(1,0),true);
  assert.equal(f.events[0].replay,null);assert.equal(f.events[0].replayStatus,"COMMAND_LIMIT");
  assert.equal(f.state.gameOver,true);
});
test("elapsed limit holds evidence and preserves legacy result",async()=>{
  const f=fixture(),s=controlled(f);await f.advance(LIMITS.elapsedMs+1);
  s.enemies=[{id:0,x:6,y:5,stunned:0}];assert.equal(f.window.__ommMove(1,0),true);
  assert.equal(f.events[0].replayStatus,"ELAPSED_LIMIT");assert.equal(f.events[0].replay,null);
  assert.equal(f.events[0].finish,"finished");assert.equal(f.events[0].board.length,100);
});
