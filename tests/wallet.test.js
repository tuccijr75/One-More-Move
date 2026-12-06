"use strict";
const {test}=require("node:test"),a=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {generateKeyPairSync,sign,createHash,randomUUID}=require("node:crypto");
const {openLedger}=require("../rewards/ledger.js"),{CATALOG_VERSION,catalog}=require("../app/rewards.js");
const {fixtureWalletAccess}=require("../rewards/ui/access.js"),{createWallet,mountWallet}=require("../rewards/ui/wallet.js");
const keys=generateKeyPairSync("ed25519"),now=1800000000000;
const issuer={issuer:"fixture-competition",audience:"fixture-rewards",scope:"fixture-scope",keyId:"fixture-key",publicKey:keys.publicKey};
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"omm-wallet-"));const l=openLedger(path.join(dir,"ledger.db"),{fixtureIssuer:issuer,clock:()=>now});
 t.after(()=>{l.close();fs.rmSync(dir,{recursive:true,force:true})});
 function link(n){
  const c=l.accounts.issueChallenge(),body=JSON.stringify({version:1,environment:"fixture",issuer:issuer.issuer,audience:issuer.audience,scope:issuer.scope,keyId:issuer.keyId,purpose:"link",eventId:"fixture-event-"+randomUUID(),issuedAt:now,expiresAt:now+1000,challenge:c.challenge,browserProofHash:c.browserProofHash,subject:"fixture-sub-"+createHash("sha256").update(String(n)).digest("hex")});
  const r=l.accounts.completeLink({challenge:c.challenge,browserProof:c.browserProof,envelope:{body,signature:sign(null,Buffer.from(body),keys.privateKey).toString("hex")}});
  return {...r,access:fixtureWalletAccess(l.accounts,r.token)};
 }
 function grant(x,n,id){return l.grantFixture({account:x.accountId,operationId:"op-grant-"+id,awardRef:"fixture-grant-"+id,amount:n})}
 function buy(x,id){return l.accounts.purchase(x.token,{operationId:id,rewardId:"shockwave",quantity:1,catalogVersion:CATALOG_VERSION})}
 return {l,link,grant,buy};
}
const blank=over=>({access:()=>"connected",wallet:()=>({balance:0}),history:()=>[],recoverPurchase:()=>null,...over});
test("unknown balance is not zero; authenticated empty account is zero",async t=>{
 const f=fixture(t),x=f.link(1),w=createWallet();a.equal(w.getState().balance,null);await w.setAccess(x.access);
 a.equal(w.getState().balance,0);a.deepEqual(w.getState().rows,[]);await w.setAccess(null);a.equal(w.getState().balance,null);
});
test("real ledger history pagination uses sequence cursor and current balance",async t=>{
 const f=fixture(t),x=f.link(1),y=f.link(2);f.grant(x,1000,"a");f.grant(y,800,"b");f.buy(x,"op-buy-a");f.grant(x,100,"c");
 const w=createWallet({pageSize:2});await w.setAccess(x.access);a.equal(w.getState().balance,750);a.equal(w.getState().rows.length,2);
 const cursor=w.getState().nextAfter;a.ok(cursor>0);await w.next();a.equal(w.getState().after,cursor);a.equal(w.getState().rows.length,1);
 a.equal(w.getState().nextAfter,null);a.equal(w.getState().rows[0].delta,100);await w.refresh();a.equal(w.getState().rows.length,2);
 a.equal(JSON.stringify(w.getState()).includes("op-buy-a"),false);
});
test("purchase recovery is read-only; historical balance is not current",async t=>{
 const f=fixture(t),x=f.link(1);f.grant(x,1000,"a");f.buy(x,"op-buy-a");f.grant(x,500,"b");const w=createWallet();await w.setAccess(x.access);
 await w.recoverPurchase("op-buy-a");a.equal(w.getState().recovery,"confirmed");a.equal(w.getState().balance,1150);
 a.equal(f.l.accounts.wallet(x.token).inventory.shockwave,1);await w.recoverPurchase("op-grant-a");a.equal(w.getState().recovery,"unconfirmed");
});
test("cross-account recovery and revoked session fail closed",async t=>{
 const f=fixture(t),x=f.link(1),y=f.link(2);f.grant(x,1000,"a");f.buy(x,"op-buy-a");
 const w=createWallet();await w.setAccess(y.access);await w.recoverPurchase("op-buy-a");a.equal(w.getState().recovery,"unconfirmed");a.equal(w.getState().balance,0);
 f.l.accounts.logout(y.token);await w.refresh();a.equal(w.getState().status,"reauthentication_required");a.equal(w.getState().balance,null);a.deepEqual(w.getState().rows,[]);
});
test("late prior-account wallet response cannot publish or query old history",async()=>{
 let resolve,calls=0;const w=createWallet();const old=w.setAccess(blank({wallet:()=>new Promise(r=>{resolve=r}),history:()=>{calls++;return []}}));
 await Promise.resolve();await w.setAccess(blank({wallet:()=>({balance:42})}));resolve({balance:999});await old;
 a.equal(w.getState().balance,42);a.equal(calls,0);
});
test("logout during history or recovery discards prior response",async()=>{
 for(const phase of ["history","recoverPurchase"]){
  let resolve,armed=false;const w=createWallet();const b=blank({[phase]:()=>armed?new Promise(r=>{resolve=r}):phase==="history"?[]:null});
  await w.setAccess(b);armed=true;const work=phase==="history"?w.refresh():w.recoverPurchase("op-buy-a");while(!resolve)await Promise.resolve();
  await w.setAccess(null);resolve(phase==="history"?[]:null);await work;a.equal(w.getState().status,"disconnected");a.equal(w.getState().balance,null);
 }
});
test("busy clicks are serialized and account statuses suppress reads",async()=>{
 let resolve,calls=0;const w=createWallet();const work=w.setAccess(blank({wallet:()=>{calls++;return new Promise(r=>{resolve=r})}}));
 await Promise.resolve();a.equal(await w.refresh(),false);a.equal(await w.recoverPurchase("op-buy-a"),false);resolve({balance:1});await work;a.equal(calls,1);
 for(const status of ["held","disconnected","unavailable","reauthentication_required"]){await w.setAccess(blank({access:()=>status,wallet:()=>{throw Error("read")}}));a.equal(w.getState().status,status);a.equal(w.getState().balance,null)}
});
test("malformed data and unavailable service clear values; errors stay private",async()=>{
 const w=createWallet();await w.setAccess(blank({wallet:()=>({balance:10})}));await w.setAccess(blank({wallet:()=>({balance:-1})}));a.equal(w.getState().status,"unavailable");a.equal(w.getState().balance,null);
 await w.setAccess(blank({history:()=>{throw Error("secret test text")}}));a.equal(JSON.stringify(w.getState()).includes("secret"),false);
 const duplicate={sequence:1,kind:"grant",delta:5,balanceAfter:5,rewardId:null,quantity:0};await w.setAccess(blank({history:()=>[duplicate,duplicate]}));a.equal(w.getState().status,"unavailable");
 a.throws(()=>w.recoverPurchase("invalid"));w.dispose();a.equal(await w.refresh(),false);
});
test("DOM construction uses text nodes, status, disabled controls and cleanup",async()=>{
 class Node {constructor(tag,doc){this.tag=tag;this.ownerDocument=doc;this.children=[];this.attrs={};this.textContent=""}
  append(...n){this.children.push(...n)}replaceChildren(...n){this.children=n}setAttribute(k,v){this.attrs[k]=v}addEventListener(k,v){this[k]=v}}
 const doc={createElement:tag=>new Node(tag,doc)},root=doc.createElement("div"),w=createWallet();
 const unmount=mountWallet(root,w,catalog);const s=root.children[0];a.equal(s.children[2].attrs.role,"status");a.equal(s.children[6].children[1].disabled,true);
 await w.setAccess(blank({wallet:()=>({balance:1234})}));a.equal(s.children[1].textContent,"1,234 MC");a.equal(s.attrs["aria-busy"],"false");unmount();a.equal(root.children.length,0);
});
