import test from 'node:test';
import assert from 'node:assert/strict';
import {validateProfile,dateWindow,validateCandidate,eventId,calculate} from '../lib/model.mjs';
import {profile,candidate} from './fixtures.mjs';
const range={start:'2026-11-10',end:'2027-02-10'};
test('three calendar months clamp month end',()=>{
  assert.deepEqual(dateWindow(profile(),new Date('2026-11-30T17:00:00Z')),{start:'2026-11-30',end:'2027-02-28'});
});
test('window uses profile timezone and inclusive override',()=>{
  assert.deepEqual(dateWindow(profile(),new Date('2026-11-10T01:00:00Z')),{start:'2026-11-09',end:'2027-02-09'});
  const p=profile(); p.dateRange={start:'2026-12-12',end:'2026-12-12'};
  assert.deepEqual(dateWindow(p,new Date()),p.dateRange);
  assert.deepEqual(calculate(candidate(),p,p.dateRange).violations,[]);
});
test('unknown fees never become a complete total',()=>{
  const c=candidate(); c.costs.fees={amount:null,currency:'USD',basis:'unknown',sourceIds:[],assumption:null,unknownReason:'Not listed'};
  const r=calculate(c,profile(),range);
  assert.ok(r.missingCosts.includes('fees')); assert.equal(r.knownSubtotal,140);
});
test('invalid date and unsupported source fail',()=>{
  const c=candidate(); c.date.value='2026-02-30'; assert.throws(()=>validateCandidate(c),/date/i);
  c.date.value='2026-12-12'; c.date.sourceIds=['missing']; assert.throws(()=>validateCandidate(c),/source/i);
});
test('identity normalizes case and whitespace and separates performances',()=>{
  const a=candidate(),b=candidate(); b.artist.value='  SYNTHETIC   ARTIST ';
  assert.equal(eventId(a),eventId(b)); assert.match(eventId(a),/^[a-f0-9]{16}$/);
  b.date.value='2026-12-13'; assert.notEqual(eventId(a),eventId(b));
  b.date.value=a.date.value; b.showTime.value='21:00'; assert.notEqual(eventId(a),eventId(b));
  b.showTime={value:null,sourceIds:[],unknownReason:'Not listed'}; assert.notEqual(eventId(a),eventId(b));
});
test('invalid profile fields and timezone are rejected',()=>{
  for(const [key,value] of [['timezone','Invalid/Zone'],['maxOneWayMinutes',-1],['maxOutingCost',Infinity],['discoverNewArtists','yes'],['favorites',[null]],['origin',''],['currency','dollars'],['travelMode',null]]){
    assert.throws(()=>validateProfile({...profile(),[key]:value}),new RegExp(key,'i'));
  }
  assert.throws(()=>validateProfile({...profile(),dateRange:{start:'2026-02-30',end:'2026-12-12'}}),/date/i);
  assert.throws(()=>validateProfile({...profile(),dateRange:{start:'2027-01-01',end:'2026-12-12'}}),/range/i);
});
test('reject negative, nonfinite and nonnumeric amounts and travel',()=>{
  for(const value of [-1,Infinity,NaN,'20']){
    const c=candidate(); c.costs.ticket.amount=value; assert.throws(()=>validateCandidate(c),/ticket|amount/i);
    const d=candidate(); d.travel.minutes=value; assert.throws(()=>validateCandidate(d),/travel/i);
  }
});
test('required costs and evidence cannot be omitted',()=>{
  const c=candidate(); delete c.costs.fees; assert.throws(()=>validateCandidate(c),/fees/i);
  for(const amount of [0,10]){
    const d=candidate(); d.costs.parking.amount=amount; d.costs.parking.sourceIds=[];
    assert.throws(()=>validateCandidate(d),/evidence|source|assumption/i);
    d.costs.parking.assumption='Synthetic explicit assumption'; assert.doesNotThrow(()=>validateCandidate(d));
  }
});
test('reject malformed fact values and evidence sources',()=>{
  for(const change of [c=>c.artist.value=null,c=>c.artist.sourceIds=[],c=>c.showTime.value='25:00',c=>c.ticketUrl.value='javascript:alert(1)',c=>c.timezone.value='Bad/Zone',c=>c.city.value=42,c=>c.availability.value=false,c=>c.sources[0].url='file:///tmp/x',c=>c.sources[0].retrievedAt='yesterday',c=>c.sources.push({...c.sources[0]}),c=>c.costs.fees.basis='free',c=>c.travel.sourceIds=['missing']]){
    const c=candidate(); change(c); assert.throws(()=>validateCandidate(c));
  }
});
test('unknown optional facts and travel remain explicit',()=>{
  const c=candidate(); c.showTime={value:null,sourceIds:[],unknownReason:'Not listed'};
  c.travel={minutes:null,mode:'driving',sourceIds:[],assumption:null,unknownReason:'No route available'};
  const r=calculate(c,profile(),range); assert.deepEqual(r.violations,[]); assert.match(r.uncertainties.join(' '),/travel|route/i);
});
test('foreign currency needs conversion and is excluded from subtotal',()=>{
  const c=candidate(); c.costs.ticket.currency='CAD'; const r=calculate(c,profile(),range);
  assert.equal(r.knownSubtotal,60); assert.ok(r.missingCosts.includes('ticket')); assert.match(r.uncertainties.join(' '),/conversion/i);
});
test('mode mismatch does not claim travel-limit violation',()=>{
  const c=candidate(); c.travel.minutes=200; c.travel.mode='transit'; const r=calculate(c,profile(),range);
  assert.deepEqual(r.violations,[]); assert.match(r.uncertainties.join(' '),/mode|transit/i);
});
test('supported travel, sold-out, and date violations are explicit',()=>{
  const c=candidate(); c.travel.minutes=121; c.availability.value='sold-out'; c.date.value='2027-02-11';
  const r=calculate(c,profile(),range); assert.match(r.violations.join(' '),/travel/i); assert.match(r.violations.join(' '),/sold.out/i); assert.match(r.violations.join(' '),/date/i);
  c.travel.minutes=120; c.availability.value='available'; c.date.value=range.end; assert.deepEqual(calculate(c,profile(),range).violations,[]);
  c.date.value=range.start; assert.deepEqual(calculate(c,profile(),range).violations,[]);
});
test('exact and lower-bound budget overages violate; estimates warn',()=>{
  for(const basis of ['exact','lower-bound','estimate']){
    const c=candidate(); c.costs.ticket.amount=501; c.costs.ticket.basis=basis;
    const r=calculate(c,profile(),range);
    assert.equal(r.knownSubtotal,561);
    if(basis==='estimate'){assert.deepEqual(r.violations,[]);assert.ok(r.estimatedCosts.includes('ticket'));assert.match(r.uncertainties.join(' '),/budget/i);}
    else assert.match(r.violations.join(' '),/budget/i);
    if(basis==='lower-bound')assert.match(r.uncertainties.join(' '),/lower.bound/i);
  }
});
test('cent arithmetic, weekday, and budget equality',()=>{
  const c=candidate(); c.costs.ticket.amount=439.9; c.costs.fees.amount=20.1;
  const r=calculate(c,profile(),range); assert.equal(r.knownSubtotal,500); assert.equal(r.weekday,'Saturday'); assert.deepEqual(r.violations,[]);
});
test('negated and historical sold-out descriptions remain uncertain',()=>{
  for(const value of ['Not sold out','Previously sold out; tickets available again','Check ticket page for availability']){
    const c=candidate(); c.availability.value=value;
    const r=calculate(c,profile(),range);
    assert.deepEqual(r.violations,[]);
    assert.ok(r.uncertainties.some(message=>message.includes(value)));
  }
});
test('only exact canonical sold-out statuses cause availability violations',()=>{
  for(const value of ['sold-out','sold out','soldout','  SOLD OUT  ']){
    const c=candidate(); c.availability.value=value;
    assert.match(calculate(c,profile(),range).violations.join(' '),/sold out/i);
  }
});
