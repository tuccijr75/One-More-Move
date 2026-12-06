"use strict";
const {test}=require("node:test"),a=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path"),{DatabaseSync}=require("node:sqlite");
const {generateKeyPairSync,sign,createHash,randomUUID}=require("node:crypto"),{spawn}=require("node:child_process");
const {openLedger}=require("../rewards/ledger.js"),{CATALOG_VERSION}=require("../app/rewards.js");
const BASE=1800000000000,DAY=86400000,keys=generateKeyPairSync("ed25519"),other=generateKeyPairSync("ed25519");
const config={issuer:"fixture-competition",audience:"fixture-rewards",scope:"fixture-scope",keyId:"fixture-key",publicKey:keys.publicKey};
const hash=x=>createHash("sha256").update(x).digest("hex"),subject=n=>"fixture-sub-"+hash(String(n));
const reject=(fn,code)=>a.throws(fn,e=>e.code===code);
function setup(t,{legacy=false}={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"omm-accounts-")),file=path.join(dir,"ledger.db");let now=BASE;
 const handles=new Set(),options=()=>({fixtureIssuer:config,clock:()=>now,busyMs:5000});
 const open=opts=>{const l=openLedger(file,{...options(),...opts});handles.add(l);return l};
 const close=l=>{l.close();handles.delete(l)};
 t.after(()=>{for(const l of handles)l.close();fs.rmSync(dir,{recursive:true,force:true})});
 return {file,open,close,l:open(legacy?{fixtureIssuer:null}:{}),now:()=>now,at:n=>{now=n},options};
}
function signed(f,c,n=1,over={},key=keys.privateKey){
 const b={version:1,environment:"fixture",issuer:config.issuer,audience:config.audience,scope:config.scope,keyId:config.keyId,purpose:"link",eventId:"fixture-event-"+randomUUID(),issuedAt:f.now(),expiresAt:Math.min(f.now()+1000,c.expiresAt),challenge:c.challenge,browserProofHash:c.browserProofHash,subject:subject(n),...over};
 const body=JSON.stringify(b);return {body,signature:sign(null,Buffer.from(body),key).toString("hex")};
}
function request(f,c,n=1,over={},key=keys.privateKey){return {challenge:c.challenge,browserProof:c.browserProof,envelope:signed(f,c,n,over,key)}}
function link(f,n=1,l=f.l){const c=l.accounts.issueChallenge();return l.accounts.completeLink(request(f,c,n))}
function grant(l,id,amount=1000,suffix="one"){return l.grantFixture({account:id,operationId:"op-grant-"+suffix,awardRef:"fixture-grant-"+suffix,amount})}
function buy(op="op-buy"){return {operationId:op,rewardId:"shockwave",quantity:1,catalogVersion:CATALOG_VERSION}}
function raw(f,fn){const db=new DatabaseSync(f.file);try{return fn(db)}finally{db.close()}}
function count(f,name){return raw(f,db=>db.prepare("SELECT count(*) n FROM "+name).get().n)}
test("fresh link binds one opaque account; only hashes stored; no client grant or run mutation",t=>{
 const f=setup(t),c=f.l.accounts.issueChallenge(),r=f.l.accounts.completeLink(request(f,c));
 a.match(r.accountId,/^test-[a-f0-9]{32}$/);a.match(r.token,/^[a-f0-9]{64}$/);
 a.deepEqual(f.l.accounts.wallet(r.token),{balance:0,inventory:{}});
 a.equal(f.l.accounts.grantFixture,undefined);a.equal(f.l.accounts.reserveFixture,undefined);a.equal(f.l.accounts.holdAccountFixture,undefined);
 const stored=raw(f,db=>({challenge:db.prepare("SELECT * FROM reward_challenge").get(),session:db.prepare("SELECT * FROM reward_session").get()}));
 a.equal(stored.challenge.hash,hash(c.challenge));a.equal(stored.challenge.proof_hash,hash(c.browserProof));a.equal(stored.session.hash,hash(r.token));
 const dump=JSON.stringify(stored);for(const secret of [r.token,c.browserProof,c.challenge])a.equal(dump.includes(secret),false);
});
test("challenge, signed actor scope and proof-of-possession checked before admission",t=>{
 const f=setup(t),c=f.l.accounts.issueChallenge(),r=request(f,c);
 reject(()=>f.l.accounts.completeLink({...r,browserProof:hash("wrong")}),"CHALLENGE_UNAVAILABLE");
 reject(()=>f.l.accounts.completeLink({...r,envelope:signed(f,c,1,{},other.privateKey)}),"SIGNATURE");
 reject(()=>f.l.accounts.completeLink({...r,envelope:signed(f,c,1,{audience:"fixture-other"})}),"ASSERTION_SCOPE");
 reject(()=>f.l.accounts.completeLink({...r,envelope:signed(f,c,1,{browserProofHash:hash("other")})}),"LINK_BINDING");
 reject(()=>f.l.accounts.completeLink({...r,accountId:"test-other"}),"LINK_REQUEST");
 a.equal(count(f,"reward_account"),0);a.equal(count(f,"reward_link_event"),0);
 a.equal(f.l.accounts.completeLink(r).accountId.startsWith("test-"),true);
});
test("one-time challenge and event survive connection restart",t=>{
 const f=setup(t),c=f.l.accounts.issueChallenge(),r=request(f,c,1,{eventId:"fixture-once"}),first=f.l.accounts.completeLink(r);
 f.close(f.l);const l=f.open();
 reject(()=>l.accounts.completeLink(r),"CHALLENGE_UNAVAILABLE");
 const fresh=l.accounts.issueChallenge();reject(()=>l.accounts.completeLink(request(f,fresh,1,{eventId:"fixture-once"})),"LINK_REPLAY");
 a.equal(l.accounts.completeLink(request(f,fresh)).accountId,first.accountId);
 a.equal(count(f,"reward_account"),1);a.equal(count(f,"reward_session"),2);a.equal(count(f,"reward_link_event"),2);
});
test("challenge expiry boundary and assertion lifetime enforced",t=>{
 const f=setup(t),c=f.l.accounts.issueChallenge();f.at(c.expiresAt);
 reject(()=>f.l.accounts.completeLink(request(f,c)),"CHALLENGE_UNAVAILABLE");
 const fresh=f.l.accounts.issueChallenge();reject(()=>f.l.accounts.completeLink(request(f,fresh,1,{expiresAt:f.now()})),"ASSERTION_TIME");
 a.equal(count(f,"reward_account"),0);
});
test("authenticated wallet, inventory and journal cannot select another account",t=>{
 const f=setup(t),x=link(f,1),y=link(f,2);grant(f.l,x.accountId,1000,"x");grant(f.l,y.accountId,500,"y");
 const r=f.l.accounts.purchase(x.token,buy());a.equal(r.delta,-350);a.equal(r.balanceAfter,650);
 a.deepEqual(f.l.accounts.wallet(x.token),{balance:650,inventory:{shockwave:1}});
 a.deepEqual(f.l.accounts.availableInventory(x.token),{shockwave:1});
 a.deepEqual(f.l.accounts.wallet(y.token),{balance:500,inventory:{}});
 a.equal(f.l.accounts.history(y.token).length,1);a.equal(f.l.accounts.recover(y.token,"op-buy"),null);
 reject(()=>f.l.accounts.purchase(y.token,{...buy("op-spoof"),account:x.accountId}),"BAD_REQUEST");
 reject(()=>f.l.accounts.purchase(y.token,buy()),"OPERATION_CONFLICT");
 reject(()=>f.l.accounts.wallet(x.accountId),"SESSION_UNAVAILABLE");
 a.deepEqual(f.l.accounts.purchase(x.token,buy()),r);
});
test("fresh link recovers same account and committed purchase after lost response",t=>{
 const f=setup(t),x=link(f);grant(f.l,x.accountId);const r=f.l.accounts.purchase(x.token,buy());f.close(f.l);
 const l=f.open(),y=link(f,1,l);a.equal(y.accountId,x.accountId);a.notEqual(y.token,x.token);
 a.deepEqual(l.accounts.recover(y.token,"op-buy"),r);a.deepEqual(l.accounts.purchase(y.token,buy()),r);
 a.equal(l.accounts.wallet(y.token).balance,650);a.equal(count(f,"reward_account"),1);
});
test("idle expiry is exclusive at 24h; successful activity slides idle only",t=>{
 const f=setup(t),x=link(f);f.at(BASE+DAY-1);a.equal(f.l.accounts.wallet(x.token).balance,0);
 f.at(BASE+2*DAY-1);reject(()=>f.l.accounts.wallet(x.token),"SESSION_UNAVAILABLE");
 const y=link(f);a.equal(y.accountId,x.accountId);
});
test("rotation revokes old token and cannot extend absolute expiry",t=>{
 const f=setup(t),x=link(f);f.at(BASE+1000);const y=f.l.accounts.rotate(x.token);
 a.equal(y.expiresAt,x.expiresAt);a.notEqual(y.token,x.token);
 reject(()=>f.l.accounts.wallet(x.token),"SESSION_UNAVAILABLE");a.equal(f.l.accounts.wallet(y.token).balance,0);
 for(let day=1;day<=29;day++){f.at(BASE+day*DAY/2);f.l.accounts.wallet(y.token)}
 // Advance with successful activity within each idle window.
 for(let half=30;half<60;half++){f.at(BASE+half*DAY/2);f.l.accounts.wallet(y.token)}
 f.at(x.expiresAt);reject(()=>f.l.accounts.wallet(y.token),"SESSION_UNAVAILABLE");
});
test("logout invalidates only the selected session",t=>{
 const f=setup(t),x=link(f),y=link(f);a.equal(f.l.accounts.logout(x.token).revoked,true);
 reject(()=>f.l.accounts.wallet(x.token),"SESSION_UNAVAILABLE");a.equal(f.l.accounts.wallet(y.token).balance,0);
});
test("revoke-all survives restart and fences previously issued challenges",t=>{
 const f=setup(t),x=link(f),y=link(f),pending=f.l.accounts.issueChallenge();grant(f.l,x.accountId);
 f.at(BASE+1);a.equal(f.l.accounts.revokeAll(x.token).revoked,true);f.close(f.l);const l=f.open();
 for(const s of [x,y])reject(()=>l.accounts.wallet(s.token),"SESSION_UNAVAILABLE");
 reject(()=>l.accounts.completeLink(request(f,pending)),"ACCOUNT_UNAVAILABLE");
 // Same-clock-millisecond fresh challenge is conservatively fenced as well.
 const equal=l.accounts.issueChallenge();reject(()=>l.accounts.completeLink(request(f,equal)),"ACCOUNT_UNAVAILABLE");
 f.at(BASE+2);const next=link(f,1,l);a.equal(next.accountId,x.accountId);a.equal(l.accounts.wallet(next.token).balance,1000);
});
test("operator hold blocks sessions and relink while preserving balances",t=>{
 const f=setup(t),x=link(f);grant(f.l,x.accountId);a.equal(f.l.holdAccountFixture(subject(1)).held,true);
 reject(()=>f.l.accounts.wallet(x.token),"SESSION_UNAVAILABLE");
 f.at(BASE+1);const c=f.l.accounts.issueChallenge();reject(()=>f.l.accounts.completeLink(request(f,c)),"ACCOUNT_UNAVAILABLE");
 a.equal(f.l.wallet(x.accountId).balance,1000);a.equal(count(f,"reward_account"),1);
});
test("pinned issuer seal and committed clock floor survive reopen",t=>{
 const f=setup(t),x=link(f);f.at(BASE+2000);f.l.accounts.wallet(x.token);f.close(f.l);
 reject(()=>openLedger(f.file),"WRONG_DATABASE");
 reject(()=>openLedger(f.file,{fixtureIssuer:{...config,publicKey:other.publicKey}}),"ISSUER_MISMATCH");
 const l=f.open();f.at(BASE+1999);reject(()=>l.accounts.wallet(x.token),"AUTH_CLOCK_ROLLBACK");
 f.at(BASE+2000);a.equal(l.accounts.wallet(x.token).balance,0);
});
test("opt-in v2 migration preserves rows and legacy fixture ownership",t=>{
 const f=setup(t,{legacy:true}),id="test-legacy";grant(f.l,id,1000);const r=f.l.purchase({account:id,...buy()});
 const before=raw(f,db=>db.prepare("SELECT * FROM reward_journal ORDER BY seq").all());f.close(f.l);
 const l=f.open(),after=raw(f,db=>({rows:db.prepare("SELECT * FROM reward_journal ORDER BY seq").all(),v:db.prepare("PRAGMA user_version").get().user_version}));
 a.equal(after.v,3);a.deepEqual(after.rows,before);a.deepEqual(l.recover(id,"op-buy"),r);
 const x=link(f,1,l);a.notEqual(x.accountId,id);a.deepEqual(l.accounts.wallet(x.token),{balance:0,inventory:{}});
 a.equal(l.wallet(id).balance,650);
});
test("altered v2 schema rejected atomically before adding auth tables",t=>{
 const f=setup(t,{legacy:true});f.close(f.l);raw(f,db=>db.exec("CREATE TABLE fixture_extra(x TEXT)"));
 reject(()=>f.open(),"WRONG_DATABASE");raw(f,db=>{a.equal(db.prepare("PRAGMA user_version").get().user_version,2);a.equal(db.prepare("SELECT count(*) n FROM sqlite_schema WHERE name='reward_account'").get().n,0)});
});
test("forced link-session insert failure rolls back account, event and challenge consumption",t=>{
 const f=setup(t),c=f.l.accounts.issueChallenge(),r=request(f,c);
 raw(f,db=>db.exec("CREATE TRIGGER fixture_fail BEFORE INSERT ON reward_session BEGIN SELECT RAISE(ABORT,'fixture failure'); END;"));
 a.throws(()=>f.l.accounts.completeLink(r),/fixture failure/);
 a.equal(count(f,"reward_account"),0);a.equal(count(f,"reward_link_event"),0);a.equal(count(f,"reward_session"),0);
 a.equal(raw(f,db=>db.prepare("SELECT consumed FROM reward_challenge").get().consumed),null);
 raw(f,db=>db.exec("DROP TRIGGER fixture_fail"));a.equal(f.l.accounts.completeLink(r).accountId.startsWith("test-"),true);
});
test("forced authenticated debit rolls back ledger and session touch",t=>{
 const f=setup(t),x=link(f);grant(f.l,x.accountId);f.at(BASE+100);
 raw(f,db=>db.exec("CREATE TRIGGER fixture_fail AFTER INSERT ON reward_journal WHEN NEW.kind='purchase' BEGIN SELECT RAISE(ABORT,'fixture failure'); END;"));
 a.throws(()=>f.l.accounts.purchase(x.token,buy()),/fixture failure/);
 a.equal(raw(f,db=>db.prepare("SELECT last_seen FROM reward_session").get().last_seen),BASE);
 a.equal(f.l.wallet(x.accountId).balance,1000);a.equal(f.l.recover(x.accountId,"op-buy"),null);
 raw(f,db=>db.exec("DROP TRIGGER fixture_fail"));a.equal(f.l.accounts.purchase(x.token,buy()).balanceAfter,650);
});
function child(f,method,args){
 const modulePath=path.resolve(__dirname,"../rewards/ledger.js");
 const code='const {openLedger}=require(process.argv[1]);const {createPublicKey}=require("node:crypto");let text="";process.stdin.on("data",x=>text+=x);process.stdin.on("end",()=>{const x=JSON.parse(text);const config={...x.config,publicKey:createPublicKey(x.config.publicKey)};let l;try{l=openLedger(x.file,{fixtureIssuer:config,clock:()=>x.now,busyMs:5000});l.accounts[x.method](...x.args);console.log(JSON.stringify({ok:true}))}catch(e){console.log(JSON.stringify({ok:false,code:e.code||"UNEXPECTED"}))}finally{l?.close()}})';
 return new Promise((resolve,rejectPromise)=>{const p=spawn(process.execPath,["-e",code,modulePath],{stdio:["pipe","pipe","pipe"],windowsHide:true});let out="",err="";p.stdout.on("data",b=>out+=b);p.stderr.on("data",b=>err+=b);p.on("error",rejectPromise);p.on("close",c=>{try{a.equal(c,0,err);resolve(JSON.parse(out))}catch(e){rejectPromise(e)}});p.stdin.end(JSON.stringify({file:f.file,now:f.now(),config:{...config,publicKey:keys.publicKey.export({type:"spki",format:"pem"})},method,args}))});
}
test("two independent processes contest one challenge; exactly one session and event",async t=>{
 const f=setup(t),c=f.l.accounts.issueChallenge(),r=request(f,c),rs=await Promise.all([child(f,"completeLink",[r]),child(f,"completeLink",[r])]);
 a.equal(rs.filter(x=>x.ok).length,1);a.equal(rs.filter(x=>x.code==="CHALLENGE_UNAVAILABLE").length,1);
 a.equal(count(f,"reward_account"),1);a.equal(count(f,"reward_session"),1);a.equal(count(f,"reward_link_event"),1);
});
test("two independent links to same subject produce one account",async t=>{
 const f=setup(t),c=f.l.accounts.issueChallenge(),d=f.l.accounts.issueChallenge(),rs=await Promise.all([child(f,"completeLink",[request(f,c)]),child(f,"completeLink",[request(f,d)])]);
 a.equal(rs.filter(x=>x.ok).length,2);a.equal(count(f,"reward_account"),1);a.equal(count(f,"reward_session"),2);
});
test("concurrent authenticated purchases cannot overdraw balance",async t=>{
 const f=setup(t),x=link(f);grant(f.l,x.accountId,350);
 const rs=await Promise.all([child(f,"purchase",[x.token,buy("op-race-a")]),child(f,"purchase",[x.token,buy("op-race-b")])]);
 a.equal(rs.filter(x=>x.ok).length,1);a.equal(rs.filter(x=>x.code==="INSUFFICIENT_CREDITS").length,1);
 a.deepEqual(f.l.accounts.wallet(x.token),{balance:0,inventory:{shockwave:1}});
});
test("revocation and purchase serialize with no post-revocation access",async t=>{
 const f=setup(t),x=link(f);grant(f.l,x.accountId,350);f.at(BASE+1);
 const [rev,purchase]=await Promise.all([child(f,"revokeAll",[x.token]),child(f,"purchase",[x.token,buy()])]);
 a.equal(rev.ok,true);a.equal(purchase.ok||purchase.code==="SESSION_UNAVAILABLE",true);
 reject(()=>f.l.accounts.purchase(x.token,buy("op-after-revoke")),"SESSION_UNAVAILABLE");
 a.deepEqual(f.l.wallet(x.accountId),purchase.ok?{balance:0,inventory:{shockwave:1}}:{balance:350,inventory:{}});
});
