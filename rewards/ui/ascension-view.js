"use strict";
// Uses the existing canonical Canvas renderer. Isolated host owns canonical
// IDs; do not mount alongside an active Classic/ranked board.
const OMMAscensionView=(()=>{
 function mount(root,controller,{seed=()=>crypto.getRandomValues(new Uint32Array(1))[0],shop=null}={}){
  if(!root||document.getElementById("game")||document.getElementById("hud"))throw Error("Board already mounted");
  const {catalog}=OMMRewards;
  const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n};
  const btn=(label,key,fn)=>{const b=el("button","",label);b.type="button";b.dataset.ascFocus=key;b.addEventListener("click",fn);return b};
  const section=el("section","omm-ascension");root.append(section);
  const header=el("header","hud");header.id="hud";
  const brand=el("div","hud-title");brand.append(el("span","","ONE MORE"),document.createElement("br"),el("span","","MOVE"));
  const meta=el("div","hud-meta-stack"),difficulty=el("div","hud-meta","STANDARD"),seedLabel=el("div","hud-meta",""),mode=el("div","hud-meta","ASCENSION");
  difficulty.id="difficulty";seedLabel.id="seed";mode.id="mode";meta.append(difficulty,seedLabel,mode);
  const stats=el("div","hud-stats");
  for(const [label,id] of [["Turns","turns"],["Stage","stage"],["Focus","focus"]]){const box=el("div","hud-stat"),strong=el("strong","","—");strong.id=id;box.append(el("span","",label),strong);stats.append(box)}
  const best=el("span","hidden","");best.id="best";header.append(brand,meta,stats,best);section.append(header);
  // Optional shared store controller supplied by the host. Opening does
  // not replace the board, abandon the run or change its loadout.
  let storeOverlay=null,unsubscribeShop=null;
  if(shop){
   storeOverlay=OMMShop.mountOverlay(root,shop,{onClose(){const s=controller.getState();if(!s.run?.active&&!s.busy)void controller.refresh()}});
   const openStore=btn("Reward Store","store",()=>storeOverlay.open(openStore));
   openStore.setAttribute("aria-haspopup","dialog");section.append(openStore);
  }
  const prepare=el("section","omm-asc-panel"),play=el("section","omm-asc-play"),terminal=el("section","omm-asc-panel"),notice=el("p","omm-asc-notice");notice.setAttribute("role","status");
  const canvas=el("canvas","omm-asc-board");canvas.id="game";canvas.width=canvas.height=600;canvas.tabIndex=0;canvas.dataset.ascFocus="board";canvas.setAttribute("role","application");canvas.setAttribute("aria-label","Ascension board; arrows or WASD to move; select reward then arrows and Enter to target; Escape cancels");
  const rewards=el("section","omm-asc-panel"),target=el("div","omm-asc-target"),controls=el("div","omm-asc-controls"),focus=el("div","omm-asc-controls"),actions=el("div","omm-asc-controls");
  const catalogTime=el("p","omm-asc-clock"),focusTime=el("p","omm-asc-clock"),slots=el("div","omm-asc-slots");
  rewards.append(el("h2","","Catalog rewards"),catalogTime,slots,target);play.append(canvas,rewards,controls,focusTime,focus,actions);section.append(prepare,play,terminal,notice);
  let drawState=null,cursor=null,unmounted=false,lastClock="",wasAbandon=false,preparing=false,lastRunId=null,lastTargetSlot=null;
  const presentation=OMMPresentation.createPresentation({hasDOM:true,getState:()=>drawState,getDifficulty:()=>drawState?.difficulty,getTuning:()=>drawState?.tuning,getMuted:()=>true,performanceNow:()=>drawState?.clockMs??0});
  presentation.cacheUI();
  const position=o=>o.position??o.from??controller.getState().run?.state.enemies.find(e=>e.id===o.enemyId);
  function draw(){
   const s=controller.getState();if(!s.run||!s.run.active)return;
   drawState=structuredClone(s.run.state);drawState.runId=s.run.runId;
   drawState.effects={intentTiles:null,freezeUntil:0,killer:null,statusUntil:0,stageBannerUntil:0}; // snapshot excludes transient effects
   presentation.render();presentation.updateHud();
   const ctx=canvas.getContext("2d");
   function mark(p,color,dashed=false,width=3){if(!p)return;ctx.save();ctx.strokeStyle=color;ctx.lineWidth=width;ctx.setLineDash(dashed?[6,4]:[]);ctx.strokeRect(p.x*60+4,p.y*60+4,52,52);ctx.restore()}
   mark(drawState.ascension.run.anchor?.position,"#8cecff",true);mark(drawState.ascension.run.snare,"#ffd36c",true);
   if(s.target){for(const o of s.target.options){const p=position(o);if(p){ctx.save();ctx.fillStyle="rgba(74,168,255,.08)";ctx.fillRect(p.x*60,p.y*60,60,60);ctx.restore();mark(p,"rgba(140,236,255,.75)",false,2)}}mark(s.target.from,"#ffffff",true);mark(cursor,"#ffffff")}
  }
  const move=(dx,dy)=>controller.dispatch({type:"move",dx,dy});
  const ability=name=>controller.dispatch({type:"ability",name});
  const clockText=c=>c?c.catalog>0?"Catalog cooldown: "+Math.ceil(c.catalog/1000)+"s":c.turn?"Catalog: complete a turn":"Catalog ready":"Catalog timing unavailable";
  function updateClock(){const c=controller.clock();const f=c?c.focus>0?"Focus cooldown: "+Math.ceil(c.focus/1000)+"s":"Focus ready":"Focus timing unavailable";
   catalogTime.textContent=clockText(c);focusTime.textContent=f;
   const key=(c?.catalog>0)+":"+c?.turn+":"+(c?.focus>0);
   if(lastClock&&lastClock!==key&&!controller.getState().busy)render(controller.getState(),true);lastClock=key;
  }
  function render(s,clockOnly=false){
   if(unmounted)return;
   const previous=document.activeElement?.dataset?.ascFocus;
   const active=!!s.run?.active;
   if(active||!s.run||s.run.runId!==lastRunId)preparing=false;
   lastRunId=s.run?.runId??null;
   prepare.hidden=active||!!s.run&&!preparing;play.hidden=!active;terminal.hidden=!s.run||active||preparing;
   notice.textContent=s.notice??(s.busy?(s.status==="local_ready"?"Saving…":"Synchronizing…"):s.status==="local_ready"?(s.pendingConsumption?"Inventory changes saved locally.":""):s.status==="connected"?"":s.status==="disconnected"?"Account not connected.":"Account state unavailable.");
   prepare.replaceChildren();terminal.replaceChildren();slots.replaceChildren();target.replaceChildren();controls.replaceChildren();focus.replaceChildren();actions.replaceChildren();
   if(!active){
    difficulty.textContent=s.difficulty.toUpperCase();seedLabel.textContent="";for(const id of ["turns","stage","focus"])document.getElementById(id).textContent="—";
    if(s.run&&!s.run.active){
     terminal.append(el("h2","",s.run.state.gameOver?"Run complete":"Run closed"),el("p","omm-asc-result","Turns survived: "+s.run.state.turns+" · Stage "+s.run.state.stage),el("p","",s.status==="local_ready"?"Unused consumables available for the next run. Equipment retained.":"Unused reservations released after confirmed closure. Equipment retained."));
     const startAgain=btn("Prepare new run","new",()=>{preparing=true;render(controller.getState());section.querySelector('[data-asc-focus="difficulty"]')?.focus()});terminal.append(startAgain);
    }
    prepare.append(el("h2","","Prepare Ascension"));
    const label=el("label","","Difficulty"),select=el("select");select.dataset.ascFocus="difficulty";
    for(const name of ["standard","hard","hardcore"]){const op=el("option","",name[0].toUpperCase()+name.slice(1));op.value=name;select.append(op)}select.value=s.difficulty;select.disabled=!controller.canStart();select.addEventListener("change",()=>controller.difficulty(select.value));label.append(select);prepare.append(label);
    const form=el("div","omm-asc-loadout"),picks=[];
    for(let i=0;i<3;i++){
     const l=el("label","",i===0?"Equipment":"Consumable "+i),pick=el("select");pick.dataset.ascFocus="loadout-"+i;const none=el("option","","None");none.value="";pick.append(none);
     for(const item of Object.values(catalog).filter(v=>v.kind===(i===0?"equipment":"consumable")&&s.inventory?.[v.id]>0)){const op=el("option","",item.name+" · "+item.uses+" use"+(item.uses===1?"":"s"));op.value=item.id;pick.append(op)}
     pick.value=i===0?s.loadout.equipment??"":s.loadout.consumables[i-1]??"";pick.disabled=!controller.canStart();picks.push(pick);l.append(pick);form.append(l);
    }
    for(const pick of picks)pick.addEventListener("change",()=>controller.select(picks[0].value||null,picks.slice(1).map(v=>v.value).filter(Boolean)));
    const start=btn("Start Ascension","start",()=>controller.start(seed()));start.disabled=!controller.canStart();
    prepare.append(form,el("p","omm-asc-muted",s.inventory===null?"Inventory not confirmed.":"One equipment, up to two distinct consumables. Consumables are reserved at start."),start);
   }else{
    const c=controller.clock(),r=s.run,can=controller.canAct();
    for(let i=0;i<3;i++){
     const v=r.slots[i],item=catalog[v?.id],box=el("div","omm-asc-slot"),b=btn(item?.name??"Empty","slot-"+i,()=>controller.choose(i));
     const free=item?.effect==="anchor"&&!r.state.ascension.run.anchor;
     b.disabled=!can||!v||!v.remaining||!c||(!free&&(c.catalog>0||c.turn));b.setAttribute("aria-pressed",String(s.target?.slot===i));
     box.append(el("small","",i===0?"EQUIPMENT":"CONSUMABLE"),b,el("span","omm-asc-charge",v?v.remaining+" / "+item.uses+" charges":"—"));slots.append(box);
    }
    if(s.target){
     const t=s.target,item=catalog[r.slots[t.slot].id],options=t.options;
     const points=options.filter(o=>position(o));
     target.append(el("p","",item.name+" — "+(points.length?(t.from?"select destination":"select "+(item.effect==="relocate-wall"?"source wall":item.effect==="transposition"?"enemy":"highlighted tile")):"choose action")));
     if(points.length){if(!cursor||!points.some(o=>position(o).x===cursor.x&&position(o).y===cursor.y))cursor={x:position(points[0]).x,y:position(points[0]).y};target.append(el("p","omm-asc-muted","Use the board or arrow keys + Enter. "+points.length+" eligible targets."))}
     else for(const o of options){const label=o.action==="mark"?"Mark position (free)":o.action==="return"?"Return (1 charge)":o.direction?o.direction[0].toUpperCase()+o.direction.slice(1):"Activate (1 charge)";target.append(btn(label,"target-"+label,()=>controller.chooseTarget(o)))}
     target.append(btn("Cancel","cancel",()=>controller.cancel()));
    }else {cursor=null;canvas.setAttribute("aria-label","Ascension board; arrows or WASD to move; select reward then arrows and Enter to target; Escape cancels")}
    for(const [name,dx,dy] of [["←",-1,0],["↑",0,-1],["↓",0,1],["→",1,0]]){const b=btn(name,"move-"+name,()=>move(dx,dy));b.disabled=!can||!!s.target;b.setAttribute("aria-label","Move "+({ "←":"left","↑":"up","↓":"down","→":"right"}[name]));controls.append(b)}
    for(const [name,label] of [["wall","Wall"],["freeze","Freeze"],["phase","Phase"],[r.state.holdSpace?"time-end":"time-start",r.state.holdSpace?"End time freeze":"Time freeze"]]){
     const b=btn(label,"focus-"+name,()=>ability(name));b.disabled=!can||!!s.target||!OMMAscension.moveAllowed(r,{type:"ability",name},c);focus.append(b)
    }
    if(s.abandon){actions.append(el("p","","End this run? Unused reservations are released after confirmation."),btn("Continue playing","keep",()=>controller.cancel()),btn("Abandon run","confirm-abandon",()=>controller.dispatch({type:"abandon"})))}
    else{const b=btn("Abandon","abandon",()=>controller.abandon());b.disabled=!can;actions.append(b)}
    if(s.timing?.fixtureLimitReached)notice.textContent="Isolated test limit reached — not a gameplay release limit.";
    catalogTime.textContent=clockText(c);focusTime.textContent=c?.focus>0?"Focus cooldown: "+Math.ceil(c.focus/1000)+"s":"Focus ready";
    draw();
   }
   if(!clockOnly&&s.target&&s.target.slot!==lastTargetSlot){
    if(s.target.options.some(o=>position(o)))canvas.focus();
    else target.querySelector("button")?.focus();
   }else if(!s.target&&lastTargetSlot!==null&&!s.busy&&!s.abandon){
    const slot=slots.querySelector('[data-asc-focus="slot-'+lastTargetSlot+'"]');if(slot&&!slot.disabled)slot.focus();else if(active)canvas.focus();
   }else if(previous){const next=[...section.querySelectorAll("[data-asc-focus]")].find(n=>n.dataset.ascFocus===previous&&!n.disabled&&!n.closest("[hidden]"));if(next)next.focus();else if(active&&!s.busy)canvas.focus()}
   if(s.abandon&&!wasAbandon)actions.querySelector('[data-asc-focus="keep"]')?.focus();
   wasAbandon=s.abandon;lastTargetSlot=s.target?.slot??null;
  }
  canvas.addEventListener("click",e=>{if(storeOverlay?.isOpen())return;const r=canvas.getBoundingClientRect(),p={x:Math.floor((e.clientX-r.left)*10/r.width),y:Math.floor((e.clientY-r.top)*10/r.height)};controller.point(p)});
  const keys={arrowleft:[-1,0],arrowup:[0,-1],arrowdown:[0,1],arrowright:[1,0],a:[-1,0],w:[0,-1],s:[0,1],d:[1,0],q:[-1,-1],e:[1,-1],z:[-1,1],c:[1,1]};
  canvas.addEventListener("keydown",e=>{
   if(storeOverlay?.isOpen())return;
   const key=e.key.toLowerCase(),s=controller.getState(),delta=keys[key];
   if(key==="escape"){e.preventDefault();controller.cancel();return}
   if(s.target){if(delta&&cursor){e.preventDefault();const points=s.target.options.map(position).filter(Boolean),i=points.findIndex(p=>p.x===cursor.x&&p.y===cursor.y);if(points.length){cursor=points[(i+(delta[0]+delta[1]>0?1:points.length-1))%points.length];canvas.setAttribute("aria-label","Target column "+(cursor.x+1)+", row "+(cursor.y+1)+". Enter to select.");draw()}}else if(key==="enter"&&cursor){e.preventDefault();controller.point(cursor)}return}
   if(delta){e.preventDefault();if(!e.repeat)move(...delta)}
   else if(["v","b","f"," "].includes(key)){e.preventDefault();if(!e.repeat)ability(({v:"wall",b:"freeze",f:"phase"," ":"time-start"})[key])}
  });
  canvas.addEventListener("keyup",e=>{if(!storeOverlay?.isOpen()&&e.key===" "&&controller.getState().run?.state.holdSpace){e.preventDefault();ability("time-end")}});
  const unsub=controller.subscribe(render),timer=setInterval(updateClock,250);
  if(shop)unsubscribeShop=shop.subscribe(s=>{const game=controller.getState();if(!s.busy&&s.status==="connected"&&game.status==="local_ready"&&!game.run?.active)void controller.refresh()});
  return Object.freeze({dispose(){unmounted=true;clearInterval(timer);unsub();unsubscribeShop?.();storeOverlay?.dispose();section.remove()}});
 }
 return Object.freeze({mount});
})();
