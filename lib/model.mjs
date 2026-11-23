import {createHash} from 'node:crypto';

const costNames=['ticket','fees','transport','parking','lodging'];
const factNames=['artist','venue','city','date','showTime','doorsTime','timezone','ticketUrl','availability','agePolicy','styleEvidence'];
const essential=new Set(['artist','venue','date','timezone']);
function requireThat(condition,message){if(!condition)throw new Error(message);}
function text(value,label){requireThat(typeof value==='string'&&value.trim().length>0,`${label} must be a nonempty string`);}
function object(value,label){requireThat(value!==null&&typeof value==='object'&&!Array.isArray(value),`${label} must be an object`);}
function nonnegative(value,label){requireThat(typeof value==='number'&&Number.isFinite(value)&&value>=0,`${label} must be a finite nonnegative number`);}
function currency(value,label){requireThat(typeof value==='string'&&/^[A-Z]{3}$/.test(value),`${label} must be a three-letter currency`);}
function timezone(value,label){text(value,label);try{new Intl.DateTimeFormat('en',{timeZone:value});}catch{throw new Error(`${label} must be a valid timezone`);}}
function civilDate(value,label){
  requireThat(typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value),`${label} must be an ISO civil date`);
  const date=new Date(`${value}T12:00:00Z`);
  requireThat(Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value,`${label} is not a valid date`);
}
function dateRange(range){object(range,'dateRange');civilDate(range.start,'dateRange.start');civilDate(range.end,'dateRange.end');requireThat(range.start<=range.end,'dateRange must start before or on its end');}
function url(value,label){
  text(value,label);let parsed;try{parsed=new URL(value);}catch{throw new Error(`${label} must be an HTTP/HTTPS URL`);}
  requireThat(['https:','http:'].includes(parsed.protocol),`${label} must be an HTTP/HTTPS URL`);
}
function references(ids,sources,label){
  requireThat(Array.isArray(ids),`${label}.sourceIds must be an array`);
  for(const id of ids)requireThat(typeof id==='string'&&sources.has(id),`${label} has an invalid source reference: ${id}`);
}
function nullableText(value,label){if(value!==null)text(value,label);}
function evidence(record,sources,label){
  references(record.sourceIds,sources,label);nullableText(record.assumption,`${label}.assumption`);
  nullableText(record.unknownReason,`${label}.unknownReason`);
}

export function validateProfile(profile){
  object(profile,'profile');text(profile.origin,'origin');timezone(profile.timezone,'timezone');text(profile.travelMode,'travelMode');
  nonnegative(profile.maxOneWayMinutes,'maxOneWayMinutes');nonnegative(profile.maxOutingCost,'maxOutingCost');currency(profile.currency,'currency');
  requireThat(Array.isArray(profile.favorites),'favorites must be an array');for(const favorite of profile.favorites)text(favorite,'favorites');
  requireThat(typeof profile.discoverNewArtists==='boolean','discoverNewArtists must be boolean');
  if(profile.dateRange!==null)dateRange(profile.dateRange);
}

export function dateWindow(profile,now){
  validateProfile(profile);
  if(profile.dateRange!==null)return {...profile.dateRange};
  requireThat(now instanceof Date&&Number.isFinite(now.getTime()),'now must be a valid Date');
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:profile.timezone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now).map(p=>[p.type,p.value]));
  const start=`${parts.year}-${parts.month}-${parts.day}`;
  const year=Number(parts.year),monthIndex=Number(parts.month)-1,day=Number(parts.day);
  const end=new Date(Date.UTC(year,monthIndex+3,1));
  const lastDay=new Date(Date.UTC(end.getUTCFullYear(),end.getUTCMonth()+1,0)).getUTCDate();
  end.setUTCDate(Math.min(day,lastDay));
  return {start,end:end.toISOString().slice(0,10)};
}

export function validateCandidate(candidate){
  object(candidate,'candidate');requireThat(Array.isArray(candidate.sources),'sources must be an array');
  const sources=new Set();
  for(const source of candidate.sources){
    object(source,'source');text(source.id,'source.id');requireThat(!sources.has(source.id),'duplicate source id');sources.add(source.id);
    url(source.url,'source.url');text(source.excerpt,'source.excerpt');
    requireThat(typeof source.retrievedAt==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(source.retrievedAt)&&Number.isFinite(Date.parse(source.retrievedAt)),'source.retrievedAt must be an ISO timestamp');
    civilDate(source.retrievedAt.slice(0,10),'source.retrievedAt date');
  }
  for(const name of factNames){
    const fact=candidate[name];object(fact,name);references(fact.sourceIds,sources,name);
    if(fact.value===null){requireThat(!essential.has(name),`${name} must be known and sourced`);text(fact.unknownReason,`${name}.unknownReason`);requireThat(fact.sourceIds.length===0,`${name} unknown value cannot claim supporting sources`);}
    else{
      text(fact.value,`${name}.value`);requireThat(fact.unknownReason===null,`${name} known value must have null unknownReason`);
      requireThat(fact.sourceIds.length>0,`${name} requires source evidence`);
      if(name==='date')civilDate(fact.value,'date');
      if(name==='timezone')timezone(fact.value,'timezone');
      if(name==='ticketUrl')url(fact.value,'ticketUrl');
      if(name==='showTime'||name==='doorsTime')requireThat(/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(fact.value),`${name} must be HH:mm`);
    }
  }
  object(candidate.costs,'costs');
  for(const name of costNames){
    const cost=candidate.costs[name];object(cost,`costs.${name}`);currency(cost.currency,`${name}.currency`);evidence(cost,sources,name);
    requireThat(['exact','estimate','lower-bound','unknown'].includes(cost.basis),`${name}.basis is invalid`);
    if(cost.amount===null){requireThat(cost.basis==='unknown',`${name} null amount must have unknown basis`);text(cost.unknownReason,`${name}.unknownReason`);}
    else{
      nonnegative(cost.amount,`${name}.amount`);requireThat(Number.isSafeInteger(Math.round(cost.amount*100)),`${name}.amount exceeds safe cents`);
      requireThat(cost.basis!=='unknown'&&cost.unknownReason===null,`${name} known amount must have a known basis and null unknownReason`);
      requireThat(cost.sourceIds.length>0||cost.assumption!==null,`${name} requires source evidence or an assumption`);
    }
  }
  const travel=candidate.travel;object(travel,'travel');text(travel.mode,'travel.mode');evidence(travel,sources,'travel');
  if(travel.minutes===null)text(travel.unknownReason,'travel.unknownReason');
  else{nonnegative(travel.minutes,'travel.minutes');requireThat(travel.unknownReason===null,'travel known minutes must have null unknownReason');requireThat(travel.sourceIds.length>0||travel.assumption!==null,'travel requires source evidence or an assumption');}
}

export function eventId(candidate){
  validateCandidate(candidate);
  const normalized=['artist','venue','date','showTime'].map(name=>candidate[name].value===null?'[unknown]':candidate[name].value.trim().replace(/\s+/g,' ').toLowerCase());
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex').slice(0,16);
}

export function calculate(candidate,profile,range){
  validateCandidate(candidate);validateProfile(profile);dateRange(range);
  const missingCosts=[],estimatedCosts=[],violations=[],uncertainties=[];
  let cents=0,verifiedCents=0;
  for(const name of costNames){
    const cost=candidate.costs[name];
    if(cost.amount===null){missingCosts.push(name);uncertainties.push(`${name}: ${cost.unknownReason}`);continue;}
    if(cost.currency!==profile.currency){missingCosts.push(name);uncertainties.push(`${name} needs currency conversion from ${cost.currency} to ${profile.currency}`);continue;}
    const amount=Math.round(cost.amount*100);cents+=amount;
    if(cost.basis==='estimate'){estimatedCosts.push(name);uncertainties.push(`${name} is an estimate${cost.assumption?`: ${cost.assumption}`:''}`);}
    else if(cost.sourceIds.length>0)verifiedCents+=amount;
    if(cost.basis==='lower-bound')uncertainties.push(`${name} is a lower bound; final cost may be higher`);
    if(cost.assumption!==null)uncertainties.push(`${name} assumes: ${cost.assumption}`);
  }
  requireThat(Number.isSafeInteger(cents),'cost subtotal exceeds safe cents');
  const budget=Math.round(profile.maxOutingCost*100);
  if(verifiedCents>budget)violations.push(`Known outing cost exceeds ${profile.currency} ${profile.maxOutingCost} budget`);
  else if(cents>budget)uncertainties.push(`Estimated or assumed outing subtotal exceeds ${profile.currency} ${profile.maxOutingCost} budget`);
  const travel=candidate.travel;
  if(travel.minutes===null)uncertainties.push(`Travel unknown: ${travel.unknownReason}`);
  else if(travel.mode!==profile.travelMode)uncertainties.push(`Travel mode ${travel.mode} does not match profile mode ${profile.travelMode}`);
  else if(travel.sourceIds.length===0)uncertainties.push(`Travel time assumes: ${travel.assumption}`);
  else if(travel.minutes>profile.maxOneWayMinutes)violations.push(`One-way travel exceeds ${profile.maxOneWayMinutes} minutes`);
  if(candidate.date.value<range.start||candidate.date.value>range.end)violations.push(`Event date is outside ${range.start} through ${range.end}`);
  const availability=candidate.availability.value?.trim().toLowerCase();
  if(/^(?:sold-out|sold out|soldout)$/.test(availability??''))violations.push('Event is sold out');
  else if(availability!==undefined&&availability!=='available')uncertainties.push(`Availability needs review: ${candidate.availability.value}`);
  for(const name of factNames)if(candidate[name].value===null)uncertainties.push(`${name}: ${candidate[name].unknownReason}`);
  const weekday=new Intl.DateTimeFormat('en-US',{timeZone:'UTC',weekday:'long'}).format(new Date(`${candidate.date.value}T12:00:00Z`));
  return {weekday,knownSubtotal:cents/100,missingCosts,estimatedCosts,violations,uncertainties};
}
