"use strict";

// RWD-007B: trusted, offline fixture adapter only. Not an HTTP/session-cookie API.
// No real identity, external key, production database, or client grant authority.
const {randomBytes,createHash}=require("node:crypto");
const {createFixtureVerifier}=require("./assertions.js");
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
const hash=x=>createHash("sha256").update(x,"utf8").digest("hex");
const rand=n=>randomBytes(n).toString("hex");
const valid=(s,r)=>typeof s==="string"&&r.test(s);
function issuerContract(config) {
 const verifier=createFixtureVerifier(config);
 const seal=hash(JSON.stringify([1,config.issuer,config.audience,config.scope,config.keyId,config.publicKey.export({type:"spki",format:"der"}).toString("hex")]));
 return {verifier,seal};
}
function attachAccounts({db,tx,issuer,clock,requireThat,exact,ledger,fixtureEntitlements=false,fixtureSettlement=false}) {
 const need=requireThat;
 const one=(q,...v)=>db.prepare(q).get(...v);
 const run=(q,...v)=>db.prepare(q).run(...v);
 // Trusted fixture clock. Refuse times below the last committed clock floor.
 // Bounds are test defaults, not approved production retention/session policy.
 function time(){
  // A connection opened before a schema upgrade must not bypass new guards.
  need(one("PRAGMA user_version").user_version===(fixtureSettlement?5:fixtureEntitlements?4:3),"AUTH_SCHEMA_CHANGED");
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
 function session(account,now,absolute=now+ABS_MS){
  need(one("SELECT count(*) n FROM reward_session").n<20000,"FIXTURE_CAPACITY");
  const token=rand(32);
  run("INSERT INTO reward_session(hash,account,issued,last_seen,expires) VALUES(?,?,?,?,?)",hash(token),account,now,now,absolute);
  return {accountId:account,token,expiresAt:absolute,idleMs:IDLE_MS};
 }
 function completeLink(input){
  need(exact(input,["challenge","browserProof","envelope"])&&valid(input.challenge,CHALLENGE)&&valid(input.browserProof,HASH),"LINK_REQUEST");
  return tx(true,()=>{
   const now=time(),ch=hash(input.challenge);
   const saved=one("SELECT * FROM reward_challenge WHERE hash=?",ch);
   need(saved&&saved.consumed===null&&saved.expires>now&&saved.proof_hash===hash(input.browserProof),"CHALLENGE_UNAVAILABLE");
   const verified=issuer.verifier.verifyLink(input.envelope,{challenge:input.challenge,browserProofHash:saved.proof_hash,expiresAt:saved.expires},now);
   need(!one("SELECT 1 FROM reward_link_event WHERE event_id=?",verified.eventId),"LINK_REPLAY");
   if(fixtureEntitlements)need(!one("SELECT 1 FROM reward_final_event WHERE event_id=?",verified.eventId),"EVENT_CONFLICT");
   let a=one("SELECT * FROM reward_account WHERE subject=?",verified.subject);
   if(!a){
    const id="test-"+rand(16);
    need(!one("SELECT 1 FROM reward_journal WHERE account=? UNION ALL SELECT 1 FROM reward_run_event WHERE account=? LIMIT 1",id,id),"ACCOUNT_COLLISION");
    run("INSERT INTO reward_account(id,subject,created) VALUES(?,?,?)",id,verified.subject,now);
    a=one("SELECT * FROM reward_account WHERE id=?",id);
   }
   need(a&&!a.held&&saved.created>a.revoked_at,"ACCOUNT_UNAVAILABLE");
   need(run("UPDATE reward_challenge SET consumed=? WHERE hash=? AND consumed IS NULL",now,ch).changes===1,"LINK_REPLAY");
   run("INSERT INTO reward_link_event VALUES(?,?,?,?,?)",verified.eventId,verified.digest,ch,a.id,now);
   // No stored plaintext token; on a lost response, a fresh signed link
   // recovers the same account instead of replaying a credential.
   return session(a.id,now);
  });
 }
 function authenticated(token,fn){
  need(valid(token,HASH),"SESSION_UNAVAILABLE");
  return tx(true,()=>{
   const now=time(),h=hash(token);
   const s=one("SELECT s.*,a.held,a.revoked_at FROM reward_session s JOIN reward_account a ON a.id=s.account WHERE s.hash=?",h);
   need(s&&!s.held&&s.revoked===null&&s.issued>s.revoked_at&&now<s.expires&&now-s.last_seen<IDLE_MS,"SESSION_UNAVAILABLE");
   run("UPDATE reward_session SET last_seen=? WHERE hash=?",now,h);
   return fn(s.account,now,h,s);
  });
 }
 function purchase(token,input){
  need(exact(input,["operationId","rewardId","quantity","catalogVersion"]),"BAD_REQUEST");
  return authenticated(token,account=>ledger.purchase({...input,account}));
 }
 function recover(token,operationId){return authenticated(token,account=>ledger.recover(account,operationId))}
 function history(token,page){return authenticated(token,account=>ledger.history(account,page))}
 function wallet(token){return authenticated(token,account=>ledger.wallet(account))}
 // Trusted offline coordinator only; never expose this association to a renderer.
 function shopContext(token){return authenticated(token,account=>({accountId:account,...ledger.shopView(account)}))}
 function availableInventory(token){return authenticated(token,account=>ledger.availableInventory(account))}
 function rotate(token){return authenticated(token,(a,now,h,s)=>{
  run("UPDATE reward_session SET revoked=? WHERE hash=?",now,h);
  return session(a,now,s.expires);
 })}
 function logout(token){return authenticated(token,(a,now,h)=>{
  run("UPDATE reward_session SET revoked=? WHERE hash=?",now,h);return {revoked:true};
 })}
 function revokeAll(token){return authenticated(token,(a,now)=>{
  run("UPDATE reward_account SET revoked_at=? WHERE id=?",now,a);
  run("UPDATE reward_session SET revoked=? WHERE account=? AND revoked IS NULL",now,a);
  return {revoked:true};
 })}
 // Trusted fixture operator only. Hold is intentionally not deletion,
 // relink/merge, confiscation, or a real erasure policy.
 function holdFixture(subject){
  need(valid(subject,/^fixture-sub-[a-f0-9]{64}$/),"BAD_SUBJECT");
  return tx(true,()=>{
   const now=time(),a=one("SELECT id FROM reward_account WHERE subject=?",subject);
   need(a,"ACCOUNT_UNAVAILABLE");
   run("UPDATE reward_account SET held=1,revoked_at=? WHERE id=?",now,a.id);
   run("UPDATE reward_session SET revoked=? WHERE account=? AND revoked IS NULL",now,a.id);
   return {held:true};
  });
 }
 return {api:Object.freeze({issueChallenge,completeLink,wallet,purchase,recover,history,availableInventory,shopContext,rotate,logout,revokeAll}),holdFixture,time,authenticated};
}
module.exports=Object.freeze({ACCOUNT_DDL,issuerContract,attachAccounts});
