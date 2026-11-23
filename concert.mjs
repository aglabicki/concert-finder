#!/usr/bin/env node
import {fileURLToPath} from 'node:url';
import {createStore} from './lib/store.mjs';

const usage=`Usage: node concert.mjs start [--date YYYY-MM-DD]
       node concert.mjs status
       node concert.mjs ingest|review|finish RUN_ID
       node concert.mjs decide RUN_ID EVENT_ID interested|maybe|pass "Human feedback"
       node concert.mjs stop RUN_ID failed|cancelled "Reason"`;
function reviewText(run){
 const lines=[`Run ${run.id} (${run.phase}) — ${run.records.length} concert(s)`];
 for(let i=0;i<run.records.length;i++){
  const record=run.records[i],c=run.candidates[i],a=run.assessments[record.eventId],d=run.decisions[record.eventId];
  lines.push('',`${record.eventId}: ${c.artist.value}`,`${c.date.value} (${record.weekday}) — ${c.venue.value}, ${c.city.value??'City unknown'}`,
   `Show: ${c.showTime.value??c.showTime.unknownReason}; timezone: ${c.timezone.value}`,
   `Travel: ${c.travel.mode}, ${c.travel.minutes===null?`unknown (${c.travel.unknownReason})`:`${c.travel.minutes} minutes each way`}`,
   `Known subtotal: ${run.profileSnapshot.currency} ${record.knownSubtotal.toFixed(2)} per person`);
  for(const [name,cost] of Object.entries(c.costs))lines.push(`  ${name}: ${cost.amount===null?`unknown (${cost.unknownReason})`:`${cost.currency} ${cost.amount.toFixed(2)} (${cost.basis})`}${cost.assumption?`; assumption: ${cost.assumption}`:''}`);
  for(const violation of record.violations)lines.push(`Constraint: ${violation}`);
  for(const uncertainty of record.uncertainties)lines.push(`Uncertainty: ${uncertainty}`);
  lines.push(`Agent recommendation: ${a?.recommendation??'awaiting assessment'}`);
  if(a){lines.push(`Music fit: ${a.musicFit}`);for(const reason of a.tradeoffs)lines.push(`Tradeoff: ${reason}`);for(const uncertainty of a.uncertainties)lines.push(`Agent uncertainty: ${uncertainty}`);lines.push(`Assessment sources: ${a.sourceIds.join(', ')||'none'}`);}
  lines.push(`Ticket: ${c.ticketUrl.value??`unknown (${c.ticketUrl.unknownReason})`}`,`Availability: ${c.availability.value??c.availability.unknownReason}`,`Age policy: ${c.agePolicy.value??c.agePolicy.unknownReason}`);
  for(const source of c.sources)lines.push(`Source ${source.id}: ${source.url} (retrieved ${source.retrievedAt})`, `  ${source.excerpt}`);
  lines.push(`Human decision: ${d?`${d.status}; feedback: ${d.feedback}`:'awaiting explicit decision'}`);
 }
 return lines.join('\n');
}
try{
 const [verb,...args]=process.argv.slice(2),store=createStore(fileURLToPath(new URL('.',import.meta.url)));
 let result;
 if(verb==='start'&&(args.length===0||(args.length===2&&args[0]==='--date'))){
  let now=new Date();
  if(args.length){
   const date=args[1];if(!/^\d{4}-\d{2}-\d{2}$/.test(date))throw new Error('Invalid --date; expected YYYY-MM-DD');
   now=new Date(`${date}T12:00:00`);
   if(!Number.isFinite(now.getTime())||`${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`!==date)throw new Error('Invalid --date');
  }
  result=store.start(now);
 }else if(verb==='status'&&args.length===0)result=store.status();
 else if(['ingest','review','finish'].includes(verb)&&args.length===1)result=store[verb](args[0]);
 else if(verb==='decide'&&args.length===4)result=store.decide(...args);
 else if(verb==='stop'&&args.length===3)result=store.stop(...args);
 else throw new Error(usage);
 process.stdout.write((verb==='review'?reviewText(result):JSON.stringify(result,null,2))+'\n');
}catch(error){process.stderr.write(`Error: ${error.message}\n`);process.exitCode=1;}
