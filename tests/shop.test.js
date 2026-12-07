"use strict";
const {test}=require("node:test"),a=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path"),{DatabaseSync}=require("node:sqlite");
const {generateKeyPairSync,sign,createHash,randomUUID}=require("node:crypto");
const {openLedger}=require("../rewards/ledger.js"),{catalog,CATALOG_VERSION}=require("../app/rewards.js");
const {openPurchaseJournal}=require("../rewards/ui/shop-access.js"),{createShop}=require("../rewards/ui/shop.js");
const keys=generateKeyPairSync("ed25519"),now=1800000000000;
const issuer={issuer:"fixture-competition",audience:"fixture-rewards",scope:"fixture-scope",keyId:"fixture-key",publicKey:keys.publicKey};
function setup(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"omm-shop-")),file=path.join(dir,"ledger.db"),pending=path.join(dir,"pending.db");
 const l=openLedger(file,{fixtureIssuer:issuer,clock:()=>now}),journals=[];
 const open=()=>{const j=openPurchaseJournal(pending);journals.push(j);return j};const j=open();
 t.after(()=>{for(const p of journals)p.close();l.close();fs.rmSync(dir,{recursive:true,force:true})});
 function link(n){
  const c=l.accounts.issueChallenge(),body=JSON.stringify({version:1,environment:"fixture",issuer:issuer.issuer,audience:issuer.audience,scope:issuer.scope,keyId:issuer.keyId,purpose:"link",eventId:"fixture-event-"+randomUUID(),issuedAt:now,expiresAt:now+1000,challenge:c.challenge,browserProofHash:c.browserProofHash,subject:"fixture-sub-"+createHash("sha256").update(String(n)).digest("hex")});
  return l.accounts.completeLink({challenge:c.challenge,browserProof:c.browserProof,envelope:{body,signature:sign(null,Buffer.from(body),keys.privateKey).toString("hex")}});
 }
 function grant(x,amount,id=randomUUID()){return l.grantFixture({account:x.accountId,operationId:"op-grant-"+id,awardRef:"fixture-grant-"+id,amount})}
 function bind(x,accounts=l.accounts,journal=j){return journal.bind(accounts,x.token)}
 return {dir,pending,l,j,open,link,grant,bind};
}
const q=(id="shockwave",quantity=1)=>({rewardId:id,quantity,catalogVersion:CATALOG_VERSION,total:catalog[id].price*quantity});
const reject=(fn,code)=>a.throws(fn,e=>e.code===code);
test("catalog, exact quote, cancellation and authoritative balance/inventory",async t=>{
 const f=setup(t),x=f.link(1);f.grant(x,1000);const shop=createShop();await shop.setAccess(f.bind(x));
 a.equal(shop.getState().items.length,11);a.equal(shop.getState().balance,1000);a.equal(shop.quote("shockwave",3),false);
 a.equal(shop.quote("shockwave",2),true);a.deepEqual(shop.getState().quote,q("shockwave",2));shop.cancel();a.equal(f.l.accounts.wallet(x.token).balance,1000);
 shop.quote("shockwave",2);await shop.confirm();a.equal(shop.getState().balance,300);a.equal(shop.getState().items.find(i=>i.id==="shockwave").owned,2);a.equal(shop.getState().notice,"confirmed");
 a.equal(shop.quote("demolition"),true);await shop.confirm();a.equal(f.l.accounts.wallet(x.token).balance,100);
});
test("all eleven items use ledger catalog prices and unique equipment",t=>{
 const f=setup(t),x=f.link(1);f.grant(x,100000);const b=f.bind(x);let cost=0;
 for(const item of Object.values(catalog)){a.equal(b.purchase(q(item.id)).outcome,"confirmed");cost+=item.price}
 const v=b.view();a.equal(v.balance,100000-cost);a.equal(Object.keys(v.inventory).length,11);
 reject(()=>b.purchase(q("dominion-core")),"ALREADY_OWNED");reject(()=>b.purchase(q("dominion-core",2)),"BAD_CONFIRMATION");
 reject(()=>b.purchase({...q(),total:1}),"BAD_CONFIRMATION");reject(()=>b.purchase({...q(),catalogVersion:2}),"BAD_CONFIRMATION");
 a.equal(b.view().pending,null);
});
test("atomic account view tracks owned, reserved, available and active run",async t=>{
 const f=setup(t),x=f.link(1);f.grant(x,1000);const b=f.bind(x);b.purchase(q("shockwave",2));
 const r=f.l.reserveFixture({account:x.accountId,operationId:"op-reserve-shop",runId:1,mode:"ASCENSION",catalogVersion:1,loadout:{equipment:null,consumables:["shockwave"]},snapshot:"fixture-shop"});
 a.deepEqual(b.view().inventory,{shockwave:2});a.deepEqual(b.view().available,{shockwave:1});a.equal(b.view().activeRun,true);
 const shop=createShop();await shop.setAccess(b);a.equal(shop.getState().items.find(i=>i.id==="shockwave").reserved,1);a.equal(shop.select(null,["shockwave"]),false);
 f.l.commitFixture({account:x.accountId,operationId:"op-close-shop",runId:1,expectedRevision:r.revision,expectedDigest:r.digest,kind:"close",slot:null,snapshot:"fixture-close"});
 await shop.refresh();a.equal(shop.getState().activeRun,false);a.equal(shop.getState().items.find(i=>i.id==="shockwave").available,2);
});
test("loadout validation reuses canonical duplicate, portal and ownership rules",async t=>{
 const f=setup(t),x=f.link(1);f.grant(x,20000);const b=f.bind(x);for(const id of ["repulsion-core","shockwave","snare","rift-manipulator","portal-shift"])b.purchase(q(id));
 const shop=createShop();await shop.setAccess(b);
 a.equal(shop.select("repulsion-core",["shockwave"]),false);a.equal(shop.select("rift-manipulator",["portal-shift"]),false);
 a.equal(shop.select(null,["snare","snare"]),false);a.equal(shop.select(null,["demolition"]),false);
 a.equal(shop.select("repulsion-core",["snare","portal-shift"]),true);a.deepEqual(shop.getState().loadout,{equipment:"repulsion-core",consumables:["snare","portal-shift"]});
 a.equal(b.view().activeRun,false);
});
test("lost response after debit survives journal restart and new session",t=>{
 const f=setup(t),x=f.link(1);f.grant(x,1000);
 const unreliable={...f.l.accounts,purchase(token,input){f.l.accounts.purchase(token,input);throw Error("lost response")}};
 a.throws(()=>f.bind(x,unreliable).purchase(q()),/lost response/);a.equal(f.l.accounts.wallet(x.token).balance,650);f.j.close();
 const b=f.bind(f.link(1),f.l.accounts,f.open());a.deepEqual(b.view().pending,q());a.equal(b.checkPurchase().outcome,"confirmed");a.equal(b.view().pending,null);a.equal(b.view().balance,650);a.equal(b.view().inventory.shockwave,1);
});
test("failure before debit requires explicit exact retry, never new request",t=>{
 const f=setup(t),x=f.link(1);f.grant(x,1000);let first;
 const unreliable={...f.l.accounts,purchase(token,input){first=input;throw Error("before debit")}};
 a.throws(()=>f.bind(x,unreliable).purchase(q()),/before debit/);const b=f.bind(x);
 a.equal(b.checkPurchase().outcome,"unconfirmed");reject(()=>b.purchase(q("demolition")),"PENDING_PURCHASE");
 const retry={...f.l.accounts,purchase(token,input){a.deepEqual(input,first);return f.l.accounts.purchase(token,input)}};
 a.equal(f.bind(x,retry).retryPurchase().outcome,"confirmed");a.equal(b.view().balance,650);a.equal(b.retryPurchase().outcome,"none");
});
test("pending records are account isolated across logout/relink and different sessions",t=>{
 const f=setup(t),x=f.link(1),y=f.link(2);f.grant(x,1000);f.grant(y,500);
 a.throws(()=>f.bind(x,{...f.l.accounts,purchase(){throw Error("interrupt")}}).purchase(q()));
 a.equal(f.bind(y).view().pending,null);a.equal(f.bind(y).checkPurchase().outcome,"none");a.equal(f.bind(y).purchase(q("demolition")).outcome,"confirmed");
 f.l.accounts.logout(x.token);reject(()=>f.bind(x).view(),"SESSION_UNAVAILABLE");
 const b=f.bind(f.link(1));a.deepEqual(b.view().pending,q());a.equal(b.retryPurchase().outcome,"confirmed");a.equal(b.view().balance,650);a.equal(f.bind(y).view().balance,300);
});
test("authoritative rejection on retry clears pending without second debit",t=>{
 const f=setup(t),x=f.link(1);f.grant(x,500);a.throws(()=>f.bind(x,{...f.l.accounts,purchase(){throw Error("interrupt")}}).purchase(q()));
 f.l.accounts.purchase(x.token,{operationId:"op-other-spend",rewardId:"demolition",quantity:2,catalogVersion:1});
 const b=f.bind(x);a.deepEqual(b.retryPurchase(),{outcome:"rejected",reason:"INSUFFICIENT_CREDITS"});a.equal(b.view().pending,null);a.equal(b.view().balance,100);
});
test("mismatched recovered receipt fails closed and preserves pending",t=>{
 const f=setup(t),x=f.link(1);f.grant(x,1000);a.throws(()=>f.bind(x,{...f.l.accounts,purchase(){throw Error("interrupt")}}).purchase(q()));
 const b=f.bind(x,{...f.l.accounts,recover(){return {kind:"purchase",operationId:"op-wrong",rewardId:"shockwave",quantity:1,delta:-350}}});
 reject(()=>b.checkPurchase(),"PENDING_RECEIPT_CONFLICT");a.deepEqual(f.bind(x).view().pending,q());a.equal(f.bind(x).view().balance,1000);
});
test("journal rejects unrelated database without altering it",t=>{
 const f=setup(t),file=path.join(f.dir,"foreign.db"),db=new DatabaseSync(file);db.exec("CREATE TABLE other(x TEXT)");db.close();
 const before=fs.readFileSync(file);reject(()=>openPurchaseJournal(file),"PENDING_SCHEMA");a.deepEqual(fs.readFileSync(file),before);
});
const blank=over=>({access:()=>"connected",view:()=>({balance:1000,inventory:{},available:{},activeRun:false,pending:null,catalogVersion:1}),purchase:()=>({outcome:"confirmed"}),checkPurchase:()=>({outcome:"none"}),retryPurchase:()=>({outcome:"none"}),...over});
test("busy confirmation serialized; stale account response ignored",async()=>{
 const shop=createShop();let resolve,calls=0;await shop.setAccess(blank({purchase:()=>{calls++;return new Promise(r=>resolve=r)}}));shop.quote("shockwave");const work=shop.confirm();
 await Promise.resolve();a.equal(await shop.confirm(),false);a.equal(shop.quote("demolition"),false);await shop.setAccess(blank({view:()=>({balance:3,inventory:{},available:{},activeRun:false,pending:null,catalogVersion:1})}));resolve({outcome:"confirmed"});await work;
 a.equal(calls,1);a.equal(shop.getState().balance,3);a.equal(shop.getState().notice,null);
});
test("unknown balance, malformed reservation and held sessions fail closed",async()=>{
 const shop=createShop();a.equal(shop.getState().balance,null);await shop.setAccess(blank({view:()=>({balance:1,inventory:{},available:{shockwave:1},activeRun:false,pending:null,catalogVersion:1})}));a.equal(shop.getState().status,"unavailable");a.equal(shop.getState().balance,null);
 await shop.setAccess(blank({access:()=>"held",view:()=>{throw Error("must not read")}}));a.equal(shop.getState().status,"held");a.equal(shop.quote("shockwave"),false);
});
test("pending view blocks all new purchases and loads actual state after receipt",async t=>{
 const f=setup(t),x=f.link(1);f.grant(x,1000);const shop=createShop();await shop.setAccess(f.bind(x,{...f.l.accounts,purchase(token,input){f.l.accounts.purchase(token,input);throw Error("lost")}}));
 shop.quote("shockwave");await shop.confirm();a.equal(shop.getState().balance,null);await shop.setAccess(f.bind(x));a.deepEqual(shop.getState().pending,q());a.equal(shop.quote("demolition"),false);a.equal(shop.select(null,["shockwave"]),false);
 await shop.checkPurchase();a.equal(shop.getState().pending,null);a.equal(shop.getState().balance,650);
});

test("awaited shop authority cannot hold the journal writer lock; single account dispatch is fenced",async t=>{
 const f=setup(t),x=f.link(1);f.grant(x,1000);
 let release,entered;
 const ready=new Promise(r=>entered=r),wait=new Promise(r=>release=r);
 const probe=()=>{const d=new DatabaseSync(f.pending);try{d.exec("PRAGMA busy_timeout=0;BEGIN IMMEDIATE;ROLLBACK")}finally{d.close()}};
 let pause=false;
 const accounts={...f.l.accounts,async shopContext(token){probe();const v=f.l.accounts.shopContext(token);if(pause){pause=false;entered();await wait}probe();return v},async recover(token,id){probe();return f.l.accounts.recover(token,id)},async purchase(token,input){probe();return f.l.accounts.purchase(token,input)}};
 const opts={accountId:x.accountId},b=f.j.bind(accounts,x.token,opts),other=f.j.bind(accounts,x.token,opts);
 await b.view();pause=true;const pending=b.purchase(q());await ready;
 a.throws(()=>other.purchase(q("demolition")),{code:"SHOP_BUSY"});
 a.throws(()=>b.retryPurchase(),{code:"SHOP_BUSY"});release();
 a.equal((await pending).outcome,"confirmed");a.equal((await b.view()).balance,650);
 a.equal(f.l.accounts.wallet(x.token).inventory.shockwave,1);
 a.equal(f.l.accounts.recoverLink,undefined);
 await a.rejects(()=>f.j.bind(accounts,x.token).view(),{code:"RECOVERY_ACCOUNT"})
});
test("async purchase rejection and malformed receipt preserve exact pending semantics",async t=>{
 const f=setup(t),x=f.link(1);f.grant(x,500);const opts={accountId:x.accountId};
 const accounts={...f.l.accounts,async shopContext(token){return f.l.accounts.shopContext(token)},async recover(token,id){return f.l.accounts.recover(token,id)},async purchase(){throw Error("lost before debit")}};
 const b=f.j.bind(accounts,x.token,opts);await a.rejects(()=>b.purchase(q()),/lost before debit/);
 a.deepEqual((await b.view()).pending,q());
 f.l.accounts.purchase(x.token,{operationId:"op-async-other",rewardId:"demolition",quantity:2,catalogVersion:1});
 const retry=f.j.bind({...accounts,async purchase(token,input){return f.l.accounts.purchase(token,input)}},x.token,opts);
 a.deepEqual(await retry.retryPurchase(),{outcome:"rejected",reason:"INSUFFICIENT_CREDITS"});
 a.equal((await retry.view()).pending,null);
});
