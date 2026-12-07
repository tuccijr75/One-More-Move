"use strict";
// Synthetic browser adapter; the real account purchase contract is tested in Node.
(async()=>{
 const root=document.getElementById("root"),receipt=document.getElementById("receipt"),checks=[],F=ASCENSION_FIXTURE;
 const assert=(v,n)=>{if(!v)throw Error(n);checks.push(n)},tick=()=>new Promise(r=>setTimeout(r,0));
 let commands=0,purchases=0,release,view={balance:2000,inventory:{...F.inventory},available:{[F.loadout.equipment]:1},activeRun:true,pending:null,catalogVersion:1};
 const current={run:F.initial,timing:{elapsedMs:0,catalogCooldownMs:0,focusCooldownMs:0,chargedThisTurn:false,fixtureLimitReached:false}};
 const shop=OMMShop.createShop(),ui=OMMAscension.createAscension({now:()=>0});
 const shopAdapter={access:()=>"connected",view:()=>structuredClone(view),purchase:q=>{purchases++;return new Promise(r=>release=()=>{view.balance-=q.total;view.inventory[q.rewardId]=(view.inventory[q.rewardId]||0)+q.quantity;view.available[q.rewardId]=(view.available[q.rewardId]||0)+q.quantity;r({outcome:"confirmed"})})},checkPurchase:()=>({outcome:"none"}),retryPurchase:()=>({outcome:"none"})};
 const mount=OMMAscensionView.mount(root,ui,{shop,seed:()=>777});
 const runAdapter={start:()=>{throw Error("unexpected start")},command:()=>{commands++;throw Error("unexpected gameplay command")},setConnected:()=>({outcome:"none",current})};
 try{
  await shop.setAccess(shopAdapter);await ui.setAccess({shop:shopAdapter,run:runAdapter});
  const r=ui.getState().run,canvas=root.querySelector("canvas"),dialog=root.querySelector("dialog"),open=root.querySelector('[data-asc-focus="store"]'),close=dialog.querySelector(".omm-shop-dialog-bar button");
  const buy=()=>dialog.querySelector('[data-shop-focus="buy-snare"]'),confirm=()=>dialog.querySelector('[data-shop-focus="confirm"]');
  assert(!dialog.open&&canvas.isConnected,"board mounted with closed store");
  open.click();await tick();assert(dialog.open&&dialog.matches(":modal"),"in-game native modal");
  assert(document.activeElement===close,"initial close focus");
  assert(root.querySelector("canvas")===canvas&&ui.getState().run===r,"same board and run");
  assert(dialog.querySelectorAll("article").length===11,"existing complete catalog reused");
  assert(dialog.querySelector(".omm-shop-balance").textContent==="2,000 MC","verified wallet");
  assert(close.getBoundingClientRect().height>=44&&dialog.scrollWidth<=dialog.clientWidth+1,"close and scrollable layout");
  if(new URLSearchParams(location.search).get("preview")==="store"){receipt.hidden=true;document.body.dataset.result="preview";return}
  canvas.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowRight",bubbles:true}));canvas.dispatchEvent(new MouseEvent("click",{clientX:150,clientY:150,bubbles:true}));assert(commands===0,"board input blocked while modal");
  buy().click();assert(confirm()&&purchases===0,"purchase review only");
  dialog.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}));await tick();assert(!dialog.open&&shop.getState().quote===null&&purchases===0,"Escape closes and cancels unsubmitted quote");
  assert(document.activeElement===open,"focus restored");
  open.click();await tick();buy().click();confirm().click();await tick();assert(shop.getState().busy&&purchases===1,"one pending purchase");
  close.click();await tick();assert(!dialog.open&&shop.getState().busy,"close allowed while purchase in flight");
  assert(ui.getState().run===r&&canvas.isConnected&&commands===0,"purchase does not interrupt current run");
  release();await tick();assert(shop.getState().balance===1700&&shop.getState().items.find(i=>i.id==="snare").available===1,"purchase completion while closed");
  open.click();await tick();assert(dialog.querySelector(".omm-shop-balance").textContent==="1,700 MC"&&purchases===1,"reopen shows updated wallet without duplicate debit");
  const inventory=[...dialog.querySelectorAll("button")].find(b=>b.textContent==="My inventory");inventory.click();assert(dialog.querySelector(".omm-shop-draft").textContent.includes("Resume or finish the active run"),"active loadout remains fixed");
  close.click();await tick();assert(ui.getState().run===r&&JSON.stringify(ui.getState().run.slots)===JSON.stringify(F.initial.slots),"same active charges and revision after return");
  receipt.textContent="PASS "+checks.length+" / "+checks.length+" — "+checks.join("; ");document.body.dataset.result="pass";
 }catch(e){receipt.textContent="FAIL "+checks.length+" — "+e.message;document.body.dataset.result="fail"}
 finally{if(document.body.dataset.result!=="preview"){mount.dispose();ui.dispose();shop.dispose()}}
})();
