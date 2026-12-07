"use strict";
// Offline trusted coordinator: separate synthetic pending journal, no token
// storage or network. One journal per fixture ledger. No renderer path or ID.
const {DatabaseSync}=require("node:sqlite");
const {randomUUID}=require("node:crypto");
const {CATALOG_VERSION,catalog}=require("../../app/rewards.js");
const {LedgerError,LIMITS}=require("../ledger.js");
const {createLocalPlay,encodeLocal,decodeLocal,inventoryProjection,requireInventory,mergeInventoryCommit}=require("../local-play.js");
const APP=0x4f4d4d50;
const DDL="CREATE TABLE pending_purchase(account TEXT PRIMARY KEY, op TEXT NOT NULL UNIQUE, reward_id TEXT NOT NULL, quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 100), version INTEGER NOT NULL, total INTEGER NOT NULL CHECK(total>0)) STRICT;";
const RUN_DDL="CREATE TABLE pending_ascension(account TEXT PRIMARY KEY, op TEXT NOT NULL UNIQUE, kind TEXT NOT NULL CHECK(kind IN (\'start\',\'command\')), request TEXT NOT NULL CHECK(length(request)<=4096 AND json_valid(request))) STRICT;";
const LOCAL_DDL="CREATE TABLE local_ascension(account TEXT PRIMARY KEY, body TEXT NOT NULL CHECK(json_valid(body)), digest TEXT NOT NULL CHECK(length(digest)=64)) STRICT;";
const map=(value,fn)=>value&&typeof value.then==="function"?value.then(fn):fn(value);
const fail=code=>{throw new LedgerError(code)};
const check=(ok,code)=>{if(!ok)fail(code)};
function openPurchaseJournal(filename){
 check(typeof filename==="string"&&filename.length>0&&filename!==":memory:","PENDING_FILE");
 const db=new DatabaseSync(filename);
 let closed=false;
 function tx(fn){db.exec("BEGIN IMMEDIATE");try{const r=fn();check(!r||typeof r.then!=="function","ASYNC_TRANSACTION");db.exec("COMMIT");return r}catch(e){try{db.exec("ROLLBACK")}catch{}throw e}}
 try{
  db.exec("PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;");
  tx(()=>{
   const id=db.prepare("PRAGMA application_id").get().application_id,v=db.prepare("PRAGMA user_version").get().user_version;
   const q="SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name";
   const rows=db.prepare(q).all();
   if(id===0&&v===0&&rows.length===0)db.exec(DDL+RUN_DDL+LOCAL_DDL+"PRAGMA application_id="+APP+"; PRAGMA user_version=3;");
   else {
    const expected=new DatabaseSync(":memory:");try{expected.exec(DDL+(v>=2?RUN_DDL:"")+(v===3?LOCAL_DDL:""));check(id===APP&&[1,2,3].includes(v)&&JSON.stringify(rows)===JSON.stringify(expected.prepare(q).all()),"PENDING_SCHEMA")}finally{expected.close()}
    if(v<3)db.exec((v===1?RUN_DDL:"")+LOCAL_DDL+"PRAGMA user_version=3;");
   }
  });
 }catch(e){db.close();throw e}
 const read=db.prepare("SELECT * FROM pending_purchase WHERE account=?"),insert=db.prepare("INSERT INTO pending_purchase VALUES(?,?,?,?,?,?)"),remove=db.prepare("DELETE FROM pending_purchase WHERE account=? AND op=?");
 const runRead=db.prepare("SELECT * FROM pending_ascension WHERE account=?"),runInsert=db.prepare("INSERT INTO pending_ascension VALUES(?,?,?,?)"),runRemove=db.prepare("DELETE FROM pending_ascension WHERE account=? AND op=?");
 const localRead=db.prepare("SELECT body,digest FROM local_ascension WHERE account=?"),localInsert=db.prepare("INSERT INTO local_ascension VALUES(?,?,?)"),localUpdate=db.prepare("UPDATE local_ascension SET body=?,digest=? WHERE account=? AND digest=?");
 // Internal host-only fixture binding. No credentials or private account IDs
 // are passed to a renderer. A real persisted identity binding remains gated.
 function localAccount(account){check(typeof account==="string"&&/^test-[a-z0-9-]{1,48}$/.test(account),"SESSION_UNAVAILABLE");return account}
 function readLocal(account){const row=localRead.get(account);return row?{digest:row.digest,data:decodeLocal(account,row)}:null}
 function writeLocal(account,expected,data){
  const next=encodeLocal(account,data);
  if(expected===null){check(!localRead.get(account),"LOCAL_STALE");localInsert.run(account,next.body,next.digest)}
  else check(localUpdate.run(next.body,next.digest,account,expected).changes===1,"LOCAL_STALE");
  return {digest:next.digest,data};
 }
 function saveLocal(account,expected,data,base){
  return tx(()=>{
   const latest=readLocal(account),merged=mergeInventoryCommit(latest,expected,data,base);
   return writeLocal(account,latest.digest,merged);
  })
 }
 function mergeVerified(c){
  const account=localAccount(c.accountId);
  check(!c.activeRun&&!runRead.get(account),"LEGACY_RUN_PENDING");
  const old=readLocal(account),data=old?.data??{version:1,inventory:{},uses:[],sequence:0,run:null};
  // Preserve unsettled uses and reservations; this is NOT settlement.
  requireInventory(data,c.available);
  if(old&&JSON.stringify(data.inventory)===JSON.stringify(c.available))return old.data;
  return writeLocal(account,old?.digest??null,{...data,inventory:c.available}).data;
 }
 function acceptVerified(c){return tx(()=>mergeVerified(c))}
 function cacheVerified(accounts,token,{accountId}={}){return verifiedContext(accounts,token,accountId,(c,async)=>{if(async)check(!read.get(c.accountId),"PENDING_PURCHASE");return acceptVerified(c)})}
 function resumeLocal(account,{now=Date.now}={}){
  localAccount(account);check(readLocal(account),"LOCAL_NOT_VERIFIED");
  return createLocalPlay({read:()=>readLocal(account),commit:(digest,data,base)=>saveLocal(account,digest,data,base),now});
 }
 function verifiedContext(accounts,token,expected,fn){
  const snapshot=()=>JSON.stringify([read.get(expected)??null,localRead.get(expected)?.digest??null]);
  const before=expected===undefined?null:snapshot(),value=accounts.shopContext(token),async=!!value&&typeof value.then==="function";
  return map(value,c=>{const account=localAccount(c.accountId);if(expected!==undefined)check(account===expected,"RECOVERY_ACCOUNT");if(async)check(before!==null&&before===snapshot(),"PENDING_CONFLICT");return fn(c,async)})
 }
 function bindLocal(accounts,token,options={}){
  return verifiedContext(accounts,token,options.accountId,(c,async)=>{const account=localAccount(c.accountId);if(!async||!read.get(account))acceptVerified(c);return resumeLocal(account,options)});
 }
 const project=r=>r?Object.freeze({rewardId:r.reward_id,quantity:r.quantity,catalogVersion:r.version,total:r.total}):null;
 const req=r=>({operationId:r.op,rewardId:r.reward_id,quantity:r.quantity,catalogVersion:r.version});
 const publicView=(c,r)=>({balance:c.balance,inventory:c.inventory,available:c.available,activeRun:c.activeRun,pending:project(r),catalogVersion:CATALOG_VERSION});
 const activeAccounts=new Set();
 function bind(accounts,token,options={}){
  check(accounts&&typeof token==="string","SESSION_UNAVAILABLE");
  // Async host must pin the existing account returned by verified admission.
  // Recovery obtains a fresh ONB challenge proof, never a renderer token.
  let account=options.accountId===undefined?null:localAccount(options.accountId);
  const recoverProof=options.recoverProof;
  check(recoverProof===undefined||account!==null&&typeof recoverProof==="function"&&typeof accounts.recoverLink==="function","RECOVERY_ACCOUNT");
  let connected=true,busy=false;
  const context=()=>{const value=accounts.shopContext(token),async=!!value&&typeof value.then==="function";return map(value,c=>{
   const id=localAccount(c.accountId);check((!async||account!==null)&&(account===null||account===id),"RECOVERY_ACCOUNT");account=id;return c
  })};
  function recoverAuthority(error){
   if(error?.code!=="AUTHORITY_DRIFT"||!recoverProof||!connected)throw error;
   const challenge=accounts.issueChallenge();
   return map(recoverProof(challenge),proof=>{check(connected,"SESSION_UNAVAILABLE");check(proof?.challenge===challenge.challenge&&proof?.browserProof===challenge.browserProof,"RECOVERY_ACCOUNT");return map(accounts.recoverLink(account,proof),session=>{
    check(session?.accountId===account&&typeof session.token==="string","RECOVERY_ACCOUNT");
    if(!connected)return map(accounts.logout(session.token),()=>fail("SESSION_UNAVAILABLE"));
    token=session.token;return context()
   })})
  }
  function ctx(){
   check(connected,"SESSION_UNAVAILABLE");
   let result;try{result=context()}catch(e){return recoverAuthority(e)}
   return result&&typeof result.then==="function"?result.catch(recoverAuthority):result
  }
  // One in-flight operation per bound host; no awaited authority call in tx.
  function exclusive(fn){
   const key=account;check(!busy&&(key===null||!activeAccounts.has(key)),"SHOP_BUSY");busy=true;if(key!==null)activeAccounts.add(key);
   const done=()=>{busy=false;if(key!==null)activeAccounts.delete(key)};
   try{const r=fn();if(r&&typeof r.then==="function")return r.finally(done);done();return r}
   catch(e){done();throw e}
  }
  const stamp=()=>account===null?null:JSON.stringify([read.get(account)??null,localRead.get(account)?.digest??null]);
  function view(){
   const before=stamp();
   return map(ctx(),c=>tx(()=>{
    check(connected,"SESSION_UNAVAILABLE");
    // If another host changed the pending/cache during async observation,
    // discard the stale projection rather than overwrite local ownership.
    if(before!==null)check(before===stamp(),"PENDING_CONFLICT");
    const pending=read.get(c.accountId),raw=publicView(c,pending),saved=localRead.get(c.accountId);
    if(!saved)return raw;
    const local=pending?decodeLocal(c.accountId,saved):mergeVerified(c);
    return {...raw,...inventoryProjection(local)};
   }))
  }
  function settle(retry){
   return map(ctx(),c=>{
    const r=read.get(c.accountId);if(!r)return {outcome:"none"};
    function finish(receipt){
     check(receipt&&receipt.kind==="purchase"&&receipt.operationId===r.op&&receipt.rewardId===r.reward_id&&receipt.quantity===r.quantity&&receipt.delta===-r.total,"PENDING_RECEIPT_CONFLICT");
     return tx(()=>{check(remove.run(c.accountId,r.op).changes===1,"PENDING_CONFLICT");return {outcome:"confirmed"}})
    }
    function rejected(e){
     // Only known authoritative rejection releases the exact request.
     if(e instanceof LedgerError&&["INSUFFICIENT_CREDITS","ALREADY_OWNED","INVENTORY_LIMIT","CATALOG_VERSION","EQUIPMENT_QUANTITY","UNKNOWN_REWARD","BAD_PURCHASE"].includes(e.code)){
      return tx(()=>{check(remove.run(c.accountId,r.op).changes===1,"PENDING_CONFLICT");return {outcome:"rejected",reason:e.code}})
     }
     throw e
    }
    return map(accounts.recover(token,r.op),found=>{
     if(found!==null)return finish(found);
     if(!retry)return {outcome:"unconfirmed"};
     check(connected,"SESSION_UNAVAILABLE");
     // Recheck that an exact pending operation still exists before dispatch.
     check(read.get(c.accountId)?.op===r.op,"PENDING_CONFLICT");
     let receipt;try{receipt=accounts.purchase(token,req(r))}catch(e){return rejected(e)}
     return receipt&&typeof receipt.then==="function"?receipt.then(finish,rejected):finish(receipt)
    })
   })
  }
  function purchase(input){
   check(input&&Object.keys(input).length===4&&["rewardId","quantity","catalogVersion","total"].every(k=>Object.hasOwn(input,k)),"BAD_CONFIRMATION");
   const {rewardId,quantity,catalogVersion,total}=input,item=typeof rewardId==="string"&&Object.hasOwn(catalog,rewardId)?catalog[rewardId]:null;
   check(item&&Number.isSafeInteger(quantity)&&quantity>=1&&quantity<=LIMITS.purchase&&(item.kind!=="equipment"||quantity===1)&&catalogVersion===CATALOG_VERSION&&total===item.price*quantity,"BAD_CONFIRMATION");
   return map(ctx(),c=>{
    tx(()=>{check(connected,"SESSION_UNAVAILABLE");check(!read.get(c.accountId),"PENDING_PURCHASE");check(!runRead.get(c.accountId),"PENDING_ASCENSION");
     check(c.balance>=total,"INSUFFICIENT_CREDITS");check(item.kind!=="equipment"||!c.inventory[rewardId],"ALREADY_OWNED");
     insert.run(c.accountId,"op-shop-"+randomUUID(),rewardId,quantity,catalogVersion,total);
    });
    // Pending transaction committed before any debit; retry retains exact ID.
    return settle(true)
   })
  }
  return Object.freeze({access:()=>connected?"connected":"disconnected",view:()=>exclusive(view),purchase:input=>exclusive(()=>purchase(input)),checkPurchase:()=>exclusive(()=>settle(false)),retryPurchase:()=>exclusive(()=>settle(true)),setConnected(value){
   check(typeof value==="boolean","SESSION_UNAVAILABLE");connected=value;if(!value)return {outcome:"pending"};
   return exclusive(()=>map(settle(true),result=>map(view(),()=>result)))
  }});
 }
 // Trusted synthetic coordinator shares the purchase journal and account
 // association. The UI never receives operation IDs, tokens or account IDs.
 // Only one unresolved authoritative dispatch is allowed; local gameplay
 // continuation/checkpoints beyond it belong to RWD-010F.
 function bindAscension(accounts,ascension,token){
  check(accounts&&ascension&&typeof token==="string","SESSION_UNAVAILABLE");
  const account=accounts.shopContext(token).accountId;
  check(typeof account==="string"&&/^test-[a-z0-9-]{1,48}$/.test(account),"SESSION_UNAVAILABLE");
  let connected=false,disposed=false,inFlight=null;
  const pending=()=>runRead.get(account);
  const summary=()=>{const r=pending();return r?{kind:r.kind}:null};
  const projectRun=r=>{if(!r)return null;const {operationId,...view}=r;return structuredClone(view)};
  const projectDiscovery=d=>d?{run:projectRun(d.run),timing:structuredClone(d.timing)}:null;
  function verified(){check(accounts.shopContext(token).accountId===account,"ASCENSION_ACCOUNT")}
  async function reconcile(){
   if(disposed)return {outcome:"detached"};
   if(!connected)return {outcome:"pending",pending:summary()};
   if(inFlight){const result=await inFlight;return disposed?{outcome:"detached"}:result}
   const task=(async()=>{
    try{
     verified();
     const r=pending();
     if(!r)return {outcome:"none",current:projectDiscovery(ascension.discover(token))};
     const request=JSON.parse(r.request);
     check(request.operationId===r.op,"PENDING_CONFLICT");
     // Exact dispatch first checks the service's own immutable journal.
     // It verifies the original request even when the old receipt exists.
     const receipt=await (r.kind==="start"?ascension.startAllocated(token,request):ascension.command(token,request));
     check(receipt?.operationId===r.op&&Number.isSafeInteger(receipt.runId)&&receipt.runId>0&&
       (r.kind==="start"?receipt.kind==="reserve"&&receipt.revision===1:receipt.runId===request.runId&&receipt.revision>request.expectedRevision),"PENDING_RECEIPT_CONFLICT");
     // Never expose the historic receipt as current board state.
     verified();
     const latest=ascension.state(token,receipt.runId),current=ascension.discover(token);
     check(latest&&latest.runId===receipt.runId&&latest.revision>=receipt.revision,"PENDING_RECEIPT_CONFLICT");
     tx(()=>{runRemove.run(account,r.op)}); // conditional: never delete a newer operation
     return {outcome:"confirmed",latest:projectRun(latest),current:projectDiscovery(current)};
    }catch(e){
     const conflict=["STALE_RUN","RUN_NOT_ACTIVE","ACTIVE_RUN","OPERATION_CONFLICT","PENDING_CONFLICT","PENDING_RECEIPT_CONFLICT","ASCENSION_ILLEGAL_ACTION","ASCENSION_FIXTURE_LIMIT","NOT_OWNED"].includes(e?.code);
     return {outcome:conflict?"conflict":"pending",pending:summary()};
    }
   })();
   inFlight=task;
   try{const result=await task;return disposed?{outcome:"detached"}:result}finally{if(inFlight===task)inFlight=null}
  }
  function submit(kind,input){
   check(!disposed,"SESSION_UNAVAILABLE");
   // Normalize before persistence; these are pure service-owned validators.
   check(input&&typeof input==="object"&&!Array.isArray(input)&&!Object.hasOwn(input,"operationId"),"ASCENSION_REQUEST");
   const raw={...input,operationId:"op-asc-user-"+randomUUID()};
   const request=kind==="start"?ascension.prepareStart(raw):ascension.prepareCommand(raw);
   const encoded=JSON.stringify(request);
   check(encoded.length<=4096,"ASCENSION_REQUEST");
   tx(()=>{check(!localRead.get(account),"LOCAL_EXECUTION_EXISTS");check(!read.get(account),"PENDING_PURCHASE");check(!pending(),"PENDING_ASCENSION");runInsert.run(account,request.operationId,kind,encoded)});
   return connected?reconcile():Promise.resolve({outcome:"pending",pending:summary()});
  }
  return Object.freeze({pending:summary,start:input=>submit("start",input),command:input=>submit("command",input),
   // Existing host lifecycle invokes this on verified startup/reconnect; no
   // manual player retry and no polling or live transport in this fixture.
   setConnected(value){check(typeof value==="boolean"&&!disposed,"SESSION_UNAVAILABLE");connected=value;return value?reconcile():Promise.resolve({outcome:"pending",pending:summary()})},
   dispose(){disposed=true;connected=false}});
 }
 return Object.freeze({bind,bindAscension,bindLocal,resumeLocal,cacheVerified,close(){if(!closed){closed=true;db.close()}}});
}
module.exports=Object.freeze({openPurchaseJournal});
