"use strict";
const {test}=require("node:test"),a=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path"),{DatabaseSync}=require("node:sqlite");
const {generateKeyPairSync,sign,createHash,createHmac,randomUUID}=require("node:crypto"),{spawn}=require("node:child_process");
const {openLedger}=require("../rewards/ledger.js"),{projectFixtureFinal,rewardSubject}=require("../rewards/projection.js"),{awardReference}=require("../rewards/assertions.js");
const NOW=1800000000000,keys=generateKeyPairSync("ed25519"),other=generateKeyPairSync("ed25519"),subjectKey=Buffer.alloc(32,23);
const config={issuer:"fixture-competition",audience:"fixture-rewards",scope:"fixture-scope",keyId:"fixture-key",publicKey:keys.publicKey},scope=config.scope;
const hash=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const reject=(fn,code)=>a.throws(fn,e=>e.code===code);
const pid=n=>"fixture-principal-"+n.toString(16).padStart(32,"0"),cid=n=>"fixture-case-"+n.toString(16).padStart(32,"0");
const points=r=>[0,100,75,60,45,35][r]??(r<=10?25:10);
function reseal(s){const f=s.final;f.digest=hash([f.slot,f.revision,f.sequence,s.challenge.record_hash,f.scores]);return s}
function source({n=3,revision=1,sequence=4,slot=1,objective="endurance",states={},tie=true}={}){
 const c={slot,closes:NOW-1000,record_hash:hash(["challenge",slot]),objective};
 const scores=Array.from({length:n},(_,i)=>{const rank=tie&&i===1?1:i+1;return {p:pid(i+1),case:cid(i+1),rank,score:objective==="portal-rush"?rank:1000-rank,points:points(rank)}});
 return reseal({challenge:c,final:{slot,revision,sequence,digest:"",scores,created:NOW-500},week:{latest:revision,sequence,pending:0,reconciledSequence:sequence},publication:{event:"result:"+slot+":"+revision,kind:"results",subject:String(slot),revision:String(revision),phase:"done"},recipients:scores.map((r,i)=>({p:r.p,case:r.case,state:states[i+1]??"eligible"}))});
}
function setup(t,{legacy=false}={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"omm-final-")),file=path.join(dir,"ledger.db");let now=NOW;const handles=new Set();
 const open=(over={})=>{const l=openLedger(file,{fixtureIssuer:config,fixtureEntitlements:true,clock:()=>now,busyMs:5000,...over});handles.add(l);return l};
 const close=l=>{l.close();handles.delete(l)};t.after(()=>{for(const l of handles)l.close();fs.rmSync(dir,{recursive:true,force:true})});
 return {file,open,close,l:open(legacy?{fixtureEntitlements:false}:{}),now:()=>now,at:x=>{now=x}};
}
function project(s,now=NOW,key=subjectKey){return projectFixtureFinal(s,{scope,subjectKey:key,now})}
function signed(f,body,purpose="final",eventId="fixture-event-"+randomUUID(),privateKey=keys.privateKey){
 const data=JSON.stringify({version:1,environment:"fixture",issuer:config.issuer,audience:config.audience,scope,keyId:config.keyId,purpose,eventId,issuedAt:f.now(),expiresAt:f.now()+1000,...body});
 return {body:data,signature:sign(null,Buffer.from(data),privateKey).toString("hex")};
}
function batch(f,s=source(),eventId){const p=project(s,f.now());return {p,envelope:signed(f,p.projected,"final",eventId)}}
function admit(f,b,l=f.l){return l.entitlements.admitFinalFixture(b.envelope,b.p.expected)}
function raw(f,fn){const db=new DatabaseSync(f.file);try{return fn(db)}finally{db.close()}}
function count(f,table){return raw(f,db=>db.prepare("SELECT count(*) n FROM "+table).get().n)}
function link(f,n=1,eventId,l=f.l){
 const c=l.accounts.issueChallenge();return l.accounts.completeLink({challenge:c.challenge,browserProof:c.browserProof,envelope:signed(f,{challenge:c.challenge,browserProofHash:c.browserProofHash,subject:rewardSubject(subjectKey,scope,pid(n)),expiresAt:Math.min(c.expiresAt,f.now()+1000)},"link",eventId)});
}
test("projection preserves every rank and held reason; no attribution or source identity crosses",()=>{
 const s=source({n:30,states:{2:"detached",12:"erased",29:"unresolved"}}),p=project(s),rows=p.projected.rows;
 a.equal(rows.length,30);a.equal(rows.filter(r=>r.kind==="eligible").length,27);a.deepEqual(rows.slice(0,3).map(r=>r.rank),[1,1,3]);
 a.deepEqual(rows.filter(r=>r.kind==="held").map(r=>r.reason),["DETACHED","ERASED","UNRESOLVED"]);
 a.equal(rows[29].rank,30);a.equal(rows[29].subject,rewardSubject(subjectKey,scope,pid(30)));
 const body=JSON.stringify(p);for(const r of s.final.scores){a(!body.includes(r.p));a(!body.includes(r.case))}
 for(const k of ["discordId","publicAttribution","score","points","amount","raw_evidence"])a(!Object.hasOwn(rows[0],k));
 // Independent HMAC and stable award oracle.
 const expected="fixture-sub-"+createHmac("sha256",subjectKey).update(JSON.stringify(["reward-subject-v1",scope,pid(1)])).digest("hex");
 a.equal(rows[0].subject,expected);a.equal(rows[0].awardRef,"fixture-award-"+hash(["weekly-award-v1",scope,1,expected]));
 a.equal(p.expected.manifestDigest,hash([1,scope,1,1,4,s.final.digest,"result:1:1",30,rows]));
});
test("pseudonyms and award references stable across revisions and scoped by week/issuer",()=>{
 const r=project(source()).projected.rows[0],r2=project(source({revision:2,sequence:6})).projected.rows[0],r3=project(source({slot:2})).projected.rows[0];
 a.deepEqual(r,r2);a.equal(r.subject,r3.subject);a.notEqual(r.awardRef,r3.awardRef);
 a.notEqual(rewardSubject(subjectKey,"fixture-other",pid(1)),r.subject);a.notEqual(rewardSubject(Buffer.alloc(32,24),scope,pid(1)),r.subject);
 reject(()=>rewardSubject(subjectKey,scope,"a".repeat(32)),"PROJECTION_IDENTITY");
});
test("all three competition objectives preserve shared rank gaps and points",()=>{
 for(const objective of ["endurance","deep-run","portal-rush"]){const p=project(source({objective,n:5}));a.deepEqual(p.projected.rows.map(r=>r.rank),[1,1,3,4,5])}
 const s=source({objective:"portal-rush"});s.final.scores[2].score=0;reject(()=>project(reseal(s)),"FINAL_ORDER");
});
test("empty finalized week valid, missing rows not empty, 512 row limit",()=>{
 a.equal(project(source({n:0})).projected.rowCount,0);a.equal(project(source({n:512})).projected.rowCount,512);
 reject(()=>project(source({n:513})),"FINAL_SHAPE");
 const s=source();s.recipients=[];reject(()=>project(s),"RECIPIENT_COVERAGE");
});
test("only closed reconciled current published exact final may project",()=>{
 const faults=[
  s=>s.challenge.closes=NOW+1,s=>s.final.created=NOW+1,s=>s.week.pending=1,s=>s.week.latest=2,s=>s.week.sequence=5,s=>s.week.reconciledSequence=3,
  s=>s.publication.phase="held",s=>s.publication.phase="retryable",s=>s.publication.event="result:1:2",s=>s.publication.revision="2",s=>s.publication.subject="2",s=>s.publication.kind="standings"];
 for(const corrupt of faults){const s=source();corrupt(s);a.throws(()=>project(s),e=>["SOURCE_NOT_READY","FINAL_SHAPE"].includes(e.code))}
 const s=source();s.final.digest="0".repeat(64);reject(()=>project(s),"SNAPSHOT_DRIFT");
});
test("reject incomplete duplicate wrong-case or non-synthetic mappings",()=>{
 for(const corrupt of [s=>s.recipients.pop(),s=>s.recipients[1]=s.recipients[0],s=>s.recipients[0].case=cid(999),s=>s.recipients[0].state="unknown",s=>s.recipients[0].p="a".repeat(32)]){const s=source();corrupt(s);reject(()=>project(s),"RECIPIENT_COVERAGE")}
});
test("source digest alone cannot permit malformed ranking",()=>{
 const faults=[[s=>s.final.scores[1].rank=2,"FINAL_RANK"],[s=>s.final.scores[2].points=99,"FINAL_RANK"],[s=>s.final.scores[2].score=2000,"FINAL_ORDER"],[s=>s.final.scores[1].p=s.final.scores[0].p,"FINAL_ROW"],[s=>s.final.scores[1].case=s.final.scores[0].case,"FINAL_ROW"],[s=>s.final.scores[1].case=cid(0),"FINAL_ORDER"]];
 for(const [corrupt,reason] of faults){const s=source();corrupt(s);reject(()=>project(reseal(s)),reason)}
});
test("durable admission retains complete rows, creates no accounts or credits",t=>{
 const f=setup(t),b=batch(f,source({n:30,states:{3:"erased"}})),r=admit(f,b);
 a.equal(r.status,"STAGED");a.equal(r.rowCount,30);a.equal(r.eligible,29);a.equal(r.held,1);
 a.deepEqual(f.l.entitlements.readFinalFixture(1,1).rows,b.p.projected.rows);
 a.equal(f.l.accounts.admitFinalFixture,undefined);a.equal(f.l.accounts.readFinalFixture,undefined);
 a.equal(count(f,"reward_account"),0);a.equal(count(f,"reward_journal"),0);
 const x=link(f,30);a.deepEqual(f.l.accounts.wallet(x.token),{balance:0,inventory:{}});
 a.equal(f.l.entitlements.readFinalFixture(1,1).rows[29].subject,rewardSubject(subjectKey,scope,pid(30)));
});
test("correctly signed altered recipient projection rejected by independent expectation",t=>{
 const f=setup(t),b=batch(f),changed=structuredClone(b.p.projected);
 changed.rows[0].subject=rewardSubject(subjectKey,scope,pid(999));changed.rows[0].awardRef=awardReference(scope,1,changed.rows[0].subject);
 reject(()=>f.l.entitlements.admitFinalFixture(signed(f,changed),b.p.expected),"PROJECTION_DRIFT");
 a.equal(count(f,"reward_final_manifest"),0);
 reject(()=>f.l.entitlements.admitFinalFixture(signed(f,b.p.projected,"final",undefined,other.privateKey),b.p.expected),"SIGNATURE");
});
test("fresh independent attestation required; stale signed envelope and provisional state reject",t=>{
 const f=setup(t),b=batch(f);
 reject(()=>f.l.entitlements.admitFinalFixture(b.envelope,{...b.p.expected,observedAt:NOW-60001}),"SOURCE_ATTESTATION_STALE");
 reject(()=>f.l.entitlements.admitFinalFixture(b.envelope,{...b.p.expected,observedAt:NOW+1}),"SOURCE_ATTESTATION_STALE");
 reject(()=>f.l.entitlements.admitFinalFixture(b.envelope,{...b.p.expected,closed:false}),"SOURCE_NOT_READY");
 f.at(NOW+1000);reject(()=>admit(f,b),"ASSERTION_TIME");a.equal(count(f,"reward_final_manifest"),0);
});
test("exact retry and renewed assertion preserve original receipt after restart",t=>{
 const f=setup(t),b=batch(f),r=admit(f,b);f.close(f.l);const l=f.open();a.deepEqual(admit(f,b,l),r);
 f.at(NOW+1);a.deepEqual(admit(f,batch(f),l),r);a.equal(count(f,"reward_final_event"),2);a.equal(count(f,"reward_final_manifest"),1);
 a.deepEqual(l.entitlements.latestFinalFixture(1),r);
});
test("same revision changed manifest conflicts even with valid fresh expectation",t=>{
 const f=setup(t);admit(f,batch(f));const b=batch(f,source({states:{2:"erased"}}));
 reject(()=>admit(f,b),"REVISION_CONFLICT");a.equal(count(f,"reward_final_manifest"),1);
});
test("higher current revision preserves old record, lower revisions and sequence rollback fail",t=>{
 const f=setup(t),b=batch(f),r=admit(f,b),next=batch(f,source({revision:3,sequence:6,states:{3:"detached"}}));
 a.equal(admit(f,next).revision,3);a.equal(f.l.entitlements.readFinalFixture(1,1).manifestDigest,r.manifestDigest);
 reject(()=>admit(f,b),"STALE_REVISION");
 reject(()=>admit(f,batch(f,source({revision:4,sequence:5}))),"STALE_SEQUENCE");
 a.equal(count(f,"reward_final_manifest"),2);a.equal(count(f,"reward_journal"),0);
});
test("cross-purpose event reuse is rejected in both directions and after restart",t=>{
 const f=setup(t);link(f,1,"fixture-shared-link");reject(()=>admit(f,batch(f,source(),"fixture-shared-link")),"EVENT_CONFLICT");
 admit(f,batch(f,source(),"fixture-shared-final"));f.close(f.l);const l=f.open();
 reject(()=>link(f,2,"fixture-shared-final",l),"EVENT_CONFLICT");
 const changed=batch(f,source({revision:2,sequence:5}),"fixture-shared-final");reject(()=>admit(f,changed,l),"EVENT_CONFLICT");
 a.equal(count(f,"reward_account"),1);a.equal(count(f,"reward_final_event"),1);
});
test("zero-recipient manifest stages and unrelated week is independent",t=>{
 const f=setup(t);a.equal(f.l.entitlements.latestFinalFixture(1),null);a.equal(admit(f,batch(f,source({n:0}))).rowCount,0);
 a.equal(admit(f,batch(f,source({slot:2,n:2}))).rowCount,2);
 a.equal(f.l.entitlements.latestFinalFixture(1).rowCount,0);
});
test("opt-in v3 to v4 preserves account, session and ledger rows; old adapter refuses",t=>{
 const f=setup(t,{legacy:true}),x=link(f);f.l.grantFixture({account:x.accountId,operationId:"op-before",awardRef:"fixture-before",amount:1000});
 const before=raw(f,db=>db.prepare("SELECT * FROM reward_journal").all());f.close(f.l);const l=f.open();
 a.equal(raw(f,db=>db.prepare("PRAGMA user_version").get().user_version),4);
 a.deepEqual(raw(f,db=>db.prepare("SELECT * FROM reward_journal").all()),before);
 a.deepEqual(l.accounts.wallet(x.token),{balance:1000,inventory:{}});
 reject(()=>f.open({fixtureEntitlements:false}),"WRONG_DATABASE");reject(()=>f.open({fixtureIssuer:null}),"FIXTURE_ISSUER_REQUIRED");
 reject(()=>f.open({fixtureIssuer:{...config,publicKey:other.publicKey}}),"ISSUER_MISMATCH");a.equal(admit(f,batch(f),l).status,"STAGED");
});
test("altered v3 schema refuses migration without partial schema creation",t=>{
 const f=setup(t,{legacy:true});f.close(f.l);raw(f,db=>db.exec("CREATE TABLE fixture_extra(x TEXT)"));
 reject(()=>f.open(),"WRONG_DATABASE");a.equal(raw(f,db=>db.prepare("PRAGMA user_version").get().user_version),3);
 a.equal(raw(f,db=>db.prepare("SELECT count(*) n FROM sqlite_schema WHERE name='reward_final_manifest'").get().n),0);
});
test("forced final-event failure rolls back manifest and clock; original request recovers",t=>{
 const f=setup(t),b=batch(f);raw(f,db=>db.exec("CREATE TRIGGER fixture_fail BEFORE INSERT ON reward_final_event BEGIN SELECT RAISE(ABORT,'fixture failure'); END;"));
 a.throws(()=>admit(f,b),/fixture failure/);a.equal(count(f,"reward_final_manifest"),0);a.equal(count(f,"reward_final_event"),0);
 a.equal(raw(f,db=>db.prepare("SELECT clock_floor FROM reward_auth_config").get().clock_floor),0);
 raw(f,db=>db.exec("DROP TRIGGER fixture_fail"));a.equal(admit(f,b).status,"STAGED");
});
test("final manifest and event are append-only including replace",t=>{
 const f=setup(t);admit(f,batch(f));raw(f,db=>{db.exec("PRAGMA recursive_triggers=ON");
 for(const table of ["reward_final_manifest","reward_final_event"]){for(const sql of ["DELETE FROM "+table,"UPDATE "+table+" SET created=1","INSERT OR REPLACE INTO "+table+" SELECT * FROM "+table])a.throws(()=>db.exec(sql),/append-only/)}
 });a.equal(count(f,"reward_final_manifest"),1);
});
function child(f,b){
 const modulePath=path.resolve(__dirname,"../rewards/ledger.js");
 const code='const {openLedger}=require(process.argv[1]);const {createPublicKey}=require("node:crypto");let text="";process.stdin.on("data",x=>text+=x);process.stdin.on("end",()=>{const x=JSON.parse(text);let l;try{l=openLedger(x.file,{fixtureIssuer:{...x.config,publicKey:createPublicKey(x.config.publicKey)},fixtureEntitlements:true,clock:()=>x.now,busyMs:5000});const r=l.entitlements.admitFinalFixture(x.envelope,x.expected);console.log(JSON.stringify({ok:true,r}))}catch(e){console.log(JSON.stringify({ok:false,code:e.code||"UNEXPECTED"}))}finally{l?.close()}})';
 return new Promise((resolve,rejectPromise)=>{const p=spawn(process.execPath,["-e",code,modulePath],{stdio:["pipe","pipe","pipe"],windowsHide:true});let out="",err="";p.stdout.on("data",b=>out+=b);p.stderr.on("data",b=>err+=b);p.on("error",rejectPromise);p.on("close",c=>{try{a.equal(c,0,err);resolve(JSON.parse(out))}catch(e){rejectPromise(e)}});p.stdin.end(JSON.stringify({file:f.file,now:f.now(),config:{...config,publicKey:keys.publicKey.export({type:"spki",format:"pem"})},envelope:b.envelope,expected:b.p.expected}))});
}
test("independent process retries yield identical durable receipt, one event and manifest",async t=>{
 const f=setup(t),b=batch(f),rs=await Promise.all([child(f,b),child(f,b)]);
 a(rs.every(x=>x.ok));a.deepEqual(rs[0].r,rs[1].r);a.equal(count(f,"reward_final_event"),1);a.equal(count(f,"reward_final_manifest"),1);
});
test("independent conflicting same-revision assertions serialize; one is refused",async t=>{
 const f=setup(t),x=batch(f),y=batch(f,source({states:{2:"erased"}})),rs=await Promise.all([child(f,x),child(f,y)]);
 a.equal(rs.filter(x=>x.ok).length,1);a.equal(rs.filter(x=>x.code==="REVISION_CONFLICT").length,1);a.equal(count(f,"reward_final_manifest"),1);a.equal(count(f,"reward_final_event"),1);a.equal(count(f,"reward_journal"),0);
});
test("already-open v3 authenticated connection cannot bypass v4 event guards",t=>{
 const f=setup(t,{legacy:true}),x=link(f),pending=f.l.accounts.issueChallenge(),l=f.open();
 reject(()=>f.l.accounts.wallet(x.token),"AUTH_SCHEMA_CHANGED");
 reject(()=>f.l.accounts.issueChallenge(),"AUTH_SCHEMA_CHANGED");
 const envelope=signed(f,{challenge:pending.challenge,browserProofHash:pending.browserProofHash,subject:rewardSubject(subjectKey,scope,pid(1))},"link","fixture-conflict");
 admit(f,batch(f,source(),"fixture-conflict"),l);
 reject(()=>f.l.accounts.completeLink({challenge:pending.challenge,browserProof:pending.browserProof,envelope}),"AUTH_SCHEMA_CHANGED");
 reject(()=>l.accounts.completeLink({challenge:pending.challenge,browserProof:pending.browserProof,envelope}),"EVENT_CONFLICT");
 a.equal(count(f,"reward_link_event"),1);a.deepEqual(l.accounts.wallet(x.token),{balance:0,inventory:{}});
});
