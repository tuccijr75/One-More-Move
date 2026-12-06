"use strict";
// Isolated presentation/controller; no network, storage, authentication or
// ledger mutation. The caller supplies a new immutable session-bound adapter
// on every identity/session change, including logout and reconnection.
const OMMWallet = (() => {
  const statuses = ["connected","disconnected","reauthentication_required","unavailable","held"];
  const int = (n,min,max=Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(n) && n>=min && n<=max;
  const opOK = x => typeof x==="string" && /^op-[a-z0-9-]{1,80}$/.test(x);
  const fail = () => {throw new Error("INVALID_WALLET_RESPONSE")};
  function row(r,after) {
    if(!r || !int(r.sequence,after+1) || !int(r.balanceAfter,0,1000000000) ||
      !Number.isSafeInteger(r.delta) || !int(r.quantity,0,100) ||
      !(r.kind==="grant" && r.delta>0 && r.quantity===0 && r.rewardId===null ||
        r.kind==="purchase" && r.delta<0 && r.quantity>0 && typeof r.rewardId==="string" &&
        /^[a-z0-9-]{1,64}$/.test(r.rewardId))) fail();
    // Never expose operation IDs, award references or raw response fields.
    return Object.freeze({sequence:r.sequence,kind:r.kind,delta:r.delta,
      balanceAfter:r.balanceAfter,rewardId:r.rewardId,quantity:r.quantity});
  }
  function initial(status="disconnected",busy=false) {
    return Object.freeze({status,busy,balance:null,rows:Object.freeze([]),after:0,
      nextAfter:null,recovery:null});
  }
  function createWallet({pageSize=25}={}) {
    if(!int(pageSize,1,100)) throw new RangeError("Page size");
    let adapter=null,generation=0,state=initial(),disposed=false;
    const listeners=new Set();
    function publish(s) {
      state=Object.freeze(s);
      for(const listener of [...listeners]) {try{listener(state)}catch{/* view failure cannot mutate authority */}}
    }
    const current=g=>!disposed && g===generation;
    function failure(e,g) {
      if(current(g)) publish(initial(e?.code==="SESSION_UNAVAILABLE"?"reauthentication_required":"unavailable"));
    }
    async function load(after=0,recoverId=null) {
      if(disposed || !adapter || state.busy) return false;
      const g=generation, bound=adapter;
      publish(initial("unavailable",true));
      try {
        const status=await bound.access();
        if(!current(g)) return false;
        if(!statuses.includes(status)) fail();
        if(status!=="connected"){publish(initial(status));return false}
        let recovery=null;
        if(recoverId!==null){
          const receipt=await bound.recoverPurchase(recoverId);
          if(!current(g)) return false;
          if(receipt===null) recovery="unconfirmed";
          else {
            if(receipt.operationId!==recoverId || receipt.kind!=="purchase") fail();
            row(receipt,0);recovery="confirmed";
          }
        }
        const wallet=await bound.wallet();
        if(!current(g)) return false;
        if(!wallet || !int(wallet.balance,0,1000000000)) fail();
        const raw=await bound.history({after,limit:pageSize});
        if(!current(g)) return false;
        if(!Array.isArray(raw)||raw.length>pageSize) fail();
        let cursor=after;
        const rows=Object.freeze(raw.map(r=>{const v=row(r,cursor);cursor=v.sequence;return v}));
        publish({status:"connected",busy:false,balance:wallet.balance,rows,after,
          nextAfter:rows.length===pageSize?cursor:null,recovery});
        return true;
      } catch(e){failure(e,g);return false}
    }
    function setAccess(next) {
      if(disposed) return Promise.resolve(false);
      if(next!==null && !["access","wallet","history","recoverPurchase"].every(k=>typeof next?.[k]==="function"))
        throw new TypeError("Wallet adapter");
      generation++;adapter=next;publish(initial(next?"unavailable":"disconnected"));
      return next?load():Promise.resolve(false);
    }
    return Object.freeze({
      getState:()=>state,
      subscribe(listener){if(disposed||typeof listener!=="function")throw new TypeError("Wallet subscriber");
        listeners.add(listener);listener(state);return()=>listeners.delete(listener)},
      setAccess,refresh:()=>load(),
      next:()=>state.nextAfter===null?Promise.resolve(false):load(state.nextAfter),
      recoverPurchase(id){if(!opOK(id))throw new TypeError("Operation reference");return load(0,id)},
      dispose(){disposed=true;generation++;adapter=null;state=initial();listeners.clear()}
    });
  }
  const messages={
    connected:"Connected",disconnected:"Connect your player account in account settings.",
    reauthentication_required:"Your session needs renewal. Use account settings.",
    unavailable:"Wallet unavailable. Retry when your connection is restored.",
    held:"Reward access is currently restricted."
  };
  function mountWallet(root,controller,catalog) {
    const doc=root.ownerDocument;
    const el=(tag,text,cls)=>{const node=doc.createElement(tag);if(text)node.textContent=text;if(cls)node.className=cls;return node};
    const section=el("section",null,"omm-wallet"),heading=el("h2","Move Credits");
    const balance=el("p","—","omm-wallet-balance"),status=el("p"),recovery=el("p");
    status.setAttribute("role","status");status.setAttribute("aria-live","polite");
    recovery.setAttribute("role","status");
    const history=el("ol",null,"omm-wallet-history"),label=el("h3","Transaction history");
    const buttons=el("div",null,"omm-wallet-actions"),first=el("button","Refresh / first page"),next=el("button","Next page");
    first.type=next.type="button";first.addEventListener("click",()=>controller.refresh());next.addEventListener("click",()=>controller.next());
    buttons.append(first,next);section.append(heading,balance,status,recovery,label,history,buttons);
    root.replaceChildren(section);
    const fmt=n=>n.toLocaleString("en-US");
    const unsubscribe=controller.subscribe(s=>{
      section.setAttribute("aria-busy",String(s.busy));balance.textContent=s.balance===null?"—":fmt(s.balance)+" MC";
      status.textContent=s.busy?"Loading wallet…":messages[s.status];
      recovery.textContent=s.recovery==="confirmed"?"Purchase receipt recovered. Current balance refreshed.":
        s.recovery==="unconfirmed"?"Purchase not confirmed. Keep the original operation reference.":"";
      history.replaceChildren();
      if(!s.rows.length)history.append(el("li",s.status==="connected"?"No transactions on this page.":"History unavailable."));
      for(const r of s.rows){
        const name=r.kind==="grant"?"Credits earned":(Object.hasOwn(catalog,r.rewardId)?catalog[r.rewardId].name:"Catalog item")+" × "+r.quantity;
        history.append(el("li",name+" · "+(r.delta>0?"+":"")+fmt(r.delta)+" MC · Balance after "+fmt(r.balanceAfter)+" MC"));
      }
      first.disabled=s.busy||s.status==="disconnected"||s.status==="held";
      next.disabled=s.busy||s.status!=="connected"||s.nextAfter===null;
    });
    return ()=>{unsubscribe();root.replaceChildren()};
  }
  return Object.freeze({createWallet,mountWallet});
})();
if(typeof module!=="undefined"&&module.exports)module.exports=OMMWallet;
