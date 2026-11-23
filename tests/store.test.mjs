import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,mkdirSync,existsSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createStore} from '../lib/store.mjs';
import {eventId} from '../lib/model.mjs';
import {profile,candidate} from './fixtures.mjs';
function setup(t){
 const root=mkdtempSync(join(tmpdir(),'ps5-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 writeFileSync(join(root,'profile.json'),JSON.stringify(profile()));
 const store=createStore(root),run=store.start(new Date('2026-11-10T17:00:00Z'));
 const stagePath=join(root,'staging',`${run.id}.json`),read=()=>JSON.parse(readFileSync(stagePath,'utf8'));
 const edit=fn=>{const stage=read();fn(stage);writeFileSync(stagePath,JSON.stringify(stage));};
 return {root,store,run,read,edit};
}
function assess(s,id,recommendation='interested'){s.assessments[id]={recommendation,musicFit:'Synthetic indie connection',tradeoffs:['Synthetic tradeoff'],uncertainties:[],sourceIds:['synthetic']};}
function ingest(f,candidates=[candidate()]){f.edit(s=>{s.candidates=candidates;s.searchLog=['Synthetic test search'];});return f.store.ingest(f.run.id);}
function evidence(f,id,name){return join(f.root,'examples',`${f.run.id}-${id}`,`${name}.json`);}
test('only one persistent run is active and traversal is rejected',t=>{
 const f=setup(t);assert.throws(()=>createStore(f.root).start(new Date()),/active/i);assert.throws(()=>f.store.ingest('../outside'),/id/i);
 f.store.stop(f.run.id,'cancelled','Test cleanup');assert.equal(f.store.status().activeRun,null);
});
test('command lock refuses overlap and is never silently cleared',t=>{
 const f=setup(t),lock=join(f.root,'.command-lock');writeFileSync(lock,'occupied');
 assert.throws(()=>f.store.stop(f.run.id,'cancelled','cleanup'),/lock/i);assert.equal(readFileSync(lock,'utf8'),'occupied');
});
test('batch validation happens before any input is saved',t=>{
 const f=setup(t),bad=candidate();bad.travel.minutes=-1;assert.throws(()=>ingest(f,[candidate(),bad]),/travel/i);
 assert.deepEqual(f.read().records,[]);assert.equal(f.store.status().activeRun,f.run.id);
});
test('ingestion deduplicates, snapshots profile, and calculates program facts',t=>{
 const f=setup(t);writeFileSync(join(f.root,'profile.json'),JSON.stringify({...profile(),maxOutingCost:1}));
 const result=ingest(f,[candidate(),candidate()]);assert.equal(result.phase,'awaiting-review');assert.equal(result.records.length,1);assert.equal(result.records[0].knownSubtotal,160);
 const input=JSON.parse(readFileSync(evidence(f,result.records[0].eventId,'input')));assert.equal(input.profileSnapshot.maxOutingCost,500);assert.deepEqual(input.calculated.violations,[]);
 const manifest=JSON.parse(readFileSync(join(f.root,'runs',`${f.run.id}.json`)));assert.equal(manifest.counts.duplicates,1);assert.equal(manifest.counts.savedInputs,1);assert.ok(manifest.warnings.length);
});
test('empty discovery completes with manifest and releases active run',t=>{
 const f=setup(t),result=ingest(f,[]);assert.equal(result.phase,'complete');assert.equal(f.store.status().activeRun,null);
 const manifest=JSON.parse(readFileSync(join(f.root,'runs',`${f.run.id}.json`)));assert.equal(manifest.counts.uniqueCandidates,0);
});
test('finish requires valid assessment and explicit separate human decision',t=>{
 const f=setup(t),id=ingest(f).records[0].eventId;assert.throws(()=>f.store.finish(f.run.id),/assessment/i);
 f.edit(s=>assess(s,id));assert.throws(()=>f.store.finish(f.run.id),/decision/i);
 const feedback='Maybe $HOME; $(touch nope) `literal` "quoted"';f.store.decide(f.run.id,id,'pass',feedback);
 assert.equal(f.store.finish(f.run.id).phase,'complete');assert.equal(f.store.status().activeRun,null);
 const saved=JSON.parse(readFileSync(evidence(f,id,'output')));assert.equal(saved.assessment.recommendation,'interested');assert.deepEqual(saved.decision,{status:'pass',feedback});assert.match(saved.inputHash,/^[a-f0-9]{64}$/);
});
test('malformed assessments and unknown source references cannot finalize',t=>{
 const f=setup(t),id=ingest(f).records[0].eventId;f.store.decide(f.run.id,id,'maybe','');
 for(const bad of [{recommendation:'yes'},{recommendation:'maybe',musicFit:'Fit',tradeoffs:[],uncertainties:[],sourceIds:['missing']}]){f.edit(s=>s.assessments[id]=bad);assert.throws(()=>f.store.finish(f.run.id),/assessment/i);}
 assert.equal(existsSync(evidence(f,id,'output')),false);
});
test('staging candidates cannot change and program facts are recomputed',t=>{
 const f=setup(t),id=ingest(f).records[0].eventId;f.edit(s=>{assess(s,id);s.records[0].knownSubtotal=0;});assert.equal(f.store.review(f.run.id).records[0].knownSubtotal,160);
 f.edit(s=>s.candidates[0].artist.value='Changed');assert.throws(()=>f.store.finish(f.run.id),/changed/i);
});
test('profile snapshot changes are refused',t=>{const f=setup(t);f.edit(s=>s.profileSnapshot.maxOutingCost=1);assert.throws(()=>ingest(f),/changed/i);});
test('conflicting immutable input is refused and matching partial saves resume',t=>{
 const f=setup(t),second=candidate();second.artist.value='Synthetic Second';f.edit(s=>s.candidates=[candidate(),second]);
 const secondPath=evidence(f,eventId(second),'input');mkdirSync(secondPath,{recursive:true});assert.throws(()=>f.store.ingest(f.run.id));
 const firstPath=evidence(f,eventId(candidate()),'input'),original=readFileSync(firstPath,'utf8');rmSync(secondPath,{recursive:true});
 const result=f.store.ingest(f.run.id);assert.equal(result.records.length,2);assert.equal(readFileSync(firstPath,'utf8'),original);
 writeFileSync(firstPath,'{}');assert.throws(()=>f.store.ingest(f.run.id),/immutable|hash|changed/i);
});
test('partial output writes resume and conflicting outputs are never overwritten',t=>{
 const f=setup(t),second=candidate();second.artist.value='Synthetic Second';const stage=ingest(f,[candidate(),second]);
 for(const {eventId:id} of stage.records){f.edit(s=>assess(s,id));f.store.decide(f.run.id,id,'maybe','Synthetic human');}
 const [a,b]=stage.records.map(r=>r.eventId),blocked=evidence(f,b,'output');mkdirSync(blocked);assert.throws(()=>f.store.finish(f.run.id));
 const original=readFileSync(evidence(f,a,'output'),'utf8');assert.equal(f.store.status().activeRun,f.run.id);rmSync(blocked,{recursive:true});
 writeFileSync(evidence(f,a,'output'),'{}');assert.throws(()=>f.store.finish(f.run.id),/immutable/i);assert.equal(readFileSync(evidence(f,a,'output'),'utf8'),'{}');
 writeFileSync(evidence(f,a,'output'),original);assert.equal(f.store.finish(f.run.id).phase,'complete');
});
test('symlinked data directories and files are refused',t=>{
 const f=setup(t),outside=mkdtempSync(join(tmpdir(),'ps5-outside-'));t.after(()=>rmSync(outside,{recursive:true,force:true}));
 symlinkSync(outside,join(f.root,'examples'));assert.throws(()=>ingest(f),/symlink/i);assert.equal(existsSync(join(outside,'input.json')),false);
 rmSync(join(f.root,'examples'));const stage=join(f.root,'staging',`${f.run.id}.json`);rmSync(stage);symlinkSync(join(f.root,'profile.json'),stage);assert.throws(()=>f.store.ingest(f.run.id),/symlink/i);
});

test('an interrupted phase update resumes using the durable manifest',t=>{
 const f=setup(t);f.edit(s=>s.candidates=[candidate()]);
 // The first file of the paired phase update may be saved before interruption.
 f.edit(s=>s.phase='awaiting-review');assert.equal(f.store.ingest(f.run.id).phase,'awaiting-review');
 const id=f.read().records[0].eventId;f.edit(s=>assess(s,id));f.store.decide(f.run.id,id,'maybe','');
 f.edit(s=>s.phase='complete');assert.equal(f.store.finish(f.run.id).phase,'complete');
});
test('terminal manifest with an unreleased active lock can finish releasing it',t=>{
 const f=setup(t),id=ingest(f).records[0].eventId;f.edit(s=>assess(s,id));f.store.decide(f.run.id,id,'maybe','');f.store.finish(f.run.id);
 writeFileSync(join(f.root,'.run-lock'),JSON.stringify({runId:f.run.id}));assert.equal(f.store.finish(f.run.id).phase,'complete');assert.equal(f.store.status().activeRun,null);
});

test('CLI uses its own project root, prints recommendations/evidence, and preserves literal feedback',async t=>{
 const {copyFileSync}=await import('node:fs'),{spawnSync}=await import('node:child_process');
 const f=setup(t);mkdirSync(join(f.root,'lib'));
 for(const file of ['concert.mjs','lib/store.mjs','lib/model.mjs'])copyFileSync(new URL(`../${file}`,import.meta.url),join(f.root,file));
 const cli=(...args)=>spawnSync(process.execPath,[join(f.root,'concert.mjs'),...args],{cwd:tmpdir(),encoding:'utf8'});
 assert.equal(JSON.parse(cli('status').stdout).activeRun,f.run.id);
 f.edit(s=>{const c=candidate();c.costs.fees={amount:null,currency:'USD',basis:'unknown',sourceIds:[],assumption:null,unknownReason:'Synthetic fees unpublished'};c.costs.transport.basis='estimate';s.candidates=[c];});
 assert.equal(cli('ingest',f.run.id).status,0);const id=f.read().records[0].eventId;f.edit(s=>assess(s,id));
 const review=cli('review',f.run.id);assert.equal(review.status,0);
 for(const pattern of [/Saturday/,/Synthetic Artist/,/Synthetic Hall/,/driving/,/60/,/140/,/fees.*unknown/i,/transport.*estimate/i,/interested/,/Synthetic indie connection/,/Synthetic tradeoff/,/https:\/\/example.com\/tickets/,/https:\/\/example.com\/synthetic/,/Synthetic fixture only/])assert.match(review.stdout,pattern);
 const feedback='Literal $(touch SHOULD-NOT-EXIST); $HOME `echo nope`';assert.equal(cli('decide',f.run.id,id,'pass',feedback).status,0);assert.equal(f.read().decisions[id].feedback,feedback);
 assert.equal(cli('finish',f.run.id).status,0);assert.equal(existsSync(join(tmpdir(),'SHOULD-NOT-EXIST')),false);
 const started=cli('start','--date','2026-11-10');assert.equal(started.status,0);const next=JSON.parse(started.stdout);assert.equal(next.dateRange.start,'2026-11-10');
 assert.equal(cli('stop',next.id,'cancelled','Synthetic test cleanup').status,0);
 for(const args of [['start','--date','2026-02-30'],['start','--date','nope'],['review','../outside'],['unknown'],['status','extra']]){const bad=cli(...args);assert.notEqual(bad.status,0);assert.match(bad.stderr,/error|usage/i);}
});

test('unrecognized assessment records are rejected rather than silently discarded',t=>{
 const f=setup(t),id=ingest(f).records[0].eventId;f.edit(s=>{assess(s,id);s.assessments['unknown-event']={recommendation:'made up'};});f.store.decide(f.run.id,id,'maybe','');
 assert.throws(()=>f.store.finish(f.run.id),/assessment/i);assert.equal(existsSync(evidence(f,id,'output')),false);
});
test('stop preserves partial counts and reason even when staging content needs correction',t=>{
 const f=setup(t),second=candidate();second.artist.value='Synthetic Second';f.edit(s=>s.candidates=[candidate(),second]);
 const blocked=evidence(f,eventId(second),'input');mkdirSync(blocked,{recursive:true});assert.throws(()=>f.store.ingest(f.run.id));
 f.edit(s=>s.profileSnapshot.maxOutingCost=-1);f.store.stop(f.run.id,'failed','Synthetic interrupted discovery');
 const manifest=JSON.parse(readFileSync(join(f.root,'runs',`${f.run.id}.json`)));assert.equal(manifest.phase,'failed');assert.equal(manifest.reason,'Synthetic interrupted discovery');assert.equal(manifest.counts.savedInputs,1);assert.equal(manifest.counts.savedOutputs,0);assert.equal(f.store.status().activeRun,null);
});

test('completed review reads saved decisions and assessments from immutable outputs',t=>{
 const f=setup(t),id=ingest(f).records[0].eventId;f.edit(s=>assess(s,id));f.store.decide(f.run.id,id,'pass','Original human words');f.store.finish(f.run.id);
 f.edit(s=>{s.assessments[id].recommendation='pass';s.decisions[id]={status:'interested',feedback:'Changed staging'};});
 const result=f.store.review(f.run.id);assert.equal(result.assessments[id].recommendation,'interested');assert.deepEqual(result.decisions[id],{status:'pass',feedback:'Original human words'});
});

test('stop records available discovery metadata before ingestion',t=>{
 const f=setup(t),searchLog=[{query:'Synthetic unfinished search',source:'https://example.com/synthetic'}];
 f.edit(s=>{s.candidates=[candidate(),candidate()];s.searchLog=searchLog;});
 f.store.stop(f.run.id,'failed','Synthetic search interrupted before ingestion');
 const manifest=JSON.parse(readFileSync(join(f.root,'runs',`${f.run.id}.json`)));
 assert.deepEqual(manifest.searchLog,searchLog);assert.deepEqual(manifest.counts,{candidates:2,uniqueCandidates:1,duplicates:1,savedInputs:0,savedOutputs:0});assert.equal(f.store.status().activeRun,null);
});
test('stop can cancel malformed discovery and preserves established ingestion metadata',t=>{
 const malformed=setup(t);malformed.edit(s=>{s.candidates=[null];s.searchLog='Malformed log';});
 malformed.store.stop(malformed.run.id,'cancelled','Synthetic malformed discovery');
 const cancelled=JSON.parse(readFileSync(join(malformed.root,'runs',`${malformed.run.id}.json`)));
 assert.equal(cancelled.counts.candidates,1);assert.deepEqual(cancelled.searchLog,[]);assert.equal(malformed.store.status().activeRun,null);
 const f=setup(t);ingest(f,[candidate(),candidate()]);const before=JSON.parse(readFileSync(join(f.root,'runs',`${f.run.id}.json`)));
 f.edit(s=>{s.candidates=[];s.searchLog=['Changed staging after ingestion'];});f.store.stop(f.run.id,'cancelled','Synthetic cancellation after ingestion');
 const stopped=JSON.parse(readFileSync(join(f.root,'runs',`${f.run.id}.json`)));
 assert.deepEqual(stopped.searchLog,before.searchLog);assert.deepEqual(stopped.counts,before.counts);assert.deepEqual(stopped.ingestion,before.ingestion);
});
