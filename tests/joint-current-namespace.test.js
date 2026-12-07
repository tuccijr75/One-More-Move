"use strict";
const {test}=require("node:test"),a=require("node:assert/strict"),{generateKeyPairSync,sign}=require("node:crypto");
const {createJointFixtureVerifier,finalManifestDigest}=require("../rewards/assertions.js");
const NOW=1800000000000,SCOPE="fixture-omm-joint-v1",SUB="fixture-sub-"+"a".repeat(64),CID="fixture-current-"+"1".repeat(32),LID="fixture-life-"+"2".repeat(32)+"-"+"3".repeat(32);
const o=generateKeyPairSync("ed25519"),c=generateKeyPairSync("ed25519"),onb={issuer:"fixture-onb",audience:"fixture-rewards",scope:SCOPE,keyId:"fixture-onb-key",publicKey:o.publicKey},competition={...onb,issuer:"fixture-competition",keyId:"fixture-ch-key",publicKey:c.publicKey};
const v=createJointFixtureVerifier({onb,competition},{lifecycleWire:true,finalAdmission:true}),legacy=createJointFixtureVerifier({onb,competition});
const reject=(fn,code)=>a.throws(fn,e=>e.code===code);
function envelope(purpose,fields,patch={},ch=false){
 const cfg=ch?competition:onb,body=JSON.stringify({version:1,environment:"fixture",issuer:cfg.issuer,audience:cfg.audience,keyId:cfg.keyId,purpose,scope:SCOPE,eventId:CID,issuedAt:NOW,expiresAt:NOW+60000,...fields,...patch});
 return {body,signature:sign(null,Buffer.from(body),(ch?c:o).privateKey).toString("hex")}
}
const account={subject:SUB,generation:0,disposition:"active",parentExpiresAt:NOW+86400000,observedAt:NOW};
const current=(patch={})=>envelope("account_current",account,patch);
test("authenticated currentness accepts exact 60s TTL and parent cap at boundary",()=>{
 a.equal(v.verifyCurrent(current(),NOW).eventId,CID);
 a.equal(v.verifyCurrent(current(),NOW+59999).observedAt,NOW);
 reject(()=>v.verifyCurrent(current(),NOW+60000),"ASSERTION_TIME");
 for(const remaining of [1,59999,60000,60001]){
  const cap=Math.min(remaining,60000),e=current({parentExpiresAt:NOW+remaining,expiresAt:NOW+cap});
  a.equal(v.verifyCurrent(e,NOW+cap-1).parentExpiresAt,NOW+remaining);
  reject(()=>v.verifyCurrent(e,NOW+cap),"ASSERTION_TIME")
 }
});
test("authenticated currentness rejects altered issuedAt or shortened/extended signed TTL",()=>{
 for(const patch of [{issuedAt:NOW+1},{issuedAt:NOW-1},{observedAt:NOW-1},{expiresAt:NOW+59999},{expiresAt:NOW+60001},{parentExpiresAt:NOW+40000,expiresAt:NOW+39999},{parentExpiresAt:NOW+40000,expiresAt:NOW+40001}]){
  reject(()=>v.verifyCurrent(current(patch),NOW+1),"ACCOUNT_CURRENT")
 }
 reject(()=>v.verifyCurrent(current({issuedAt:NOW+1,observedAt:NOW+1,expiresAt:NOW+60001}),NOW),"ASSERTION_TIME")
});
test("authenticated currentness requires exact lowercase nonce, not other purpose or malformed IDs",()=>{
 for(const eventId of ["fixture-event-"+"1".repeat(32),LID,"fixture-ack-"+"a".repeat(32),"fixture-staged-"+"a".repeat(32),"fixture-current-"+"a".repeat(31),"fixture-current-"+"a".repeat(33),"fixture-current-"+"g".repeat(32),"fixture-current-"+"a".repeat(32)+"-x"]){
  reject(()=>v.verifyCurrent(current({eventId}),NOW),"EVENT_NAMESPACE")
 }
 reject(()=>v.verifyCurrent(current({eventId:"fixture-current-"+"A".repeat(32)}),NOW),"ASSERTION_SCOPE")
});
test("currentness prefix exclusively reserved against all other authenticated inbound purposes",()=>{
 const challenge="fixture-link-"+"a".repeat(32),browserProofHash="b".repeat(64),link={challenge,browserProofHash,subject:SUB,generation:0,parentExpiresAt:NOW+86400000},expected={challenge,browserProofHash,expiresAt:NOW+60000};
 const final={slot:1,revision:1,sequence:1,sourceDigest:"c".repeat(64),publicationEvent:"result:1:1",rowCount:0,rows:[]};
 const {rows,...meta}=final,flags={closed:true,reconciled:true,current:true,published:true},fm={...meta,...flags},fc={...fm,manifestDigest:finalManifestDigest(SCOPE,final),observedAt:NOW};
 for(const eventId of [CID,"fixture-current-bad"]){
  reject(()=>v.verifyLink(envelope("link",link,{eventId}),expected,NOW),"EVENT_NAMESPACE");
  reject(()=>v.verifyLifecycle(envelope("account_lifecycle",{subject:SUB,generation:1,disposition:"revoked",effectiveAt:NOW},{eventId}),NOW),"EVENT_NAMESPACE");
  reject(()=>v.verifyFinal(envelope("final",final,{eventId},true),fm,NOW),"EVENT_NAMESPACE");
  reject(()=>v.verifyFinalCurrent(envelope("final_current",fc,{eventId},true),NOW),"EVENT_NAMESPACE")
 }
 a.equal(v.verifyLink(envelope("link",link,{eventId:"fixture-link-proof-"+"a".repeat(32)}),expected,NOW).subject,SUB);
 a.equal(v.verifyLifecycle(envelope("account_lifecycle",{subject:SUB,generation:1,disposition:"revoked",effectiveAt:NOW},{eventId:LID}),NOW).generation,1);
 a.equal(v.verifyFinal(envelope("final",final,{eventId:"fixture-final-"+"a".repeat(32)},true),fm,NOW).rowCount,0);
 a.equal(v.verifyFinalCurrent(envelope("final_current",fc,{eventId:"fixture-final-current-"+"a".repeat(32)},true),NOW).manifestDigest,fc.manifestDigest)
});
test("legacy unsigned joint synthetic profile remains compatible; exact wire rules not silently applied to old fixture",()=>{
 const e=current({eventId:"fixture-event-"+"a".repeat(32),expiresAt:NOW+1000});
 a.equal(legacy.verifyCurrent(e,NOW).subject,SUB);reject(()=>v.verifyCurrent(e,NOW),"EVENT_NAMESPACE")
});
test("exact signed currentness reuse remains bounded observation, not global replay claim",()=>{
 const e=current();a.deepEqual(v.verifyCurrent(e,NOW),v.verifyCurrent(e,NOW+1));
 reject(()=>v.verifyCurrent(e,NOW+60000),"ASSERTION_TIME");
 reject(()=>v.verifyCurrent(envelope("account_current",account,{},true),NOW),"SIGNATURE")
});
