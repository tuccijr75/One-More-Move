"use strict";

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
function attachEntitlements({db,tx,issuer,time,requireThat,exact,integer}){
 const need=requireThat,one=(q,...v)=>db.prepare(q).get(...v),run=(q,...v)=>db.prepare(q).run(...v);
 const latest=slot=>one("SELECT * FROM reward_final_manifest WHERE slot=? ORDER BY revision DESC LIMIT 1",slot);
 const receipt=r=>({slot:r.slot,revision:r.revision,sequence:r.sequence,manifestDigest:r.digest,sourceDigest:r.source_digest,publicationEvent:r.publication_event,rowCount:r.row_count,eligible:r.eligible,held:r.held,created:r.created,status:"STAGED"});
 function admitFinalFixture(envelope,expected){
  need(exact(expected,[...expectedKeys,"manifestDigest","observedAt"])&&typeof expected.manifestDigest==="string"&&/^[a-f0-9]{64}$/.test(expected.manifestDigest),"SOURCE_ATTESTATION");
  return tx(true,()=>{
   const now=time();
   need(integer(expected.observedAt,1,now)&&now-expected.observedAt<=MAX_ATTESTATION_AGE,"SOURCE_ATTESTATION_STALE");
   // expected is an independent trusted fixture source observation, never
   // obtained from the signed envelope or a player request.
   const meta=Object.fromEntries(expectedKeys.map(k=>[k,expected[k]]));
   const r=issuer.verifier.verifyFinal(envelope,meta,now);
   need(r.manifestDigest===expected.manifestDigest,"PROJECTION_DRIFT");
   need(!one("SELECT 1 FROM reward_link_event WHERE event_id=?",r.eventId),"EVENT_CONFLICT");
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
   return receipt(latest(r.slot));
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
 return Object.freeze({admitFinalFixture,latestFinalFixture,readFinalFixture});
}
module.exports=Object.freeze({FINAL_DDL,attachEntitlements});
