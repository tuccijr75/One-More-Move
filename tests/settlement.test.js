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
 const open=(over={})=>{const l=openLedger(file,{fixtureIssuer:config,fixtureEntitlements:true,fixtureSettlement:true,clock:()=>now,busyMs:5000,...over});handles.add(l);return l};
 const close=l=>{l.close();handles.delete(l)};t.after(()=>{for(const l of handles)l.close();fs.rmSync(dir,{recursive:true,force:true})});
 return {file,open,close,l:open(legacy?{fixtureSettlement:false}:{}),now:()=>now,at:x=>{now=x}};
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

const preview=(f,b,l=f.l)=>l.settlement.previewFixture(b.envelope,b.p.expected);
const apply=(f,b,p,id="fixture-settle-first",l=f.l)=>l.settlement.applyFixture({operationId:id,planDigest:p.planDigest,envelope:b.envelope,expected:b.p.expected});
const balance=(f,x,l=f.l)=>l.accounts.wallet(x.token).balance;
test("approved tier schedule, all 512 recipients, no implicit account creation or payout",t=>{
 const f=setup(t),b=batch(f,source({n:512,tie:false})),p=preview(f,b);
 a.equal(p.ready,0);a.equal(p.pending,512);a.equal(p.pendingCredits,1000+650+400+7*200+15*100+487*25);
 a.equal(count(f,"reward_account"),0);a.equal(count(f,"reward_journal"),0);
 const r=apply(f,b,p);a.equal(r.status,"APPLIED");a.equal(r.credits,0);a.equal(count(f,"reward_settlement_line"),512);
});
test("each rank receives one nonstacking award; shared first places each get 1000",t=>{
 const f=setup(t),xs=[1,2,3,4,11,26].map(n=>link(f,n)),b=batch(f,source({n:26})),p=preview(f,b);
 a.equal(p.ready,6);a.equal(p.credits,1000+1000+400+200+100+25);
 const r=apply(f,b,p);a.deepEqual(xs.map(x=>balance(f,x)),[1000,1000,400,200,100,25]);a.equal(count(f,"reward_journal"),6);
 a.equal(f.l.accounts.applyFixture,undefined);a.equal(f.l.accounts.previewFixture,undefined);
 a.deepEqual(apply(f,b,p),r);a.equal(count(f,"reward_journal"),6);
});
test("unlinked entitlement retained and paid after fresh link and approval",t=>{
 const f=setup(t),b=batch(f),p=preview(f,b);apply(f,b,p);
 const x=link(f,1),fresh=preview(f,b);a.equal(fresh.credits,1000);a.equal(fresh.pending,2);
 reject(()=>apply(f,b,p,"fixture-settle-new"),"SETTLEMENT_PREVIEW_DRIFT");
 apply(f,b,fresh,"fixture-settle-new");a.equal(balance(f,x),1000);
 const again=preview(f,b);a.equal(again.credits,0);a.equal(again.alreadyPaid,1);apply(f,b,again,"fixture-settle-noop");a.equal(count(f,"reward_journal"),1);
});
function corrected({remove=false}={}){
 const s=source({revision:2,sequence:5,tie:false});
 if(remove){s.final.scores.shift();s.recipients.shift()}
 else{s.final.scores.reverse()}
 s.final.scores.forEach((r,i)=>{r.rank=i+1;r.score=1000-i;r.points=points(i+1)});
 return reseal(s);
}
test("positive correction pays only difference; negative correction stays held",t=>{
 const f=setup(t),x=link(f,1),y=link(f,3),b=batch(f,source({tie:false}));apply(f,b,preview(f,b));a.deepEqual([balance(f,x),balance(f,y)],[1000,400]);
 const c=batch(f,corrected()),p=preview(f,c);a.equal(p.credits,600);a.equal(p.review,1);apply(f,c,p,"fixture-settle-corrected");a.deepEqual([balance(f,x),balance(f,y)],[1000,1000]);
 const restored=batch(f,source({revision:3,sequence:6,tie:false})),r=preview(f,restored);a.equal(r.review,2);a.equal(r.credits,0);
 apply(f,restored,r,"fixture-settle-restored");a.deepEqual([balance(f,x),balance(f,y)],[1000,1000]);
});
test("removed paid and unpaid recipients held; no clawback or auto cancellation",t=>{
 const f=setup(t),x=link(f,1),b=batch(f,source({tie:false}));apply(f,b,preview(f,b));
 const c=batch(f,corrected({remove:true})),p=preview(f,c);a.equal(p.review,1);a.equal(p.pending,2);apply(f,c,p,"fixture-settle-remove");
 a.equal(balance(f,x),1000);a.equal(count(f,"reward_journal"),1);
});
test("source holds and held accounts blocked, no payout on ambiguous resurrection",t=>{
 const f=setup(t),x=link(f,1),y=link(f,2),b=batch(f,source({states:{2:"erased"}}));f.l.holdAccountFixture(rewardSubject(subjectKey,scope,pid(1)));
 const p=preview(f,b);a.equal(p.review,2);a.equal(p.ready,0);apply(f,b,p);
 const c=batch(f,source({revision:2,sequence:5})),q=preview(f,c);a.equal(q.review,3);a.equal(q.ready,0);
 apply(f,c,q,"fixture-settle-correction");a.equal(balance(f,y),0);a.equal(f.l.wallet(x.accountId).balance,0);
});
test("previously staged hold cannot silently become a new award even before initial settlement",t=>{
 const f=setup(t),x=link(f,1),b=batch(f,source({states:{1:"erased"}}));admit(f,b);
 const c=batch(f,source({revision:2,sequence:5})),p=preview(f,c);a.equal(p.ready,0);a.equal(p.review,3);apply(f,c,p);a.equal(balance(f,x),0);
});
test("fresh source and exact preview required; stale final cannot pay",t=>{
 const f=setup(t),x=link(f,1),b=batch(f),p=preview(f,b);
 reject(()=>f.l.settlement.applyFixture({operationId:"fixture-settle-bad",planDigest:p.planDigest,envelope:b.envelope,expected:{...b.p.expected,observedAt:NOW-60001}}),"SOURCE_ATTESTATION_STALE");
 reject(()=>apply(f,b,{planDigest:"0".repeat(64)}),"SETTLEMENT_PREVIEW_DRIFT");
 const c=batch(f,source({revision:2,sequence:5}));admit(f,c);reject(()=>apply(f,b,p),"STALE_REVISION");a.equal(balance(f,x),0);
});
test("transaction rollback across multiple grants and settlement rows",t=>{
 const f=setup(t),x=link(f,1),y=link(f,2),b=batch(f),p=preview(f,b);
 raw(f,db=>db.exec("CREATE TRIGGER fixture_fail BEFORE INSERT ON reward_settlement_line WHEN (SELECT count(*) FROM reward_settlement_line)>0 BEGIN SELECT RAISE(ABORT,'fixture failure'); END;"));
 a.throws(()=>apply(f,b,p),/fixture failure/);a.equal(count(f,"reward_settlement"),0);a.equal(count(f,"reward_settlement_line"),0);a.equal(count(f,"reward_journal"),0);
 raw(f,db=>db.exec("DROP TRIGGER fixture_fail"));apply(f,b,p);a.deepEqual([balance(f,x),balance(f,y)],[1000,1000]);
});
test("receipt recovery across reopen and changed operation identity rejected",t=>{
 const f=setup(t),x=link(f),b=batch(f),p=preview(f,b),r=apply(f,b,p);f.close(f.l);const l=f.open();
 a.deepEqual(l.settlement.recoverFixture("fixture-settle-first"),r);a.deepEqual(apply(f,b,p,"fixture-settle-first",l),r);
 reject(()=>apply(f,b,{planDigest:"0".repeat(64)},"fixture-settle-first",l),"SETTLEMENT_CONFLICT");a.equal(balance(f,x,l),1000);
});
test("v4 migration preserves existing state and fences old auth connection",t=>{
 const f=setup(t,{legacy:true}),x=link(f),b=batch(f);admit(f,b);const l=f.open();
 a.equal(raw(f,db=>db.prepare("PRAGMA user_version").get().user_version),5);
 reject(()=>f.l.accounts.wallet(x.token),"AUTH_SCHEMA_CHANGED");reject(()=>f.open({fixtureSettlement:false}),"WRONG_DATABASE");
 a.equal(l.entitlements.latestFinalFixture(1).revision,1);apply(f,b,preview(f,b,l),"fixture-settle-first",l);a.equal(balance(f,x,l),1000);
});
test("settlement history append-only",t=>{
 const f=setup(t),b=batch(f);apply(f,b,preview(f,b));
 raw(f,db=>{db.exec("PRAGMA recursive_triggers=ON");for(const table of ["reward_settlement","reward_settlement_line"])for(const sql of ["DELETE FROM "+table,"UPDATE "+table+" SET op=op","INSERT OR REPLACE INTO "+table+" SELECT * FROM "+table])a.throws(()=>db.exec(sql),/append-only/)});
});
function childApply(f,b,p,id){
 const modulePath=path.resolve(__dirname,"../rewards/ledger.js");
 const code='const {openLedger}=require(process.argv[1]),{createPublicKey}=require("node:crypto");let s="";process.stdin.on("data",x=>s+=x);process.stdin.on("end",()=>{const x=JSON.parse(s);let l;try{l=openLedger(x.file,{fixtureIssuer:{...x.config,publicKey:createPublicKey(x.config.publicKey)},fixtureEntitlements:true,fixtureSettlement:true,clock:()=>x.now,busyMs:5000});console.log(JSON.stringify({ok:true,r:l.settlement.applyFixture(x.input)}))}catch(e){console.log(JSON.stringify({ok:false,code:e.code||"UNEXPECTED"}))}finally{l?.close()}})';
 return new Promise((resolve,rejectPromise)=>{const proc=spawn(process.execPath,["-e",code,modulePath],{stdio:["pipe","pipe","pipe"],windowsHide:true});let out="",err="";proc.stdout.on("data",b=>out+=b);proc.stderr.on("data",b=>err+=b);proc.on("error",rejectPromise);proc.on("close",c=>{try{a.equal(c,0,err);resolve(JSON.parse(out))}catch(e){rejectPromise(e)}});proc.stdin.end(JSON.stringify({file:f.file,now:f.now(),config:{...config,publicKey:keys.publicKey.export({type:"spki",format:"pem"})},input:{operationId:id,planDigest:p.planDigest,envelope:b.envelope,expected:b.p.expected}}))});
}
test("two independent processes cannot pay same preview twice",async t=>{
 const f=setup(t),x=link(f),b=batch(f),p=preview(f,b),rs=await Promise.all([childApply(f,b,p,"fixture-settle-a"),childApply(f,b,p,"fixture-settle-b")]);
 a.equal(rs.filter(x=>x.ok).length,1);a.equal(rs.filter(x=>x.code==="SETTLEMENT_PREVIEW_DRIFT").length,1);a.equal(balance(f,x),1000);a.equal(count(f,"reward_journal"),1);
});
test("empty final can be recorded without granting anything",t=>{
 const f=setup(t),b=batch(f,source({n:0})),p=preview(f,b);a.equal(p.credits,0);apply(f,b,p);a.equal(count(f,"reward_settlement_line"),0);a.equal(count(f,"reward_journal"),0);
});

test("intermediate staged held identity blocks positive correction to existing award",t=>{
 const f=setup(t),x=link(f,3),b=batch(f,source({tie:false}));apply(f,b,preview(f,b));a.equal(balance(f,x),400);
 admit(f,batch(f,source({revision:2,sequence:5,tie:false,states:{3:"erased"}})));
 const s=corrected();s.final.revision=3;s.final.sequence=6;s.week={latest:3,sequence:6,pending:0,reconciledSequence:6};s.publication.event="result:1:3";s.publication.revision="3";
 const c=batch(f,reseal(s)),p=preview(f,c);a.equal(p.ready,0);a.equal(p.credits,0);apply(f,c,p,"fixture-settle-held");a.equal(balance(f,x),400);
});
test("independent same-operation retry returns original receipt exactly once",async t=>{
 const f=setup(t),x=link(f),b=batch(f),p=preview(f,b),rs=await Promise.all([childApply(f,b,p,"fixture-settle-same"),childApply(f,b,p,"fixture-settle-same")]);
 a(rs.every(x=>x.ok));a.deepEqual(rs[0].r,rs[1].r);a.equal(balance(f,x),1000);a.equal(count(f,"reward_journal"),1);
});
test("linked second place and boundary tiers pay exact approved amounts",t=>{
 const f=setup(t),xs=[2,10,11,25,26].map(n=>link(f,n)),b=batch(f,source({n:26,tie:false}));apply(f,b,preview(f,b));a.deepEqual(xs.map(x=>balance(f,x)),[650,200,100,100,25]);
});

test("JC3 stage-only removed eligible recipient retains target and review without payout",t=>{
 const f=setup(t),b=batch(f,source({n:2,tie:false}));admit(f,b);
 const ref=b.p.projected.rows[1].awardRef,c=batch(f,source({n:1,revision:2,sequence:5,tie:false})),p=preview(f,c);
 a.equal(p.pending,1);a.equal(p.review,1);a.equal(p.credits,0);a.equal(count(f,"reward_journal"),0);
 const r=apply(f,c,p);const line=raw(f,db=>db.prepare("SELECT * FROM reward_settlement_line WHERE op=? AND ref=?").get(r.operationId,ref));
 a.equal(line.target,650);a.equal(line.paid,0);a.equal(line.delta,0);a.equal(line.reason,"REMOVED_RECIPIENT");
 a.equal(f.l.entitlements.readFinalFixture(1,1).rows[1].awardRef,ref);
 const x=link(f,2),next=batch(f,source({n:2,revision:3,sequence:6,tie:false})),q=preview(f,next);
 a.equal(q.review,1);a.equal(q.credits,0);apply(f,next,q,"fixture-settle-return");a.equal(balance(f,x),0);
});
test("JC3 stage-only lower correction cannot become automatically payable",t=>{
 const f=setup(t),x=link(f,1),b=batch(f,source({tie:false}));admit(f,b);
 const c=batch(f,corrected()),p=preview(f,c);a.equal(p.review,1);a.equal(p.credits,0);apply(f,c,p);
 const line=raw(f,db=>db.prepare("SELECT * FROM reward_settlement_line WHERE subject=?").get(rewardSubject(subjectKey,scope,pid(1))));
 a.equal(line.reason,"NEGATIVE_CORRECTION");a.equal(line.paid,0);a.equal(balance(f,x),0);
});
test("JC3 admitted unchanged and positive correction pays only current target after approval",t=>{
 const f=setup(t),x=link(f,3),b=batch(f,source({tie:false}));admit(f,b);
 const c=batch(f,corrected()),p=preview(f,c);a.equal(p.credits,1000);a.equal(p.ready,1);a.equal(p.review,1);
 apply(f,c,p);a.equal(balance(f,x),1000);a.equal(count(f,"reward_journal"),1);
 const next=preview(f,c);a.equal(next.credits,0);a.equal(next.alreadyPaid,1);
});
test("JC3 omitted in intermediate admitted final cannot silently reappear",t=>{
 const f=setup(t),x=link(f,2),b=batch(f,source({n:2,tie:false}));admit(f,b);
 admit(f,batch(f,source({n:1,revision:2,sequence:5,tie:false})));
 const c=batch(f,source({n:2,revision:3,sequence:6,tie:false})),p=preview(f,c);
 a.equal(p.review,1);a.equal(p.credits,0);apply(f,c,p);a.equal(balance(f,x),0);
});
test("JC3 intervening lower admitted amount remains review even after staged restoration",t=>{
 const f=setup(t),x=link(f,1);admit(f,batch(f,source({tie:false})));admit(f,batch(f,corrected()));
 const c=batch(f,source({revision:3,sequence:6,tie:false})),p=preview(f,c);
 a(p.review>=1);a.equal(p.credits,0);apply(f,c,p);a.equal(balance(f,x),0);
});
test("JC2 inert existing association is not admission or payable ownership",t=>{
 const f=setup(t),subject=rewardSubject(subjectKey,scope,pid(1)),id="test-inert-probe";
 raw(f,db=>db.prepare("INSERT INTO reward_account(id,subject,created) VALUES(?,?,?)").run(id,subject,NOW));
 const b=batch(f,source({n:1})),p=preview(f,b);
 a.equal(p.ready,0);a.equal(p.pending,1);a.equal(p.pendingCredits,1000);a.equal(count(f,"reward_journal"),0);
 apply(f,b,p);a.equal(count(f,"reward_journal"),0);a.equal(count(f,"reward_session"),0);
 const x=link(f,1);a.equal(x.accountId,id);
 const q=preview(f,b);a.equal(q.credits,1000);apply(f,b,q,"fixture-settle-admitted");a.equal(balance(f,x),1000);
});
test("JC3 paid totals follow settlement-linked journal grants not net wallet",t=>{
 const f=setup(t),x=link(f,3),b=batch(f,source({tie:false}));apply(f,b,preview(f,b));
 const spent=f.l.accounts.purchase(x.token,{operationId:"op-spend-proof",rewardId:"demolition",quantity:1,catalogVersion:1});
 a.equal(spent.balanceAfter,200);
 const c=batch(f,corrected()),p=preview(f,c);a.equal(p.credits,600);apply(f,c,p,"fixture-settle-positive");a.equal(balance(f,x),800);
 const q=preview(f,c);a.equal(q.alreadyPaid,1);a.equal(q.credits,0);
});
test("JC3 corrupt historical paid projection cannot generate another grant",t=>{
 const f=setup(t),x=link(f,1),b=batch(f,source({n:1}));apply(f,b,preview(f,b));
 // Deliberate isolated corruption for fault injection only; restore the
 // exact trigger before calling the planner. Production has no such writer.
 raw(f,db=>{const trigger=db.prepare("SELECT sql FROM sqlite_schema WHERE name='reward_settlement_line_no_update'").get().sql;
 db.exec("DROP TRIGGER reward_settlement_line_no_update");db.exec("UPDATE reward_settlement_line SET paid=0");db.exec(trigger)});
 reject(()=>preview(f,b),"SETTLEMENT_HISTORY_CONFLICT");
 a.equal(balance(f,x),1000);a.equal(count(f,"reward_journal"),1);
});

test("JC3 skipped revision numbers and rank movement within same tier are not adverse corrections",t=>{
 const f=setup(t),x=link(f,4),b=batch(f,source({n:6,tie:false}));admit(f,b);
 const next=source({n:6,revision:5,sequence:8,tie:false});
 // Rank four moves to five within the same 200 MC tier. No admitted
 // revision between 1 and 5; do not invent missing recipient history.
 const rows=next.final.scores;[rows[3],rows[4]]=[rows[4],rows[3]];
 rows.forEach((r,i)=>{r.rank=i+1;r.score=999-i;r.points=points(i+1)});
 const c=batch(f,reseal(next)),p=preview(f,c);a.equal(p.credits,200);a.equal(p.review,0);apply(f,c,p);
 a.equal(balance(f,x),200);
});
test("JC3 conflicting grant account cannot authorize additional payout",t=>{
 const f=setup(t),x=link(f,1),y=link(f,2),b=batch(f,source({n:2}));apply(f,b,preview(f,b));
 raw(f,db=>{const trigger=db.prepare("SELECT sql FROM sqlite_schema WHERE name='reward_no_update'").get().sql;
 db.exec("DROP TRIGGER reward_no_update");db.prepare("UPDATE reward_journal SET account=? WHERE account=?").run(y.accountId,x.accountId);db.exec(trigger)});
 reject(()=>preview(f,b),"SETTLEMENT_HISTORY_CONFLICT");a.equal(count(f,"reward_journal"),2);
});
