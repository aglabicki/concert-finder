// Entirely synthetic data for automated tests, never submission evidence.
export function profile() {
  return {origin:'Ann Arbor, MI',timezone:'America/Detroit',travelMode:'driving',maxOneWayMinutes:120,maxOutingCost:500,currency:'USD',favorites:['Florence + the Machine','Mt. Joy','Lana Del Rey'],discoverNewArtists:true,dateRange:null};
}
export function candidate() {
  const fact = value => ({value,sourceIds:['synthetic'],unknownReason:null});
  const cost = amount => ({amount,currency:'USD',basis:'exact',sourceIds:['synthetic'],assumption:null,unknownReason:null});
  return {
    artist:fact('Synthetic Artist'),venue:fact('Synthetic Hall'),city:fact('Detroit, MI'),date:fact('2026-12-12'),showTime:fact('20:00'),doorsTime:fact('19:00'),timezone:fact('America/Detroit'),ticketUrl:fact('https://example.com/tickets'),availability:fact('available'),agePolicy:fact('All ages'),styleEvidence:fact('Synthetic indie rock description'),
    costs:{ticket:cost(100),fees:cost(20),transport:cost(30),parking:cost(10),lodging:cost(0)},
    travel:{minutes:60,mode:'driving',sourceIds:['synthetic'],assumption:null,unknownReason:null},
    sources:[{id:'synthetic',url:'https://example.com/synthetic',retrievedAt:'2026-11-10T12:00:00Z',excerpt:'Synthetic fixture only.'}]
  };
}
