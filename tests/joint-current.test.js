"use strict";
// Owner-local reciprocal qualification only: actual ONB issuer, latest RWD
// async receiver, disposable D1/SQLite. No provider, live identities or grants.
const {test}=require("node:test"),a=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),os=require("node:os"),{pathToFileURL}=require("node:url"),{createRequire}=require("node:module"),{DatabaseSync}=require("node:sqlite");
const {generateKeyPairSync,sign,createHash,randomBytes,webcrypto}=require("node:crypto");
const {openLedger}=require("../rewards/ledger.js"),{createJointFixtureVerifier}=require("../rewards/assertions.js");
const SCOPE="fixture-omm-joint-v1",DAY=86400000,hex=b=>Buffer.from(b).toString("hex"),nonce=()=>hex(randomBytes(16)),hash=b=>createHash("sha256").update(b).digest("hex");
const deny=(fn,code)=>a.rejects(async()=>fn(),e=>e.code===code||e.message===code);
test("latest RWD async receiver interoperates with exact qualified ONB currentness",{timeout:120000},async t=>{
 const root=process.env.OMM_ONB_CURRENT_ROOT,read=n=>fs.readFileSync(path.join(root,n)),receipt=JSON.parse(read("Current-Receipt.json"));
 a.equal(hash(read("Current-Receipt.json")),"52f6a9f7a788c2d4c1179300393d41a09722e25afa48ac9b8cf3b65193bb7dab");
 for(const [f,d] of Object.entries({...receipt.candidateSourceHashes,...receipt.logHashes}))a.equal(hash(read(f)),d,f);
 const imp=n=>import(pathToFileURL(path.join(root,n)).href);
 const {createFixtureCurrentness}=await imp("src/onb-current.mjs"),{createIdentity,rewardSubject}=await imp("src/onb-identity.mjs"),{storage}=await imp("src/store.mjs");
 const {Miniflare,convertV4MiniflareOptions}=createRequire(path.join(root,"package.json"))("miniflare");
 const mf=new Miniflare(convertV4MiniflareOptions({cf:false,modules:[{type:"ESModule",path:"offline.mjs",contents:'export default {fetch(){return new Response("offline")}}'}],compatibilityDate:"2026-07-30",d1Databases:{COMPETITION:"fixture-current-reciprocal"},outboundService:()=>{throw Error("NO_NETWORK")}}));
 t.after(()=>mf.dispose());
 const db=await mf.getD1Database("COMPETITION"),s=storage(db),statements=sql=>sql.replace(/^--.*$/gm,"").match(/\s*CREATE TRIGGER[\s\S]*?END;|[^;]+;/g).map(q=>q.trim()).filter(Boolean);
 for(const n of fs.readdirSync(path.join(root,"migrations")).sort())await db.batch(statements(read("migrations/"+n).toString()).map(q=>db.prepare(q)));
 await db.batch(statements(read("Schema.sql").toString()+"\n"+read("Authority.sql").toString()).map(q=>db.prepare(q)));
 const o=generateKeyPairSync("ed25519"),r=generateKeyPairSync("ed25519"),c=generateKeyPairSync("ed25519");
 const pub=k=>webcrypto.subtle.importKey("spki",k.export({format:"der",type:"spki"}),"Ed25519",true,["verify"]);
 const priv=k=>webcrypto.subtle.importKey("pkcs8",k.export({format:"der",type:"pkcs8"}),"Ed25519",false,["sign"]);
 const onb={issuer:"fixture-onb",audience:"fixture-rewards",keyId:"fixture-onb-key",publicKey:await pub(o.publicKey),privateKey:await priv(o.privateKey)};
 const current=await createFixtureCurrentness({db,environment:"fixture",onb,rwdPublicKey:await pub(r.publicKey),competitionPublicKey:await pub(c.publicKey)});
 const joint={onb:{issuer:onb.issuer,audience:onb.audience,keyId:onb.keyId,scope:SCOPE,publicKey:o.publicKey},competition:{issuer:"fixture-competition",audience:onb.audience,keyId:"fixture-ch-key",scope:SCOPE,publicKey:c.publicKey}};
 const signer={issuer:"fixture-rewards",audience:"fixture-onb",keyId:"fixture-rwd-key",publicKey:r.publicKey,privateKey:r.privateKey};
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"omm-current-reciprocal-")),file=path.join(dir,"reward.db");
 let paid=true,observed=[],hook=null,last=null;
 const raw=fn=>{const conn=new DatabaseSync(file);try{return fn(conn)}finally{conn.close()}};
 const lock=()=>raw(conn=>conn.exec("PRAGMA busy_timeout=0;BEGIN IMMEDIATE;ROLLBACK"));
 const ledger=openLedger(file,{fixtureJoint:joint,fixtureLifecycleSigner:signer,fixtureEntitlements:true,observeFinal:async()=>{throw Error("NO_FINAL")},clock:Date.now,observeAccount:async subject=>{
   observed.push(subject);lock();const envelope=await current.observeAccount(subject);last=envelope;if(hook)await hook();lock();
   // Distinct synthetic paid proof, not part of ONB's signed observation.
   return {envelope,paidEligible:paid}
 }});
 t.after(()=>{ledger.close();fs.rmSync(dir,{recursive:true,force:true})});
 const opts={environment:"fixture",app:"fixture-app",guild:"fixture-guild",redirect:"https://fixture.invalid/v1/onb/callback"};
 let uid="2330000000000001011";
 const identity=await createIdentity({...opts,db,privacyKey:"a".repeat(64),setupRoot:webcrypto.getRandomValues(new Uint8Array(32)),provider:{async exchange(){return {app:opts.app,redirect:opts.redirect,guild:opts.guild,scopes:["identify","guilds.join"],discordId:uid,bot:false,memberPending:false}}}});
 const sha=async v=>hex(await webcrypto.subtle.digest("SHA-256",new TextEncoder().encode(v)));
 async function login(){
   const proof=nonce()+nonce(),start=await identity.start({proofHash:await sha(JSON.stringify(["omm-onb-host-proof-v1",proof]))});
   await identity.callback({state:new URL(start.authorizeUrl).searchParams.get("state"),code:"synthetic"});
   const session=await identity.complete({attemptId:start.attemptId,proof}),anchor=await identity.authenticate(session.token);
   return {session,anchor,subject:await rewardSubject(anchor.player_id)}
 }
 function signed(purpose,fields,changes={}){
   const n=Date.now(),body=JSON.stringify({version:1,environment:"fixture",issuer:onb.issuer,audience:onb.audience,keyId:onb.keyId,purpose,scope:SCOPE,eventId:"fixture-event-"+nonce(),issuedAt:n,expiresAt:n+10000,...fields,...changes});
   return {body,signature:sign(null,Buffer.from(body),o.privateKey).toString("hex")}
 }
 function proof(u){const q=ledger.accounts.issueChallenge();return {challenge:q.challenge,browserProof:q.browserProof,envelope:signed("link",{challenge:q.challenge,browserProofHash:q.browserProofHash,subject:u.subject,generation:u.anchor.auth_generation,parentExpiresAt:u.session.expiresAt})}}
 let first,session;
 await t.test("actual indexed issuer awaited directly; independent paid denial and same-account access",async()=>{
   first=await login();const q=proof(first);paid=false;await deny(()=>ledger.accounts.completeLink(q),"PAID_ACCESS_UNAVAILABLE");
   a.equal(raw(db=>db.prepare("SELECT count(*) n FROM reward_account").get().n),0);
   paid=true;session=await ledger.accounts.completeLink(q);a.equal((await ledger.accounts.wallet(session.token)).balance,0);
   a.equal(raw(db=>db.prepare("SELECT count(*) n FROM reward_account").get().n),1);a(observed.every(v=>v===first.subject));
   const b=JSON.parse(last.body);a.match(b.eventId,/^fixture-current-[a-f0-9]{32}$/);a.equal(b.expiresAt,Math.min(b.observedAt+60000,b.parentExpiresAt));a(!Object.hasOwn(b,"paidEligible"));
   a.equal(b.parentExpiresAt,first.session.expiresAt);a.equal(session.expiresAt<=first.session.expiresAt,true)
 });
 await t.test("ONB renewal preserves deadline; RWD rotation does not extend it",async()=>{
   const next=await identity.renew(first.session.token);a.equal(next.expiresAt,first.session.expiresAt);first.session=next;
   const rotated=await ledger.accounts.rotate(session.token);a.equal(rotated.expiresAt,session.expiresAt);a.equal(rotated.accountId,session.accountId);a.notEqual(rotated.token,session.token);
   await deny(()=>ledger.accounts.wallet(session.token),"SESSION_UNAVAILABLE");session=rotated
 });
 await t.test("fresh login changes parent deadline; old credential cannot renew; fresh link preserves identity",async()=>{
   const old=first;await new Promise(r=>setTimeout(r,25));first=await login();
   a.equal(first.subject,old.subject);a.equal(first.anchor.player_id,old.anchor.player_id);
   a(first.session.expiresAt>old.session.expiresAt);
   await deny(()=>ledger.accounts.wallet(session.token),"AUTHORITY_DRIFT");
   await deny(()=>ledger.accounts.rotate(session.token),"AUTHORITY_DRIFT");
   const recovered=await ledger.accounts.completeLink(proof(first));a.equal(recovered.accountId,session.accountId);a.notEqual(recovered.token,session.token);
   a.equal(raw(db=>db.prepare("SELECT count(*) n FROM reward_account").get().n),1);
   await deny(()=>ledger.accounts.wallet(session.token),"AUTHORITY_DRIFT");session=recovered
 });
 await t.test("revocation after observation before receiving transaction denies economic mutation",async()=>{
   // ONB generation bump is delivered via the already qualified RWD lifecycle
   // wire transaction during the awaiting receiver call.
   hook=async()=>{hook=null;const event=await identity.revoke({lookup:first.anchor.lookup,expectedGeneration:0,lifecycleId:nonce()});
    const request=signed("account_lifecycle",{subject:first.subject,generation:1,disposition:"revoked",effectiveAt:event.effective_at},{eventId:"fixture-life-"+event.lifecycle_id+"-"+nonce()});
    const ack=ledger.lifecycleFixture(request);a.equal(JSON.parse(ack.body).purpose,"account_lifecycle_ack")
   };
   await deny(()=>ledger.accounts.purchase(session.token,{operationId:"op-current-race",rewardId:"demolition",quantity:1,catalogVersion:1}),"SESSION_UNAVAILABLE");
   await a.rejects(current.observeAccount(first.subject),/ONB_CURRENT_UNAVAILABLE/);
   a.equal(raw(db=>db.prepare("SELECT auth_generation FROM reward_account").get().auth_generation),1);
   a.equal(raw(db=>db.prepare("SELECT count(*) n FROM reward_journal").get().n),0)
 });
 await t.test("namespace review rejects signed currentness ID reuse by link",async()=>{
   const v=createJointFixtureVerifier(joint,{lifecycleWire:true,finalAdmission:true}),b=JSON.parse(last.body);
   a.throws(()=>v.verifyLifecycle(last,Date.now()),e=>e.code==="ASSERTION_SCOPE");
   const q=ledger.accounts.issueChallenge(),e=signed("link",{challenge:q.challenge,browserProofHash:q.browserProofHash,subject:first.subject,generation:1,parentExpiresAt:Date.now()+DAY},{eventId:b.eventId});
   a.throws(()=>v.verifyLink(e,{challenge:q.challenge,browserProofHash:q.browserProofHash,expiresAt:q.expiresAt},Date.now()),e=>e.code==="EVENT_NAMESPACE")
 });
 await t.test("actual ONB currentness drives same-account shop recovery, durable purchase and offline local ownership",async st=>{
   const {openPurchaseJournal}=require("../rewards/ui/shop-access.js"),{fixtureWalletAccess}=require("../rewards/ui/access.js");
   const journalFile=path.join(dir,"shop.db"),journal=openPurchaseJournal(journalFile);st.after(()=>journal.close());
   uid="2330000000000001012";let owner=await login(),x=await ledger.accounts.completeLink(proof(owner));
   // Explicit disposable fixture funding only; joint runtime exposes no grant API.
   raw(db=>db.prepare("INSERT INTO reward_journal(op,account,request,kind,award_ref,reward_id,quantity,delta,balance_after,inventory_after) VALUES(?,?,?,'grant',?,NULL,0,1000,1000,NULL)").run("op-async-shop-seed",x.accountId,"fixture seed","fixture-async-shop-seed"));
   const quote={rewardId:"shockwave",quantity:1,catalogVersion:1,total:350};
   const local=await journal.bindLocal(ledger.accounts,x.token,{accountId:x.accountId});
   a.deepEqual(local.view().inventory,{});let recoveryCalls=0,lastSession=null,lost=true;
   const journalLock=()=>{const db=new DatabaseSync(journalFile);try{db.exec("PRAGMA busy_timeout=0;BEGIN IMMEDIATE;ROLLBACK")}finally{db.close()}};
   const accounts={...ledger.accounts,
    async shopContext(token){journalLock();const c=await ledger.accounts.shopContext(token);journalLock();return c},
    async recover(token,op){journalLock();return ledger.accounts.recover(token,op)},
    async purchase(token,input){journalLock();const r=await ledger.accounts.purchase(token,input);if(lost){lost=false;throw Error("LOST_RESPONSE")}return r},
    async recoverLink(account,p){lastSession=await ledger.accounts.recoverLink(account,p);return lastSession}
   };
   function freshProof(ch,u=owner){return {challenge:ch.challenge,browserProof:ch.browserProof,envelope:signed("link",{challenge:ch.challenge,browserProofHash:ch.browserProofHash,subject:u.subject,generation:u.anchor.auth_generation,parentExpiresAt:u.session.expiresAt})}}
   const shop=journal.bind(accounts,x.token,{accountId:x.accountId,recoverProof:async ch=>{recoveryCalls++;journalLock();return freshProof(ch)}});
   a.equal((await shop.view()).balance,1000);
   await new Promise(r=>setTimeout(r,25));owner=await login();
   await a.rejects(()=>shop.purchase(quote),/LOST_RESPONSE/);
   a.equal(recoveryCalls,1);a.equal(lastSession.accountId,x.accountId);
   a.equal((await shop.view()).balance,650);a.deepEqual((await shop.view()).pending,quote);a.deepEqual(local.view().inventory,{});
   const receipt=await shop.setConnected(true);a.equal(receipt.outcome,"confirmed");
   a.equal((await shop.view()).pending,null);a.deepEqual(local.view().inventory,{shockwave:1});
   a.equal((await shop.setConnected(true)).outcome,"none");
   a.equal(raw(db=>db.prepare("SELECT count(*) n FROM reward_journal WHERE account=? AND kind='purchase'").get(x.accountId).n),1);
   const op=raw(db=>db.prepare("SELECT op FROM reward_journal WHERE account=? AND kind='purchase'").get(x.accountId).op);
   const wallet=fixtureWalletAccess(ledger.accounts,lastSession.token);a.equal((await wallet.recoverPurchase(op)).operationId,op);
   a.equal((await wallet.wallet()).balance,650);
   paid=false;await deny(()=>shop.view(),"PAID_ACCESS_UNAVAILABLE");a.equal(recoveryCalls,1);a.deepEqual(local.view().inventory,{shockwave:1});paid=true;
   shop.setConnected(false);await deny(()=>shop.view(),"SESSION_UNAVAILABLE");a.deepEqual(local.view().inventory,{shockwave:1});
   await shop.setConnected(true);
   uid="2330000000000001013";const stranger=await login(),q=ledger.accounts.issueChallenge();
   const before=raw(db=>db.prepare("SELECT count(*) n FROM reward_account").get().n);
   await deny(()=>ledger.accounts.recoverLink(x.accountId,freshProof(q,stranger)),"RECOVERY_ACCOUNT");
   a.equal(raw(db=>db.prepare("SELECT count(*) n FROM reward_account").get().n),before);
   a.equal(raw(db=>db.prepare("SELECT consumed FROM reward_challenge WHERE hash=?").get(hash(q.challenge)).consumed),null);
   // Explicit logout must not trigger silent recovery; no call to provider proof.
   await ledger.accounts.logout(lastSession.token);await deny(()=>shop.view(),"SESSION_UNAVAILABLE");a.equal(recoveryCalls,1);
   uid="2330000000000001011";
 });

});
