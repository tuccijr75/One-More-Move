"use strict";
// Offline trusted coordinator: separate synthetic pending journal, no token
// storage or network. One journal per fixture ledger. No renderer path or ID.
const {DatabaseSync}=require("node:sqlite");
const {randomUUID}=require("node:crypto");
const {CATALOG_VERSION,catalog}=require("../../app/rewards.js");
const {LedgerError,LIMITS}=require("../ledger.js");
const APP=0x4f4d4d50;
const DDL="CREATE TABLE pending_purchase(account TEXT PRIMARY KEY, op TEXT NOT NULL UNIQUE, reward_id TEXT NOT NULL, quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 100), version INTEGER NOT NULL, total INTEGER NOT NULL CHECK(total>0)) STRICT;";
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
   if(id===0&&v===0&&rows.length===0)db.exec(DDL+"PRAGMA application_id="+APP+"; PRAGMA user_version=1;");
   else {
    const expected=new DatabaseSync(":memory:");try{expected.exec(DDL);check(id===APP&&v===1&&JSON.stringify(rows)===JSON.stringify(expected.prepare(q).all()),"PENDING_SCHEMA")}finally{expected.close()}
   }
  });
 }catch(e){db.close();throw e}
 const read=db.prepare("SELECT * FROM pending_purchase WHERE account=?"),insert=db.prepare("INSERT INTO pending_purchase VALUES(?,?,?,?,?,?)"),remove=db.prepare("DELETE FROM pending_purchase WHERE account=? AND op=?");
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
   tx(()=>{const c=ctx();check(!read.get(c.accountId),"PENDING_PURCHASE");
    check(c.balance>=total,"INSUFFICIENT_CREDITS");check(item.kind!=="equipment"||!c.inventory[rewardId],"ALREADY_OWNED");
    insert.run(c.accountId,"op-shop-"+randomUUID(),rewardId,quantity,catalogVersion,total);
   });
   // Pending transaction committed before any debit; retry retains exact ID.
   return settle(true);
  }
  return Object.freeze({access:()=>"connected",view,purchase,checkPurchase:()=>settle(false),retryPurchase:()=>settle(true)});
 }
 return Object.freeze({bind,close(){if(!closed){closed=true;db.close()}}});
}
module.exports=Object.freeze({openPurchaseJournal});
