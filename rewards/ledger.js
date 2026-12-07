"use strict";

/* RWD-004: offline SQLite reference ledger, synthetic accounts ONLY.
 * No network, production identity, CH-004 access, or public grant API.
 * One immutable journal row is the atomic unit of money + inventory. */
const { DatabaseSync } = require("node:sqlite");
const { CATALOG_VERSION, catalog } = require("../app/rewards.js");
const LIMITS = Object.freeze({ balance: 1000000000, quantity: 10000, purchase: 100 });
const ACCOUNT = /^test-[a-z0-9-]{1,48}$/;
const OP = /^op-[a-z0-9-]{1,80}$/;
const AWARD = /^fixture-[a-z0-9-]{1,80}$/;
const SCHEMA = 2;
const {RUN_DDL,attachRuns}=require("./runs.js");
const {ACCOUNT_DDL,JOINT_DDL,issuerContract,jointIssuerContract,attachAccounts}=require("./accounts.js");
const JOINT_SCHEMA=6;
const AUTH_SCHEMA=3;
const {FINAL_DDL,attachEntitlements}=require("./entitlements.js");
const FINAL_SCHEMA=4;
const {SETTLEMENT_DDL,attachSettlement}=require("./settlement.js");
const SETTLEMENT_SCHEMA=5;
const {attachAscension}=require('./ascension.js');
const APP_ID = 0x4f4d4d52;
class LedgerError extends Error {
  constructor(code) { super(code); this.name="LedgerError"; this.code=code; }
}
function requireThat(condition,code) { if(!condition) throw new LedgerError(code); }
function match(value,regex) { return typeof value==="string" && regex.test(value); }
function integer(value,min,max) { return Number.isSafeInteger(value)&&value>=min&&value<=max; }
function exact(input,keys) {
  return !!input && typeof input==="object" && !Array.isArray(input) &&
    Object.keys(input).length===keys.length && keys.every(k=>Object.hasOwn(input,k));
}
const DDL = `
CREATE TABLE reward_journal (
  seq INTEGER PRIMARY KEY,
  op TEXT NOT NULL UNIQUE,
  account TEXT NOT NULL,
  request TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('grant','purchase')),
  award_ref TEXT UNIQUE,
  reward_id TEXT,
  quantity INTEGER NOT NULL,
  delta INTEGER NOT NULL,
  balance_after INTEGER NOT NULL CHECK(balance_after BETWEEN 0 AND 1000000000),
  inventory_after INTEGER,
  CHECK((kind='grant' AND award_ref IS NOT NULL AND reward_id IS NULL AND quantity=0 AND delta>0 AND inventory_after IS NULL)
    OR (kind='purchase' AND award_ref IS NULL AND reward_id IS NOT NULL AND quantity BETWEEN 1 AND 100
       AND delta<0 AND inventory_after IS NOT NULL AND inventory_after BETWEEN quantity AND 10000))
) STRICT;
CREATE INDEX reward_account_seq ON reward_journal(account,seq);
CREATE INDEX reward_account_item ON reward_journal(account,reward_id);
CREATE TRIGGER reward_no_update BEFORE UPDATE ON reward_journal
BEGIN SELECT RAISE(ABORT,'append-only'); END;
CREATE TRIGGER reward_no_delete BEFORE DELETE ON reward_journal
BEGIN SELECT RAISE(ABORT,'append-only'); END;
`;

function openLedger(filename,{busyMs=1000,fixtureIssuer=null,fixtureEntitlements=false,fixtureSettlement=false,fixtureAscension=false,fixtureJoint=null,fixtureLifecycleSigner=null,observeAccount=null,observeFinal=null,clock=Date.now}={}) {
  requireThat(typeof filename==="string"&&filename.length>0,"BAD_DATABASE");
  requireThat(integer(busyMs,0,5000),"BAD_TIMEOUT");
  requireThat(typeof clock==="function","BAD_CLOCK");
  const joint=fixtureJoint!==null;
  requireThat(joint?fixtureIssuer===null&&!fixtureSettlement&&!fixtureAscension&&typeof observeAccount==="function"&&(fixtureEntitlements?fixtureLifecycleSigner!==null&&typeof observeFinal==="function":observeFinal===null):observeAccount===null&&fixtureLifecycleSigner===null&&observeFinal===null,"JOINT_FIXTURE_CONFIG");
  const issuer=joint?jointIssuerContract(fixtureJoint,fixtureLifecycleSigner,fixtureEntitlements):fixtureIssuer===null?null:issuerContract(fixtureIssuer);
  requireThat(typeof fixtureEntitlements==="boolean"&&(!fixtureEntitlements||issuer),"FIXTURE_ISSUER_REQUIRED");
  requireThat(typeof fixtureSettlement==="boolean"&&(!fixtureSettlement||fixtureEntitlements),"FIXTURE_ENTITLEMENTS_REQUIRED");
  requireThat(typeof fixtureAscension==="boolean"&&(!fixtureAscension||fixtureSettlement),"FIXTURE_SETTLEMENT_REQUIRED");
  const db=new DatabaseSync(filename);
  let outer=null;
  function tx(write,fn) {
    // Trusted internal adapter calls join the authorization transaction.
    if(outer!==null){requireThat(!write||outer,"TRANSACTION_MODE");const result=fn();requireThat(!result||typeof result.then!=="function","ASYNC_TRANSACTION");return result;}
    db.exec(write?"BEGIN IMMEDIATE":"BEGIN");
    outer=write;
    try { const result=fn(); requireThat(!result||typeof result.then!=="function","ASYNC_TRANSACTION");db.exec("COMMIT"); return result; }
    catch(error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
    finally {outer=null;}
  }
  try {
    db.exec("PRAGMA busy_timeout="+busyMs+"; PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON;");
    tx(true,()=>{
      const app=db.prepare("PRAGMA application_id").get().application_id;
      const version=db.prepare("PRAGMA user_version").get().user_version;
      const objects=db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").get().n;
      if(joint){
        // Fresh isolated database or exact v6 reopen. No legacy subject
        // migration is authorized by this fixture-only foundation.
        if(app===0&&version===0&&objects===0){
          db.exec(DDL+RUN_DDL+ACCOUNT_DDL+JOINT_DDL+(fixtureEntitlements?FINAL_DDL:""));
          db.prepare("INSERT INTO reward_auth_config VALUES(1,?,0)").run(issuer.seal);
          db.exec("PRAGMA application_id="+APP_ID+"; PRAGMA user_version="+JOINT_SCHEMA);
        }else{
          requireThat(app===APP_ID&&version===JOINT_SCHEMA,"WRONG_DATABASE");
          const expected=new DatabaseSync(":memory:"),query="SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name";
          try{expected.exec(DDL+RUN_DDL+ACCOUNT_DDL+JOINT_DDL+(fixtureEntitlements?FINAL_DDL:""));requireThat(JSON.stringify(db.prepare(query).all())===JSON.stringify(expected.prepare(query).all()),"WRONG_DATABASE")}finally{expected.close()}
          requireThat(db.prepare("SELECT seal FROM reward_auth_config WHERE singleton=1").get()?.seal===issuer.seal,"ISSUER_MISMATCH");
        }
        return;
      }
      if(app===0&&version===0&&objects===0) {
        db.exec(DDL+RUN_DDL);
        db.exec("PRAGMA application_id="+APP_ID+"; PRAGMA user_version="+SCHEMA);
      } else {
        requireThat(app===APP_ID&&(version===1||version===SCHEMA||(issuer&&version===AUTH_SCHEMA)||(fixtureEntitlements&&version===FINAL_SCHEMA)||(fixtureSettlement&&version===SETTLEMENT_SCHEMA)),"WRONG_DATABASE");
        if(version===1) {
          // Check the exact old schema before upgrading; unrelated or altered
          // databases must not be migrated by the synthetic adapter.
          const expected=new DatabaseSync(":memory:");
          const query="SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name";
          try {
            expected.exec(DDL);
            requireThat(JSON.stringify(db.prepare(query).all())===JSON.stringify(expected.prepare(query).all()),"WRONG_DATABASE");
          } finally {expected.close();}
          db.exec(RUN_DDL);
          db.exec("PRAGMA user_version="+SCHEMA);
        }
      }
      if(issuer){
        const current=db.prepare("PRAGMA user_version").get().user_version;
        const expected=new DatabaseSync(":memory:");
        const query="SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name";
        try{
          expected.exec(DDL+RUN_DDL+(current>=AUTH_SCHEMA?ACCOUNT_DDL:"")+(current>=FINAL_SCHEMA?FINAL_DDL:"")+(current===SETTLEMENT_SCHEMA?SETTLEMENT_DDL:""));
          requireThat(JSON.stringify(db.prepare(query).all())===JSON.stringify(expected.prepare(query).all()),"WRONG_DATABASE");
        }finally{expected.close()}
        if(current===SCHEMA){
          db.exec(ACCOUNT_DDL);
          db.prepare("INSERT INTO reward_auth_config VALUES(1,?,0)").run(issuer.seal);
          db.exec("PRAGMA user_version="+AUTH_SCHEMA);
        }else{
          requireThat((current===AUTH_SCHEMA||current===FINAL_SCHEMA||current===SETTLEMENT_SCHEMA)&&db.prepare("SELECT seal FROM reward_auth_config WHERE singleton=1").get()?.seal===issuer.seal,"ISSUER_MISMATCH");
        }
        if(fixtureEntitlements&&current<FINAL_SCHEMA){
          db.exec(FINAL_DDL);
          db.exec("PRAGMA user_version="+FINAL_SCHEMA);
        }
        if(fixtureSettlement&&current<SETTLEMENT_SCHEMA){
          db.exec(SETTLEMENT_DDL);
          db.exec("PRAGMA user_version="+SETTLEMENT_SCHEMA);
        }
      }
    });
    db.exec("PRAGMA synchronous=FULL");
  } catch(error) { db.close(); throw error; }

  const byOp=db.prepare("SELECT * FROM reward_journal WHERE op=?");
  const byAward=db.prepare("SELECT 1 AS found FROM reward_journal WHERE award_ref=?");
  const sumBalance=db.prepare("SELECT coalesce(sum(delta),0) AS n FROM reward_journal WHERE account=?");
  const sumItem=db.prepare("SELECT coalesce(sum(quantity),0) AS n FROM reward_journal WHERE account=? AND reward_id=?");
  const consumed=db.prepare("SELECT count(*) AS n FROM reward_run_event WHERE account=? AND debit_id=?");
  const inventoryRows=db.prepare("SELECT reward_id,sum(quantity) AS n FROM reward_journal WHERE account=? AND kind='purchase' GROUP BY reward_id ORDER BY reward_id");
  const insert=db.prepare("INSERT INTO reward_journal(op,account,request,kind,award_ref,reward_id,quantity,delta,balance_after,inventory_after) VALUES(?,?,?,?,?,?,?,?,?,?)");
  const historyRows=db.prepare("SELECT * FROM reward_journal WHERE account=? AND seq>? ORDER BY seq LIMIT ?");
  const walletBalance=account=>sumBalance.get(account).n;
  const itemCount=(account,id)=>sumItem.get(account,id).n-consumed.get(account,id).n;
  const ownedInventory=account=>Object.fromEntries(inventoryRows.all(account).map(r=>[r.reward_id,r.n-consumed.get(account,r.reward_id).n]).filter(([,n])=>n>0));
  function checkAccount(account) { requireThat(match(account,ACCOUNT),"SYNTHETIC_ACCOUNT_REQUIRED"); }
  const runs=attachRuns({db,tx,checkAccount,requireThat,match,integer,exact,OP,byOp,itemCount,ownedInventory});
  function receipt(row) {
    return {sequence:row.seq,operationId:row.op,kind:row.kind,delta:row.delta,balanceAfter:row.balance_after,
      rewardId:row.reward_id,quantity:row.quantity,inventoryAfter:row.inventory_after,awardRef:row.award_ref};
  }
  function perform(account,operationId,request,make) {
    checkAccount(account);
    requireThat(match(operationId,OP),"BAD_OPERATION");
    return tx(true,()=>{
      requireThat(!runs.byRunOp.get(operationId),"OPERATION_CONFLICT");
      const prior=byOp.get(operationId);
      if(prior) {
        requireThat(prior.account===account&&prior.request===request,"OPERATION_CONFLICT");
        return receipt(prior);
      }
      const change=make();
      const balance=walletBalance(account)+change.delta;
      requireThat(integer(balance,0,LIMITS.balance),balance<0?"INSUFFICIENT_CREDITS":"BALANCE_LIMIT");
      let quantityAfter=null;
      if(change.rewardId!==null) {
        quantityAfter=itemCount(account,change.rewardId)+change.quantity;
        requireThat(integer(quantityAfter,1,LIMITS.quantity),"INVENTORY_LIMIT");
      }
      insert.run(operationId,account,request,change.kind,change.awardRef,change.rewardId,
        change.quantity,change.delta,balance,quantityAfter);
      return receipt(byOp.get(operationId));
    });
  }
  // Fixture-only authority. Real settlement must be a separate reviewed adapter.
  function grantFixture(input) {
    requireThat(exact(input,["account","operationId","awardRef","amount"]),"BAD_REQUEST");
    const {account,operationId,awardRef,amount}=input;
    requireThat(match(awardRef,AWARD)&&integer(amount,1,LIMITS.balance),"BAD_GRANT");
    return perform(account,operationId,JSON.stringify(["grant",awardRef,amount]),()=>{
      requireThat(!byAward.get(awardRef),"DUPLICATE_AWARD");
      return {kind:"grant",awardRef,rewardId:null,quantity:0,delta:amount};
    });
  }
  function purchase(input) {
    requireThat(exact(input,["account","operationId","rewardId","quantity","catalogVersion"]),"BAD_REQUEST");
    const {account,operationId,rewardId,quantity,catalogVersion}=input;
    requireThat(typeof rewardId==="string"&&rewardId.length<=64&&integer(quantity,1,LIMITS.purchase)&&
      integer(catalogVersion,1,Number.MAX_SAFE_INTEGER),"BAD_PURCHASE");
    return perform(account,operationId,JSON.stringify(["purchase",rewardId,quantity,catalogVersion]),()=>{
      requireThat(catalogVersion===CATALOG_VERSION,"CATALOG_VERSION");
      requireThat(Object.hasOwn(catalog,rewardId),"UNKNOWN_REWARD");
      const item=catalog[rewardId];
      if(item.kind==="equipment") {
        requireThat(quantity===1,"EQUIPMENT_QUANTITY");
        requireThat(itemCount(account,rewardId)===0,"ALREADY_OWNED");
      }
      return {kind:"purchase",awardRef:null,rewardId,quantity,delta:-(item.price*quantity)};
    });
  }
  function wallet(account) {
    checkAccount(account);
    return tx(false,()=>({balance:walletBalance(account),
      inventory:ownedInventory(account)}));
  }
  // One consistent snapshot; authenticated callers join the outer transaction.
  function shopView(account) {
    checkAccount(account);
    return tx(false,()=>({balance:walletBalance(account),inventory:ownedInventory(account),
      available:runs.availableInventory(account),activeRun:runs.hasActiveRun(account)}));
  }
  function recover(account,operationId) {
    checkAccount(account);requireThat(match(operationId,OP),"BAD_OPERATION");
    const row=byOp.get(operationId);
    return row?row.account===account?receipt(row):null:runs.recoverRun(account,operationId);
  }
  function history(account,{after=0,limit=50}={}) {
    checkAccount(account);requireThat(integer(after,0,Number.MAX_SAFE_INTEGER)&&integer(limit,1,100),"BAD_PAGE");
    return historyRows.all(account,after,limit).map(receipt);
  }
  const ledger={grantFixture,purchase,wallet,shopView,recover,history,reserveFixture:runs.reserveFixture,commitFixture:runs.commitFixture,runState:runs.runState,activeRun:runs.activeRun,nextRunId:runs.nextRunId,availableInventory:runs.availableInventory,close:()=>db.close()};
  if(issuer){
    const accounts=attachAccounts({db,tx,issuer,clock,requireThat,exact,ledger,fixtureEntitlements,fixtureSettlement,joint,observeAccount,requireOutside:()=>requireThat(outer===null,"AUTH_TRANSACTION")});
    // Joint identity fixture cannot expose legacy unscoped economic writers
    // or legacy settlement. Later admission/currentness uses reviewed gates.
    if(joint)return Object.freeze({accounts:accounts.api,lifecycleFixture(envelope){
      // Never join a surrounding transaction here. The receipt signer must
      // be reachable only after this lifecycle transaction's own COMMIT.
      requireThat(outer===null,"ACK_TRANSACTION");return accounts.lifecycleFixture(envelope);
    },...(fixtureEntitlements?{entitlements:attachEntitlements({db,tx,issuer,time:accounts.time,requireThat,exact,integer,joint,observeFinal,clock,requireOutside:()=>requireThat(outer===null,"AUTH_TRANSACTION")})}:{}),close:ledger.close});
    ledger.accounts=accounts.api;
    ledger.holdAccountFixture=accounts.holdFixture;
    if(fixtureEntitlements)ledger.entitlements=attachEntitlements({db,tx,issuer,time:accounts.time,requireThat,exact,integer});
    if(fixtureSettlement)ledger.settlement=attachSettlement({db,tx,entitlements:ledger.entitlements,time:accounts.time,grantFixture,requireThat,exact});
    if(fixtureAscension)ledger.ascension=attachAscension({ledger,authenticated:accounts.authenticated,requireThat,integer,exact});
  }
  return Object.freeze(ledger);
}
module.exports=Object.freeze({openLedger,LedgerError,LIMITS});
