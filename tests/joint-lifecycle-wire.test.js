"use strict";
const {test}=require("node:test"),a=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),os=require("node:os"),{pathToFileURL}=require("node:url");
const {generateKeyPairSync,createPublicKey,KeyObject,sign,verify,randomBytes,createHash,webcrypto}=require("node:crypto"),{DatabaseSync}=require("node:sqlite");
const {openLedger}=require("../rewards/ledger.js"),{createJointFixtureVerifier}=require("../rewards/assertions.js");
const SCOPE="fixture-omm-joint-v1",NOW=1800000000000,SUB="fixture-sub-"+"a".repeat(64),nonce=()=>randomBytes(16).toString("hex"),hash=x=>createHash("sha256").update(x).digest("hex"),reject=(f,c)=>a.throws(f,e=>e.code===c);
const keys=generateKeyPairSync("ed25519"),ch=generateKeyPairSync("ed25519"),rwd=generateKeyPairSync("ed25519");
const onb={issuer:"fixture-onb",audience:"fixture-rewards",scope:SCOPE,keyId:"fixture-onb-key",publicKey:keys.publicKey},competition={...onb,issuer:"fixture-competition",keyId:"fixture-ch-key",publicKey:ch.publicKey},fixtureJoint={onb,competition};
const fixtureLifecycleSigner={issuer:"fixture-rewards",audience:"fixture-onb",keyId:"fixture-rwd-key",publicKey:rwd.publicKey,privateKey:rwd.privateKey};
const semantic=q=>hash(JSON.stringify(["omm-lifecycle-v1","fixture",SCOPE,q.subject,q.generation,q.disposition,q.effectiveAt]));
function setup(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"omm-rwd-ack-")),file=path.join(dir,"ledger.db"),handles=new Set();
 let now=NOW,clock=()=>now;
 const open=(over={})=>{const l=openLedger(file,{fixtureJoint,fixtureLifecycleSigner,observeAccount:()=>{throw Error("NO_CURRENTNESS")},clock:()=>clock(),...over});handles.add(l);return l};
 const close=l=>{l.close();handles.delete(l)};
 const raw=fn=>{const db=new DatabaseSync(file);try{return fn(db)}finally{db.close()}};
 const l=open();
 function request(changes={},key=keys.privateKey){
  const body=JSON.stringify({version:1,environment:"fixture",issuer:onb.issuer,audience:onb.audience,keyId:onb.keyId,purpose:"account_lifecycle",scope:SCOPE,eventId:"fixture-life-"+nonce()+"-"+nonce(),issuedAt:now,expiresAt:now+600000,subject:SUB,generation:1,disposition:"revoked",effectiveAt:NOW,...changes});
  return {body,signature:sign(null,Buffer.from(body),key).toString("hex")}
 }
 function check(req,ack){
  a(verify(null,Buffer.from(ack.body),rwd.publicKey,Buffer.from(ack.signature,"hex")));
  const q=JSON.parse(req.body),v=JSON.parse(ack.body);
  a.equal(v.purpose,"account_lifecycle_ack");a.equal(v.issuer,"fixture-rewards");a.equal(v.audience,"fixture-onb");a.equal(v.keyId,"fixture-rwd-key");a.equal(v.scope,SCOPE);a.equal(v.version,1);a.equal(v.environment,"fixture");
  a.match(v.eventId,/^fixture-ack-[a-f0-9]{32}$/);a.equal(v.originalEventId,q.eventId);a.equal(v.subject,q.subject);a.equal(v.generation,q.generation);a.equal(v.disposition,q.disposition);a.equal(v.eventDigest,semantic(q));a(v.committedAt<=v.issuedAt);a(v.issuedAt>=q.issuedAt);a.equal(v.expiresAt-v.issuedAt,600000);
  return v
 }
 t.after(()=>{for(const h of handles)h.close();fs.rmSync(dir,{recursive:true,force:true})});
 return {l,open,close,raw,request,check,at:n=>{now=n},clock:f=>{clock=f},count:table=>raw(db=>db.prepare("SELECT count(*) n FROM "+table).get().n)}
}
test("RWD signs exact committed receipt; inert fence durable in separate connection",t=>{
 const f=setup(t),q=f.request(),ack=f.l.lifecycleFixture(q),v=f.check(q,ack);
 a.equal(f.count("reward_lifecycle_event"),1);a.equal(f.count("reward_session"),0);a.equal(f.count("reward_journal"),0);
 const row=f.raw(db=>db.prepare("SELECT * FROM reward_lifecycle_event").get());a.equal(row.event_id,v.originalEventId);a.equal(row.event_digest,v.eventDigest);a.equal(row.committed_at,v.committedAt);
 a.equal(f.raw(db=>db.prepare("SELECT admitted_at FROM reward_account").get()).admitted_at,null);
 const retry=f.check(q,f.l.lifecycleFixture(q));a.equal(retry.committedAt,v.committedAt);a.notEqual(retry.eventId,v.eventId);a.equal(f.count("reward_lifecycle_event"),1)
});
test("RWD fresh-ID retry after expiry, reopen and later generation preserves historical commit",t=>{
 const f=setup(t),q=f.request(),v=f.check(q,f.l.lifecycleFixture(q)),old=JSON.parse(q.body);
 f.at(NOW+1);f.l.lifecycleFixture(f.request({generation:2,disposition:"held",effectiveAt:NOW+1}));
 f.at(NOW+600001);reject(()=>f.l.lifecycleFixture(q),"ASSERTION_TIME");
 f.close(f.l);const l=f.open(),retry=f.request({eventId:old.eventId.slice(0,-32)+nonce()});
 const recovered=f.check(retry,l.lifecycleFixture(retry));
 a.equal(recovered.committedAt,v.committedAt);a.equal(recovered.eventDigest,v.eventDigest);a.notEqual(recovered.originalEventId,v.originalEventId);
 a.equal(f.raw(db=>db.prepare("SELECT auth_generation FROM reward_account").get()).auth_generation,2);
 reject(()=>l.lifecycleFixture(f.request({disposition:"held"})),"LIFECYCLE_CONFLICT")
});
test("RWD no acknowledgement on failed transaction; expired signing boundary leaves committed receipt recoverable",t=>{
 const f=setup(t),q=f.request();
 f.raw(db=>db.exec("CREATE TRIGGER fixture_abort BEFORE INSERT ON reward_lifecycle_event BEGIN SELECT RAISE(ABORT,'test rollback'); END"));
 a.throws(()=>f.l.lifecycleFixture(q),/test rollback/);a.equal(f.count("reward_account"),0);a.equal(f.count("reward_lifecycle_event"),0);
 f.raw(db=>db.exec("DROP TRIGGER fixture_abort"));
 let calls=0;f.clock(()=>{
  if(++calls===1)return NOW;
  // A separate SQLite connection can see the receipt before the signing
  // clock is sampled. This proves the actual commit, not only call order.
  a.equal(f.count("reward_lifecycle_event"),1);return NOW+600001
 });
 reject(()=>f.l.lifecycleFixture(q),"ACK_TIME");a.equal(f.count("reward_lifecycle_event"),1);
 f.clock(()=>NOW+600001);f.at(NOW+600001);
 const retry=f.request({eventId:JSON.parse(q.body).eventId.slice(0,-32)+nonce()}),v=f.check(retry,f.l.lifecycleFixture(retry));a.equal(v.committedAt,NOW)
});
test("RWD namespace and issuer failures do not create account or receipt",t=>{
 const f=setup(t);
 for(const eventId of ["fixture-ack-"+nonce(),"fixture-event-"+nonce(),"fixture-life-bad"])reject(()=>f.l.lifecycleFixture(f.request({eventId})),"EVENT_NAMESPACE");
 reject(()=>f.l.lifecycleFixture(f.request({},ch.privateKey)),"SIGNATURE");
 reject(()=>f.l.lifecycleFixture(f.request({purpose:"account_lifecycle_ack"})),"ASSERTION_SCOPE");
 reject(()=>f.l.lifecycleFixture(f.request({generation:0})),"LIFECYCLE_SHAPE");
 reject(()=>f.l.lifecycleFixture(f.request({disposition:"active"})),"LIFECYCLE_SHAPE");a.equal(f.count("reward_account"),0);
 const v=createJointFixtureVerifier(fixtureJoint,{lifecycleWire:true}),challenge="fixture-link-"+nonce(),proof="b".repeat(64);
 for(const eventId of ["fixture-life-"+nonce()+"-"+nonce(),"fixture-ack-"+nonce()]){
  const make=(purpose,fields,cfg=onb,key=keys.privateKey)=>{const body=JSON.stringify({version:1,environment:"fixture",issuer:cfg.issuer,audience:cfg.audience,scope:SCOPE,keyId:cfg.keyId,purpose,eventId,issuedAt:NOW,expiresAt:NOW+1000,...fields});return {body,signature:sign(null,Buffer.from(body),key).toString("hex")}};
  reject(()=>v.verifyLink(make("link",{challenge,browserProofHash:proof,subject:SUB,generation:0,parentExpiresAt:NOW+2000}),{challenge,browserProofHash:proof,expiresAt:NOW+2000},NOW),"EVENT_NAMESPACE");
  reject(()=>v.verifyCurrent(make("account_current",{subject:SUB,generation:0,disposition:"active",parentExpiresAt:NOW+2000,observedAt:NOW}),NOW),"EVENT_NAMESPACE");
  const fields={slot:1,revision:1,sequence:0,sourceDigest:"c".repeat(64),publicationEvent:"result:1:1",rowCount:0};
  reject(()=>v.verifyFinal(make("final",{...fields,rows:[]},competition,ch.privateKey),{...fields,closed:true,reconciled:true,current:true,published:true},NOW),"EVENT_NAMESPACE")
 }
});
test("RWD signer independent from both issuer keys and exact profile seal",t=>{
 const f=setup(t);
 reject(()=>f.open({fixtureLifecycleSigner:{...fixtureLifecycleSigner,publicKey:keys.publicKey,privateKey:keys.privateKey}}),"ACK_CONFIG");
 reject(()=>f.open({fixtureLifecycleSigner:{...fixtureLifecycleSigner,publicKey:ch.publicKey,privateKey:ch.privateKey}}),"ACK_CONFIG");
 reject(()=>f.open({fixtureLifecycleSigner:{...fixtureLifecycleSigner,privateKey:keys.privateKey}}),"ACK_CONFIG");
 reject(()=>f.open({fixtureLifecycleSigner:null}),"ISSUER_MISMATCH");
 reject(()=>f.open({fixtureLifecycleSigner:{...fixtureLifecycleSigner,keyId:"fixture-rwd-changed"}}),"ISSUER_MISMATCH");
 reject(()=>f.open({fixtureLifecycleSigner:{...fixtureLifecycleSigner,audience:"fixture-wrong"}}),"ACK_CONFIG")
});
test("RWD independently verifies exact ONB vector and reciprocal ONB verifier",async()=>{
 const root=process.env.OMM_ONB_WIRE_ROOT;if(!root)throw Error("Exact ONB wire root required");
 const read=n=>fs.readFileSync(path.join(root,n));
 a.equal(hash(read("Wire-Receipt.json")),"36e3f5d9b6cb34e3c0357c57ae5c10f1bdb6f4d2ec8d7a2166c0128de16cb161");
 a.equal(hash(read("Wire-Vector.json")),"82e2a54a7fcd26e41dcb5389b46af9f5051f41a9519049808f7c337b9b9bddad");
 a.equal(hash(read("src/onb-lifecycle-wire.mjs")),"4c7c794a062e4aa381362ffc0ef4f82c0dcc9ad0d65ab002120ebe7b06acd7fa");
 const vec=JSON.parse(read("Wire-Vector.json")),q=JSON.parse(vec.request.body),v=JSON.parse(vec.acknowledgement.body);
 const pub=x=>createPublicKey({key:Buffer.concat([Buffer.from("302a300506032b6570032100","hex"),Buffer.from(x,"hex")]),format:"der",type:"spki"});
 a(verify(null,Buffer.from(vec.request.body),pub(vec.onbPublicKey),Buffer.from(vec.request.signature,"hex")));
 a(verify(null,Buffer.from(vec.acknowledgement.body),pub(vec.rwdPublicKey),Buffer.from(vec.acknowledgement.signature,"hex")));
 a.equal(semantic(q),vec.semanticEventDigest);a.equal(v.eventDigest,vec.semanticEventDigest);a.equal(v.originalEventId,q.eventId);
 const logical=hash(JSON.stringify(["omm-lifecycle-v1","fixture",SCOPE,q.subject,vec.logicalId,q.generation,q.disposition,q.effectiveAt]));
 a.equal(logical,vec.localEventDigest);a.equal(hash(JSON.stringify(["omm-lifecycle-ack-v1","fixture",SCOPE,vec.logicalId,q.subject,q.generation,q.disposition,logical,v.committedAt])),vec.localAckDigest);
 const verifier=createJointFixtureVerifier({onb:{...onb,publicKey:pub(vec.onbPublicKey)},competition},{lifecycleWire:true});
 a.equal(verifier.verifyLifecycle(vec.request,v.issuedAt).eventDigest,vec.semanticEventDigest);
});
test("RWD generated envelope accepted by exact ONB adapter; distinct local digest preserved",async t=>{
 const f=setup(t),root=process.env.OMM_ONB_WIRE_ROOT;
 const {createFixtureLifecycleWire}=await import(pathToFileURL(path.join(root,"src/onb-lifecycle-wire.mjs")).href);
 const toCrypto=async(k,type)=>webcrypto.subtle.importKey(type,k.export({format:"der",type}),"Ed25519",type==="spki",[type==="pkcs8"?"sign":"verify"]);
 const localId=nonce(),event={lifecycleId:localId,subject:SUB,generation:1,disposition:"revoked",effectiveAt:NOW,eventDigest:hash(JSON.stringify(["omm-lifecycle-v1","fixture",SCOPE,SUB,localId,1,"revoked",NOW]))};
 const wire=await createFixtureLifecycleWire({onb:{issuer:onb.issuer,audience:onb.audience,keyId:onb.keyId,publicKey:await toCrypto(keys.publicKey,"spki"),privateKey:await toCrypto(keys.privateKey,"pkcs8")},rwd:{issuer:fixtureLifecycleSigner.issuer,audience:fixtureLifecycleSigner.audience,keyId:fixtureLifecycleSigner.keyId,publicKey:await toCrypto(rwd.publicKey,"spki")},competitionPublicKey:await toCrypto(ch.publicKey,"spki"),exchange:q=>f.l.lifecycleFixture(q),clock:()=>NOW});
 const wrapper=await wire.sendLifecycle(event),ack=await wire.verifyAck(wrapper);
 a.equal(ack.lifecycleId,localId);a.equal(ack.eventDigest,event.eventDigest);a.equal(ack.committedAt,NOW);a.notEqual(JSON.parse(wrapper.acknowledgement.body).eventDigest,event.eventDigest);
});

// Exercise exact owner-local ONB identity and D1 acknowledgement transaction,
// not a mock of its persistent intent/receipt handling. All keys ephemeral.
test("RWD-owned signer interoperates with exact ONB durable D1 intent and recovery",{timeout:120000},async t=>{
 const root=process.env.OMM_ONB_WIRE_ROOT;
 const read=n=>fs.readFileSync(path.join(root,n),"utf8");
 const receipt=JSON.parse(read("Wire-Receipt.json"));
 for(const [name,digest] of Object.entries(receipt.candidateSourceHashes))a.equal(hash(fs.readFileSync(path.join(root,name))),digest,name);
 const importSource=n=>import(pathToFileURL(path.join(root,n)).href);
 const {createIdentity,rewardSubject}=await importSource("src/onb-identity.mjs"),{createFixtureLifecycleWire}=await importSource("src/onb-lifecycle-wire.mjs"),{storage}=await importSource("src/store.mjs");
 const {Miniflare,convertV4MiniflareOptions}=require("node:module").createRequire(path.join(root,"package.json"))("miniflare");
 const mf=new Miniflare(convertV4MiniflareOptions({cf:false,modules:[{type:"ESModule",path:"offline.mjs",contents:'export default {fetch(){return new Response("offline")}}'}],compatibilityDate:"2026-07-30",d1Databases:{COMPETITION:"fixture-rwd-ack"},outboundService:()=>{throw Error("NO_NETWORK")}}));
 t.after(()=>mf.dispose());
 const db=await mf.getD1Database("COMPETITION"),s=storage(db);
 const statements=sql=>sql.replace(/^--.*$/gm,"").match(/\s*CREATE TRIGGER[\s\S]*?END;|[^;]+;/g).map(q=>q.trim()).filter(Boolean);
 for(const n of fs.readdirSync(path.join(root,"migrations")).sort())await db.batch(statements(read("migrations/"+n)).map(q=>db.prepare(q)));
 await db.batch(statements(read("Schema.sql")+"\n"+read("Authority.sql")).map(q=>db.prepare(q)));
 const [o,c]=await Promise.all(Array.from({length:2},()=>webcrypto.subtle.generateKey("Ed25519",false,["sign","verify"])));
 const r=generateKeyPairSync("ed25519"),rwdPublic=await webcrypto.subtle.importKey("spki",r.publicKey.export({format:"der",type:"spki"}),"Ed25519",true,["verify"]);
 const onbWire={issuer:"fixture-onb",audience:"fixture-rewards",keyId:"fixture-onb-key",publicKey:o.publicKey,privateKey:o.privateKey};
 const rwdWire={issuer:"fixture-rewards",audience:"fixture-onb",keyId:"fixture-rwd-key",publicKey:rwdPublic};
 const config={onb:{issuer:onbWire.issuer,audience:onbWire.audience,keyId:onbWire.keyId,scope:SCOPE,publicKey:KeyObject.from(o.publicKey)},competition:{issuer:"fixture-competition",audience:onbWire.audience,keyId:"fixture-ch-key",scope:SCOPE,publicKey:KeyObject.from(c.publicKey)}};
 const signer={...rwdWire,publicKey:r.publicKey,privateKey:r.privateKey};
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"omm-rwd-onb-ack-")),file=path.join(dir,"reward.db");
 let offset=0,mode="normal",last;const clock=()=>Date.now()+offset,open=()=>openLedger(file,{fixtureJoint:config,fixtureLifecycleSigner:signer,clock,observeAccount(){throw Error("NO_CURRENTNESS")}});
 let ledger=open();t.after(()=>{ledger.close();fs.rmSync(dir,{recursive:true,force:true})});
 const wire=await createFixtureLifecycleWire({onb:onbWire,rwd:rwdWire,competitionPublicKey:c.publicKey,clock,exchange:async request=>{
   if(mode==="offline")throw Error("NO_NETWORK");
   const acknowledgement=ledger.lifecycleFixture(request);last={request,acknowledgement};
   if(mode==="lost")throw Error("LOST_RESPONSE");return acknowledgement
 }});
 const identity=await createIdentity({environment:"fixture",app:"fixture-app",guild:"fixture-guild",redirect:"https://fixture.invalid/v1/onb/callback",db,privacyKey:"a".repeat(64),setupRoot:webcrypto.getRandomValues(new Uint8Array(32)),provider:{exchange(){throw Error("NO_PROVIDER")}},...wire});
 const issue=(lookup=nonce(),expectedGeneration=null,disposition="revoked")=>identity.revoke({lookup,expectedGeneration,lifecycleId:nonce(),disposition});
 const row=e=>s.one("SELECT * FROM onb_lifecycle WHERE lifecycle_id=?",e.lifecycle_id),due=e=>s.run("UPDATE onb_lifecycle SET next_due_at=effective_at WHERE lifecycle_id=? AND ack_digest IS NULL",e.lifecycle_id);
 const raw=query=>{const h=new DatabaseSync(file);try{return h.prepare(query).all()}finally{h.close()}};
 const lookup=nonce(),first=await issue(lookup);
 mode="lost";a.equal((await identity.deliverLifecycle()).deferred,1);const lost=last,old=JSON.parse(lost.acknowledgement.body);
 a.equal((await row(first)).ack_digest,null);a.equal(raw("SELECT admitted_at FROM reward_account")[0].admitted_at,null);
 ledger.close();ledger=open();await due(first);mode="normal";a.equal((await identity.deliverLifecycle()).acknowledged,1);
 a.equal((await row(first)).ack_committed_at,old.committedAt);
 a.notEqual(JSON.parse(last.request.body).eventId,JSON.parse(lost.request.body).eventId);
 const newer=await issue(lookup,1,"held");a.equal((await identity.deliverLifecycle()).acknowledged,1);
 a.equal(raw("SELECT auth_generation FROM reward_account")[0].auth_generation,2);
 a.deepEqual(await identity.acknowledge(lost),{acknowledged:true});a.equal(raw("SELECT auth_generation FROM reward_account")[0].auth_generation,2);
 const third=await issue();mode="offline";a.equal((await identity.deliverLifecycle()).deferred,1);a.equal((await row(third)).ack_digest,null);
 mode="lost";await due(third);a.equal((await identity.deliverLifecycle()).deferred,1);const expired=last,previous=JSON.parse(expired.acknowledgement.body);
 offset=600001;await a.rejects(wire.verifyAck(expired),/ONB_WIRE_TIME/);
 await due(third);mode="normal";a.equal((await identity.deliverLifecycle()).acknowledged,1);
 a.equal((await row(third)).ack_committed_at,previous.committedAt);
 a.equal((await row(third)).event_digest,hash(JSON.stringify(["omm-lifecycle-v1","fixture",SCOPE,await rewardSubject(third.player_id),third.lifecycle_id,1,"revoked",third.effective_at])));
 a.equal(raw("SELECT count(*) n FROM reward_session")[0].n,0);a.equal(raw("SELECT count(*) n FROM reward_journal")[0].n,0)
});

test("RWD acknowledgement cannot escape through a nested transaction or uncommitted clock callback",t=>{
 const f=setup(t),q=f.request(),nested=f.request({generation:2,disposition:"held"});
 let called=false;
 f.clock(()=>{if(!called){called=true;reject(()=>f.l.lifecycleFixture(nested),"ACK_TRANSACTION")}return NOW});
 const v=f.check(q,f.l.lifecycleFixture(q));a.equal(v.generation,1);
 a.equal(f.count("reward_lifecycle_event"),1)
});
