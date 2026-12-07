"use strict";
const {test}=require("node:test"),a=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),os=require("node:os"),{DatabaseSync}=require("node:sqlite"),{generateKeyPairSync,sign,verify,createHash,randomBytes}=require("node:crypto");
const {openLedger}=require("../rewards/ledger.js"),{stableFixtureSubject,awardReference}=require("../rewards/assertions.js");
const NOW=1800000000000,DAY=86400000,SCOPE="fixture-omm-joint-v1",anchor="0123456789abcdef0123456789abcdef",sub=stableFixtureSubject(SCOPE,anchor),hash=x=>createHash("sha256").update(x).digest("hex"),nonce=()=>randomBytes(16).toString("hex");
const o=generateKeyPairSync("ed25519"),c=generateKeyPairSync("ed25519"),r=generateKeyPairSync("ed25519");
const onb={issuer:"fixture-onb",audience:"fixture-rewards",scope:SCOPE,keyId:"fixture-onb-key",publicKey:o.publicKey},competition={...onb,issuer:"fixture-competition",keyId:"fixture-ch-key",publicKey:c.publicKey},fixtureJoint={onb,competition};
const fixtureLifecycleSigner={issuer:"fixture-rewards",audience:"fixture-onb",keyId:"fixture-rwd-key",publicKey:r.publicKey,privateKey:r.privateKey};
const reject=(fn,code)=>a.rejects(async()=>fn(),e=>e.code===code);
function deferred(){let resolve,reject;const promise=new Promise((r,j)=>{resolve=r;reject=j});return {promise,resolve,reject}}
function setup(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"omm-final-")),file=path.join(dir,"ledger.db"),handles=new Set();
 let now=NOW,clock=()=>now,source=null,accountHook=null,finalHook=null,paid=true,gen=0,parent=NOW+90*DAY,observed=[],finalObserved=[];
 function signed(purpose,fields,{ch=false,changes={},key}={}){
  const cfg=ch?competition:onb,body=JSON.stringify({version:1,environment:"fixture",issuer:cfg.issuer,audience:cfg.audience,keyId:cfg.keyId,purpose,scope:SCOPE,eventId:(purpose==="account_current"?"fixture-current-":"fixture-event-")+nonce(),issuedAt:now,expiresAt:purpose==="account_current"?Math.min(now+60000,fields.parentExpiresAt):now+1000,...fields,...changes});
  return {body,signature:sign(null,Buffer.from(body),key||(ch?c:o).privateKey).toString("hex")}
 }
 const raw=fn=>{const db=new DatabaseSync(file);try{return fn(db)}finally{db.close()}};
 // A real second SQLite writer must acquire the write lock during source
 // observation. This fails if the caller accidentally awaits inside tx.
 const lockProbe=()=>raw(db=>{db.exec("PRAGMA busy_timeout=0;BEGIN IMMEDIATE;ROLLBACK")});
 async function observeAccount(subject){
  observed.push(subject);lockProbe();const result=accountObservation(subject);if(accountHook)await accountHook();
  lockProbe();return result
 }
 function accountObservation(subject=sub,changes={}){
  return {paidEligible:paid,envelope:signed("account_current",{subject,generation:gen,disposition:"active",parentExpiresAt:parent,observedAt:now,...changes})}
 }
 async function observeFinal(slot){
  finalObserved.push(slot);lockProbe();if(!source)throw Error("SOURCE_UNAVAILABLE");
  const result=signed("final_current",source,{ch:true});if(finalHook)await finalHook();
  lockProbe();return result
 }
 const open=(over={})=>{const l=openLedger(file,{fixtureJoint,fixtureLifecycleSigner,fixtureEntitlements:true,observeAccount,observeFinal,clock:()=>clock(),busyMs:0,...over});handles.add(l);return l};
 const close=l=>{l.close();handles.delete(l)},l=open();
 function linkProof(){const x=l.accounts.issueChallenge();return {challenge:x.challenge,browserProof:x.browserProof,envelope:signed("link",{challenge:x.challenge,browserProofHash:x.browserProofHash,subject:sub,generation:gen,parentExpiresAt:parent})}}
 function lifecycle(){return signed("account_lifecycle",{subject:sub,generation:1,disposition:"revoked",effectiveAt:now},{changes:{eventId:"fixture-life-"+nonce()+"-"+nonce()}})}
 function manifest(revision=1,rows=[{kind:"eligible",rank:1,subject:sub,awardRef:awardReference(SCOPE,1,sub)}],changes={}){
  const data={slot:1,revision,sequence:revision,sourceDigest:hash("source"+revision),publicationEvent:"result:1:"+revision,rowCount:rows.length,rows,...changes};
  const manifestDigest=hash(JSON.stringify([1,SCOPE,data.slot,data.revision,data.sequence,data.sourceDigest,data.publicationEvent,data.rowCount,data.rows]));
  const {rows:ignored,...meta}=data;
  return {data,envelope:signed("final",data,{ch:true}),current:{...meta,manifestDigest,observedAt:now,closed:true,reconciled:true,current:true,published:true},manifestDigest}
 }
 function setSource(m,changes={}){source={...m.current,...changes,observedAt:now}}
 function checkAck(m,ack){
  a(verify(null,Buffer.from(ack.body),r.publicKey,Buffer.from(ack.signature,"hex")));
  const q=JSON.parse(ack.body);a.equal(q.purpose,"final_staged");a.equal(q.issuer,"fixture-rewards");a.equal(q.audience,"fixture-competition");a.equal(q.scope,SCOPE);a.match(q.eventId,/^fixture-staged-[a-f0-9]{32}$/);
  for(const k of ["slot","revision","sequence","sourceDigest","publicationEvent","rowCount"])a.equal(q[k],m.data[k],k);
  a.equal(q.manifestDigest,m.manifestDigest);a.equal(q.eligible,m.data.rows.filter(x=>x.kind==="eligible").length);a.equal(q.held,m.data.rowCount-q.eligible);a.equal(q.expiresAt-q.issuedAt,600000);a(q.committedAt<=q.issuedAt);
  a.deepEqual(Object.keys(q).sort(),["version","environment","issuer","audience","keyId","purpose","scope","eventId","issuedAt","expiresAt","slot","revision","sequence","sourceDigest","publicationEvent","manifestDigest","rowCount","eligible","held","committedAt"].sort());
  return q
 }
 t.after(()=>{for(const h of handles)h.close();fs.rmSync(dir,{recursive:true,force:true})});
 return {l,open,close,raw,linkProof,lifecycle,manifest,setSource,checkAck,accountObservation,signed,observed,finalObserved,at:n=>{now=n},now:()=>now,clock:f=>{clock=f},accountHook:f=>{accountHook=f},finalHook:f=>{finalHook=f},paid:v=>{paid=v},count:table=>raw(db=>db.prepare("SELECT count(*) n FROM "+table).get().n)}
}
test("async account observation occurs before transaction and preserves stable independent credential",async t=>{
 const f=setup(t),p=f.linkProof(),x=await f.l.accounts.completeLink(p);
 a.equal((await f.l.accounts.wallet(x.token)).balance,0);a.deepEqual(f.observed,[sub,sub]);
 const y=await f.l.accounts.completeLink(f.linkProof());a.equal(x.accountId,y.accountId);a.notEqual(x.token,y.token);
 a.equal(f.count("reward_account"),1);a.equal(f.count("reward_session"),2);
 f.paid(false);await reject(()=>f.l.accounts.wallet(x.token),"PAID_ACCESS_UNAVAILABLE");
 a.equal(f.count("reward_journal"),0)
});
test("async authority race revokes during observation; no protected transaction or late issuance",async t=>{
 const f=setup(t),x=await f.l.accounts.completeLink(f.linkProof()),other=f.open(),hold=deferred();f.accountHook(()=>hold.promise);
 const pending=f.l.accounts.purchase(x.token,{operationId:"op-race-final",rewardId:"demolition",quantity:1,catalogVersion:1});
 other.lifecycleFixture(f.lifecycle());hold.resolve();await reject(()=>pending,"SESSION_UNAVAILABLE");
 a.equal(f.count("reward_journal"),0);a.equal(f.raw(db=>db.prepare("SELECT auth_generation FROM reward_account").get().auth_generation),1)
});
test("async account observation expiry, failure and caller mutation do not consume challenge",async t=>{
 const f=setup(t),p=f.linkProof(),hold=deferred();f.accountHook(()=>hold.promise);
 const pending=f.l.accounts.completeLink(p);p.envelope.body="bad changed input";f.at(NOW+1001);hold.resolve();
 await reject(()=>pending,"ASSERTION_TIME");a.equal(f.count("reward_account"),0);
 a.equal(f.raw(db=>db.prepare("SELECT consumed FROM reward_challenge").get().consumed),null);
 f.accountHook(()=>Promise.reject(Error("D1_UNAVAILABLE")));await a.rejects(()=>f.l.accounts.completeLink(f.linkProof()),/D1_UNAVAILABLE/);
 a.equal(f.count("reward_session"),0);
 f.accountHook(null);const fresh=f.linkProof(),wait=deferred();f.accountHook(()=>wait.promise);
 const issued=f.l.accounts.completeLink(fresh);fresh.browserProof="bad";fresh.envelope.body="bad";wait.resolve();a((await issued).accountId)
});
test("joint signed STAGED admission commits before signing, includes complete eligible and held rows without grant",async t=>{
 const f=setup(t),m=f.manifest(1,[{kind:"eligible",rank:1,subject:sub,awardRef:awardReference(SCOPE,1,sub)},{kind:"held",rank:2,holdRef:"fixture-hold-"+"a".repeat(64),reason:"UNRESOLVED"}]);
 f.setSource(m);const ack=f.checkAck(m,await f.l.entitlements.admitFinalFixture(m.envelope));
 a.deepEqual(f.finalObserved,[1]);a.equal(f.count("reward_account"),0);a.equal(f.count("reward_journal"),0);a.equal(f.l.settlement,undefined);a.equal(f.l.grantFixture,undefined);
 const stored=f.l.entitlements.readFinalFixture(1,1);a.deepEqual(stored.rows,m.data.rows);a.equal(stored.created,ack.committedAt);
 const retry=f.checkAck(m,await f.l.entitlements.admitFinalFixture(m.envelope));a.equal(retry.committedAt,ack.committedAt);a.notEqual(retry.eventId,ack.eventId);a.equal(f.count("reward_final_manifest"),1);
 f.close(f.l);const reopened=f.open();f.at(NOW+2000);f.setSource(m);
 await reject(()=>reopened.entitlements.admitFinalFixture(m.envelope),"ASSERTION_TIME");
 const recovered=f.checkAck(m,await reopened.entitlements.acknowledgeFinalFixture(1,1,m.manifestDigest));a.equal(recovered.committedAt,ack.committedAt);
 // No full manifest reconstruction or account lookup needed for readback.
 const proof=await reopened.entitlements.currentFinalFixture(1,1,m.manifestDigest);a.equal(proof.receipt.manifestDigest,m.manifestDigest);a.equal(JSON.parse(proof.attestation.body).purpose,"final_current");
 a.equal(f.count("reward_journal"),0)
});
test("joint source observation must independently match complete manifest and readiness",async t=>{
 const f=setup(t),m=f.manifest();
 f.setSource(m,{manifestDigest:"f".repeat(64)});await reject(()=>f.l.entitlements.admitFinalFixture(m.envelope),"PROJECTION_DRIFT");
 f.setSource(m,{current:false});await reject(()=>f.l.entitlements.admitFinalFixture(m.envelope),"SOURCE_NOT_READY");
 f.setSource(m,{revision:2,publicationEvent:"result:1:2"});await reject(()=>f.l.entitlements.admitFinalFixture(m.envelope),"SOURCE_DRIFT");
 f.setSource(m);const forged={...m.envelope,signature:"0".repeat(128)};await reject(()=>f.l.entitlements.admitFinalFixture(forged),"SIGNATURE");
 a.equal(f.count("reward_final_manifest"),0);a.equal(f.finalObserved.length,3);
 const zero=f.manifest(1,[]);f.setSource(zero);f.checkAck(zero,await f.l.entitlements.admitFinalFixture(zero.envelope));a.equal(f.l.entitlements.readFinalFixture(1,1).rowCount,0)
});
test("joint stale or conflicting revisions cannot reattest older admission",async t=>{
 const f=setup(t),m=f.manifest();f.setSource(m);await f.l.entitlements.admitFinalFixture(m.envelope);
 const changed=f.manifest(1,[]);f.setSource(changed);await reject(()=>f.l.entitlements.admitFinalFixture(changed.envelope),"REVISION_CONFLICT");
 const next=f.manifest(2);f.setSource(next);await f.l.entitlements.admitFinalFixture(next.envelope);a.equal(f.count("reward_final_manifest"),2);
 f.setSource(m);await reject(()=>f.l.entitlements.acknowledgeFinalFixture(1,1,m.manifestDigest),"STALE_REVISION");
 await reject(()=>f.l.entitlements.admitFinalFixture(m.envelope),"STALE_REVISION");
 a.deepEqual(f.l.entitlements.readFinalFixture(1,1).rows,m.data.rows);a.equal(f.count("reward_journal"),0)
});
test("joint final currentness expires during commit; no admission or signed receipt escapes",async t=>{
 const f=setup(t),m=f.manifest();f.setSource(m);let calls=0;
 // preliminary verifier, source precheck, transaction entry, commit check.
 f.clock(()=>++calls<4?NOW:NOW+1001);
 await reject(()=>f.l.entitlements.admitFinalFixture(m.envelope),"ASSERTION_TIME");a.equal(f.count("reward_final_manifest"),0);a.equal(f.count("reward_final_event"),0);
 f.clock(()=>NOW);f.raw(db=>db.exec("CREATE TRIGGER fixture_abort BEFORE INSERT ON reward_final_event BEGIN SELECT RAISE(ABORT,'rollback'); END"));
 await a.rejects(()=>f.l.entitlements.admitFinalFixture(m.envelope),/rollback/);a.equal(f.count("reward_final_manifest"),0);
 f.raw(db=>db.exec("DROP TRIGGER fixture_abort"));
 calls=0;f.clock(()=>{if(++calls<5)return NOW;a.equal(f.count("reward_final_manifest"),1);return NOW+1001});
 await reject(()=>f.l.entitlements.admitFinalFixture(m.envelope),"ASSERTION_TIME");
 a.equal(f.count("reward_final_manifest"),1);f.at(NOW+1001);f.setSource(m);f.clock(()=>NOW+1001);
 const recovered=f.checkAck(m,await f.l.entitlements.acknowledgeFinalFixture(1,1,m.manifestDigest));a.equal(recovered.committedAt,NOW)
});
test("joint final profile fails closed for old schema, settlement enablement and reserved namespaces",async t=>{
 const f=setup(t);
 a.throws(()=>f.open({fixtureEntitlements:false,observeFinal:null}),e=>e.code==="WRONG_DATABASE");
 a.throws(()=>f.open({fixtureSettlement:true}),e=>e.code==="JOINT_FIXTURE_CONFIG");
 const m=f.manifest();f.setSource(m);const forged=f.signed("final",m.data,{ch:true,changes:{eventId:"fixture-staged-"+nonce()}});
 await reject(()=>f.l.entitlements.admitFinalFixture(forged),"EVENT_NAMESPACE");
 a.equal(f.count("reward_final_manifest"),0)
});

// Exact ONB successor schema + real asynchronous local D1 read. The fixture
// host knows ONE test anchor; this is not a production subject lookup or
// ONB-owned issuer. No scan, bearer, provider or real identity.
test("RWD async receiver accepts signed observation from bounded disposable D1 fixture",{timeout:120000},async t=>{
 const root=process.env.OMM_ONB_ACK_ROOT;if(!root)throw Error("Exact ONB successor root required");
 const read=n=>fs.readFileSync(path.join(root,n)),receipt=JSON.parse(read("Ack-Receipt.json"));
 a.equal(hash(read("Ack-Receipt.json")),"bce4b1ba709fe73478e701a5d35697599f977f931bdc96c6d86c51fe42ee051c");
 for(const [name,digest] of Object.entries({...receipt.candidateSourceHashes,...receipt.logHashes}))a.equal(hash(read(name)),digest,name);
 const {Miniflare,convertV4MiniflareOptions}=require("node:module").createRequire(path.join(root,"package.json"))("miniflare");
 const mf=new Miniflare(convertV4MiniflareOptions({cf:false,modules:[{type:"ESModule",path:"offline.mjs",contents:'export default {fetch(){return new Response("offline")}}'}],compatibilityDate:"2026-07-30",d1Databases:{COMPETITION:"fixture-rwd-final"},outboundService:()=>{throw Error("NO_NETWORK")}}));
 t.after(()=>mf.dispose());const db=await mf.getD1Database("COMPETITION");
 const statements=sql=>sql.replace(/^--.*$/gm,"").match(/\s*CREATE TRIGGER[\s\S]*?END;|[^;]+;/g).map(q=>q.trim()).filter(Boolean);
 for(const name of fs.readdirSync(path.join(root,"migrations")).sort())await db.batch(statements(read("migrations/"+name).toString()).map(q=>db.prepare(q)));
 await db.batch(statements(read("Schema.sql").toString()+"\n"+read("Authority.sql").toString()).map(q=>db.prepare(q)));
 const f=setup(t),lookup="a".repeat(32),parent=NOW+90*DAY;
 await db.batch([db.prepare("INSERT INTO onb_player VALUES(?,?,1,?,'active',0,?)").bind(anchor,lookup,NOW,NOW),db.prepare("INSERT INTO desktop_link(lookup,ingress_actor,code_until,onb_hash,onb_verified_at,onb_until,onb_generation) VALUES(?,?,0,?,?,?,0)").bind(lookup,"b".repeat(32),"a".repeat(64),NOW,parent)]);
 const sql="SELECT p.auth_generation AS generation,d.onb_until AS parentExpiresAt FROM onb_player p JOIN desktop_link d USING(lookup) WHERE p.player_id=? AND p.state='active' AND d.onb_hash IS NOT NULL AND d.onb_generation=p.auth_generation AND d.onb_until>? LIMIT 1";
 const plan=await db.prepare("EXPLAIN QUERY PLAN "+sql).bind(anchor,NOW).all();a(plan.results.every(row=>!/SCAN (p|d)\b/.test(row.detail)),JSON.stringify(plan.results));
 let lookups=0;
 const l=f.open({observeAccount:async subject=>{
   a.equal(subject,sub);lookups++;
   f.raw(db=>db.exec("PRAGMA busy_timeout=0;BEGIN IMMEDIATE;ROLLBACK"));
   const result=await db.prepare(sql).bind(anchor,f.now()).first();
   if(!result)throw Object.assign(Error("D1_AUTHORITY_UNAVAILABLE"),{code:"D1_AUTHORITY_UNAVAILABLE"});
   return {paidEligible:true,envelope:f.signed("account_current",{subject,generation:result.generation,parentExpiresAt:result.parentExpiresAt,disposition:"active",observedAt:f.now()})}
 }});
 const x=await l.accounts.completeLink(f.linkProof());a.equal((await l.accounts.wallet(x.token)).balance,0);
 await db.prepare("UPDATE onb_player SET state='held',auth_generation=1,auth_changed_at=? WHERE player_id=?").bind(NOW+1,anchor).run();f.at(NOW+1);
 await reject(()=>l.accounts.wallet(x.token),"D1_AUTHORITY_UNAVAILABLE");a.equal(lookups,3);
 a.equal(f.count("reward_journal"),0);a.equal(f.count("reward_session"),1)
});

test("joint readback refuses altered stored payload despite matching metadata",async t=>{
 const f=setup(t),m=f.manifest();f.setSource(m);await f.l.entitlements.admitFinalFixture(m.envelope);
 // Isolated corruption only; restore immutable trigger before readback.
 f.raw(db=>{const trigger=db.prepare("SELECT sql FROM sqlite_schema WHERE name='reward_final_no_update'").get().sql;
 db.exec("DROP TRIGGER reward_final_no_update");db.prepare("UPDATE reward_final_manifest SET rows_json=?").run(JSON.stringify([{...m.data.rows[0],rank:2}]));db.exec(trigger)});
 await reject(()=>f.l.entitlements.currentFinalFixture(1,1,m.manifestDigest),"STORED_MANIFEST_CONFLICT");
 await reject(()=>f.l.entitlements.acknowledgeFinalFixture(1,1,m.manifestDigest),"STORED_MANIFEST_CONFLICT");
 await reject(()=>f.l.entitlements.admitFinalFixture(m.envelope),"STORED_MANIFEST_CONFLICT");
 a.equal(f.count("reward_journal"),0)
});
test("joint stale signed observation and wrong authority or purpose cannot attest stored final",async t=>{
 const f=setup(t),m=f.manifest();f.setSource(m);await f.l.entitlements.admitFinalFixture(m.envelope);
 const stale={...m.current,observedAt:NOW-60001};
 const staleSource=f.open({observeFinal:async()=>f.signed("final_current",stale,{ch:true})});
 await reject(()=>staleSource.entitlements.currentFinalFixture(1,1,m.manifestDigest),"SOURCE_ATTESTATION_STALE");
 const wrong=f.open({observeFinal:async()=>f.signed("final_current",m.current,{ch:true,key:o.privateKey})});
 await reject(()=>wrong.entitlements.currentFinalFixture(1,1,m.manifestDigest),"SIGNATURE");
 const wrongPurpose=f.open({observeFinal:async()=>m.envelope});
 await reject(()=>wrongPurpose.entitlements.currentFinalFixture(1,1,m.manifestDigest),"ASSERTION_SCOPE");
 a.equal(f.count("reward_final_manifest"),1);a.equal(f.count("reward_journal"),0)
});
test("joint concurrent source observations cannot overwrite newer admitted revision",async t=>{
 const f=setup(t),old=f.manifest(),next=f.manifest(2),hold=deferred();f.setSource(old);f.finalHook(()=>hold.promise);
 const pending=f.l.entitlements.admitFinalFixture(old.envelope);
 f.finalHook(null);f.setSource(next);const other=f.open();await other.entitlements.admitFinalFixture(next.envelope);hold.resolve();
 await reject(()=>pending,"STALE_REVISION");a.equal(f.count("reward_final_manifest"),1);a.equal(f.l.entitlements.latestFinalFixture(1).revision,2)
});

test("historical receipt recovers an expired acknowledgement after correction and reopen without authority callbacks",async t=>{
 const f=setup(t),m=f.manifest(),next=f.manifest(2,[]);
 f.setSource(m);const first=f.checkAck(m,await f.l.entitlements.admitFinalFixture(m.envelope));
 f.at(NOW+1);f.setSource(next);await f.l.entitlements.admitFinalFixture(next.envelope);
 f.close(f.l);f.at(NOW+600001);
 let calls=0;const l=f.open({observeFinal:()=>{calls++;throw Error("SOURCE_OFFLINE")},observeAccount:()=>{throw Error("NO_ACCOUNT_ACCESS")}});
 const before=f.raw(db=>db.prepare("SELECT * FROM reward_final_manifest ORDER BY revision").all());
 const events=f.count("reward_final_event"),ack=f.checkAck(m,l.entitlements.acknowledgeHistoricalFinalFixture(1,1,m.manifestDigest));
 a.equal(ack.committedAt,first.committedAt);a.notEqual(ack.eventId,first.eventId);a.equal(ack.issuedAt,f.now());
 a.equal(calls,0);a.equal(f.count("reward_final_event"),events);a.deepEqual(f.raw(db=>db.prepare("SELECT * FROM reward_final_manifest ORDER BY revision").all()),before);
 a.equal(l.entitlements.latestFinalFixture(1).revision,2);
 await a.rejects(()=>l.entitlements.acknowledgeFinalFixture(1,1,m.manifestDigest),/SOURCE_OFFLINE/);
 a.equal(f.count("reward_account"),0);a.equal(f.count("reward_journal"),0);a.equal(f.count("reward_session"),0);a.equal(l.settlement,undefined)
});
test("historical receipt works for locally latest committed row without claiming currentness; exact input only",async t=>{
 const f=setup(t),m=f.manifest(1,[]);f.setSource(m);await f.l.entitlements.admitFinalFixture(m.envelope);
 const l=f.open({observeFinal:()=>{throw Error("NO_CURRENTNESS")}});
 f.checkAck(m,l.entitlements.acknowledgeHistoricalFinalFixture(1,1,m.manifestDigest));
 for(const args of [[0,1,m.manifestDigest],[1,0,m.manifestDigest],[1,1,"bad"],[1,1,{}]])a.throws(()=>l.entitlements.acknowledgeHistoricalFinalFixture(...args),{code:"BAD_REVISION"});
 for(const args of [[1,2,m.manifestDigest],[2,1,m.manifestDigest],[1,1,"f".repeat(64)]])a.throws(()=>l.entitlements.acknowledgeHistoricalFinalFixture(...args),{code:"HISTORICAL_MANIFEST_UNAVAILABLE"});
 a.equal(f.count("reward_final_manifest"),1);a.equal(f.count("reward_final_event"),1)
});
test("historical receipt rejects corrupt stored rows even when caller supplies recomputed digest",async t=>{
 const f=setup(t),m=f.manifest();f.setSource(m);await f.l.entitlements.admitFinalFixture(m.envelope);
 const rows=[{...m.data.rows[0],rank:2}],digest=hash(JSON.stringify([1,SCOPE,1,1,1,m.data.sourceDigest,m.data.publicationEvent,1,rows]));
 f.raw(db=>{const trigger=db.prepare("SELECT sql FROM sqlite_schema WHERE name='reward_final_no_update'").get().sql;
 db.exec("DROP TRIGGER reward_final_no_update");db.prepare("UPDATE reward_final_manifest SET rows_json=?,digest=?").run(JSON.stringify(rows),digest);db.exec(trigger)});
 a.throws(()=>f.l.entitlements.acknowledgeHistoricalFinalFixture(1,1,digest),{code:"STORED_MANIFEST_CONFLICT"});
 a.equal(f.count("reward_journal"),0)
});
test("historical receipt rejects orphan admission and corrupted commit time; no signing on clock rollback",async t=>{
 const f=setup(t),m=f.manifest();f.setSource(m);await f.l.entitlements.admitFinalFixture(m.envelope);
 f.at(NOW-1);a.throws(()=>f.l.entitlements.acknowledgeHistoricalFinalFixture(1,1,m.manifestDigest),{code:"AUTH_CLOCK_ROLLBACK"});f.at(NOW+1);
 f.raw(db=>{const trigger=db.prepare("SELECT sql FROM sqlite_schema WHERE name='reward_final_no_update'").get().sql;
 db.exec("DROP TRIGGER reward_final_no_update");db.prepare("UPDATE reward_final_manifest SET created=?").run(NOW+1);db.exec(trigger)});
 a.throws(()=>f.l.entitlements.acknowledgeHistoricalFinalFixture(1,1,m.manifestDigest),{code:"STORED_MANIFEST_CONFLICT"});
 f.raw(db=>{const trigger=db.prepare("SELECT sql FROM sqlite_schema WHERE name='reward_final_event_no_delete'").get().sql;
 db.exec("DROP TRIGGER reward_final_event_no_delete");db.exec("DELETE FROM reward_final_event");db.exec(trigger)});
 a.throws(()=>f.l.entitlements.acknowledgeHistoricalFinalFixture(1,1,m.manifestDigest),{code:"STORED_MANIFEST_CONFLICT"})
});
test("historical recovery cannot interfere with concurrent correction or create another economic record",async t=>{
 const f=setup(t),m=f.manifest(),next=f.manifest(2,[]),hold=deferred();f.setSource(m);await f.l.entitlements.admitFinalFixture(m.envelope);
 f.at(NOW+1);f.setSource(next);f.finalHook(()=>hold.promise);const pending=f.l.entitlements.admitFinalFixture(next.envelope);
 const other=f.open();const old=f.checkAck(m,other.entitlements.acknowledgeHistoricalFinalFixture(1,1,m.manifestDigest));
 hold.resolve();await pending;
 const again=f.checkAck(m,other.entitlements.acknowledgeHistoricalFinalFixture(1,1,m.manifestDigest));
 a.equal(old.committedAt,again.committedAt);a.notEqual(old.eventId,again.eventId);a.equal(other.entitlements.latestFinalFixture(1).revision,2);
 a.equal(f.count("reward_final_event"),2);a.equal(f.count("reward_journal"),0)
});
