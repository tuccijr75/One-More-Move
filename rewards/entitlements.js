"use strict";
const {finalManifestDigest,validateFinalRows}=require("./assertions.js");

// Synthetic operator-only staging. A successful admission is NOT an award.
// It stores immutable verified final revisions, not amounts or wallet changes.
const FINAL_DDL=`
CREATE TABLE reward_final_manifest (
 slot INTEGER NOT NULL CHECK(slot BETWEEN 1 AND 5200),
 revision INTEGER NOT NULL CHECK(revision>0),
 sequence INTEGER NOT NULL CHECK(sequence>=0),
 digest TEXT NOT NULL CHECK(length(digest)=64),
 source_digest TEXT NOT NULL CHECK(length(source_digest)=64),
 publication_event TEXT NOT NULL,
 row_count INTEGER NOT NULL CHECK(row_count BETWEEN 0 AND 512),
 eligible INTEGER NOT NULL CHECK(eligible BETWEEN 0 AND row_count),
 held INTEGER NOT NULL CHECK(held=row_count-eligible),
 rows_json TEXT NOT NULL CHECK(json_valid(rows_json) AND json_type(rows_json)='array' AND json_array_length(rows_json)=row_count),
 created INTEGER NOT NULL,
 PRIMARY KEY(slot,revision)
) STRICT;
CREATE TABLE reward_final_event (
 event_id TEXT PRIMARY KEY,
 assertion_digest TEXT NOT NULL CHECK(length(assertion_digest)=64),
 slot INTEGER NOT NULL,
 revision INTEGER NOT NULL,
 created INTEGER NOT NULL,
 FOREIGN KEY(slot,revision) REFERENCES reward_final_manifest(slot,revision)
) STRICT;
CREATE TRIGGER reward_final_no_update BEFORE UPDATE ON reward_final_manifest
BEGIN SELECT RAISE(ABORT,'append-only'); END;
CREATE TRIGGER reward_final_no_delete BEFORE DELETE ON reward_final_manifest
BEGIN SELECT RAISE(ABORT,'append-only'); END;
CREATE TRIGGER reward_final_event_no_update BEFORE UPDATE ON reward_final_event
BEGIN SELECT RAISE(ABORT,'append-only'); END;
CREATE TRIGGER reward_final_event_no_delete BEFORE DELETE ON reward_final_event
BEGIN SELECT RAISE(ABORT,'append-only'); END;
`;
const expectedKeys=["slot","revision","sequence","sourceDigest","publicationEvent","rowCount","closed","reconciled","current","published"];
const MAX_ATTESTATION_AGE=60000;
function attachEntitlements({db,tx,issuer,time,requireThat,exact,integer,joint=false,observeFinal=null,clock=Date.now,requireOutside=()=>{}}){
 const need=requireThat,one=(q,...v)=>db.prepare(q).get(...v),run=(q,...v)=>db.prepare(q).run(...v);
 const latest=slot=>one("SELECT * FROM reward_final_manifest WHERE slot=? ORDER BY revision DESC LIMIT 1",slot);
 const receipt=r=>({slot:r.slot,revision:r.revision,sequence:r.sequence,manifestDigest:r.digest,sourceDigest:r.source_digest,publicationEvent:r.publication_event,rowCount:r.row_count,eligible:r.eligible,held:r.held,created:r.created,status:"STAGED"});
 function admitFinalFixture(envelope,expected){
  need(!joint,"JOINT_SOURCE_REQUIRED");
  return admit(envelope,expected)
 }
 function admit(envelope,expected,attestation=null){
  need(exact(expected,[...expectedKeys,"manifestDigest","observedAt"])&&typeof expected.manifestDigest==="string"&&/^[a-f0-9]{64}$/.test(expected.manifestDigest),"SOURCE_ATTESTATION");
  return tx(true,()=>{
   const now=time();
   need(integer(expected.observedAt,1,now)&&now-expected.observedAt<=MAX_ATTESTATION_AGE,"SOURCE_ATTESTATION_STALE");
   // expected is an independent trusted fixture source observation, never
   // obtained from the signed envelope or a player request.
   const meta=Object.fromEntries(expectedKeys.map(k=>[k,expected[k]]));
   const r=issuer.verifier.verifyFinal(envelope,meta,now);
   need(r.manifestDigest===expected.manifestDigest,"PROJECTION_DRIFT");
   if(joint){
    const c=checkObservation(attestation,now);
    need(c.eventId!==r.eventId,"EVENT_CONFLICT");matchReceipt(c,r);
   }
   need(!one("SELECT 1 FROM reward_link_event WHERE event_id=?",r.eventId),"EVENT_CONFLICT");
   if(joint)need(!one("SELECT 1 FROM reward_lifecycle_event WHERE event_id=?",r.eventId),"EVENT_CONFLICT");
   const seen=one("SELECT * FROM reward_final_event WHERE event_id=?",r.eventId);
   need(!seen||(seen.assertion_digest===r.assertionDigest&&seen.slot===r.slot&&seen.revision===r.revision),"EVENT_CONFLICT");
   const old=latest(r.slot);
   need(!old||r.revision>=old.revision,"STALE_REVISION");
   if(old&&r.revision===old.revision){
    need(r.manifestDigest===old.digest,"REVISION_CONFLICT");
   }else{
    need(!old||r.sequence>=old.sequence,"STALE_SEQUENCE");
    // A fresh current higher revision may skip intermediate revisions: this
    // store has not settled any awards. Preserve all admitted history.
    need(one("SELECT count(*) n FROM reward_final_manifest").n<20000,"FIXTURE_CAPACITY");
    run("INSERT INTO reward_final_manifest VALUES(?,?,?,?,?,?,?,?,?,?,?)",r.slot,r.revision,r.sequence,r.manifestDigest,r.sourceDigest,r.publicationEvent,r.rowCount,r.eligible,r.held,JSON.stringify(r.rows),now);
   }
   if(!seen){
    need(one("SELECT count(*) n FROM reward_final_event").n<40000,"FIXTURE_CAPACITY");
    run("INSERT INTO reward_final_event VALUES(?,?,?,?,?)",r.eventId,r.assertionDigest,r.slot,r.revision,now);
   }
   const stored=latest(r.slot);
   if(joint){const done=time(),c=checkObservation(attestation,done);issuer.verifier.verifyFinal(envelope,meta,done);return checkedReceipt(stored,c)}
   return receipt(stored);
  });
 }
 function latestFinalFixture(slot){
  need(integer(slot,1,5200),"BAD_SLOT");return tx(false,()=>{const r=latest(slot);return r?receipt(r):null});
 }
 // Private operator readback only; never attach to authenticated player API.
 function readFinalFixture(slot,revision){
  need(integer(slot,1,5200)&&integer(revision,1,Number.MAX_SAFE_INTEGER),"BAD_REVISION");
  return tx(false,()=>{const r=one("SELECT * FROM reward_final_manifest WHERE slot=? AND revision=?",slot,revision);return r?{...receipt(r),rows:JSON.parse(r.rows_json)}:null});
 }
 // Joint final admission is separate from settlement. Only the configured
 // independent fixture source supplies currentness. No player expectation,
 // rows, readiness flags or digest are supplied to observeFinal.
 const boundKeys=["slot","revision","sequence","sourceDigest","publicationEvent","manifestDigest","rowCount"];
 function matchReceipt(c,r){need(boundKeys.every(k=>c[k]===r[k]),"SOURCE_DRIFT")}
 function checkedReceipt(stored,c){
  const r=receipt(stored);matchReceipt(c,r);
  let rows;try{rows=JSON.parse(stored.rows_json)}catch{need(false,"STORED_MANIFEST_CONFLICT")}
  need(Array.isArray(rows)&&rows.length===r.rowCount&&rows.filter(x=>x?.kind==="eligible").length===r.eligible&&rows.filter(x=>x?.kind==="held").length===r.held&&r.eligible+r.held===r.rowCount&&finalManifestDigest(c.scope,{...r,rows})===r.manifestDigest,"STORED_MANIFEST_CONFLICT");
  return r
 }
 function capture(envelope){
  need(exact(envelope,["body","signature"])&&typeof envelope.body==="string"&&typeof envelope.signature==="string"&&Buffer.byteLength(envelope.body,"utf8")<=256*1024,"ENVELOPE");
  return Object.freeze({body:envelope.body,signature:envelope.signature})
 }
 function checkObservation(envelope,now){
  const c=issuer.verifier.verifyFinalCurrent(envelope,now);
  need(!one("SELECT 1 FROM reward_link_event WHERE event_id=? UNION ALL SELECT 1 FROM reward_lifecycle_event WHERE event_id=? UNION ALL SELECT 1 FROM reward_final_event WHERE event_id=? LIMIT 1",c.eventId,c.eventId,c.eventId),"EVENT_CONFLICT");
  return c
 }
 async function observe(slot){
  requireOutside();need(integer(slot,1,5200),"BAD_SLOT");
  const value=capture(await observeFinal(slot));requireOutside();return value
 }
 function signReceipt(r,attestation){
  requireOutside();const now=clock();
  const c=checkObservation(attestation,now);
  // A post-commit callback or later local admission must not sign a stale
  // receipt. Readback remains committed even when signing fails.
  const current=latest(r.slot);need(current&&current.revision===r.revision&&current.digest===r.manifestDigest,"STALE_REVISION");
  return issuer.signer.staged(checkedReceipt(current,c),now)
 }
 async function admitJointFinal(envelope){
  requireOutside();envelope=capture(envelope);
  // Authenticate the full manifest before invoking the independent source.
  // This precheck uses envelope metadata ONLY for structural verification;
  // it cannot authorize admission. The actual source is checked in tx.
  let input;try{input=JSON.parse(envelope.body)}catch{need(false,"ENCODING")}
  need(input&&typeof input==="object","FINAL_SHAPE");
  const preliminary=Object.fromEntries(expectedKeys.map(k=>[k,["closed","reconciled","current","published"].includes(k)?true:input[k]]));
  const r=issuer.verifier.verifyFinal(envelope,preliminary,clock());
  const attestation=await observe(r.slot),c=checkObservation(attestation,clock());
  const expected=Object.fromEntries([...expectedKeys,"manifestDigest","observedAt"].map(k=>[k,c[k]]));
  return signReceipt(admit(envelope,expected,attestation),attestation)
 }
 async function currentJointFinal(slot,revision,manifestDigest){
  requireOutside();need(integer(slot,1,5200)&&integer(revision,1,Number.MAX_SAFE_INTEGER)&&typeof manifestDigest==="string"&&/^[a-f0-9]{64}$/.test(manifestDigest),"BAD_REVISION");
  const attestation=await observe(slot);
  const r=tx(true,()=>{
   const now=time(),c=checkObservation(attestation,now),stored=latest(slot);
   need(stored&&stored.revision===revision&&stored.digest===manifestDigest,"STALE_REVISION");
   const result=checkedReceipt(stored,c);
   matchReceipt(checkObservation(attestation,time()),result);return result
  });
  return {receipt:r,attestation}
 }
 async function acknowledgeJointFinal(slot,revision,manifestDigest){
  const {receipt:r,attestation}=await currentJointFinal(slot,revision,manifestDigest);
  return signReceipt(r,attestation)
 }
 // Historical fact only: no observeFinal, latest-revision check or new
 // admission. The exact committed row is the only signing input. A historical
 // receipt may also recover a locally latest row superseded at CH004.
 function acknowledgeHistoricalFinalFixture(slot,revision,manifestDigest){
  requireOutside();need(joint&&issuer.signer&&typeof issuer.scope==="string","JOINT_SOURCE_REQUIRED");
  need(integer(slot,1,5200)&&integer(revision,1,Number.MAX_SAFE_INTEGER)&&typeof manifestDigest==="string"&&/^[a-f0-9]{64}$/.test(manifestDigest),"BAD_REVISION");
  const {r,now}=tx(true,()=>{
   const now=time(),stored=one("SELECT * FROM reward_final_manifest WHERE slot=? AND revision=?",slot,revision);
   need(stored&&stored.digest===manifestDigest,"HISTORICAL_MANIFEST_UNAVAILABLE");
   const r=receipt(stored);
   need(integer(r.sequence,0,Number.MAX_SAFE_INTEGER)&&/^[a-f0-9]{64}$/.test(r.sourceDigest)&&r.publicationEvent==="result:"+slot+":"+revision&&integer(r.rowCount,0,512)&&integer(r.eligible,0,r.rowCount)&&r.held===r.rowCount-r.eligible&&integer(r.created,1,now),"STORED_MANIFEST_CONFLICT");
   let rows,eligible;try{rows=JSON.parse(stored.rows_json);if(!Array.isArray(rows)||rows.length!==r.rowCount)throw Error("rows");eligible=validateFinalRows(issuer.scope,{...r,rows})}catch{need(false,"STORED_MANIFEST_CONFLICT")}
   need(eligible===r.eligible&&finalManifestDigest(issuer.scope,{...r,rows})===manifestDigest,"STORED_MANIFEST_CONFLICT");
   // Admission inserted the original event atomically with the manifest.
   // Refuse an orphan or altered committed time; no caller-provided receipt.
   need(one("SELECT 1 FROM reward_final_event WHERE slot=? AND revision=? AND created=? LIMIT 1",slot,revision,r.created),"STORED_MANIFEST_CONFLICT");
   return {r,now}
  });
  // Only the existing clock floor can change; sign after our own commit.
  // No source lookup, currentness token, account or economic write.
  return issuer.signer.staged(r,now)
 }
 return Object.freeze(joint?{admitFinalFixture:admitJointFinal,acknowledgeHistoricalFinalFixture,acknowledgeFinalFixture:acknowledgeJointFinal,currentFinalFixture:currentJointFinal,latestFinalFixture,readFinalFixture}:{admitFinalFixture,latestFinalFixture,readFinalFixture});
}
module.exports=Object.freeze({FINAL_DDL,attachEntitlements});
