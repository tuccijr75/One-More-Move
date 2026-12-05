"use strict";

// Offline verification foundation. The caller supplies trusted challenge rules and a
// trusted elapsed-time upper bound. Reproduction is NOT an eligibility decision.
const core = require("../app/game.js");
const policies = Object.freeze({standard:"baseline",hard:"tactical-v2",hardcore:"tactical-v4"});
const objectives = ["endurance","deep-run","portal-rush"];
const abilities = ["wall","freeze","phase","time-start","time-end"];
// Local qualification limits only. Over-limit evidence is held, not disqualified.
const LIMITS = core.WEEKLY_REPLAY_LIMITS;
let busy = false;
const integer = (v,min,max) => Number.isSafeInteger(v) && v>=min && v<=max;
const exact = (value,keys) => value !== null && typeof value==="object" &&
  !Array.isArray(value) && Object.keys(value).length===keys.length &&
  keys.every(key=>Object.hasOwn(value,key));
const verdict = (status,reason,index) => Object.freeze({
  status,reason,...(index===undefined?{}:{index})
});

function boardOf(state) {
  const board = Array(core.GRID_SIZE**2).fill(".");
  for(const wall of state.walls) {
    const [x,y]=wall.split(",").map(Number);
    board[y*core.GRID_SIZE+x]="#";
  }
  const put=(p,mark)=>{board[p.y*core.GRID_SIZE+p.x]=mark;};
  for(const enemy of state.enemies) put(enemy,"E");
  if(state.portal) put(state.portal,"O");
  put(state.player,"P");
  return board.join("");
}

async function verifyReplay({challenge,proof,elapsedBudgetMs}={}) {
  if(!challenge || !/^OMM-W\d{3,4}$/.test(challenge.id??"") ||
     !integer(challenge.seed,0,0xffffffff) || !Object.hasOwn(policies,challenge.difficulty) ||
     !objectives.includes(challenge.objective) ||
     (challenge.objective==="portal-rush"&&!integer(challenge.target,2,999999999))) {
    return verdict("held","TRUSTED_RULES_UNAVAILABLE");
  }
  if(!integer(elapsedBudgetMs,0,Number.MAX_SAFE_INTEGER)) return verdict("held","TIME_BOUND_UNAVAILABLE");
  if(!proof || ![1,2].includes(proof.replayVersion)) return verdict("held","UNSUPPORTED_REPLAY");
  if(!exact(proof,["replayVersion","challenge","runId","seed","difficulty","defaultTuning","finish","turns","stage","board","commands"]) ||
     typeof proof.runId!=="string" || !/^[a-f0-9]{32}$/.test(proof.runId) ||
     !integer(proof.turns,0,999999999) || !integer(proof.stage,1,999999999) ||
     typeof proof.board!=="string" || !/^[.#EOP]{100}$/.test(proof.board) ||
     !Array.isArray(proof.commands) || !proof.commands.length) return verdict("rejected","MALFORMED_REPLAY");
  const portal = challenge.objective==="portal-rush";
  if(proof.challenge!==challenge.id || proof.seed!==challenge.seed ||
     proof.difficulty!==challenge.difficulty || proof.defaultTuning!==true ||
     proof.finish!==(portal?"first-arrival":"finished")) return verdict("rejected","CHALLENGE_MISMATCH");
  if(proof.commands.length>LIMITS.commands) return verdict("held","COMMAND_LIMIT");
  const scale=proof.replayVersion===2?core.REPLAY_TICKS_PER_MS:1;
  let lastAt=-1;
  for(let i=0;i<proof.commands.length;i++){
    const command=proof.commands[i];
    const move=command?.type==="move", ability=command?.type==="ability";
    const sampled=scale!==1&&(move?Boolean(command.dx&&command.dy):ability&&command.name!=="time-end");
    const fields=move?["at","type","dx","dy"]:["at","type","name"];
    if(sampled)fields.push("cooldownAt");
    if(!(move&&exact(command,fields)&&
      integer(command.dx,-1,1)&&integer(command.dy,-1,1)&&(command.dx!==0||command.dy!==0) ||
      ability&&exact(command,fields)&&abilities.includes(command.name)) ||
      !integer(command.at,0,Number.MAX_SAFE_INTEGER) || command.at<lastAt ||
      (sampled&&!integer(command.cooldownAt,command.at,Number.MAX_SAFE_INTEGER))) {
      return verdict("rejected","MALFORMED_COMMAND",i);
    }
    const end=sampled?command.cooldownAt:command.at;
    if(end/scale>elapsedBudgetMs) return verdict("rejected","TIME_BOUND_EXCEEDED",i);
    if(end/scale>LIMITS.elapsedMs) return verdict("held","ELAPSED_LIMIT",i);
    lastAt=end;
  }
  if(busy) return verdict("held","VERIFIER_BUSY");
  busy=true;
  try {
    const run=core.createHeadlessRun({seed:challenge.seed,difficulty:challenge.difficulty,
      settings:core.DEFAULT_TUNING,inputMs:0,enemyPolicy:policies[challenge.difficulty],clockScale:scale});
    let state=run.snapshot();
    for(let i=0;i<proof.commands.length;i++){
      if(state.gameOver || (portal&&state.stage>=challenge.target)) return verdict("rejected","AFTER_TERMINAL",i);
      const {at:tick,cooldownAt,...action}=proof.commands[i];
      const at=tick/scale;
      if(cooldownAt!==undefined)action.cooldownAt=cooldownAt/scale;
      // Browser timers may differ at sub-millisecond boundaries. Do not turn an
      // ambiguous timing mismatch into an automatic disqualification.
      if(at<state.clockMs) return verdict("held","TIMING_CONFLICT",i);
      let remaining=at-state.clockMs;
      while(remaining>0){
        const ms=Math.min(remaining,60000);
        state=(await run.dispatch({type:"wait",ms})).state;
        remaining-=ms;
      }
      const result=await run.dispatch(action);
      if(!result.accepted) return verdict("rejected","ILLEGAL_COMMAND",i);
      state=result.state;
      if(state.clockMs>elapsedBudgetMs) return verdict("held","TERMINAL_TIME_BOUND",i);
    }
    if(portal ? state.gameOver||state.stage!==challenge.target : !state.gameOver)
      return verdict("rejected","INCOMPLETE_OBJECTIVE");
    if(state.turns!==proof.turns || state.stage!==proof.stage || boardOf(state)!==proof.board)
      return verdict("rejected","RESULT_MISMATCH");
    return Object.freeze({status:"reproduced",reason:"CANONICAL_REPLAY",
      turns:state.turns,stage:state.stage,score:challenge.objective==="deep-run"?state.stage:state.turns,
      finish:proof.finish,board:boardOf(state),elapsedMs:state.clockMs,commands:proof.commands.length});
  } catch {
    return verdict("held","ENGINE_FAILURE");
  } finally {busy=false;}
}

module.exports=Object.freeze({verifyReplay,LIMITS});
