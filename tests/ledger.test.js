"use strict";
const assert=require("node:assert/strict");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {DatabaseSync}=require("node:sqlite");
const {openLedger,LIMITS}=require("../rewards/ledger.js");
const {catalog,CATALOG_VERSION}=require("../app/rewards.js");
const dir=fs.mkdtempSync(path.join(os.tmpdir(),"omm-ledger-test-"));
const account="test-alpha",other="test-beta";
let n=0,passed=0;
const reject=(fn,code)=>assert.throws(fn,e=>e.code===code);
const grant=(l,amount=20000,operationId="op-grant",awardRef="fixture-alpha",a=account)=>l.grantFixture({account:a,amount,operationId,awardRef});
const buy=(l,rewardId="shockwave",quantity=1,operationId="op-buy",a=account,catalogVersion=CATALOG_VERSION)=>l.purchase({account:a,operationId,rewardId,quantity,catalogVersion});
function test(name,fn) {
 const filename=path.join(dir,"ledger-"+(++n)+".db");let l=openLedger(filename);
 try{fn(l,filename);passed++;console.log("PASS "+name);}finally{l.close();}
}
try{
test("empty wallet and synthetic-only identity",l=>{assert.deepEqual(l.wallet(account),{balance:0,inventory:{}});reject(()=>l.wallet("player-real"),"SYNTHETIC_ACCOUNT_REQUIRED");reject(()=>grant(l,1,"op-g","fixture-g","real"),"SYNTHETIC_ACCOUNT_REQUIRED");});
test("exact grant retry returns original receipt",l=>{const r=grant(l,1000);assert.deepEqual(grant(l,1000),r);assert.equal(l.wallet(account).balance,1000);assert.equal(l.history(account).length,1);});
test("duplicate award different operation and account",l=>{grant(l);reject(()=>grant(l,20000,"op-next"),"DUPLICATE_AWARD");reject(()=>grant(l,20000,"op-other","fixture-alpha",other),"DUPLICATE_AWARD");assert.equal(l.wallet(other).balance,0);});
test("operation conflicts payload account and type",l=>{grant(l);reject(()=>grant(l,1),"OPERATION_CONFLICT");reject(()=>grant(l,20000,"op-grant","fixture-alpha",other),"OPERATION_CONFLICT");reject(()=>buy(l,"shockwave",1,"op-grant"),"OPERATION_CONFLICT");assert.equal(l.recover(other,"op-grant"),null);});
test("invalid grants and balance overflow",l=>{for(const a of [0,-1,1.5,NaN,Infinity,LIMITS.balance+1])reject(()=>grant(l,a),"BAD_GRANT");grant(l,LIMITS.balance);reject(()=>grant(l,1,"op-plus","fixture-plus"),"BALANCE_LIMIT");assert.equal(l.wallet(account).balance,LIMITS.balance);assert.equal(l.history(account).length,1);});
test("purchase debits server catalog price and allocates quantity",l=>{grant(l);const r=buy(l,"shockwave",2);assert.equal(r.delta,-700);assert.equal(r.inventoryAfter,2);assert.deepEqual(l.wallet(account),{balance:19300,inventory:{shockwave:2}});});
test("all eleven catalog entries purchase at pinned price",l=>{grant(l,100000);let expected=100000;for(const [id,item] of Object.entries(catalog)){expected-=item.price;assert.equal(buy(l,id,1,"op-"+id).delta,-item.price);}assert.equal(l.wallet(account).balance,expected);assert.equal(Object.keys(l.wallet(account).inventory).length,11);});
test("purchase exact retry after later spend retains original receipt",l=>{grant(l);const r=buy(l);buy(l,"demolition",1,"op-second");assert.deepEqual(buy(l),r);assert.deepEqual(l.recover(account,"op-buy"),r);assert.equal(l.wallet(account).balance,19450);assert.equal(l.history(account).length,3);});
test("insufficient funds has no inventory or journal effect",l=>{grant(l,199);reject(()=>buy(l,"demolition"),"INSUFFICIENT_CREDITS");assert.deepEqual(l.wallet(account),{balance:199,inventory:{}});assert.equal(l.recover(account,"op-buy"),null);assert.equal(l.history(account).length,1);});
test("equipment cannot be stacked or purchased twice",l=>{grant(l,50000);reject(()=>buy(l,"dominion-core",2),"EQUIPMENT_QUANTITY");buy(l,"dominion-core");reject(()=>buy(l,"dominion-core",1,"op-second"),"ALREADY_OWNED");assert.deepEqual(l.wallet(account),{balance:40000,inventory:{"dominion-core":1}});});
test("request validation, no client price or unknown reward",l=>{grant(l);reject(()=>buy(l,"toString"),"UNKNOWN_REWARD");reject(()=>buy(l,"shockwave",1,"op-buy",account,CATALOG_VERSION+1),"CATALOG_VERSION");for(const q of [0,-1,1.2,101])reject(()=>buy(l,"shockwave",q),"BAD_PURCHASE");reject(()=>l.purchase({account,operationId:"op-spoof",rewardId:"shockwave",quantity:1,catalogVersion:CATALOG_VERSION,price:0}),"BAD_REQUEST");assert.equal(l.history(account).length,1);});
test("wallet and history are account isolated with bounded cursor",l=>{grant(l);grant(l,500,"op-other","fixture-other",other);buy(l);const page=l.history(account,{limit:1});assert.equal(page.length,1);assert.equal(l.history(account,{after:page[0].sequence}).length,1);assert.equal(l.history(other).length,1);assert.equal(l.wallet(other).balance,500);reject(()=>l.history(account,{limit:101}),"BAD_PAGE");});
test("inventory ceiling rejects entire purchase",l=>{grant(l,10000000);for(let i=0;i<100;i++)buy(l,"demolition",100,"op-bulk-"+i);const before=l.wallet(account);assert.equal(before.inventory.demolition,10000);reject(()=>buy(l,"demolition",1,"op-over"),"INVENTORY_LIMIT");assert.deepEqual(l.wallet(account),before);});
test("independent connection recovers durable receipt", (l,file)=>{grant(l);const r=buy(l);const reopened=openLedger(file);try{assert.deepEqual(reopened.recover(account,"op-buy"),r);assert.deepEqual(reopened.wallet(account),l.wallet(account));assert.deepEqual(buy(reopened),r);}finally{reopened.close();}});
test("append-only SQL guards reject update delete and replace",(l,file)=>{grant(l);const raw=new DatabaseSync(file);try{raw.exec("PRAGMA recursive_triggers=ON");assert.throws(()=>raw.exec("UPDATE reward_journal SET delta=1"),/append-only/);assert.throws(()=>raw.exec("DELETE FROM reward_journal"),/append-only/);assert.throws(()=>raw.exec("INSERT OR REPLACE INTO reward_journal SELECT * FROM reward_journal"),/append-only/);}finally{raw.close();}assert.equal(l.wallet(account).balance,20000);});
test("forced SQL failure rolls back both effects and retry succeeds",(l,file)=>{grant(l);const raw=new DatabaseSync(file);try{raw.exec("CREATE TRIGGER fixture_fail AFTER INSERT ON reward_journal WHEN NEW.kind='purchase' BEGIN SELECT RAISE(ABORT,'forced failure'); END;");assert.throws(()=>buy(l),/forced failure/);assert.deepEqual(l.wallet(account),{balance:20000,inventory:{}});assert.equal(l.recover(account,"op-buy"),null);raw.exec("DROP TRIGGER fixture_fail");}finally{raw.close();}assert.equal(buy(l).balanceAfter,19650);});
test("writer lock prevents concurrent stale spend",(l,file)=>{grant(l,350);const rival=openLedger(file,{busyMs:0}),raw=new DatabaseSync(file);try{raw.exec("BEGIN IMMEDIATE");assert.throws(()=>buy(rival),/locked|busy/i);raw.exec("ROLLBACK");buy(l);reject(()=>buy(rival,"shockwave",1,"op-rival"),"INSUFFICIENT_CREDITS");assert.deepEqual(rival.wallet(account),{balance:0,inventory:{shockwave:1}});}finally{raw.close();rival.close();}});
test("foreign database rejected without schema mutation",()=>{const foreign=path.join(dir,"foreign.db"),raw=new DatabaseSync(foreign);raw.exec("CREATE TABLE unrelated(x TEXT)");raw.close();reject(()=>openLedger(foreign),"WRONG_DATABASE");const check=new DatabaseSync(foreign);try{assert.equal(check.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type='table'").get().n,1);}finally{check.close();}});
console.log("Ledger: "+passed+"/"+n+" passed");
}finally{fs.rmSync(dir,{recursive:true,force:true});}
