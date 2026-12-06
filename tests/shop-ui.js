"use strict";
// Test-only in-memory display adapter. Never a ledger or live integration.
(async()=>{
 const root=document.getElementById("root"),receipt=document.getElementById("receipt");
 const shop=OMMShop.createShop(),assert=(ok,name)=>{if(!ok)throw Error(name);checks.push(name)},checks=[];
 const v={balance:5000,inventory:{"repulsion-core":1,shockwave:2,snare:1},available:{"repulsion-core":1,shockwave:2,snare:1},activeRun:false,pending:null,catalogVersion:1};
 let spends=0,release;
 const adapter={access:()=>"connected",view:()=>structuredClone(v),purchase:q=>{spends++;return new Promise(r=>{release=()=>{v.balance-=q.total;v.inventory[q.rewardId]=(v.inventory[q.rewardId]||0)+q.quantity;v.available[q.rewardId]=(v.available[q.rewardId]||0)+q.quantity;r({outcome:"confirmed"})}})},checkPurchase:()=>({outcome:"unconfirmed"}),retryPurchase:()=>({outcome:"unconfirmed"})};
 const button=text=>[...root.querySelectorAll("button")].find(b=>b.textContent===text);
 const card=id=>root.querySelector('[data-shop-focus="buy-'+id+'"]').closest("article");
 const tick=()=>new Promise(r=>setTimeout(r,0));
 try{
  OMMShop.mountShop(root,shop);await shop.setAccess(adapter);
  assert(root.querySelectorAll("article").length===11,"all catalog cards");
  const theme=getComputedStyle(document.documentElement),store=root.querySelector(".omm-shop");
  assert(getComputedStyle(store).backgroundColor==="rgb(8, 11, 14)"&&theme.getPropertyValue("--bg").trim()==="#080b0e","canonical game background");
  assert(getComputedStyle(store).color==="rgb(234, 246, 255)"&&getComputedStyle(store).fontFamily===getComputedStyle(document.body).fontFamily,"canonical game text and typography");
  const brand=root.querySelector(".omm-shop-brand");
  assert(brand.classList.contains("hud-title")&&[...brand.children].map(n=>n.textContent).join(" ")==="ONE MORE MOVE"&&getComputedStyle(brand).fontWeight==="850","canonical HUD wordmark");
  const native=document.createElement("button");native.textContent="Reference";document.body.append(native);
  assert(getComputedStyle(button("Refresh")).backgroundImage===getComputedStyle(native).backgroundImage&&getComputedStyle(button("Refresh")).borderColor===getComputedStyle(native).borderColor,"canonical button treatment");native.remove();
  assert(getComputedStyle(root.querySelector(".omm-shop-balance")).fontFamily.includes("JetBrains Mono")&&getComputedStyle(root.querySelector(".omm-shop-price")).fontFamily===getComputedStyle(root.querySelector(".omm-shop-balance")).fontFamily,"canonical numeric font");
  assert(root.querySelector(".omm-shop-balance").textContent==="5,000 MC","authoritative balance");
  for(const width of [360,768,1200]){
   root.style.width=width+"px";const s=root.querySelector(".omm-shop");
   assert(s.scrollWidth<=s.clientWidth+1,"no horizontal overflow at "+width);
  }
  root.style.width="360px";
  assert([...root.querySelectorAll("button:not(:disabled)")].every(b=>b.getBoundingClientRect().height>=44),"44px touch controls");
  button("Equipment").click();assert(root.querySelectorAll("article").length===5,"equipment filter");assert(card("repulsion-core").querySelector("button").disabled,"owned equipment cannot repurchase");
  button("Consumables").click();assert(root.querySelectorAll("article").length===6,"consumable filter");
  const qty=card("shockwave").querySelector("input");qty.value="2";card("shockwave").querySelector("button").click();
  assert(root.querySelector(".omm-shop-confirm").textContent.includes("700 MC"),"quantity and total preview");
  assert(root.querySelector(".omm-shop-confirm").textContent.includes("4,300 MC"),"post-purchase balance preview");
  assert(document.activeElement.textContent==="Cancel","safe confirmation focus");
  button("Cancel").click();assert(spends===0,"cancel does not spend");assert(document.activeElement.getAttribute("data-shop-focus")==="buy-shockwave","focus restored on cancellation");
  card("shockwave").querySelector("button").click();button("Confirm purchase").click();await tick();
  assert(spends===1&&shop.getState().busy,"explicit confirmation dispatches once");
  assert([...root.querySelectorAll(".omm-shop-item button")].every(b=>b.disabled),"no duplicate click while busy");release();await tick();
  assert(shop.getState().balance===4650,"post-purchase authoritative refresh");
  button("My inventory").click();assert(root.querySelectorAll("article").length===3,"owned inventory filter");
  const equip=root.querySelector('[data-shop-focus="equip"]');equip.value="repulsion-core";equip.dispatchEvent(new Event("change"));
  let slot=root.querySelector('[data-shop-focus="slot-0"]');slot.value="shockwave";slot.dispatchEvent(new Event("change"));
  assert(shop.getState().loadout.consumables.length===0&&root.querySelector('[role="status"][aria-live="polite"]').textContent.includes("distinct"),"duplicate capability explanation");
  slot=root.querySelector('[data-shop-focus="slot-0"]');slot.value="snare";slot.dispatchEvent(new Event("change"));assert(shop.getState().loadout.consumables[0]==="snare","valid loadout");
  v.activeRun=true;v.available.shockwave=2;await shop.refresh();assert(root.textContent.includes("Reserved 1")&&root.textContent.includes("Resume or finish"),"active reservation and run notice");
  v.pending={rewardId:"snare",quantity:1,catalogVersion:1,total:300};await shop.refresh();assert(!root.querySelector(".omm-shop-pending").hidden,"pending purchase recovery visible");
  button("All rewards").click();assert([...root.querySelectorAll(".omm-shop-item button")].every(b=>b.disabled),"pending disables purchases");
  await shop.setAccess(null);assert(root.querySelector(".omm-shop-balance").textContent==="—"&&root.querySelectorAll("article").length===0,"logout clears private state");
  receipt.textContent="PASS "+checks.length+" browser checks: "+checks.join("; ");
  receipt.dataset.result="pass";
 }catch(e){receipt.textContent="FAIL "+e.message;receipt.dataset.result="fail"}
})();
