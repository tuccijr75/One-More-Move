"use strict";
// Composition at the existing game entry point. No identity lookup, bearer,
// inventory grant, fixture initialization, or settlement authority here.
// ONB/RWD will provide the already bound local and shop handles. In their
// absence the menu fails closed while ordinary Classic remains available.
const OMMRewardEntry=(()=>{
 const exact=(x,keys)=>x&&typeof x==="object"&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
 const has=(x,keys)=>x&&keys.every(k=>typeof x[k]==="function");
 function create(){
  const root=document.getElementById("omm-reward-host"),enterButton=document.getElementById("omm-open-ascension"),storeButton=document.getElementById("omm-open-rewards"),notice=document.getElementById("omm-reward-status");
  // Keep original nodes and their already-bound event handlers. Reinsert the
  // same objects; do not boot Classic again or reuse its IDs concurrently.
  const classic=[document.getElementById("hud"),document.querySelector("main.game-shell"),document.getElementById("settings")];
  if(!root||!enterButton||!storeButton||!notice||classic.some(n=>!n))throw Error("REWARD_ENTRY_LAYOUT");
  const anchors=classic.map(n=>{const anchor=document.createComment("omm-classic");n.before(anchor);return anchor});
  const game=OMMAscension.createAscension(),shop=OMMShop.createShop();
  let access=null,view=null,overlay=null,mode=false,disposed=false,generation=0,switching=false,syncing=false,syncAgain=null,unsubscribeReturn=null;
  const report=text=>{notice.textContent=text;notice.hidden=!text};
  const state=()=>window.__ommGetState?.();
  const modal=()=>!!document.querySelector("dialog[open]");
  function boundary(){
   if(mode||modal()||!classic[2].classList.contains("hidden")||document.querySelector('.weekly-launcher[data-omm-starting="true"]'))return false;
   const s=state();
   // Explicit mode selection from an untouched unranked board or a finished
   // run. Never pause, abandon or reset an in-progress Classic/ranked run.
   return !!s&&(s.gameOver===true||(!s.weekly&&s.turns===0&&s.stage===1&&!s.inputLocked&&!s.holdSpace&&!s.wallIgnoreArmed&&!s.freezeNext&&!s.phaseArmed&&!s.phaseUsed));
  }
  function mountClassicStore(){overlay=OMMShop.mountOverlay(document.body,shop)}
  mountClassicStore();
  function restore(){
   if(!mode)return;
   unsubscribeReturn?.();unsubscribeReturn=null;view?.dispose();view=null;root.replaceChildren();root.hidden=true;
   classic.forEach((n,i)=>anchors[i].after(n));mode=false;
   mountClassicStore();report("");enterButton.focus();
  }
  function leave(){if(game.getState().busy||modal())return false;shop.cancel();restore();return true}
  async function enter(){
   if(disposed||switching||mode)return false;
   if(!access?.local){report("Reward account not connected. Classic play is available.");return false}
   if(!boundary()){report("Finish the current run before switching to Ascension.");return false}
   switching=true;const g=generation;
   try{
    const ready=await game.refresh();if(g!==generation||disposed)return false;
    if(!ready){report("Saved reward state is unavailable. Classic play is available.");return false}
    if(!boundary()){report("Finish the current run before switching to Ascension.");return false}
    if(game.getState().status!=="local_ready"){report("Saved reward state is unavailable.");return false}
    shop.cancel();overlay.dispose();overlay=null;
    classic.forEach(n=>n.remove());mode=true;root.hidden=false;
    view=OMMAscensionView.mount(root,game,{shop});
    const back=document.createElement("button");back.type="button";back.className="omm-return-classic";back.textContent="Return to Classic";back.addEventListener("click",leave);root.prepend(back);unsubscribeReturn=game.subscribe(s=>{back.disabled=s.busy});
    const active=game.getState().run?.active;const focus=active?root.querySelector("canvas"):root.querySelector('[data-asc-focus="start"]');
    (focus||back).focus();return true
   }catch(e){restore();report("Ascension could not be opened. Saved progress is preserved.");return false}
   finally{switching=false}
  }
  function openStore(){
   if(disposed||mode||switching||modal()||!classic[2].classList.contains("hidden")||document.querySelector('.weekly-launcher[data-omm-starting="true"]'))return false;
   if(state()?.holdSpace&&!state()?.gameOver){report("Release Time Freeze before opening the Reward Store.");return false}
   // A modal blocks input, not the canonical clock; no ranked pause or
   // movement is added. The board and loadout remain mounted.
   return overlay.open(storeButton)
  }
  const onEnter=()=>void enter(),onStore=()=>openStore();
  enterButton.addEventListener("click",onEnter);storeButton.addEventListener("click",onStore);
  // Classic has global window keyboard listeners; consume bubbling Ascension
  // keys at its own root and fence keys targeted outside it. Native dialogs
  // keep their own keyboard/focus semantics (Tab/Enter/Escape).
  function stopBubble(e){if(mode||e.currentTarget===enterButton||e.currentTarget===storeButton)e.stopPropagation()}
  function fence(e){
   if(mode&&!root.contains(e.target instanceof Node?e.target:null)){e.stopImmediatePropagation();e.preventDefault()}
   else if(!mode&&overlay?.isOpen()&&!e.target?.closest?.(".omm-shop-dialog")){e.stopImmediatePropagation();e.preventDefault()}
  }
  for(const n of ["keydown","keyup"]){root.addEventListener(n,stopBubble);enterButton.addEventListener(n,stopBubble);storeButton.addEventListener(n,stopBubble);window.addEventListener(n,fence,true)}
  // The only existing native weekly start writer advertises its in-flight
  // state. Defense in depth: preserve an unexpected already-issued ranked
  // attempt by restoring Classic before the canonical window listener runs.
  function weeklyStart(){if(mode){restore();report("")}}
  window.addEventListener("omm:weekly-start",weeklyStart,true);
  async function sync(value){
   if(disposed||!access)return;
   const g=generation,b=access;
   // The local controller never waits for purchase recovery or upstream auth.
   void game.connection(value);
   if(syncing){syncAgain=value;return}
   syncing=true;
   try{
    if(b.shop?.setConnected)await b.shop.setConnected(value);
    if(disposed||generation!==g)return;
    await shop.refresh();
    if(value&&generation===g&&!disposed)void game.refresh()
   }catch{if(generation===g&&!disposed)void shop.refresh()}
   finally{syncing=false;if(syncAgain!==null&&!disposed){const value=syncAgain;syncAgain=null;void sync(value)}}
  }
  const online=()=>void sync(true),offline=()=>void sync(false);
  window.addEventListener("online",online);window.addEventListener("offline",offline);
  function bind(next){
   if(disposed)throw Error("REWARD_ENTRY_DISPOSED");
   if(next!==null&&(!exact(next,["local","shop"])||next.local!==null&&!has(next.local,["view","start","command"])||next.shop!==null&&!has(next.shop,["access","view","purchase","checkPurchase","retryPurchase"])))throw TypeError("Bound reward handles required");
   // Identity changes are host-owned. Fence old async projections and detach
   // the old view; credential/network changes alone use sync(), not bind().
   generation++;syncAgain=null;
   if(mode)restore();else overlay?.close();
   access=next;
   const localReady=game.setAccess(next?.local?{local:next.local}:null);
   void shop.setAccess(next?.shop??null);
   report("");return localReady
  }
  enterButton.disabled=storeButton.disabled=false;
  return Object.freeze({bind,dispose(){
   if(disposed)return;generation++;disposed=true;syncAgain=null;restore();overlay?.dispose();overlay=null;
   game.dispose();shop.dispose();enterButton.disabled=storeButton.disabled=true;
   enterButton.removeEventListener("click",onEnter);storeButton.removeEventListener("click",onStore);
   for(const n of ["keydown","keyup"]){root.removeEventListener(n,stopBubble);enterButton.removeEventListener(n,stopBubble);storeButton.removeEventListener(n,stopBubble);window.removeEventListener(n,fence,true)}
   window.removeEventListener("omm:weekly-start",weeklyStart,true);window.removeEventListener("online",online);window.removeEventListener("offline",offline);
   anchors.forEach(n=>n.remove());
  }})
 }
 // The web distribution contains rewards/ at its own root. Electron's exact
 // app/index.html is next to the source-owned sibling rewards directory.
 // Fixed paths only; no user/remote-supplied scripts or dynamic code.
 function load(){
  const base=new URL(location.protocol==="file:"&&new URL(".",location.href).pathname.endsWith("/app/")?"../rewards/":"rewards/",location.href);
  const script=name=>new Promise((resolve,reject)=>{const n=document.createElement("script");n.src=new URL(name,base);n.onload=resolve;n.onerror=reject;document.head.append(n)});
  const css=name=>new Promise((resolve,reject)=>{const n=document.createElement("link");n.rel="stylesheet";n.href=new URL(name,base);n.onload=resolve;n.onerror=reject;document.head.append(n)});
  return Promise.all([css("ui/shop.css"),css("ui/ascension.css"),script("ui/shop.js"),script("ui/ascension.js")]).then(()=>script("ui/ascension-view.js")).then(create)
 }
 return Object.freeze({load});
})();
const OMMRewardHost=OMMRewardEntry.load().catch(()=>{
 const notice=document.getElementById("omm-reward-status");if(notice){notice.textContent="Reward interface unavailable. Classic play is available.";notice.hidden=false}
 return null
});

// Web-only static shell cache. Failure to install never blocks ordinary play.
if(location.protocol!=="file:"&&window.isSecureContext&&"serviceWorker" in navigator){
 navigator.serviceWorker.register(new URL("sw.js",location.href),{scope:"./",updateViaCache:"none"}).catch(()=>{});
}
