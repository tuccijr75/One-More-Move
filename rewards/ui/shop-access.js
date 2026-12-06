"use strict";
// Offline trusted coordinator: separate synthetic pending journal, no token
// storage or network. One journal per fixture ledger. No renderer path or ID.
const {DatabaseSync}=require("node:sqlite");
const {randomUUID}=require("node:crypto");
const {CATALOG_VERSION,catalog}=require("../../app/rewards.js");
const {LedgerError,LIMITS}=require("../ledger.js");
const APP=0x4f4d4d50;
const DDL="CREATE TABLE pending_purchase(account TEXT PRIMARY KEY, op TEXT NOT NULL UNIQUE, reward_id TEXT NOT NULL, quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 100), version INTEGER NOT NULL, total INTEGER NOT NULL CHECK(total>0)) STRICT;";
const RUN_DDL="CREATE TABLE pending_ascension(account TEXT PRIMARY KEY, op TEXT NOT NULL UNIQUE, kind TEXT NOT NULL CHECK(kind IN (\'start\',\'command\')), request TEXT NOT NULL CHECK(length(request)<=4096 AND json_valid(request))) STRICT;";
const fail=code=>{throw new LedgerError(code)};
const check=(ok,code)=>{if(!ok)fail(code)};
function openPurchaseJournal(filename){
 check(typeof filename==="string"&&filename.length>0&&filename!==":memory:","PENDING_FILE");
 const db=new DatabaseSync(filename);
 let closed=false;
 function tx(fn){db.exec("BEGIN IMMEDIATE");try{const r=fn();db.exec("COMMIT");return r}catch(e){try{db.exec("ROLLBACK")}catch{}throw e}}
 try{
  db.exec("PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;");
  tx(()=>{
   const id=db.prepare("PRAGMA application_id").get().application_id,v=db.prepare("PRAGMA user_version").get().user_version;
   const q="SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name";
   const rows=db.prepare(q).all();
   if(id===0&&v===0&&rows.length===0)db.exec(DDL+RUN_DDL+"PRAGMA application_id="+APP+"; PRAGMA user_version=2;");
   else {
    const expected=new DatabaseSync(":memory:");try{expected.exec(DDL+(v===2?RUN_DDL:""));check(id===APP&&(v===1||v===2)&&JSON.stringify(rows)===JSON.stringify(expected.prepare(q).all()),"PENDING_SCHEMA")}finally{expected.close()}
    if(v===1)db.exec(RUN_DDL+"PRAGMA user_version=2;");
   }
  });
 }catch(e){db.close();throw e}
 const read=db.prepare("SELECT * FROM pending_purchase WHERE account=?"),insert=db.prepare("INSERT INTO pending_purchase VALUES(?,?,?,?,?,?)"),remove=db.prepare("DELETE FROM pending_purchase WHERE account=? AND op=?");
 const runRead=db.prepare("SELECT * FROM pending_ascension WHERE account=?"),runInsert=db.prepare("INSERT INTO pending_ascension VALUES(?,?,?,?)"),runRemove=db.prepare("DELETE FROM pending_ascension WHERE account=? AND op=?");
 const project=r=>r?Object.freeze({rewardId:r.reward_id,quantity:r.quantity,catalogVersion:r.version,total:r.total}):null;
 const req=r=>({operationId:r.op,rewardId:r.reward_id,quantity:r.quantity,catalogVersion:r.version});
 const publicView=(c,r)=>({balance:c.balance,inventory:c.inventory,available:c.available,activeRun:c.activeRun,pending:project(r),catalogVersion:CATALOG_VERSION});
 function bind(accounts,token){
  check(accounts&&typeof token==="string","SESSION_UNAVAILABLE");
  const ctx=()=>accounts.shopContext(token);
  function view(){return tx(()=>{const c=ctx();return publicView(c,read.get(c.accountId))})}
  function settle(retry){
   return tx(()=>{
    const c=ctx(),r=read.get(c.accountId);if(!r)return {outcome:"none"};
    function finish(receipt){
     check(receipt&&receipt.kind==="purchase"&&receipt.operationId===r.op&&receipt.rewardId===r.reward_id&&receipt.quantity===r.quantity&&receipt.delta===-r.total,"PENDING_RECEIPT_CONFLICT");
     check(remove.run(c.accountId,r.op).changes===1,"PENDING_CONFLICT");return {outcome:"confirmed"};
    }
    const found=accounts.recover(token,r.op);
    if(found!==null)return finish(found);
    if(!retry)return {outcome:"unconfirmed"};
    let receipt;
    try{receipt=accounts.purchase(token,req(r))}
    catch(e){
     // Only known authoritative rejection releases the pending request. SQL,
     // transport, auth, conflicting ID and unknown errors remain unresolved.
     if(e instanceof LedgerError&&["INSUFFICIENT_CREDITS","ALREADY_OWNED","INVENTORY_LIMIT","CATALOG_VERSION","EQUIPMENT_QUANTITY","UNKNOWN_REWARD","BAD_PURCHASE"].includes(e.code)){
      check(remove.run(c.accountId,r.op).changes===1,"PENDING_CONFLICT");return {outcome:"rejected",reason:e.code};
     }
     throw e;
    }
    return finish(receipt);
   });
  }
  function purchase(input){
   check(input&&Object.keys(input).length===4&&["rewardId","quantity","catalogVersion","total"].every(k=>Object.hasOwn(input,k)),"BAD_CONFIRMATION");
   const {rewardId,quantity,catalogVersion,total}=input,item=typeof rewardId==="string"&&Object.hasOwn(catalog,rewardId)?catalog[rewardId]:null;
   check(item&&Number.isSafeInteger(quantity)&&quantity>=1&&quantity<=LIMITS.purchase&&(item.kind!=="equipment"||quantity===1)&&catalogVersion===CATALOG_VERSION&&total===item.price*quantity,"BAD_CONFIRMATION");
   tx(()=>{const c=ctx();check(!read.get(c.accountId),"PENDING_PURCHASE");check(!runRead.get(c.accountId),"PENDING_ASCENSION");
    check(c.balance>=total,"INSUFFICIENT_CREDITS");check(item.kind!=="equipment"||!c.inventory[rewardId],"ALREADY_OWNED");
    insert.run(c.accountId,"op-shop-"+randomUUID(),rewardId,quantity,catalogVersion,total);
   });
   // Pending transaction committed before any debit; retry retains exact ID.
   return settle(true);
  }
  return Object.freeze({access:()=>"connected",view,purchase,checkPurchase:()=>settle(false),retryPurchase:()=>settle(true),setConnected(value){check(typeof value==="boolean","SESSION_UNAVAILABLE");return value?settle(true):{outcome:"pending"}}});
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
   tx(()=>{check(!read.get(account),"PENDING_PURCHASE");check(!pending(),"PENDING_ASCENSION");runInsert.run(account,request.operationId,kind,encoded)});
   return connected?reconcile():Promise.resolve({outcome:"pending",pending:summary()});
  }
  return Object.freeze({pending:summary,start:input=>submit("start",input),command:input=>submit("command",input),
   // Existing host lifecycle invokes this on verified startup/reconnect; no
   // manual player retry and no polling or live transport in this fixture.
   setConnected(value){check(typeof value==="boolean"&&!disposed,"SESSION_UNAVAILABLE");connected=value;return value?reconcile():Promise.resolve({outcome:"pending",pending:summary()})},
   dispose(){disposed=true;connected=false}});
 }
 return Object.freeze({bind,bindAscension,close(){if(!closed){closed=true;db.close()}}});
}
module.exports=Object.freeze({openPurchaseJournal});
