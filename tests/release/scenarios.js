"use strict";
const OMMReleaseScenarios = (() => {
  const node = typeof module !== 'undefined' && module.exports;
  const G = node ? require('../../app/grid.js') : OMMGrid;
  const C = node ? require('../../app/config.js') : OMMConfig;
  const S = node ? require('../../app/state.js') : OMMState;
  const W = node ? require('../../app/generation.js') : OMMGeneration;
  const P = node ? require('../../app/progression.js') : OMMProgression;
  const A = node ? require('../../app/ai.js') : OMMAi;
  const M = node ? require('../../app/movement.js') : OMMMovement;
  const seeds = Object.freeze(Array.from({length:50}, (_,i)=>81001+i));
  const difficulties = Object.freeze(['standard','hard','hardcore']);
  const tuning = C.DEFAULT_TUNING;
  function init(seed,difficulty){return S.initializeState(seed,'QA',{runId:1,difficulty,tuning,best:0});}
  function plan(s){const cfg=C.getEffectiveConfig(s.difficulty,s.stage,s.tuning);return s.difficulty==='standard'?A.planEnemyMovesForState(s,cfg,s.tuning):A.planTacticalMovesForState(s,cfg,s.tuning,s.difficulty==='hard'?'tactical-v2':'tactical-v4');}
  function portal(seed,difficulty){const s=init(seed,difficulty);s.turns=14;W.spawnPortalIfNeeded(s);const early=s.portal!==null;s.turns=15;W.spawnPortalIfNeeded(s);return {s,early,reachable:s.portal?G.reachableTilesFrom(s.player,s.walls).has(G.posKey(s.portal)):false,empty:!!s.portal&&!s.walls.has(G.posKey(s.portal))&&!G.samePosition(s.player,s.portal)&&!s.enemies.some(e=>G.samePosition(e,s.portal))};}
  function stage(seed,difficulty,target){const s=init(seed,difficulty);while(s.stage<target){s.turns=s.nextPortalAtTurn;W.spawnPortalIfNeeded(s);if(!s.portal)throw Error('Forced chain portal absent');s.player={...s.portal};s.playerTrail=[G.posKey(s.player),...s.playerTrail].slice(0,2);P.advanceStage(s,tuning);}return s;}
  const enemy=(id,x,y)=>({id,x,y,stunned:0,intent:null,intentLock:0,phase:0});
  function fixture(kind,seed,difficulty){const s=init(seed,difficulty);s.walls=new Set();s.player={x:5,y:5};s.enemies=[];s.portal=null;
    if(kind==='kill')s.enemies=[enemy(0,5,4)];
    else if(kind==='corridor'){s.player={x:6,y:4};s.enemies=[enemy(0,2,4)];s.walls=new Set(Array.from({length:8},(_,i)=>`4,${i}`));}
    else if(kind==='intercept')s.enemies=[enemy(0,5,3),enemy(1,3,5)];
    else throw Error('Unknown fixture');s.wallCount=s.walls.size;s.nextEnemyId=s.enemies.length;return s;}
  function inspect(kind,s){const p=plan(s);const moves=p.resolvedMoves;let pass=false;let detail='';
    if(kind==='kill'){pass=moves.some(e=>G.samePosition(e,s.player));detail='At least one legal adjacent kill lands on player.';}
    if(kind==='corridor'){const a=G.shortestPathDist(s.enemies[0],s.player,s.walls),b=G.shortestPathDist(moves[0],s.player,s.walls);pass=Number.isFinite(a)&&b===a-1;detail=`BFS distance ${a} → ${b}`;}
    if(kind==='intercept'){pass=new Set(moves.map(G.posKey)).size===2&&moves.every(e=>G.manhattan(e,s.player)===1);detail='Two distinct adjacent intercept destinations (not proof of internal assignment).';}
    return {pass,detail,moves};}
  function life(seed,difficulty){const s=stage(seed,difficulty,15);const awarded=s.hasExtraLife===true;const tile=W.chooseRevivalTile(s);const safe=!!tile&&G.reachableTilesFrom(s.player,s.walls).has(G.posKey(tile))&&G.countEscapeOptionsAt(s,tile,new Set(s.enemies.map(G.posKey)),false)>=2&&!s.enemies.some(e=>G.samePosition(e,tile));const later=stage(seed,difficulty,30);return {s,awarded,safe,tile,heldAt30:later.hasExtraLife===true};}
  function movement(seed,difficulty){const s=init(seed,difficulty);s.walls=new Set();s.enemies=[];s.portal=null;s.tokens.timeFreeze=1;let queued=0;const m=M.createMovement({getState:()=>s,performanceNow:()=>100000,setStatus:()=>{},updateHud:()=>{},playMoveSound:()=>{},handleDeath:()=>{throw Error('Unexpected death')},advanceStage:()=>P.advanceStage(s,tuning),queueTurn:()=>{queued++;}});const started=m.beginTimeFreeze(),first=m.attemptMove(1,0),second=m.attemptMove(1,0);return {s,pass:started&&first&&second&&queued===1&&!s.holdSpace,queued};}
  function percentile(a,p){if(!a.length)throw Error('Empty sample');return [...a].sort((x,y)=>x-y)[Math.ceil(a.length*p)-1];}
  return Object.freeze({seeds,difficulties,init,plan,portal,stage,fixture,inspect,life,movement,percentile});
})();
if(typeof module!=='undefined'&&module.exports)module.exports=OMMReleaseScenarios;
