import {openSync,closeSync,writeFileSync,readFileSync,renameSync,unlinkSync,lstatSync,mkdirSync} from 'node:fs';
import {resolve,relative,join,sep} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {validateProfile,validateCandidate,dateWindow,eventId,calculate} from './model.mjs';
const statuses=['interested','maybe','pass'];
const ensure=(ok,message)=>{if(!ok)throw new Error(message);};
const isObject=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const nonempty=value=>typeof value==='string'&&value.trim().length>0;
function canonical(value){
 if(Array.isArray(value))return value.map(canonical);
 if(isObject(value))return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]));
 return value;
}
const serialized=value=>JSON.stringify(canonical(value));
const hash=value=>createHash('sha256').update(serialized(value)).digest('hex');
const same=(a,b)=>serialized(a)===serialized(b);
function id(value){ensure(typeof value==='string'&&/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value),'Invalid run/event ID');return value;}
function info(path){try{return lstatSync(path);}catch(error){if(error.code==='ENOENT')return null;throw error;}}
function assessment(value,candidate){
 ensure(isObject(value)&&statuses.includes(value.recommendation)&&nonempty(value.musicFit),'Invalid assessment recommendation/musicFit');
 for(const key of ['tradeoffs','uncertainties'])ensure(Array.isArray(value[key])&&value[key].every(nonempty),`Invalid assessment ${key}`);
 const sources=new Set(candidate.sources.map(source=>source.id));
 ensure(Array.isArray(value.sourceIds)&&value.sourceIds.every(source=>sources.has(source)),'Invalid assessment sourceIds');
}
function decision(value){ensure(isObject(value)&&statuses.includes(value.status)&&typeof value.feedback==='string','Explicit human decision required (interested/maybe/pass with feedback string)');}
export function createStore(root){
 root=resolve(root);ensure(info(root)?.isDirectory()&&!info(root).isSymbolicLink(),'Project root must be a directory without a symlink');
 function path(...parts){
  const target=resolve(root,...parts),rel=relative(root,target);ensure(rel!==''&&!rel.startsWith(`..${sep}`)&&rel!=='..'&&!rel.startsWith(sep),'Path outside project');
  let current=root;for(const part of rel.split(sep)){current=join(current,part);ensure(!info(current)?.isSymbolicLink(),`Refusing symlink: ${current}`);}return target;
 }
 function directory(...parts){const target=path(...parts);mkdirSync(target,{recursive:true});ensure(info(target).isDirectory(),'Expected data directory');return target;}
 function read(...parts){return JSON.parse(readFileSync(path(...parts),'utf8'));}
 function atomic(parts,value){
  const target=path(...parts),tmp=path(...parts.slice(0,-1),`${parts.at(-1)}.${randomUUID()}.tmp`);
  try{writeFileSync(tmp,JSON.stringify(value,null,2)+'\n',{flag:'wx'});path(...parts);renameSync(tmp,target);}finally{if(info(tmp))unlinkSync(tmp);}
 }
 function immutable(parts,value){
  const target=path(...parts);directory(...parts.slice(0,-1));
  if(info(target)){ensure(same(read(...parts),value),`Immutable evidence differs: ${target}`);return;}
  writeFileSync(target,JSON.stringify(value,null,2)+'\n',{flag:'wx'});
 }
 function active(){if(!info(path('.run-lock')))return null;return id(read('.run-lock').runId);}
 function release(runId){ensure(active()===runId,'Active run does not match');unlinkSync(path('.run-lock'));}
 function locked(action){
  let fd;try{fd=openSync(path('.command-lock'),'wx');}catch(error){if(error.code==='EEXIST')throw new Error('Command lock exists; another command may be active');throw error;}
  try{return action();}finally{closeSync(fd);unlinkSync(path('.command-lock'));}
 }
 const stageParts=runId=>['staging',`${id(runId)}.json`],runParts=runId=>['runs',`${id(runId)}.json`];
 const inputParts=(runId,event)=>['examples',`${id(runId)}-${id(event)}`,'input.json'];
 const outputParts=(runId,event)=>['examples',`${id(runId)}-${id(event)}`,'output.json'];
 function load(runId,requireActive=true){
  id(runId);if(requireActive)ensure(active()===runId,'Run is not active');const stage=read(...stageParts(runId)),manifest=read(...runParts(runId));
  ensure(stage.id===runId&&manifest.id===runId,'Run ID mismatch');
  ensure(same(stage.profileSnapshot,manifest.profileSnapshot)&&same(stage.dateRange,manifest.dateRange),'Staging profile/date range changed');
  ensure(Array.isArray(stage.candidates)&&Array.isArray(stage.searchLog),'Candidates and searchLog must be arrays');
  ensure(isObject(stage.assessments)&&isObject(stage.decisions),'Assessments and decisions must be objects');
  // The manifest owns phase; staging may contain the first half of an interrupted save.
  stage.phase=manifest.phase;return {stage,manifest};
 }
 const stagingHash=stage=>hash({profileSnapshot:stage.profileSnapshot,dateRange:stage.dateRange,candidates:stage.candidates,searchLog:stage.searchLog});
 function inputs(stage,manifest){
  ensure(manifest.ingestion&&stagingHash(stage)===manifest.ingestion.stagingHash,'Previously ingested staging content changed');
  return manifest.ingestion.eventIds.map(event=>{
   const input=read(...inputParts(stage.id,event));ensure(hash(input)===manifest.ingestion.inputHashes[event],'Immutable input hash changed');
   validateCandidate(input.candidate);validateProfile(input.profileSnapshot);const calculated=calculate(input.candidate,input.profileSnapshot,input.dateRange);
   ensure(input.eventId===event&&input.runId===stage.id&&same(calculated,input.calculated),'Immutable calculated input changed');return input;
  });
 }
 const records=items=>items.map(input=>({eventId:input.eventId,...input.calculated}));
 function saveState(stage,manifest){atomic(stageParts(stage.id),stage);atomic(runParts(stage.id),manifest);}
 const counts=()=>({candidates:0,uniqueCandidates:0,duplicates:0,savedInputs:0,savedOutputs:0});
 return {
  start(now=new Date()){
   return locked(()=>{
    ensure(active()===null,'Another run is active');const profileSnapshot=read('profile.json');validateProfile(profileSnapshot);
    const range=dateWindow(profileSnapshot,now),runId=`run-${randomUUID()}`;directory('staging');directory('runs');
    const stage={id:runId,phase:'discovering',profileSnapshot,dateRange:range,candidates:[],searchLog:[],records:[],assessments:{},decisions:{}};
    const manifest={id:runId,phase:'discovering',startedAt:now.toISOString(),profileSnapshot,dateRange:range,searchLog:[],warnings:[],counts:counts()};
    saveState(stage,manifest);writeFileSync(path('.run-lock'),JSON.stringify({runId})+'\n',{flag:'wx'});return stage;
   });
  },
  ingest(runId){
   return locked(()=>{
    const {stage,manifest}=load(runId);ensure(['discovering','awaiting-review','complete'].includes(manifest.phase),'Run cannot ingest in this phase');
    if(manifest.phase==='complete'){ensure(inputs(stage,manifest).length===0,'Run already completed');atomic(stageParts(runId),stage);release(runId);return stage;}
    if(manifest.phase==='awaiting-review'){const items=inputs(stage,manifest);stage.records=records(items);atomic(stageParts(runId),stage);return stage;}
    const unique=new Map(),warnings=[];
    for(const candidate of stage.candidates){validateCandidate(candidate);const event=eventId(candidate);if(unique.has(event))warnings.push(`Duplicate event ${event}; retained first candidate${same(unique.get(event),candidate)?'':' (conflicting discovery facts)'}`);else unique.set(event,candidate);}
    const payloads=[...unique].map(([event,candidate])=>({runId,eventId:event,profileSnapshot:manifest.profileSnapshot,dateRange:manifest.dateRange,candidate,calculated:calculate(candidate,manifest.profileSnapshot,manifest.dateRange)}));
    const ingestion={stagingHash:stagingHash(stage),eventIds:[...unique.keys()],inputHashes:Object.fromEntries(payloads.map(input=>[input.eventId,hash(input)]))};
    if(manifest.ingestion)ensure(same(manifest.ingestion,ingestion),'Partially ingested staging content changed');
    manifest.ingestion=ingestion;manifest.searchLog=stage.searchLog;manifest.warnings=warnings;
    Object.assign(manifest.counts,{candidates:stage.candidates.length,uniqueCandidates:unique.size,duplicates:stage.candidates.length-unique.size,savedInputs:0});atomic(runParts(runId),manifest);
    for(const input of payloads){immutable(inputParts(runId,input.eventId),input);manifest.counts.savedInputs++;atomic(runParts(runId),manifest);}
    stage.records=records(payloads);stage.phase=manifest.phase=payloads.length?'awaiting-review':'complete';saveState(stage,manifest);
    if(stage.phase==='complete')release(runId);return stage;
   });
  },
  review(runId){
   const {stage,manifest}=load(runId,false);ensure(['awaiting-review','complete'].includes(manifest.phase),'Run is not ready for review');const items=inputs(stage,manifest);stage.records=records(items);
   if(manifest.phase==='complete'){
    stage.assessments={};stage.decisions={};
    for(const input of items){const output=read(...outputParts(runId,input.eventId));ensure(output.inputHash===hash(input)&&output.eventId===input.eventId&&output.runId===runId,'Immutable output input hash/identity changed');assessment(output.assessment,input.candidate);decision(output.decision);stage.assessments[input.eventId]=output.assessment;stage.decisions[input.eventId]=output.decision;}
   }else for(const input of items)if(stage.assessments[input.eventId]!==undefined)assessment(stage.assessments[input.eventId],input.candidate);
   return {...stage,candidates:items.map(input=>input.candidate)};
  },
  decide(runId,event,status,feedback=''){
   return locked(()=>{
    id(event);const {stage,manifest}=load(runId);ensure(manifest.phase==='awaiting-review','Run is not awaiting review');const items=inputs(stage,manifest);
    ensure(items.some(input=>input.eventId===event),'Unknown event ID');const value={status,feedback};decision(value);stage.decisions[event]=value;stage.records=records(items);atomic(stageParts(runId),stage);return stage;
   });
  },
  finish(runId){
   return locked(()=>{
    const {stage,manifest}=load(runId);ensure(['awaiting-review','complete'].includes(manifest.phase),'Run is not awaiting review');const items=inputs(stage,manifest);
    for(const event of Object.keys(stage.assessments))ensure(items.some(input=>input.eventId===event),'Unknown assessment event ID');
    for(const event of Object.keys(stage.decisions))ensure(items.some(input=>input.eventId===event),'Unknown human decision event ID');
    const outputs=items.map(input=>{const event=input.eventId;assessment(stage.assessments[event],input.candidate);decision(stage.decisions[event]);return {runId,eventId:event,inputHash:hash(input),calculated:input.calculated,assessment:stage.assessments[event],decision:stage.decisions[event]};});
    manifest.counts.savedOutputs=0;
    for(const output of outputs){immutable(outputParts(runId,output.eventId),output);manifest.counts.savedOutputs++;atomic(runParts(runId),manifest);}
    stage.records=records(items);stage.phase=manifest.phase='complete';saveState(stage,manifest);release(runId);return stage;
   });
  },
  stop(runId,status,reason){
   return locked(()=>{
    ensure(['failed','cancelled'].includes(status),'Stop status must be failed or cancelled');ensure(nonempty(reason),'Stop reason is required');id(runId);ensure(active()===runId,'Run is not active');
    const stage=read(...stageParts(runId)),manifest=read(...runParts(runId));ensure(stage.id===runId&&manifest.id===runId,'Run ID mismatch');
    ensure(['discovering','awaiting-review',status].includes(manifest.phase),'Run is already terminal');
    if(!manifest.ingestion){
     if(Array.isArray(stage.searchLog))manifest.searchLog=stage.searchLog;
     if(Array.isArray(stage.candidates)){
      manifest.counts.candidates=stage.candidates.length;
      try{const unique=new Set(stage.candidates.map(eventId));manifest.counts.uniqueCandidates=unique.size;manifest.counts.duplicates=stage.candidates.length-unique.size;}
      catch{/* Invalid discovery facts must not prevent stopping the run. */}
     }
    }
    stage.phase=manifest.phase=status;manifest.reason=reason;saveState(stage,manifest);release(runId);return stage;
   });
  },
  status(){const runId=active();return {activeRun:runId,manifest:runId?read(...runParts(runId)):null};}
 };
}
