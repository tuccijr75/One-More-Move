"use strict";
// Browser-compatible isolated component, injected authenticated adapter.
// No token, account identifier, operation ID or mutable ledger in UI state.
const OMMShop=(()=>{
 const domain=typeof module!=="undefined"&&module.exports?require("../../app/rewards.js"):OMMRewards;
 const {catalog,CATALOG_VERSION,createRun}=domain;
 const descriptions=Object.freeze({
 demolition:"Remove a wall.",barricade:"Place a wall while preserving connected floor.",snare:"Trap an enemy entering the marked tile; stuns for three turns. Cannot prevent lethal contact.",
 shockwave:"Push adjacent enemies outward into legal free tiles.",transposition:"Swap positions with an enemy two tiles away.", "portal-shift":"Enter an available portal without an enemy turn.",
 "relocate-wall":"Move an existing wall to a legal tile.",anchor:"Mark your tile for free; spend a charge to return. Marks expire on stage change.",
 "relocate-portal":"Move the portal to a legal tile at least three path steps away.",dominion:"Reposition enemies into a legal formation in the selected direction."
 });
 const validInt=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
 const own=(o,k)=>Object.hasOwn(o,k)?o[k]:0;
 const loadout=()=>Object.freeze({equipment:null,consumables:Object.freeze([])});
 const empty=(status="disconnected",busy=false)=>Object.freeze({status,busy,balance:null,items:Object.freeze([]),pending:null,quote:null,loadout:loadout(),activeRun:false,notice:null});
 const statuses=["connected","disconnected","reauthentication_required","unavailable","held"];
 function viewModel(v){
  if(!v||!validInt(v.balance,0,1000000000)||v.catalogVersion!==CATALOG_VERSION||typeof v.activeRun!=="boolean")throw Error("INVALID_VIEW");
  for(const map of [v.inventory,v.available]){
   if(!map||typeof map!=="object"||Array.isArray(map))throw Error("INVALID_INVENTORY");
   for(const [id,n] of Object.entries(map))if(!Object.hasOwn(catalog,id)||!validInt(n,1,catalog[id].kind==="equipment"?1:10000))throw Error("INVALID_INVENTORY");
  }
  const items=Object.freeze(Object.values(catalog).map(item=>{
   const owned=own(v.inventory,item.id),available=own(v.available,item.id);
   if(available>owned||(item.kind==="equipment"&&available!==owned))throw Error("INVALID_RESERVATION");
   return Object.freeze({...item,owned,available,reserved:owned-available,description:descriptions[item.effect]});
  }));
  let pending=null;
  if(v.pending!==null){
   const p=v.pending;
   if(!p||!Object.hasOwn(catalog,p.rewardId)||!validInt(p.quantity,1,100)||!validInt(p.catalogVersion,1,Number.MAX_SAFE_INTEGER)||!validInt(p.total,1,1000000000))throw Error("INVALID_PENDING");
   pending=Object.freeze({rewardId:p.rewardId,quantity:p.quantity,catalogVersion:p.catalogVersion,total:p.total});
  }
  return {balance:v.balance,items,activeRun:v.activeRun,pending};
 }
 function createShop(){
  let adapter=null,generation=0,state=empty(),disposed=false;
  const listeners=new Set();
  function publish(s){state=Object.freeze(s);for(const fn of [...listeners])try{fn(state)}catch{}}
  function current(g){return !disposed&&g===generation}
  function choose(l,items,active,pending){
   if(active||pending)return loadout();
   const inventory=Object.fromEntries(items.filter(i=>i.available>0).map(i=>[i.id,i.available]));
   const result=createRun({mode:"ASCENSION",runId:1,loadout:l,inventory}); // validation only, not an allocated run ID
   return result.ok?Object.freeze({equipment:l.equipment,consumables:Object.freeze([...l.consumables])}):null;
  }
  async function work(action=null){
   if(disposed||!adapter||state.busy)return false;
   const g=generation,bound=adapter,previous=state.loadout;
   publish({...state,busy:true,quote:null,notice:null});
   try{
    const status=await bound.access();if(!current(g))return false;
    if(!statuses.includes(status))throw Error("INVALID_ACCESS");
    if(status!=="connected"){publish(empty(status));return false}
    let notice=null;
    if(action){
     const r=await action(bound);if(!current(g))return false;
     if(!r||!["confirmed","unconfirmed","none","rejected"].includes(r.outcome))throw Error("INVALID_RECEIPT");
     notice=r.outcome==="rejected"?(["INSUFFICIENT_CREDITS","ALREADY_OWNED","INVENTORY_LIMIT","CATALOG_VERSION","EQUIPMENT_QUANTITY","UNKNOWN_REWARD","BAD_PURCHASE"].includes(r.reason)?r.reason:"PURCHASE_REJECTED"):r.outcome;
    }
    const v=viewModel(await bound.view());if(!current(g))return false;
    publish({...empty("connected"),...v,loadout:choose(previous,v.items,v.activeRun,v.pending)||loadout(),notice});return true;
   }catch(e){if(current(g))publish({...empty(e?.code==="SESSION_UNAVAILABLE"?"reauthentication_required":"unavailable"),notice:"CHECK_PURCHASE"});return false}
  }
  function setAccess(next){
   if(disposed)return Promise.resolve(false);
   if(next!==null&&!["access","view","purchase","checkPurchase","retryPurchase"].every(k=>typeof next?.[k]==="function"))throw TypeError("Shop adapter");
   generation++;adapter=next;publish(empty(next?"unavailable":"disconnected"));return next?work():Promise.resolve(false);
  }
  function quote(id,quantity=1){
   if(state.status!=="connected"||state.busy||state.pending)return false;
   const item=state.items.find(i=>i.id===id);
   if(!item||!validInt(quantity,1,100)||item.kind==="equipment"&&(item.owned||quantity!==1)||item.owned+quantity>10000||item.price*quantity>state.balance)return false;
   publish({...state,quote:Object.freeze({rewardId:id,quantity,catalogVersion:CATALOG_VERSION,total:item.price*quantity}),notice:null});return true;
  }
  function select(equipment,consumables){
   if(state.status!=="connected"||state.busy||state.activeRun||state.pending||!Array.isArray(consumables))return false;
   const draft=choose({equipment,consumables},state.items,false,null);
   if(!draft){publish({...state,notice:"LOADOUT_CONFLICT"});return false}
   publish({...state,loadout:draft,notice:null});return true;
  }
  return Object.freeze({getState:()=>state,subscribe(fn){listeners.add(fn);fn(state);return()=>listeners.delete(fn)},setAccess,refresh:()=>work(),quote,
   cancel(){if(!state.busy)publish({...state,quote:null})},
   confirm(){const q=state.quote;return q?work(a=>a.purchase(q)):Promise.resolve(false)},
   checkPurchase(){return state.pending?work(a=>a.checkPurchase()):Promise.resolve(false)},
   retryPurchase(){return state.pending?work(a=>a.retryPurchase()):Promise.resolve(false)},
   select,dispose(){disposed=true;generation++;adapter=null;state=empty();listeners.clear()}});
 }
 const notices={confirmed:"Purchase complete. Balance and inventory refreshed.",unconfirmed:"No receipt yet. Check again or retry the same purchase.",none:"No pending purchase remains.",INSUFFICIENT_CREDITS:"Not enough Move Credits. Balance refreshed.",ALREADY_OWNED:"Equipment already owned.",INVENTORY_LIMIT:"Inventory limit reached.",CATALOG_VERSION:"Catalog changed. Review the current price.",PURCHASE_REJECTED:"Purchase rejected. Review the updated shop.",EQUIPMENT_QUANTITY:"Equipment quantity must be one.",UNKNOWN_REWARD:"Item unavailable.",BAD_PURCHASE:"Purchase request rejected.",LOADOUT_CONFLICT:"Choose distinct abilities and at most one portal reward.",CHECK_PURCHASE:"Connection interrupted. Refresh to check pending purchases."};
 function mountShop(root,controller){
  const doc=root.ownerDocument,fmt=n=>n.toLocaleString("en-US");
  const el=(tag,text,cls)=>{const n=doc.createElement(tag);if(text!==null&&text!==undefined)n.textContent=text;if(cls)n.className=cls;return n};
  const button=(text,fn)=>{const n=el("button",text);n.type="button";n.addEventListener("click",fn);return n};
  const section=el("section",null,"omm-shop"),header=el("header"),h=el("h2","Reward Store"),balance=el("p","—","omm-shop-balance"),status=el("p"),notice=el("p");
  status.setAttribute("role","status");notice.setAttribute("role","status");notice.setAttribute("aria-live","polite");
  const nav=el("div",null,"omm-shop-actions"),list=el("div",null,"omm-shop-grid"),confirm=el("section",null,"omm-shop-confirm"),pending=el("section",null,"omm-shop-pending"),draft=el("section",null,"omm-shop-draft");
  let tab="all",s=controller.getState(),lastQuote=null,returnFocus=null;
  const filters=[["all","All rewards"],["equipment","Equipment"],["consumable","Consumables"],["inventory","My inventory"]];
  const tabs=filters.map(([id,label])=>{const b=button(label,()=>{tab=id;controller.cancel();render(controller.getState());b.focus()});b.setAttribute("aria-pressed","false");nav.append(b);return [id,b]});
  const refresh=button("Refresh",()=>controller.refresh());nav.append(refresh);
  // Reuse the game HUD wordmark and canonical app/style.css tokens.
  const masthead=el("div",null,"omm-shop-masthead"),brand=el("div",null,"hud-title omm-shop-brand");
  brand.append(el("span","ONE MORE"),el("span","MOVE"));
  masthead.append(brand,h,balance);header.append(masthead,status,notice);section.append(header,nav,confirm,pending,draft,list);root.replaceChildren(section);
  function render(next){
   s=next;const focused=doc.activeElement,focusKey=focused?.getAttribute?.("data-shop-focus");
   section.setAttribute("aria-busy",String(s.busy));balance.textContent=s.balance===null?"—":fmt(s.balance)+" MC";
   status.textContent=s.busy?"Working…":s.status==="connected"?"Ascension rewards · Earned Move Credits only":s.status==="held"?"Reward access restricted":s.status==="disconnected"?"Connect through account settings.":s.status==="reauthentication_required"?"Renew your session in account settings.":"Shop unavailable. Refresh to reconnect.";
   notice.textContent=notices[s.notice]||"";refresh.disabled=s.busy||s.status==="disconnected"||s.status==="held";
   for(const [id,b] of tabs){b.setAttribute("aria-pressed",String(tab===id));b.disabled=s.busy}
   list.replaceChildren();confirm.replaceChildren();pending.replaceChildren();draft.replaceChildren();confirm.hidden=!s.quote;pending.hidden=!s.pending;draft.hidden=s.status!=="connected"||tab!=="inventory";
   if(s.quote){const q=s.quote,item=catalog[q.rewardId];confirm.append(el("h3","Confirm purchase"),el("p",item.name+" × "+q.quantity+" · "+fmt(q.total)+" MC"),el("p","Balance after purchase: "+fmt(s.balance-q.total)+" MC · Catalog v"+q.catalogVersion));
    const yes=button("Confirm purchase",()=>controller.confirm()),no=button("Cancel",()=>controller.cancel());yes.disabled=no.disabled=s.busy;yes.setAttribute("data-shop-focus","confirm");no.setAttribute("data-shop-focus","cancel");confirm.append(yes,no);
    if(lastQuote!==q){returnFocus="buy-"+q.rewardId;no.focus()}
   }
   lastQuote=s.quote;
   if(s.pending){const p=s.pending;pending.append(el("h3","Purchase pending"),el("p",catalog[p.rewardId].name+" × "+p.quantity+" · "+fmt(p.total)+" MC"),el("p","No new purchase until this one is resolved."));
    const check=button("Check receipt",()=>controller.checkPurchase()),retry=button("Retry same purchase",()=>controller.retryPurchase());check.disabled=retry.disabled=s.busy;pending.append(check,retry);}
   const items=s.items.filter(i=>tab==="all"||tab===i.kind||tab==="inventory"&&i.owned>0);
   if(s.status==="connected"&&!items.length)list.append(el("p",tab==="inventory"?"No owned rewards yet. Browse the shop to find items.":"No items."));
   for(const i of items){
    const card=el("article",null,"omm-shop-item");card.append(el("h3",i.name),el("p",i.kind==="equipment"?"Permanent equipment · "+i.uses+" charge"+(i.uses===1?"":"s")+" per run":"Consumable · one use"),el("p",i.description),el("p",fmt(i.price)+" MC","omm-shop-price"),el("p","Owned "+i.owned+" · Available "+i.available+(i.reserved?" · Reserved "+i.reserved:"")));
    const owned=i.kind==="equipment"&&i.owned>0,cap=owned?0:Math.min(i.kind==="equipment"?1:100,10000-i.owned,Math.floor(s.balance/i.price));
    const label=el("label","Quantity "),qty=el("input");qty.type="number";qty.min="1";qty.max=String(Math.max(1,cap));qty.step="1";qty.value="1";qty.disabled=s.busy||!!s.pending||cap<1||i.kind==="equipment";qty.setAttribute("aria-label","Quantity for "+i.name);qty.addEventListener("input",()=>qty.setCustomValidity(""));label.append(qty);
    const buy=button(owned?"Owned":cap<1?"Unavailable":"Review purchase",()=>{if(!controller.quote(i.id,Number(qty.value))){qty.setCustomValidity?.("Choose an affordable whole quantity.");qty.reportValidity?.()}});
    buy.setAttribute("data-shop-focus","buy-"+i.id);buy.disabled=s.busy||!!s.pending||!!s.quote||cap<1;
    if(!owned&&cap<1)card.append(el("p",i.owned>=10000?"Inventory full":"Need "+fmt(Math.max(0,i.price-s.balance))+" more MC"));
    if(tab!=="inventory"){if(i.kind==="consumable")card.append(label);card.append(buy)}
    list.append(card);
   }
   draft.append(el("h3","Next Ascension loadout"),el("p",s.activeRun?"Resume or finish the active run before preparing another.":s.pending?"Resolve the pending purchase first.":"Choose up to one equipment and two distinct consumables. Selection is not a reservation."));
   if(!s.activeRun&&!s.pending&&s.status==="connected"){
    const select=(label,kind,value,fn,key)=>{
     const l=el("label",label+" "),n=el("select");n.setAttribute("data-shop-focus",key);const none=el("option","Empty");none.value="";n.append(none);
     for(const item of s.items.filter(i=>i.kind===kind&&i.available>0)){const o=el("option",item.name+" ("+item.available+" available)");o.value=item.id;n.append(o)}
     n.value=value||"";n.disabled=s.busy||!!s.quote;n.addEventListener("change",()=>{if(!fn(n.value||null))render(controller.getState())});l.append(n);draft.append(l);
    };
    select("Equipment","equipment",s.loadout.equipment,v=>controller.select(v,s.loadout.consumables),"equip");
    for(let i=0;i<2;i++)select("Consumable "+(i+1),"consumable",s.loadout.consumables[i],v=>{const a=[s.loadout.consumables[0]||null,s.loadout.consumables[1]||null];a[i]=v;return controller.select(s.loadout.equipment,a.filter(Boolean))},"slot-"+i);
   }
   if(!s.quote&&!s.busy&&(returnFocus||focusKey)){const key=returnFocus||focusKey;const target=[...section.querySelectorAll("[data-shop-focus]")].find(n=>n.getAttribute("data-shop-focus")===key&&!n.disabled);if(target)target.focus();else if(returnFocus&&!refresh.disabled)refresh.focus();returnFocus=null}
  }
  const unsub=controller.subscribe(render);return ()=>{unsub();root.replaceChildren()};
 }
 // A single host-owned dialog reuses the existing shop controller and UI.
 // The caller owns its session lifetime; closing never cancels a committed
 // purchase or clears a durable pending receipt.
 function mountOverlay(root,controller,{onClose=()=>{}}={}){
  const doc=root.ownerDocument,dialog=doc.createElement("dialog"),bar=doc.createElement("header"),close=doc.createElement("button"),body=doc.createElement("div");
  dialog.className="omm-shop-dialog";dialog.setAttribute("aria-label","Reward Store");
  bar.className="omm-shop-dialog-bar";close.type="button";close.textContent="Return to game";close.setAttribute("autofocus","");
  bar.append(close);dialog.append(bar,body);root.append(dialog);
  const unmount=mountShop(body,controller);let disposed=false,opener=null;
  function dismiss(){if(dialog.open)dialog.close()}
  close.addEventListener("click",dismiss);
  dialog.addEventListener("cancel",e=>{e.preventDefault();dismiss()});
  dialog.addEventListener("keydown",e=>{e.stopPropagation();if(e.key==="Escape"){e.preventDefault();dismiss()}});
  dialog.addEventListener("keyup",e=>e.stopPropagation());
  dialog.addEventListener("close",()=>{
   if(disposed||dialog.open)return;
   controller.cancel(); // Only an unsubmitted quote; pending work is retained.
   if(opener?.isConnected)opener.focus();
   onClose();
  });
  return Object.freeze({open(trigger){
   if(disposed||dialog.open)return false;
   opener=trigger??doc.activeElement;dialog.showModal();close.focus();
   void controller.refresh();return true;
  },close:dismiss,isOpen:()=>dialog.open,dispose(){
   if(disposed)return;disposed=true;dismiss();unmount();dialog.remove();opener=null;
  }});
 }
 return Object.freeze({createShop,mountShop,mountOverlay});
})();
if(typeof module!=="undefined"&&module.exports)module.exports=OMMShop;
