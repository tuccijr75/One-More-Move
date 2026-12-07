"use strict";
const {test}=require("node:test"),a=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path"),{DatabaseSync}=require("node:sqlite");
const {generateKeyPairSync,sign,randomUUID,createHash,webcrypto}=require("node:crypto");
const {openLedger}=require("../rewards/ledger.js"),{stableFixtureSubject,awardReference,createJointFixtureVerifier}=require("../rewards/assertions.js");
const NOW=1800000000000,DAY=86400000,SCOPE="fixture-omm-joint-v1";
const keys=generateKeyPairSync("ed25519"),other=generateKeyPairSync("ed25519");
const onb={issuer:"fixture-onb",audience:"fixture-rewards",scope:SCOPE,keyId:"fixture-onb-key",publicKey:keys.publicKey},competition={...onb,issuer:"fixture-competition",keyId:"fixture-ch-key",publicKey:other.publicKey};
const config={onb,competition},subject=stableFixtureSubject(SCOPE,"000102030405060708090a0b0c0d0e0f"),second=stableFixtureSubject(SCOPE,"000102030405060708090a0b0c0d0e10");
const reject=(fn,code)=>a.throws(fn,e=>e.code===code),hash=s=>createHash("sha256").update(s).digest("hex");
function setup(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"omm-joint-id-")),file=path.join(dir,"ledger.db"),handles=new Set();
 let now=NOW,gen=0,parent=NOW+90*DAY,paid=true,available=true,hook=null,observation={},clockHook=null;
 function signed(purpose,fields,opts={}){
  const cfg=opts.competition?competition:onb;
  const body=JSON.stringify({version:1,environment:"fixture",issuer:cfg.issuer,audience:cfg.audience,keyId:cfg.keyId,purpose,scope:SCOPE,eventId:"fixture-event-"+randomUUID(),issuedAt:now,expiresAt:now+1000,...fields,...opts.fields});
  return {body,signature:sign(null,Buffer.from(body),opts.competition?other.privateKey:keys.privateKey).toString("hex")}
 }
 function observeAccount(sub){
  if(!available)throw Object.assign(Error("OFFLINE"),{code:"OFFLINE"});
  const envelope=signed("account_current",{subject:sub,generation:gen,disposition:"active",parentExpiresAt:parent,observedAt:now,...observation});
  hook?.();return {envelope,paidEligible:paid}
 }
 const open=(over={})=>{const l=openLedger(file,{fixtureJoint:config,observeAccount,clock:()=>clockHook?clockHook():now,busyMs:5000,...over});handles.add(l);return l};
 const close=l=>{l.close();handles.delete(l)};
 const raw=(fn)=>{const db=new DatabaseSync(file);try{return fn(db)}finally{db.close()}};
 const l=open();
 function proof(sub=subject,opts={}){
  const c=l.accounts.issueChallenge();
  return {challenge:c.challenge,browserProof:c.browserProof,envelope:signed("link",{challenge:c.challenge,browserProofHash:c.browserProofHash,subject:sub,generation:gen,parentExpiresAt:parent,...opts.fields},opts)}
 }
 function link(sub=subject){return l.accounts.completeLink(proof(sub))}
 const life=(generation,disposition,extra={},sub=subject)=>signed("account_lifecycle",{subject:sub,generation,disposition,effectiveAt:now,...extra});
 t.after(()=>{for(const h of handles)h.close();fs.rmSync(dir,{recursive:true,force:true})});
 return {l,open,close,raw,proof,link,life,signed,now:()=>now,at:n=>{now=n},gen:n=>{gen=n},parent:n=>{parent=n},paid:v=>{paid=v},available:v=>{available=v},hook:v=>{hook=v},observation:v=>{observation=v},clock:v=>{clockHook=v},count:table=>raw(db=>db.prepare("SELECT count(*) n FROM "+table).get().n)}
}
test("joint subject and award match exact ONB known answers independently in Web Crypto",async()=>{
 const bytes=new TextEncoder().encode(JSON.stringify(["omm-rwd-subject-v1","fixture",SCOPE,"000102030405060708090a0b0c0d0e0f"]));
 a.equal(subject,"fixture-sub-e11f6477893adf66a4e485421a3dbc9638e68ec9f089e56557d977f2c383baa8");
 a.equal(subject,"fixture-sub-"+Buffer.from(await webcrypto.subtle.digest("SHA-256",bytes)).toString("hex"));
 a.equal(awardReference(SCOPE,1,subject),"fixture-award-5174b89f1a7b9c3ee2bed5527ca4f8b2046be91d70052645aafa846027d813dc");
 const awardBytes=new TextEncoder().encode(JSON.stringify(["weekly-award-v1",SCOPE,1,subject]));
 a.equal(awardReference(SCOPE,1,subject),"fixture-award-"+Buffer.from(await webcrypto.subtle.digest("SHA-256",awardBytes)).toString("hex"));
 reject(()=>stableFixtureSubject("fixture-wrong", "0".repeat(32)),"SUBJECT_SCOPE")
});
test("joint independent issuer keys and purpose-specific exact envelope verification",t=>{
 const f=setup(t),v=createJointFixtureVerifier(config);
 reject(()=>createJointFixtureVerifier({onb,competition:{...competition,publicKey:onb.publicKey}}),"CONFIG");
 const p=f.proof(subject,{competition:true});
 reject(()=>f.l.accounts.completeLink(p),"SIGNATURE");
 const life=f.life(1,"revoked");reject(()=>v.verifyCurrent(life,NOW),"ASSERTION_SCOPE");
 const final=f.signed("final",{slot:1,revision:1,sequence:0,sourceDigest:"a".repeat(64),publicationEvent:"result:1:1",rowCount:0,rows:[]},{competition:true});
 const expected={slot:1,revision:1,sequence:0,sourceDigest:"a".repeat(64),publicationEvent:"result:1:1",rowCount:0,closed:true,reconciled:true,current:true,published:true};
 a.equal(v.verifyFinal(final,expected,NOW).rowCount,0);
 reject(()=>v.verifyFinal(f.signed("final",JSON.parse(final.body),{}),expected,NOW),"SIGNATURE");
 a.equal(f.count("reward_account"),0)
});
test("joint one persistent account and distinct hash-only credentials across reopen",t=>{
 const f=setup(t),x=f.link(),y=f.link();a.equal(x.accountId,y.accountId);a.notEqual(x.token,y.token);
 a.equal(f.count("reward_account"),1);a.equal(f.count("reward_session"),2);
 f.raw(db=>{const rows=db.prepare("SELECT hash,auth_generation,parent_expires_at FROM reward_session").all();a(rows.some(r=>r.hash===hash(x.token)));a(rows.every(r=>r.hash!==x.token&&r.auth_generation===0&&r.parent_expires_at===NOW+90*DAY))});
 f.close(f.l);const l=f.open();a.equal(l.accounts.wallet(x.token).balance,0);a.equal(l.accounts.shopContext(y.token).accountId,x.accountId);
 a.equal(l.grantFixture,undefined);a.equal(l.settlement,undefined);a.equal(l.accounts.revokeAll,undefined);
 reject(()=>l.accounts.wallet("f".repeat(64)),"SESSION_UNAVAILABLE")
});
test("joint admission requires fresh independent currentness and paid fixture authority",t=>{
 const f=setup(t),p=f.proof();
 f.paid(false);reject(()=>f.l.accounts.completeLink(p),"PAID_ACCESS_UNAVAILABLE");a.equal(f.count("reward_account"),0);
 f.paid(true);f.available(false);reject(()=>f.l.accounts.completeLink(p),"OFFLINE");a.equal(f.count("reward_session"),0);
 f.available(true);f.observation({observedAt:NOW-60001});reject(()=>f.l.accounts.completeLink(p),"ACCOUNT_CURRENT");
 f.observation({generation:1});reject(()=>f.l.accounts.completeLink(p),"AUTHORITY_DRIFT");
 f.observation({subject:second});reject(()=>f.l.accounts.completeLink(p),"AUTHORITY_DRIFT");
 f.observation({});const x=f.l.accounts.completeLink(p);a.equal(f.count("reward_account"),1);
 f.paid(false);reject(()=>f.l.accounts.purchase(x.token,{operationId:"op-buy",rewardId:"demolition",quantity:1,catalogVersion:1}),"PAID_ACCESS_UNAVAILABLE");
 a.equal(f.count("reward_journal"),0)
});
test("joint parent deadline caps credential and rotation cannot extend it",t=>{
 const f=setup(t);f.parent(NOW+2*DAY);const x=f.link();a.equal(x.expiresAt,NOW+2*DAY);
 f.at(NOW+DAY-1);const y=f.l.accounts.rotate(x.token);a.equal(y.expiresAt,x.expiresAt);a.notEqual(x.token,y.token);reject(()=>f.l.accounts.wallet(x.token),"SESSION_UNAVAILABLE");
 f.at(NOW+2*DAY);reject(()=>f.l.accounts.wallet(y.token),"SESSION_UNAVAILABLE");
 f.parent(f.now()+90*DAY);const z=f.link();a.equal(z.accountId,x.accountId);a.equal(z.expiresAt,f.now()+30*DAY)
});
test("joint idle and absolute deadlines independent of activity",t=>{
 const f=setup(t),x=f.link();f.at(NOW+DAY);reject(()=>f.l.accounts.wallet(x.token),"SESSION_UNAVAILABLE");
 const y=f.link();for(let i=1;i<60;i++){f.at(NOW+DAY+i*DAY/2);f.l.accounts.wallet(y.token)}
 f.at(NOW+31*DAY);reject(()=>f.l.accounts.wallet(y.token),"SESSION_UNAVAILABLE")
});
test("joint pre-admission revoke fence, stale link and explicit recovery preserve association",t=>{
 const f=setup(t),p=f.proof(),rev=f.life(1,"revoked"),r=f.l.lifecycleFixture(rev);
 a.deepEqual(f.l.lifecycleFixture(rev),r);a.equal(f.count("reward_account"),1);a.equal(f.count("reward_session"),0);a.equal(f.count("reward_journal"),0);
 const row=f.raw(db=>db.prepare("SELECT * FROM reward_account").get());a.equal(row.admitted_at,null);a.equal(row.disposition,"revoked");
 reject(()=>f.l.accounts.completeLink(p),"ACCOUNT_UNAVAILABLE");
 f.gen(2);reject(()=>f.l.accounts.completeLink(f.proof()),"ACCOUNT_UNAVAILABLE");
 f.at(NOW+1);f.l.lifecycleFixture(f.life(2,"active"));f.at(NOW+2);
 const x=f.link();a.equal(x.accountId,row.id);a.equal(f.count("reward_account"),1)
});
test("joint historical lifecycle receipt recovery after expiry and later generation",t=>{
 const f=setup(t),x=f.link(),rev=f.life(1,"revoked"),r=f.l.lifecycleFixture(rev);
 reject(()=>f.l.accounts.wallet(x.token),"SESSION_UNAVAILABLE");
 f.at(NOW+2000);f.gen(2);f.l.lifecycleFixture(f.life(2,"active"));f.at(NOW+2001);const y=f.link();a.equal(y.accountId,x.accountId);
 const recovered=f.l.lifecycleFixture(f.life(1,"revoked",{effectiveAt:NOW}));
 a.equal(recovered.eventDigest,r.eventDigest);a.equal(recovered.committedAt,r.committedAt);a.notEqual(recovered.originalEventId,r.originalEventId);
 reject(()=>f.l.lifecycleFixture(f.life(1,"held",{effectiveAt:NOW})),"LIFECYCLE_CONFLICT");
 reject(()=>f.l.lifecycleFixture(f.life(0,"held")),"ACCOUNT_GENERATION");
 a.equal(f.l.accounts.wallet(y.token).balance,0);a.equal(f.count("reward_account"),1)
});
test("joint same event ID conflicting bytes and irreversible erased fence",t=>{
 const f=setup(t),x=f.link(),e=f.life(1,"erasing");f.l.lifecycleFixture(e);
 const eventId=JSON.parse(e.body).eventId;reject(()=>f.l.lifecycleFixture(f.life(2,"erased",{eventId})),"EVENT_CONFLICT");
 f.at(NOW+1);f.l.lifecycleFixture(f.life(2,"erased"));f.gen(3);
 reject(()=>f.l.lifecycleFixture(f.life(3,"active")),"ERASURE_FENCE");
 reject(()=>f.l.accounts.completeLink(f.proof()),"ACCOUNT_UNAVAILABLE");
 reject(()=>f.l.accounts.wallet(x.token),"SESSION_UNAVAILABLE");a.equal(f.count("reward_account"),1)
});
test("joint authority race revocation commits before protected write",t=>{
 const f=setup(t),x=f.link(),l=f.open();
 f.hook(()=>{f.hook(null);l.lifecycleFixture(f.life(1,"revoked"))});
 reject(()=>f.l.accounts.purchase(x.token,{operationId:"op-race",rewardId:"demolition",quantity:1,catalogVersion:1}),"SESSION_UNAVAILABLE");
 a.equal(f.count("reward_journal"),0);a.equal(f.raw(db=>db.prepare("SELECT auth_generation FROM reward_account").get().auth_generation),1)
});
test("joint unavailable authority does not prevent scoped logout or erase account",t=>{
 const f=setup(t),x=f.link();f.available(false);reject(()=>f.l.accounts.wallet(x.token),"OFFLINE");
 a.deepEqual(f.l.accounts.logout(x.token),{revoked:true});f.available(true);reject(()=>f.l.accounts.wallet(x.token),"SESSION_UNAVAILABLE");
 a.equal(f.link().accountId,x.accountId)
});
test("joint schema rejects legacy readers and mismatched trust; lifecycle append-only",t=>{
 const f=setup(t);f.l.lifecycleFixture(f.life(1,"held"));
 reject(()=>f.open({fixtureJoint:null,observeAccount:null}),"WRONG_DATABASE");
 reject(()=>f.open({fixtureJoint:{onb:{...onb,keyId:"fixture-rotated"},competition}}),"ISSUER_MISMATCH");
 f.raw(db=>{db.exec("PRAGMA recursive_triggers=ON");a.equal(db.prepare("PRAGMA user_version").get().user_version,6);a.throws(()=>db.exec("DELETE FROM reward_lifecycle_event"),/append-only/);a.throws(()=>db.exec("UPDATE reward_lifecycle_event SET generation=2"),/append-only/)});
 const legacy=path.join(os.tmpdir(),"omm-legacy-"+randomUUID()+".db"),old=openLedger(legacy);old.close();
 try{reject(()=>openLedger(legacy,{fixtureJoint:config,observeAccount:()=>null}),"WRONG_DATABASE")}finally{fs.rmSync(legacy,{force:true})}
});

// Test-only seed of the existing immutable grant format. No new grant API,
// economic settlement path or live account authority is exposed by v6.
function seedGrant(f,x){
 f.raw(db=>db.prepare("INSERT INTO reward_journal(op,account,request,kind,award_ref,reward_id,quantity,delta,balance_after,inventory_after) VALUES(?,?,?,?,?,?,?,?,?,?)").run("op-fixture-seed",x.accountId,JSON.stringify(["grant","fixture-joint-seed",1000]),"grant","fixture-joint-seed",null,0,1000,1000,null))
}
test("joint scoped purchase and immutable ownership survive revoke and verified recovery",t=>{
 const f=setup(t),x=f.link();seedGrant(f,x);
 const buy={operationId:"op-joint-buy",rewardId:"demolition",quantity:1,catalogVersion:1};
 const result=f.l.accounts.purchase(x.token,buy);a.equal(result.balanceAfter,800);
 a.deepEqual(f.l.accounts.purchase(x.token,buy),result);
 f.l.lifecycleFixture(f.life(1,"revoked"));reject(()=>f.l.accounts.wallet(x.token),"SESSION_UNAVAILABLE");
 f.at(NOW+1);f.gen(2);f.l.lifecycleFixture(f.life(2,"active"));f.at(NOW+2);
 const y=f.link();a.equal(x.accountId,y.accountId);a.deepEqual(f.l.accounts.wallet(y.token),{balance:800,inventory:{demolition:1}});
 a.deepEqual(f.l.accounts.recover(y.token,buy.operationId),result);a.equal(f.count("reward_journal"),2)
});
test("joint authority expires during economic transaction; rollback leaves balance and session intact",t=>{
 const f=setup(t),x=f.link();seedGrant(f,x);let calls=0;
 f.clock(()=>++calls<3?NOW:NOW+1001);
 reject(()=>f.l.accounts.purchase(x.token,{operationId:"op-expiring",rewardId:"demolition",quantity:1,catalogVersion:1}),"ASSERTION_TIME");
 f.clock(null);a.equal(f.count("reward_journal"),1);a.equal(f.l.accounts.wallet(x.token).balance,1000);
 a.equal(f.raw(db=>db.prepare("SELECT last_seen FROM reward_session").get().last_seen),NOW)
});
test("joint link authority expires before commit; challenge and account issuance rolled back",t=>{
 const f=setup(t),p=f.proof();let calls=0;
 f.clock(()=>++calls<3?NOW:NOW+1001);
 reject(()=>f.l.accounts.completeLink(p),"ASSERTION_TIME");
 f.clock(null);a.equal(f.count("reward_account"),0);a.equal(f.count("reward_session"),0);
 a.equal(f.raw(db=>db.prepare("SELECT consumed FROM reward_challenge").get().consumed),null);
 a(f.l.accounts.completeLink(p).accountId)
});
test("joint currentness rejects future observation and cross-purpose event IDs",t=>{
 const f=setup(t),p=f.proof();f.observation({observedAt:NOW+1});
 reject(()=>f.l.accounts.completeLink(p),"ACCOUNT_CURRENT");
 f.observation({eventId:JSON.parse(p.envelope.body).eventId});
 reject(()=>f.l.accounts.completeLink(p),"EVENT_CONFLICT");
 f.observation({});const x=f.l.accounts.completeLink(p);
 f.observation({eventId:JSON.parse(p.envelope.body).eventId});
 reject(()=>f.l.accounts.wallet(x.token),"EVENT_CONFLICT")
});
