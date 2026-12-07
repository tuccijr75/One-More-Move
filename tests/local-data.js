"use strict";
const fs=require("node:fs"),path=require("node:path"),{createHash}=require("node:crypto"),core=require("../app/game.js"),domain=require("../app/rewards.js");
const hash=createHash("sha256");for(const name of ["grid","ai","config","generation","movement","progression","state","storage","presentation","game","rewards"])hash.update(name+"\0").update(fs.readFileSync(path.join(__dirname,"../app",name+".js")));
const engine=hash.digest("hex"),prior="6e6c719ca5922437c585a688e8842431db8f47b42f89cc988d6101ca20f38588";
if(engine!=="ba3e069cb304a8d8dc47c5814af2fb283b687a6a8ee9c96c196aebed5da2687e")throw Error("reviewed exact engine drift");
(async()=>{
 const data={engine,prior,runs:{}};
 const loadout={equipment:"spatial-anchor",consumables:["demolition","barricade"]},inventory={demolition:1,barricade:1,"spatial-anchor":1};
 for(const difficulty of ["standard","hard","hardcore"]){
  const run=core.createHeadlessRun({seed:777,difficulty,inputMs:0,ascension:{runId:1,loadout,inventory}});
  const initial=run.snapshot(),target=initial.walls.map(k=>{const [x,y]=k.split(",").map(Number);return {position:{x,y}}}).find(t=>domain.planActivation({...initial,runId:1,walls:new Set(initial.walls)},initial.ascension.run,1,t).ok);
  const activated=await run.dispatch({type:"reward",slot:1,target});if(!activated.accepted)throw Error("reward not accepted");
  const spent=activated.state,at=2000;
  if(at>spent.clockMs)await run.dispatch({type:"wait",ms:at-spent.clockMs});
  const moved=await run.dispatch({type:"move",dx:1,dy:0});if(!moved.accepted)throw Error("move not accepted");
  data.runs[difficulty]={loadout,initial,target,spent,moved:moved.state}
 }
 fs.writeFileSync(path.join(__dirname,"local-data.generated.js"),"const LOCAL_FIXTURE="+JSON.stringify(data)+";\n");
})().catch(e=>{console.error(e);process.exitCode=1});
