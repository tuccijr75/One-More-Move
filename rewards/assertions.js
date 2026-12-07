"use strict";
// RWD-007: offline verifier and in-memory admission reference, synthetic only.
// No live keys, network, account creation, session issuance or grant authority.
const {KeyObject,verify,createHash,createPublicKey,sign,randomBytes}=require("node:crypto");
const ID=/^fixture-[a-z0-9-]{1,80}$/;
const LIFE_ID=/^fixture-life-[a-f0-9]{32}-[a-f0-9]{32}$/;
const CURRENT_ID=/^fixture-current-[a-f0-9]{32}$/;
const RESERVED_ID=/^fixture-(?:life|ack|staged|current)-/;
const SUBJECT=/^fixture-sub-[a-f0-9]{64}$/;
const HASH=/^[a-f0-9]{64}$/;
const PURPOSE_LINK="link";
const PURPOSE_FINAL="final";
const MAX_BODY=256*1024, MAX_ROWS=512, MAX_TTL=600000, CURRENT_TTL=60000;
class AssertionError extends Error{
 constructor(code){super(code);this.name="AssertionError";this.code=code;}
}
const need=(ok,code)=>{if(!ok)throw new AssertionError(code)};
const match=(x,p)=>typeof x==="string"&&p.test(x);
const int=(x,a,b)=>Number.isSafeInteger(x)&&x>=a&&x<=b;
const exact=(x,keys)=>x!==null&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const digest=x=>createHash("sha256").update(x,"utf8").digest("hex");
const deepFreeze=x=>{if(x&&typeof x==="object"){for(const v of Object.values(x))deepFreeze(v);Object.freeze(x)}return x};
const common=["version","environment","issuer","audience","keyId","purpose","scope","eventId","issuedAt","expiresAt"];
// Single canonical manifest digest for admission and durable readback.
function finalManifestDigest(scope,{slot,revision,sequence,sourceDigest,publicationEvent,rowCount,rows}){
 return digest(JSON.stringify([1,scope,slot,revision,sequence,sourceDigest,publicationEvent,rowCount,rows]))
}
function awardReference(scope,slot,subject){
 need(match(scope,ID)&&int(slot,1,5200)&&match(subject,SUBJECT),"AWARD_REFERENCE");
 return "fixture-award-"+digest(JSON.stringify(["weekly-award-v1",scope,slot,subject]));
}
// Shared canonical recipient validation for authenticated admission and
// immutable historical readback. No signature or currentness claim here.
function validateFinalRows(scope,a){
  const subjects=new Set(),refs=new Set();let rank=0;
  for(let i=0;i<a.rows.length;i++){
   const r=a.rows[i];
   need(r&&int(r.rank,1,i+1)&&(r.rank===rank||r.rank===i+1),"RANK_SEQUENCE");rank=r.rank;
   if(r.kind==="eligible"){
    need(exact(r,["kind","rank","subject","awardRef"])&&match(r.subject,SUBJECT)&&r.awardRef===awardReference(scope,a.slot,r.subject)&&!subjects.has(r.subject)&&!refs.has(r.awardRef),"RECIPIENT");
    subjects.add(r.subject);refs.add(r.awardRef);
   }else{
    need(exact(r,["kind","rank","holdRef","reason"])&&r.kind==="held"&&match(r.holdRef,/^fixture-hold-[a-f0-9]{64}$/)&&["DETACHED","ERASED","UNRESOLVED"].includes(r.reason)&&!refs.has(r.holdRef),"HELD_RECIPIENT");
    refs.add(r.holdRef);
   }
  }
 return subjects.size;
}
function createFixtureVerifier(config,{joint=false,lifecycleWire=false,finalAdmission=false}={}){
 need(exact(config,["issuer","audience","scope","keyId","publicKey"]),"CONFIG");
 const {issuer,audience,scope,keyId,publicKey}=config;
 need([issuer,audience,scope,keyId].every(x=>match(x,ID))&&publicKey instanceof KeyObject&&publicKey.type==="public"&&publicKey.asymmetricKeyType==="ed25519","CONFIG");
 function authenticate(envelope,purpose,now,fields){
  need(int(now,1,Number.MAX_SAFE_INTEGER),"CLOCK");
  need(exact(envelope,["body","signature"])&&typeof envelope.body==="string"&&envelope.body.isWellFormed()&&Buffer.byteLength(envelope.body,"utf8")<=MAX_BODY&&typeof envelope.signature==="string"&&/^[a-f0-9]{128}$/.test(envelope.signature),"ENVELOPE");
  const {body,signature}=envelope;
  need(verify(null,Buffer.from(body,"utf8"),publicKey,Buffer.from(signature,"hex")),"SIGNATURE");
  let a;try{a=JSON.parse(body)}catch{throw new AssertionError("ENCODING")}
  // Exact compact JSON round trip rejects duplicate keys, noncanonical numeric
  // encodings, extra whitespace and lossy encoding. Signature covers all bytes.
  need(JSON.stringify(a)===body,"ENCODING");
  need(exact(a,[...common,...fields])&&a.version===1&&a.environment==="fixture"&&a.issuer===issuer&&a.audience===audience&&a.scope===scope&&a.keyId===keyId&&a.purpose===purpose&&match(a.eventId,ID),"ASSERTION_SCOPE");
  need(int(a.issuedAt,1,now)&&int(a.expiresAt,now+1,Number.MAX_SAFE_INTEGER)&&a.expiresAt-a.issuedAt<=MAX_TTL,"ASSERTION_TIME");
  if(lifecycleWire){
   need(purpose==="account_lifecycle"?match(a.eventId,LIFE_ID):purpose==="account_current"?match(a.eventId,CURRENT_ID):!RESERVED_ID.test(a.eventId),"EVENT_NAMESPACE");
   if(purpose==="account_lifecycle")need(Buffer.byteLength(body,"utf8")<=4096,"ENVELOPE")
  }
  return a;
 }
 function verifyLink(envelope,expected,now){
  // expected originates from the trusted fixture challenge lookup, NOT the
  // signed assertion itself or unvalidated request parameters.
  need(exact(expected,["challenge","browserProofHash","expiresAt"])&&match(expected.challenge,ID)&&match(expected.browserProofHash,HASH)&&int(expected.expiresAt,now+1,Number.MAX_SAFE_INTEGER),"CHALLENGE");
  const a=authenticate(envelope,PURPOSE_LINK,now,["challenge","browserProofHash","subject",...(joint?["generation","parentExpiresAt"]:[])]);
  need(a.challenge===expected.challenge&&a.browserProofHash===expected.browserProofHash&&a.expiresAt<=expected.expiresAt&&match(a.subject,SUBJECT),"LINK_BINDING");
  if(joint)need(int(a.generation,0,Number.MAX_SAFE_INTEGER)&&int(a.parentExpiresAt,now+1,Math.min(Number.MAX_SAFE_INTEGER,a.issuedAt+90*86400000))&&a.expiresAt<=a.parentExpiresAt,"LINK_AUTHORITY");
  return deepFreeze({kind:"link",scope,subject:a.subject,eventId:a.eventId,challenge:a.challenge,expiresAt:a.expiresAt,digest:digest(envelope.body),...(joint?{generation:a.generation,parentExpiresAt:a.parentExpiresAt}:{})});
 }
 function verifyFinal(envelope,expected,now){
  // A separate trusted fresh source attestation is required. These booleans
  // are not accepted from clients. Fixture callers simulate that authority.
  need(exact(expected,["slot","revision","sequence","sourceDigest","publicationEvent","rowCount","closed","reconciled","current","published"])&&expected.closed===true&&expected.reconciled===true&&expected.current===true&&expected.published===true,"SOURCE_NOT_READY");
  const a=authenticate(envelope,PURPOSE_FINAL,now,["slot","revision","sequence","sourceDigest","publicationEvent","rowCount","rows"]);
  need(int(a.slot,1,5200)&&int(a.revision,1,Number.MAX_SAFE_INTEGER)&&int(a.sequence,0,Number.MAX_SAFE_INTEGER)&&match(a.sourceDigest,HASH)&&a.publicationEvent==="result:"+a.slot+":"+a.revision&&int(a.rowCount,0,MAX_ROWS)&&Array.isArray(a.rows)&&a.rows.length===a.rowCount,"FINAL_SHAPE");
  for(const k of ["slot","revision","sequence","sourceDigest","publicationEvent","rowCount"])need(a[k]===expected[k],"SOURCE_DRIFT");
  const eligible=validateFinalRows(scope,a);
  const manifestDigest=finalManifestDigest(scope,a);
  return deepFreeze({kind:"final",scope,eventId:a.eventId,slot:a.slot,revision:a.revision,sequence:a.sequence,sourceDigest:a.sourceDigest,publicationEvent:a.publicationEvent,rowCount:a.rowCount,eligible,held:a.rowCount-eligible,rows:a.rows,manifestDigest,assertionDigest:digest(envelope.body)});
 }
 function verifyLifecycle(envelope,now){
  need(joint,"ASSERTION_SCOPE");
  const a=authenticate(envelope,"account_lifecycle",now,["subject","generation","disposition","effectiveAt"]);
  need(match(a.subject,SUBJECT)&&int(a.generation,0,Number.MAX_SAFE_INTEGER)&&["revoked","held","erasing","erased","active"].includes(a.disposition)&&int(a.effectiveAt,1,a.issuedAt),"LIFECYCLE_SHAPE");
  if(lifecycleWire)need(a.generation>=1&&["revoked","held","erasing"].includes(a.disposition),"LIFECYCLE_SHAPE");
  return deepFreeze({subject:a.subject,generation:a.generation,disposition:a.disposition,effectiveAt:a.effectiveAt,eventId:a.eventId,eventDigest:digest(JSON.stringify(["omm-lifecycle-v1","fixture",scope,a.subject,a.generation,a.disposition,a.effectiveAt])),assertionDigest:digest(envelope.body)});
 }
 function verifyCurrent(envelope,now){
  need(joint,"ASSERTION_SCOPE");
  const a=authenticate(envelope,"account_current",now,["subject","generation","disposition","parentExpiresAt","observedAt"]);
  need(match(a.subject,SUBJECT)&&int(a.generation,0,Number.MAX_SAFE_INTEGER)&&a.disposition==="active"&&int(a.observedAt,1,a.issuedAt)&&now-a.observedAt<=CURRENT_TTL&&int(a.parentExpiresAt,now+1,Math.min(Number.MAX_SAFE_INTEGER,a.observedAt+90*86400000))&&a.expiresAt<=a.parentExpiresAt,"ACCOUNT_CURRENT");
  // Exact ONB wire lifetime; legacy unsigned joint fixtures keep their
  // previous synthetic contract. Safe addition even near integer limits.
  if(lifecycleWire)need(a.issuedAt===a.observedAt&&a.expiresAt===a.observedAt+Math.min(CURRENT_TTL,a.parentExpiresAt-a.observedAt),"ACCOUNT_CURRENT");
  return deepFreeze({subject:a.subject,generation:a.generation,parentExpiresAt:a.parentExpiresAt,observedAt:a.observedAt,eventId:a.eventId,digest:digest(envelope.body)});
 }
 function verifyFinalCurrent(envelope,now){
  need(finalAdmission,"ASSERTION_SCOPE");
  const a=authenticate(envelope,"final_current",now,["slot","revision","sequence","sourceDigest","publicationEvent","manifestDigest","rowCount","observedAt","closed","reconciled","current","published"]);
  need(int(a.slot,1,5200)&&int(a.revision,1,Number.MAX_SAFE_INTEGER)&&int(a.sequence,0,Number.MAX_SAFE_INTEGER)&&match(a.sourceDigest,HASH)&&a.publicationEvent==="result:"+a.slot+":"+a.revision&&match(a.manifestDigest,HASH)&&int(a.rowCount,0,MAX_ROWS),"FINAL_CURRENT_SHAPE");
  need(a.closed===true&&a.reconciled===true&&a.current===true&&a.published===true,"SOURCE_NOT_READY");
  need(int(a.observedAt,1,a.issuedAt)&&now-a.observedAt<=60000,"SOURCE_ATTESTATION_STALE");
  return deepFreeze(a)
 }
 return Object.freeze({...{verifyLink,verifyFinal},...(joint?{verifyLifecycle,verifyCurrent}:{}),...(finalAdmission?{verifyFinalCurrent}:{})});
}
// Synchronous fixture-only admission. Not a durable store and not proof of
// production crash/concurrency behavior; no grant or account side effects.
function createFixtureAdmission(verifier){
 const events=new Map(),challenges=new Set(),latest=new Map();
 function link(envelope,expected,now){
  const r=verifier.verifyLink(envelope,expected,now);
  need(!events.has(r.eventId)&&!challenges.has(r.challenge),"REPLAY");
  events.set(r.eventId,r.digest);challenges.add(r.challenge);return r;
 }
 function final(envelope,expected,now){
  const r=verifier.verifyFinal(envelope,expected,now),old=latest.get(r.slot),seen=events.get(r.eventId);
  need(!seen||seen===r.assertionDigest,"EVENT_CONFLICT");
  need(!old||r.revision>=old.revision,"STALE_REVISION");
  if(old&&r.revision===old.revision){need(r.manifestDigest===old.manifestDigest,"REVISION_CONFLICT");events.set(r.eventId,r.assertionDigest);return old;}
  if(old)need(r.sequence>=old.sequence,"STALE_SEQUENCE");
  events.set(r.eventId,r.assertionDigest);latest.set(r.slot,r);return r;
 }
 return Object.freeze({link,final});
}
// New fixture scope only. The stable hash is not authentication.
function stableFixtureSubject(scope,anchor){
 need(scope==="fixture-omm-joint-v1"&&match(anchor,/^[a-f0-9]{32}$/),"SUBJECT_SCOPE");
 return "fixture-sub-"+digest(JSON.stringify(["omm-rwd-subject-v1","fixture",scope,anchor]));
}
function createJointFixtureVerifier(config,{lifecycleWire=false,finalAdmission=false}={}){
 need(exact(config,["onb","competition"]),"CONFIG");
 const {onb,competition}=config;
 const a=createFixtureVerifier(onb,{joint:true,lifecycleWire}),b=createFixtureVerifier(competition,{lifecycleWire,finalAdmission});
 need(onb.scope==="fixture-omm-joint-v1"&&competition.scope===onb.scope&&onb.audience===competition.audience&&onb.issuer!==competition.issuer&&onb.keyId!==competition.keyId&&!onb.publicKey.equals(competition.publicKey),"CONFIG");
 return Object.freeze({verifyLink:a.verifyLink,verifyLifecycle:a.verifyLifecycle,verifyCurrent:a.verifyCurrent,verifyFinal:b.verifyFinal,...(finalAdmission?{verifyFinalCurrent:b.verifyFinalCurrent}:{})});
}
// Isolated RWD signer. Private KeyObject stays in the host closure; no
// generic signing API is exposed by openLedger. Only a committed receipt
// returned by the existing lifecycle transaction can reach this function.
function createFixtureLifecycleSigner(config,onb,competition){
 need(exact(config,["issuer","audience","keyId","publicKey","privateKey"]),"ACK_CONFIG");
 const {issuer,audience,keyId,publicKey,privateKey}=config;
 need(onb.issuer==="fixture-onb"&&onb.audience==="fixture-rewards"&&issuer===onb.audience&&audience===onb.issuer&&match(keyId,ID)&&keyId!==onb.keyId&&keyId!==competition.keyId,"ACK_CONFIG");
 need(publicKey instanceof KeyObject&&publicKey.type==="public"&&publicKey.asymmetricKeyType==="ed25519"&&privateKey instanceof KeyObject&&privateKey.type==="private"&&privateKey.asymmetricKeyType==="ed25519"&&createPublicKey(privateKey).equals(publicKey)&&!publicKey.equals(onb.publicKey)&&!publicKey.equals(competition.publicKey),"ACK_CONFIG");
 const scope=onb.scope;
 const seal=[issuer,audience,keyId,publicKey.export({type:"spki",format:"der"}).toString("hex")];
 function acknowledge(receipt,request,now){
  need(exact(receipt,["originalEventId","subject","generation","disposition","eventDigest","committedAt"])&&receipt.originalEventId===request.eventId&&match(receipt.originalEventId,LIFE_ID)&&receipt.subject===request.subject&&receipt.generation===request.generation&&receipt.disposition===request.disposition&&receipt.eventDigest===digest(JSON.stringify(["omm-lifecycle-v1","fixture",scope,request.subject,request.generation,request.disposition,request.effectiveAt])),"ACK_BINDING");
  need(int(now,request.issuedAt,Number.MAX_SAFE_INTEGER-MAX_TTL)&&now<request.expiresAt&&int(receipt.committedAt,request.effectiveAt,now),"ACK_TIME");
  const body=JSON.stringify({version:1,environment:"fixture",issuer,audience,keyId,purpose:"account_lifecycle_ack",scope,eventId:"fixture-ack-"+randomBytes(16).toString("hex"),issuedAt:now,expiresAt:now+MAX_TTL,...receipt});
  return Object.freeze({body,signature:sign(null,Buffer.from(body,"utf8"),privateKey).toString("hex")})
 }
 // Same independently configured RWD fixture key, distinct receiver and
 // purpose. This is a candidate final_staged wire, not CH004 concurrence.
 function staged(receipt,now){
  need(receipt.status==="STAGED"&&int(now,receipt.created,Number.MAX_SAFE_INTEGER-MAX_TTL),"ACK_TIME");
  const {slot,revision,sequence,sourceDigest,publicationEvent,manifestDigest,rowCount,eligible,held,created:committedAt}=receipt;
  const body=JSON.stringify({version:1,environment:"fixture",issuer,audience:competition.issuer,keyId,purpose:"final_staged",scope,eventId:"fixture-staged-"+randomBytes(16).toString("hex"),issuedAt:now,expiresAt:now+MAX_TTL,slot,revision,sequence,sourceDigest,publicationEvent,manifestDigest,rowCount,eligible,held,committedAt});
  return Object.freeze({body,signature:sign(null,Buffer.from(body,"utf8"),privateKey).toString("hex")})
 }
 return Object.freeze({seal:Object.freeze(seal),acknowledge,staged})
}
module.exports=Object.freeze({createFixtureVerifier,createFixtureAdmission,createJointFixtureVerifier,createFixtureLifecycleSigner,stableFixtureSubject,awardReference,finalManifestDigest,validateFinalRows,AssertionError});
