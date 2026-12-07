"use strict";

// RWD-007B: trusted, offline fixture adapter only. Not an HTTP/session-cookie API.
// No real identity, external key, production database, or client grant authority.
const {randomBytes,createHash}=require("node:crypto");
const {createFixtureVerifier,createJointFixtureVerifier,createFixtureLifecycleSigner}=require("./assertions.js");
const HASH=/^[a-f0-9]{64}$/,CHALLENGE=/^fixture-link-[a-f0-9]{32}$/;
const LINK_MS=600000,IDLE_MS=86400000,ABS_MS=30*86400000;
const ACCOUNT_DDL=`
CREATE TABLE reward_auth_config (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 seal TEXT NOT NULL CHECK(length(seal)=64),
 clock_floor INTEGER NOT NULL CHECK(clock_floor>=0)
) STRICT;
CREATE TABLE reward_account (
 id TEXT PRIMARY KEY,
 subject TEXT NOT NULL UNIQUE,
 created INTEGER NOT NULL,
 revoked_at INTEGER NOT NULL DEFAULT 0,
 held INTEGER NOT NULL DEFAULT 0 CHECK(held IN (0,1))
) STRICT;
CREATE TABLE reward_challenge (
 hash TEXT PRIMARY KEY CHECK(length(hash)=64),
 proof_hash TEXT NOT NULL CHECK(length(proof_hash)=64),
 created INTEGER NOT NULL,
 expires INTEGER NOT NULL CHECK(expires>created),
 consumed INTEGER CHECK(consumed IS NULL OR consumed>=created)
) STRICT;
CREATE TABLE reward_link_event (
 event_id TEXT PRIMARY KEY,
 digest TEXT NOT NULL CHECK(length(digest)=64),
 challenge_hash TEXT NOT NULL UNIQUE REFERENCES reward_challenge(hash),
 account TEXT NOT NULL REFERENCES reward_account(id),
 created INTEGER NOT NULL
) STRICT;
CREATE TABLE reward_session (
 hash TEXT PRIMARY KEY CHECK(length(hash)=64),
 account TEXT NOT NULL REFERENCES reward_account(id),
 issued INTEGER NOT NULL,
 last_seen INTEGER NOT NULL CHECK(last_seen>=issued),
 expires INTEGER NOT NULL CHECK(expires>issued),
 revoked INTEGER CHECK(revoked IS NULL OR revoked>=issued)
) STRICT;
CREATE INDEX reward_session_account ON reward_session(account);
CREATE TRIGGER reward_link_no_update BEFORE UPDATE ON reward_link_event
BEGIN SELECT RAISE(ABORT,'append-only'); END;
CREATE TRIGGER reward_link_no_delete BEFORE DELETE ON reward_link_event
BEGIN SELECT RAISE(ABORT,'append-only'); END;
`;
// Fresh isolated v6 fixture only. No legacy identity migration or erasure.
const JOINT_DDL=`
ALTER TABLE reward_account ADD COLUMN admitted_at INTEGER CHECK(admitted_at IS NULL OR admitted_at>=created);
ALTER TABLE reward_account ADD COLUMN auth_generation INTEGER NOT NULL DEFAULT 0 CHECK(auth_generation>=0);
ALTER TABLE reward_account ADD COLUMN disposition TEXT NOT NULL DEFAULT 'active' CHECK(disposition IN ('active','revoked','held','erasing','erased'));
ALTER TABLE reward_session ADD COLUMN auth_generation INTEGER NOT NULL DEFAULT 0 CHECK(auth_generation>=0);
ALTER TABLE reward_session ADD COLUMN parent_expires_at INTEGER CHECK(parent_expires_at IS NULL OR parent_expires_at>=expires);
CREATE TABLE reward_lifecycle_event (
 event_id TEXT PRIMARY KEY,
 account TEXT NOT NULL REFERENCES reward_account(id),
 generation INTEGER NOT NULL CHECK(generation>=0),
 disposition TEXT NOT NULL CHECK(disposition IN ('active','revoked','held','erasing','erased')),
 effective_at INTEGER NOT NULL,
 event_digest TEXT NOT NULL CHECK(length(event_digest)=64),
 assertion_digest TEXT NOT NULL CHECK(length(assertion_digest)=64),
 committed_at INTEGER NOT NULL CHECK(committed_at>=effective_at)
) STRICT;
CREATE INDEX reward_lifecycle_generation ON reward_lifecycle_event(account,generation);
CREATE TRIGGER reward_lifecycle_no_update BEFORE UPDATE ON reward_lifecycle_event BEGIN SELECT RAISE(ABORT,'append-only'); END;
CREATE TRIGGER reward_lifecycle_no_delete BEFORE DELETE ON reward_lifecycle_event BEGIN SELECT RAISE(ABORT,'append-only'); END;
`;
const hash=x=>createHash("sha256").update(x,"utf8").digest("hex");
const rand=n=>randomBytes(n).toString("hex");
const valid=(s,r)=>typeof s==="string"&&r.test(s);
function issuerContract(config) {
 const verifier=createFixtureVerifier(config);
 const seal=hash(JSON.stringify([1,config.issuer,config.audience,config.scope,config.keyId,config.publicKey.export({type:"spki",format:"der"}).toString("hex")]));
 return {verifier,seal};
}
function jointIssuerContract(config,fixtureLifecycleSigner=null,finalAdmission=false){
 const verifier=createJointFixtureVerifier(config,{lifecycleWire:fixtureLifecycleSigner!==null,finalAdmission});
 const signer=fixtureLifecycleSigner===null?null:createFixtureLifecycleSigner(fixtureLifecycleSigner,config.onb,config.competition);
 if(finalAdmission&&config.competition.issuer===config.onb.audience)throw Object.assign(Error("CONFIG"),{code:"CONFIG"});
 const tuple=c=>[c.issuer,c.audience,c.scope,c.keyId,c.publicKey.export({type:"spki",format:"der"}).toString("hex")];
 return {verifier,signer,scope:config.competition.scope,seal:hash(JSON.stringify(["joint-fixture-v1",tuple(config.onb),tuple(config.competition),...(signer?[["lifecycle-wire-v1",signer.seal]]:[]),...(finalAdmission?["final-admission-v1"]:[])]))};
}
function attachAccounts({db,tx,issuer,clock,requireThat,exact,ledger,fixtureEntitlements=false,fixtureSettlement=false,joint=false,observeAccount=null,requireOutside=()=>{}}) {
 const need=requireThat;
 const one=(q,...v)=>db.prepare(q).get(...v);
 const run=(q,...v)=>db.prepare(q).run(...v);
 // Trusted fixture clock. Refuse times below the last committed clock floor.
 // Bounds are test defaults, not approved production retention/session policy.
 function time(){
  // A connection opened before a schema upgrade must not bypass new guards.
  need(one("PRAGMA user_version").user_version===(joint?6:fixtureSettlement?5:fixtureEntitlements?4:3),"AUTH_SCHEMA_CHANGED");
  const now=clock();
  need(Number.isSafeInteger(now)&&now>0&&now<=Number.MAX_SAFE_INTEGER-ABS_MS,"AUTH_CLOCK");
  const floor=one("SELECT clock_floor FROM reward_auth_config WHERE singleton=1");
  need(floor&&now>=floor.clock_floor,"AUTH_CLOCK_ROLLBACK");
  run("UPDATE reward_auth_config SET clock_floor=? WHERE singleton=1",now);
  return now;
 }
 function issueChallenge(){
  return tx(true,()=>{
   const now=time();
   // Bound fixture storage; do not recycle consumed challenges/events.
   need(one("SELECT count(*) n FROM reward_challenge").n<10000,"FIXTURE_CAPACITY");
   const challenge="fixture-link-"+rand(16),browserProof=rand(32),expiresAt=now+LINK_MS;
   run("INSERT INTO reward_challenge(hash,proof_hash,created,expires) VALUES(?,?,?,?)",hash(challenge),hash(browserProof),now,expiresAt);
   return {challenge,browserProof,browserProofHash:hash(browserProof),expiresAt};
  });
 }
 function session(account,now,absolute=now+ABS_MS,generation=0,parent=null){
  need(one("SELECT count(*) n FROM reward_session").n<20000,"FIXTURE_CAPACITY");
  const token=rand(32);
  if(joint)run("INSERT INTO reward_session(hash,account,issued,last_seen,expires,auth_generation,parent_expires_at) VALUES(?,?,?,?,?,?,?)",hash(token),account,now,now,absolute,generation,parent);
  else run("INSERT INTO reward_session(hash,account,issued,last_seen,expires) VALUES(?,?,?,?,?)",hash(token),account,now,now,absolute);
  return {accountId:account,token,expiresAt:absolute,idleMs:IDLE_MS};
 }
 // Trusted synthetic source, invoked before SQLite transaction entry.
 // Existing sync fixtures remain sync; async D1 adapters return a Promise.
 // paidEligible is a fixture input, NOT production purchase proof.
 function captureEnvelope(value){
  need(exact(value,["body","signature"])&&typeof value.body==="string"&&typeof value.signature==="string","ENVELOPE");
  return Object.freeze({body:value.body,signature:value.signature})
 }
 function observe(subject,commit){
  requireOutside();
  const finish=value=>{
   need(exact(value,["envelope","paidEligible"])&&value.paidEligible===true,"PAID_ACCESS_UNAVAILABLE");
   const envelope=captureEnvelope(value.envelope);
   requireOutside();return commit(envelope)
  };
  const value=observeAccount(subject);
  return value&&typeof value.then==="function"?Promise.resolve(value).then(finish):finish(value)
 }
 function checkCurrent(envelope,now,subject,generation,parent){
  const c=issuer.verifier.verifyCurrent(envelope,now);
  need(c.subject===subject&&c.generation===generation&&c.parentExpiresAt===parent,"AUTHORITY_DRIFT");
  need(!one("SELECT 1 FROM reward_link_event WHERE event_id=? UNION ALL SELECT 1 FROM reward_lifecycle_event WHERE event_id=? LIMIT 1",c.eventId,c.eventId),"EVENT_CONFLICT");
  if(fixtureEntitlements)need(!one("SELECT 1 FROM reward_final_event WHERE event_id=?",c.eventId),"EVENT_CONFLICT");
  return c
 }
 function completeLink(input){return link(input,null)}
 // Host-only recovery of a known admitted account; no new identity on a mismatched proof.
 function recoverLink(account,input){
  need(joint&&typeof account==="string"&&/^test-[a-z0-9-]{1,48}$/.test(account),"RECOVERY_ACCOUNT");
  return link(input,account)
 }
 function link(input,expectedAccount){
  need(exact(input,["challenge","browserProof","envelope"])&&valid(input.challenge,CHALLENGE)&&valid(input.browserProof,HASH),"LINK_REQUEST");
  if(joint){
   requireOutside();
   input=Object.freeze({...input,envelope:captureEnvelope(input.envelope)});
   const saved=one("SELECT * FROM reward_challenge WHERE hash=?",hash(input.challenge)),now=clock();
   need(saved&&saved.consumed===null&&saved.expires>now&&saved.proof_hash===hash(input.browserProof),"CHALLENGE_UNAVAILABLE");
   const proof=issuer.verifier.verifyLink(input.envelope,{challenge:input.challenge,browserProofHash:saved.proof_hash,expiresAt:saved.expires},now);
   if(expectedAccount!==null)need(one("SELECT id FROM reward_account WHERE subject=? AND admitted_at IS NOT NULL",proof.subject)?.id===expectedAccount,"RECOVERY_ACCOUNT");
   return observe(proof.subject,authority=>commitLink(input,authority,expectedAccount))
  }
  return commitLink(input,null)
 }
 function commitLink(input,authority,expectedAccount=null){
  return tx(true,()=>{
   const now=time(),ch=hash(input.challenge);
   const saved=one("SELECT * FROM reward_challenge WHERE hash=?",ch);
   need(saved&&saved.consumed===null&&saved.expires>now&&saved.proof_hash===hash(input.browserProof),"CHALLENGE_UNAVAILABLE");
   const verified=issuer.verifier.verifyLink(input.envelope,{challenge:input.challenge,browserProofHash:saved.proof_hash,expiresAt:saved.expires},now);
   need(!one("SELECT 1 FROM reward_link_event WHERE event_id=?",verified.eventId),"LINK_REPLAY");
   if(fixtureEntitlements)need(!one("SELECT 1 FROM reward_final_event WHERE event_id=?",verified.eventId),"EVENT_CONFLICT");
   if(joint){
    const c=checkCurrent(authority,now,verified.subject,verified.generation,verified.parentExpiresAt);
    need(c.eventId!==verified.eventId&&!one("SELECT 1 FROM reward_lifecycle_event WHERE event_id=?",verified.eventId),"EVENT_CONFLICT")
   }
   let a=one("SELECT * FROM reward_account WHERE subject=?",verified.subject);
   if(expectedAccount!==null)need(a?.id===expectedAccount&&a.admitted_at!==null,"RECOVERY_ACCOUNT");
   if(!a){
    const id="test-"+rand(16);
    need(!one("SELECT 1 FROM reward_journal WHERE account=? UNION ALL SELECT 1 FROM reward_run_event WHERE account=? LIMIT 1",id,id),"ACCOUNT_COLLISION");
    if(joint)run("INSERT INTO reward_account(id,subject,created,auth_generation) VALUES(?,?,?,?)",id,verified.subject,now,verified.generation);
    else run("INSERT INTO reward_account(id,subject,created) VALUES(?,?,?)",id,verified.subject,now);
    a=one("SELECT * FROM reward_account WHERE id=?",id);
   }
   need(a&&!a.held&&saved.created>a.revoked_at,"ACCOUNT_UNAVAILABLE");
   if(joint)need(a.disposition==="active"&&a.auth_generation===verified.generation,"ACCOUNT_GENERATION");
   need(run("UPDATE reward_challenge SET consumed=? WHERE hash=? AND consumed IS NULL",now,ch).changes===1,"LINK_REPLAY");
   run("INSERT INTO reward_link_event VALUES(?,?,?,?,?)",verified.eventId,verified.digest,ch,a.id,now);
   // No stored plaintext token; on a lost response, a fresh signed link
   // recovers the same account instead of replaying a credential.
   if(joint){
    run("UPDATE reward_account SET admitted_at=coalesce(admitted_at,?) WHERE id=?",now,a.id);
    const issued=session(a.id,now,Math.min(now+ABS_MS,verified.parentExpiresAt),verified.generation,verified.parentExpiresAt);
    // Check again just before the outer commit. An expired observation
    // cannot leave behind a consumed challenge or an issued credential.
    const done=time();
    issuer.verifier.verifyLink(input.envelope,{challenge:input.challenge,browserProofHash:saved.proof_hash,expiresAt:saved.expires},done);
    checkCurrent(authority,done,verified.subject,verified.generation,verified.parentExpiresAt);
    need(done<issued.expiresAt,"SESSION_UNAVAILABLE");return issued
   }
   return session(a.id,now);
  });
 }
 function authenticated(token,fn){
  need(valid(token,HASH),"SESSION_UNAVAILABLE");
  if(joint){
   requireOutside();
   const saved=one("SELECT s.*,a.subject,a.admitted_at,a.auth_generation AS current_generation,a.disposition,a.held,a.revoked_at FROM reward_session s JOIN reward_account a ON a.id=s.account WHERE s.hash=?",hash(token)),now=clock();
   need(saved&&saved.admitted_at!==null&&saved.disposition==="active"&&!saved.held&&saved.auth_generation===saved.current_generation&&saved.revoked===null&&saved.issued>saved.revoked_at&&now<saved.expires&&now<saved.parent_expires_at&&now-saved.last_seen<IDLE_MS,"SESSION_UNAVAILABLE");
   return observe(saved.subject,authority=>commitAuthenticated(token,fn,authority))
  }
  return commitAuthenticated(token,fn,null)
 }
 function commitAuthenticated(token,fn,authority){
  return tx(true,()=>{
   const now=time(),h=hash(token);
   const s=one(joint?"SELECT s.*,a.held,a.revoked_at,a.subject,a.admitted_at,a.auth_generation AS current_generation,a.disposition FROM reward_session s JOIN reward_account a ON a.id=s.account WHERE s.hash=?":"SELECT s.*,a.held,a.revoked_at FROM reward_session s JOIN reward_account a ON a.id=s.account WHERE s.hash=?",h);
   need(s&&!s.held&&s.revoked===null&&s.issued>s.revoked_at&&now<s.expires&&now-s.last_seen<IDLE_MS,"SESSION_UNAVAILABLE");
   if(joint){
    need(s.admitted_at!==null&&s.disposition==="active"&&s.auth_generation===s.current_generation&&now<s.parent_expires_at,"SESSION_UNAVAILABLE");
    checkCurrent(authority,now,s.subject,s.auth_generation,s.parent_expires_at)
   }
   run("UPDATE reward_session SET last_seen=? WHERE hash=?",now,h);
   const result=fn(s.account,now,h,s);
   if(joint){
    const done=time();need(done<s.expires&&done-s.last_seen<IDLE_MS,"SESSION_UNAVAILABLE");
    checkCurrent(authority,done,s.subject,s.auth_generation,s.parent_expires_at)
   }
   return result;
  });
 }
 function purchase(token,input){
  need(exact(input,["operationId","rewardId","quantity","catalogVersion"]),"BAD_REQUEST");
  if(joint)input=Object.freeze({...input});
  return authenticated(token,account=>ledger.purchase({...input,account}));
 }
 function recover(token,operationId){return authenticated(token,account=>ledger.recover(account,operationId))}
 function history(token,page){if(joint&&page!==undefined&&page!==null)page=Object.freeze({...page});return authenticated(token,account=>ledger.history(account,page))}
 function wallet(token){return authenticated(token,account=>ledger.wallet(account))}
 // Trusted offline coordinator only; never expose this association to a renderer.
 function shopContext(token){return authenticated(token,account=>({accountId:account,...ledger.shopView(account)}))}
 function availableInventory(token){return authenticated(token,account=>ledger.availableInventory(account))}
 function rotate(token){return authenticated(token,(a,now,h,s)=>{
  run("UPDATE reward_session SET revoked=? WHERE hash=?",now,h);
  return session(a,now,s.expires,s.auth_generation,s.parent_expires_at);
 })}
 function logout(token){
  if(joint){
   need(valid(token,HASH),"SESSION_UNAVAILABLE");
   return tx(true,()=>{
    const now=time(),h=hash(token),s=one("SELECT revoked FROM reward_session WHERE hash=?",h);
    need(s,"SESSION_UNAVAILABLE");
    if(s.revoked===null)run("UPDATE reward_session SET revoked=? WHERE hash=?",now,h);
    return {revoked:true}
   })
  }return authenticated(token,(a,now,h)=>{
  run("UPDATE reward_session SET revoked=? WHERE hash=?",now,h);return {revoked:true};
 })}
 function revokeAll(token){
  need(!joint,"ONB_LIFECYCLE_REQUIRED");return authenticated(token,(a,now)=>{
  run("UPDATE reward_account SET revoked_at=? WHERE id=?",now,a);
  run("UPDATE reward_session SET revoked=? WHERE account=? AND revoked IS NULL",now,a);
  return {revoked:true};
 })}
 // Trusted fixture operator only. Hold is intentionally not deletion,
 // relink/merge, confiscation, or a real erasure policy.
 function holdFixture(subject){
  need(!joint,"ONB_LIFECYCLE_REQUIRED");
  need(valid(subject,/^fixture-sub-[a-f0-9]{64}$/),"BAD_SUBJECT");
  return tx(true,()=>{
   const now=time(),a=one("SELECT id FROM reward_account WHERE subject=?",subject);
   need(a,"ACCOUNT_UNAVAILABLE");
   run("UPDATE reward_account SET held=1,revoked_at=? WHERE id=?",now,a.id);
   run("UPDATE reward_session SET revoked=? WHERE account=? AND revoked IS NULL",now,a.id);
   return {held:true};
  });
 }
 function lifecycleFixture(envelope){
  need(joint,"JOINT_FIXTURE_REQUIRED");
  // Capture the exact input before calling the trusted fixture clock.
  // The signed transport bytes used for post-commit readback must be the
  // same bytes verified and stored by the transaction.
  need(exact(envelope,["body","signature"]),"ENVELOPE");
  envelope=Object.freeze({body:envelope.body,signature:envelope.signature});
  const receipt=tx(true,()=>{
   const now=time(),e=issuer.verifier.verifyLifecycle(envelope,now);
   need(!one("SELECT 1 FROM reward_link_event WHERE event_id=?",e.eventId),"EVENT_CONFLICT");
   if(fixtureEntitlements)need(!one("SELECT 1 FROM reward_final_event WHERE event_id=?",e.eventId),"EVENT_CONFLICT");
   const seen=one("SELECT * FROM reward_lifecycle_event WHERE event_id=?",e.eventId);
   const receipt=(row,subject)=>({originalEventId:row.event_id,subject,generation:row.generation,disposition:row.disposition,eventDigest:row.event_digest,committedAt:row.committed_at});
   if(seen){need(seen.assertion_digest===e.assertionDigest,"EVENT_CONFLICT");return receipt(seen,e.subject)}
   let a=one("SELECT * FROM reward_account WHERE subject=?",e.subject);
   if(!a){
    need(e.disposition!=="active","ACCOUNT_GENERATION");
    const id="test-"+rand(16);
    need(!one("SELECT 1 FROM reward_journal WHERE account=? UNION ALL SELECT 1 FROM reward_run_event WHERE account=? LIMIT 1",id,id),"ACCOUNT_COLLISION");
    run("INSERT INTO reward_account(id,subject,created,auth_generation,disposition,held,revoked_at) VALUES(?,?,?,?,?,1,?)",id,e.subject,now,e.generation,e.disposition,now);
    a=one("SELECT * FROM reward_account WHERE id=?",id)
   }else{
    // A fresh signed retry of a committed semantic event recovers the old
    // commit time even after subsequent generations. No repeated mutation.
    const previous=one("SELECT * FROM reward_lifecycle_event WHERE account=? AND generation=? ORDER BY rowid LIMIT 1",a.id,e.generation);
    if(previous){
     need(previous.event_digest===e.eventDigest,"LIFECYCLE_CONFLICT");
     need(one("SELECT count(*) n FROM reward_lifecycle_event").n<20000,"FIXTURE_CAPACITY");
     run("INSERT INTO reward_lifecycle_event VALUES(?,?,?,?,?,?,?,?)",e.eventId,a.id,e.generation,e.disposition,e.effectiveAt,e.eventDigest,e.assertionDigest,previous.committed_at);
     return receipt({...previous,event_id:e.eventId},e.subject)
    }
    need(e.generation>a.auth_generation,"ACCOUNT_GENERATION");
    need(a.disposition!=="erased"&&(a.disposition!=="erasing"||e.disposition==="erased"),"ERASURE_FENCE");
    need(e.disposition!=="active"||["revoked","held"].includes(a.disposition),"ACCOUNT_GENERATION");
    run("UPDATE reward_account SET auth_generation=?,disposition=?,held=?,revoked_at=? WHERE id=?",e.generation,e.disposition,e.disposition==="active"?0:1,now,a.id);
    run("UPDATE reward_session SET revoked=? WHERE account=? AND revoked IS NULL",now,a.id)
   }
   need(one("SELECT count(*) n FROM reward_lifecycle_event").n<20000,"FIXTURE_CAPACITY");
   run("INSERT INTO reward_lifecycle_event VALUES(?,?,?,?,?,?,?,?)",e.eventId,a.id,e.generation,e.disposition,e.effectiveAt,e.eventDigest,e.assertionDigest,now);
   return receipt(one("SELECT * FROM reward_lifecycle_event WHERE event_id=?",e.eventId),e.subject)
  });
  // tx() returns only AFTER COMMIT. An acknowledgement failure leaves the
  // durable event recoverable via the same or fresh authenticated request.
  if(!issuer.signer)return receipt;
  return issuer.signer.acknowledge(receipt,JSON.parse(envelope.body),clock())
 }
 return {api:Object.freeze({issueChallenge,completeLink,wallet,purchase,recover,history,availableInventory,shopContext,rotate,logout,...(joint?{recoverLink}:{revokeAll})}),holdFixture,time,authenticated,lifecycleFixture};
}
module.exports=Object.freeze({ACCOUNT_DDL,JOINT_DDL,issuerContract,jointIssuerContract,attachAccounts});
