"use strict";

// RWD-007C: synthetic source projection only. No CH-004 binding, queries,
// real principal, key generation, transport, public identity or settlement.
const {createHash,createHmac}=require("node:crypto");
const {awardReference}=require("./assertions.js");
const ID=/^fixture-[a-z0-9-]{1,80}$/;
const PRINCIPAL=/^fixture-principal-[a-f0-9]{32}$/;
const CASE=/^fixture-case-[a-f0-9]{32}$/;
const HASH=/^[a-f0-9]{64}$/;
const integer=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
const valid=(v,re)=>typeof v==="string"&&re.test(v);
const exact=(x,ks)=>x!==null&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).length===ks.length&&ks.every(k=>Object.hasOwn(x,k));
function need(ok,code){if(!ok){const e=new Error(code);e.code=code;throw e}}
const digest=x=>createHash("sha256").update(JSON.stringify(x),"utf8").digest("hex");
function pseudonym(key,domain,scope,principal,slot){
 need(Buffer.isBuffer(key)&&key.length===32&&valid(scope,ID)&&valid(principal,PRINCIPAL),"PROJECTION_IDENTITY");
 return createHmac("sha256",key).update(JSON.stringify([domain,scope,principal,...(slot===undefined?[]:[slot])]),"utf8").digest("hex");
}
function rewardSubject(key,scope,principal){return "fixture-sub-"+pseudonym(key,"reward-subject-v1",scope,principal)}
function projectFixtureFinal(source,{scope,subjectKey,now}){
 need(valid(scope,ID)&&Buffer.isBuffer(subjectKey)&&subjectKey.length===32&&integer(now,1,Number.MAX_SAFE_INTEGER),"PROJECTION_CONFIG");
 need(exact(source,["challenge","final","week","publication","recipients"]),"SOURCE_SHAPE");
 const {challenge:c,final:f,week:w,publication:o,recipients}=source;
 need(exact(c,["slot","closes","record_hash","objective"])&&integer(c.slot,1,5200)&&integer(c.closes,1,now)&&valid(c.record_hash,HASH)&&["endurance","deep-run","portal-rush"].includes(c.objective),"SOURCE_NOT_READY");
 need(exact(f,["slot","revision","sequence","digest","scores","created"])&&f.slot===c.slot&&integer(f.revision,1,Number.MAX_SAFE_INTEGER)&&integer(f.sequence,0,Number.MAX_SAFE_INTEGER)&&integer(f.created,c.closes,now)&&valid(f.digest,HASH)&&Array.isArray(f.scores)&&f.scores.length<=512,"FINAL_SHAPE");
 need(exact(w,["latest","sequence","pending","reconciledSequence"])&&w.latest===f.revision&&w.sequence===f.sequence&&w.pending===0&&w.reconciledSequence===f.sequence,"SOURCE_NOT_READY");
 const publicationEvent="result:"+f.slot+":"+f.revision;
 need(exact(o,["event","kind","subject","revision","phase"])&&o.event===publicationEvent&&o.kind==="results"&&o.subject===String(f.slot)&&o.revision===String(f.revision)&&o.phase==="done","SOURCE_NOT_READY");
 // CH-004 latestFinal checks this exact source tuple (scores in stored order).
 need(f.digest===digest([f.slot,f.revision,f.sequence,c.record_hash,f.scores]),"SNAPSHOT_DRIFT");
 need(Array.isArray(recipients)&&recipients.length===f.scores.length,"RECIPIENT_COVERAGE");
 const byPrincipal=new Map();
 for(const r of recipients){
  need(exact(r,["p","case","state"])&&valid(r.p,PRINCIPAL)&&valid(r.case,CASE)&&["eligible","detached","erased","unresolved"].includes(r.state)&&!byPrincipal.has(r.p),"RECIPIENT_COVERAGE");
  byPrincipal.set(r.p,r);
 }
 const seenP=new Set(),seenC=new Set(),rows=[];let last=null,rank=0;
 for(const [i,r] of f.scores.entries()){
  need(exact(r,["p","case","rank","score","points"])&&valid(r.p,PRINCIPAL)&&valid(r.case,CASE)&&integer(r.score,c.objective==="deep-run"?1:0,999999999)&&!seenP.has(r.p)&&!seenC.has(r.case),"FINAL_ROW");
  if(last){
   const order=c.objective==="portal-rush"?last.score<=r.score:last.score>=r.score;
   need(order&&(last.score!==r.score||last.case<r.case),"FINAL_ORDER");
  }
  if(!last||last.score!==r.score)rank=i+1;
  const points=[0,100,75,60,45,35][rank]??(rank<=10?25:10);
  need(r.rank===rank&&r.points===points,"FINAL_RANK");
  const recipient=byPrincipal.get(r.p);
  need(recipient&&recipient.case===r.case,"RECIPIENT_COVERAGE");
  if(recipient.state==="eligible"){
   const subject=rewardSubject(subjectKey,scope,r.p);
   rows.push({kind:"eligible",rank,subject,awardRef:awardReference(scope,f.slot,subject)});
  }else{
   rows.push({kind:"held",rank,holdRef:"fixture-hold-"+pseudonym(subjectKey,"reward-hold-v1",scope,r.p,f.slot),reason:recipient.state.toUpperCase()});
  }
  seenP.add(r.p);seenC.add(r.case);last=r;
 }
 const projected={slot:f.slot,revision:f.revision,sequence:f.sequence,sourceDigest:f.digest,publicationEvent,rowCount:rows.length,rows};
 const manifestDigest=digest([1,scope,f.slot,f.revision,f.sequence,f.digest,publicationEvent,rows.length,rows]);
 const expected={slot:f.slot,revision:f.revision,sequence:f.sequence,sourceDigest:f.digest,publicationEvent,rowCount:rows.length,closed:true,reconciled:true,current:true,published:true,manifestDigest,observedAt:now};
 return {projected,expected};
}
module.exports=Object.freeze({projectFixtureFinal,rewardSubject});
