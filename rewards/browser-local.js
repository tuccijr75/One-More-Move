"use strict";
// DOM-free browser adapter. Uses the SAME local record and game algorithms
// as Node. This is local persistence, not a verified ownership authority.
// Only a trusted host adapter may supply verified availability; real account
// binding and settlement are deliberately not implemented by this module.
const OMMBrowserLocal=(()=>{
 const fail=code=>Object.assign(Error(code),{code});
 const need=(ok,code)=>{if(!ok)throw fail(code)};
 const sha=async text=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text))),b=>b.toString(16).padStart(2,"0")).join("");
 let tail=Promise.resolve();
 const serialEngine=fn=>{const result=tail.then(fn);tail=result.catch(()=>{});return result};
 function runtime(engine,compatibleEngines=[]){
  need(/^[a-f0-9]{64}$/.test(engine),"LOCAL_ENGINE");
  return OMMLocalPlay.createRuntime({core:OMMCore,domain:OMMRewards,sha,randomUUID:()=>crypto.randomUUID(),serialEngine,ENGINE:engine,compatibleEngines});
 }
 // In this isolated G slice the caller is an explicit synthetic test worker.
 // The browser database contains no bearer, signing key or real identity.
 async function open({name,account,engine,compatibleEngines=[],now=Date.now}){
  need(typeof name==="string"&&/^omm-local-fixture-[a-z0-9-]{1,48}$/.test(name)&&typeof account==="string"&&/^test-[a-z0-9-]{1,48}$/.test(account),"LOCAL_FIXTURE_REQUIRED");
  const r=runtime(engine,compatibleEngines);
  const db=await new Promise((resolve,reject)=>{
   const q=indexedDB.open(name,1);
   q.onupgradeneeded=()=>q.result.createObjectStore("local_ascension");
   q.onerror=()=>reject(q.error);q.onblocked=()=>reject(fail("LOCAL_STORAGE_BLOCKED"));q.onsuccess=()=>resolve(q.result)
  });
  if(db.objectStoreNames.length!==1||!db.objectStoreNames.contains("local_ascension")){db.close();throw fail("LOCAL_SCHEMA")}
  let closed=false,play;
  function raw(){
   need(!closed,"LOCAL_DETACHED");
   return new Promise((resolve,reject)=>{
    const t=db.transaction("local_ascension","readonly"),q=t.objectStore("local_ascension").get(account);
    t.oncomplete=()=>resolve(q.result??null);t.onabort=()=>reject(t.error||fail("LOCAL_STORAGE_ABORT"));t.onerror=()=>reject(t.error||fail("LOCAL_STORAGE_READ"))
   })
  }
  async function read(){const row=await raw();return row?{digest:row.digest,data:await r.decodeLocal(account,row),raw:row}:null}
  // Compute hashes and decode before opening the transaction. A readwrite
  // transaction never awaits Web Crypto; compare and put in one IDB callback.
  // Resolve only on complete, not on the put request's success.
  function cas(prior,row){
   need(!closed,"LOCAL_DETACHED");
   return new Promise((resolve,reject)=>{
    const t=db.transaction("local_ascension","readwrite",{durability:"strict"}),store=t.objectStore("local_ascension");
    let changed=false;const q=store.get(account);
    q.onsuccess=()=>{
     const got=q.result??null;
     if(prior===null?got===null:got?.digest===prior.digest&&got?.body===prior.body){store.put(row,account);changed=true}
    };
    t.oncomplete=()=>resolve(changed);t.onabort=()=>reject(t.error||fail("LOCAL_STORAGE_ABORT"));t.onerror=()=>reject(t.error||fail("LOCAL_STORAGE_WRITE"))
   })
  }
  async function commit(expected,data,base){
   for(let i=0;i<4;i++){
    const latest=await read(),merged=r.mergeInventoryCommit(latest,expected,data,base),row=await r.encodeLocal(account,merged);
    if(await cas(latest.raw,row))return {digest:row.digest,data:merged}
   }throw fail("LOCAL_STALE")
  }
  async function cacheVerified(inventory){
   for(let i=0;i<4;i++){
    const old=await read(),data=old?.data??{version:1,inventory:{},uses:[],sequence:0,run:null};
    r.requireInventory(data,inventory);
    const next={...data,inventory:structuredClone(inventory)},row=await r.encodeLocal(account,next);
    if(old?.digest===row.digest||await cas(old?.raw??null,row))return r.inventoryProjection(next)
   }throw fail("LOCAL_STALE")
  }
  function close(){if(closed)return;closed=true;play?.dispose();db.close()}
  db.onversionchange=close;
  play=r.createLocalPlay({read,commit,now});
  return Object.freeze({play,cacheVerified,close})
 }
 return Object.freeze({open});
})();
