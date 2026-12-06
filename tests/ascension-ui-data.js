"use strict";
// Generate browser-only presentation inputs from canonical Node snapshots.
// Generated output stays in the test archive, never in tracked source.
const fs=require("node:fs"),path=require("node:path"),core=require("../app/game.js");
const {createHash}=require("node:crypto"),domain=require("../app/rewards.js");
const hash=s=>createHash("sha256").update(JSON.stringify(s)).digest("hex");
function view(state,revision=1,active=true){return {runId:state.ascension.run.runId,revision,digest:hash(state),kind:revision===1?"reserve":active?"checkpoint":"close",active,slots:state.ascension.run.slots,state}}
(async()=>{
 const loadout={equipment:"architect-gauntlet",consumables:["demolition","snare"]},inventory=Object.fromEntries([loadout.equipment,...loadout.consumables].map(id=>[id,1]));
 const run=core.createHeadlessRun({seed:777,difficulty:"standard",inputMs:1000,ascension:{runId:1,loadout,inventory}});
 const initial=run.snapshot(),target=initial.walls.map(k=>{const [x,y]=k.split(",").map(Number);return {position:{x,y}}}).find(t=>domain.planActivation({...initial,runId:1,walls:new Set(initial.walls)},initial.ascension.run,1,t).ok);
 const next=await run.dispatch({type:"reward",slot:1,target});if(!next.accepted)throw Error("canonical fixture failed");
 const data={loadout,inventory,initial:view(initial),spent:view(next.state,2),terminal:view(next.state,3,false)};
 fs.writeFileSync(path.join(__dirname,"ascension-ui-data.generated.js"),"const ASCENSION_FIXTURE="+JSON.stringify(data)+";\n");
})().catch(e=>{console.error(e);process.exitCode=1});
