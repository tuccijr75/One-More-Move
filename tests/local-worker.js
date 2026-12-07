"use strict";
// TEST ONLY. Never include in a distribution or connect to a live identity.
importScripts("../app/grid.js","../app/ai.js","../app/config.js","../app/generation.js","../app/movement.js","../app/progression.js","../app/state.js","../app/storage.js","../app/presentation.js","../app/rewards.js","../app/game.js","../rewards/local-play.js","../rewards/browser-local.js","local-data.generated.js");
let host=null,clock=1800000000000;
const inventory={demolition:1,barricade:1,"spatial-anchor":1};
let tail=Promise.resolve();
self.onmessage=e=>{const q=e.data;tail=tail.then(async()=>{
 try{
  let value;
  if(q.kind==="open"){
   if(host)throw Error("already open");
   if(!["standard","hard","hardcore"].includes(q.difficulty))throw Error("fixture difficulty");
   host=await OMMBrowserLocal.open({name:"omm-local-fixture-"+q.difficulty,account:"test-browser-local",engine:LOCAL_FIXTURE.engine,compatibleEngines:[LOCAL_FIXTURE.prior],now:()=>clock});
   if(q.initialize)await host.cacheVerified(inventory);
   value=await host.play.view();
  }else if(q.kind==="clock"){clock=q.value;value=true}
  else if(q.kind==="refresh"){await host.cacheVerified({demolition:2,barricade:1,"spatial-anchor":1});value=await host.play.view()}
  else if(q.kind==="uses")value=await host.play.pendingUses();
  else if(q.kind==="close"){host.close();host=null;value=true}
  else if(["start","command","view"].includes(q.kind))value=await host.play[q.kind](q.value);
  else throw Error("fixture request");
  self.postMessage({id:q.id,value});
 }catch(e){self.postMessage({id:q.id,error:e.code||e.message})}
})};
