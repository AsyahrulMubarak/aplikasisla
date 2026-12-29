const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {test}=require('node:test'),{webcrypto}=require('node:crypto');
const root=path.resolve(__dirname,'..',process.env.TRACKING_SOURCE_DIR||'.');
const source=fs.readFileSync(path.join(root,'supabase/functions/sla-client-tracking/index.ts'),'utf8');
function harness(){
  const c=vm.createContext({console,URL,URLSearchParams,Request,Response,Uint8Array,TextEncoder,TextDecoder,AbortSignal,Date,crypto:webcrypto,
    createPdf:async()=>new TextEncoder().encode('%PDF-1.4\n'),fetch:async()=>{throw Error('Unexpected network call');},
    Deno:{env:{get:key=>({SUPABASE_URL:'https://project.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'server-secret',SUPABASE_ANON_KEY:'publishable',FONNTE_TOKEN:'provider-test'})[key]},serve(){}}});
  vm.runInContext(source.replace(/^import .*?;\r?$/mg,''),c);return c;
}
const ticket={id_tiket:'TKT-186',status:'Selesai',no_wa_klien:'081234567890',nama_customer:'Nama Pelanggan',klien_lokasi:'Nama Pelanggan - Kantor',
  teknisi:'Teknisi Satu, Teknisi Dua',cabang:'Kendari',link_pdf_ba:'storage:ba/TKT-186/11111111-1111-1111-1111-111111111111.pdf',
  jenis_pekerjaan:'Perbaikan',nilai_penjualan:800000,poin_performa:90,keterangan:'Internal',tanda_tangan:'private-signature'};
const request=body=>new Request('https://project.supabase.co/functions/v1/sla-client-tracking',{method:'POST',
  headers:{Origin:'https://aplikasisla.vercel.app','Content-Type':'application/json'},body:JSON.stringify(body)});
const trackingToken='11111111-1111-4111-8111-111111111111';
const verifiedClaim={trackId:ticket.id_tiket,trackingToken};
test('matching the stored WhatsApp number permits code delivery only',()=>{
  const c=harness();
  for(const key of ['081234567890','+62 812-3456-7890','006281234567890','81234567890'])assert.equal(c.phoneMatches(ticket,key),true);
  for(const key of ['Nama Pelanggan','Nama Pelanggan - Kantor','9999','x081234567890',''])assert.equal(c.phoneMatches(ticket,key),false);
});
test('a code is sent to the stored number and exchanged for a tracking session once',async()=>{
  const c=harness();
  let challenge,sentCode,sentCount=0;
  c.fetch=async(url,options)=>{
    assert.equal(url,'https://api.fonnte.com/send');
    assert.equal(options.body.get('target'),'6281234567890');
    sentCode=options.body.get('message').match(/\b(\d{6})\b/)[1];
    sentCount++;
    return Response.json({status:true});
  };
  c.rest=async(table,query,method,body)=>{
    if(table==='rpc/sla_consume_tracking_limit')return true;
    if(table==='tiket')return [ticket];
    if(table==='rpc/sla_issue_tracking_phone_code'){
      if(challenge)return false;
      challenge=body;
      return true;
    }
    if(table==='rpc/sla_verify_tracking_phone_code'){
      if(challenge?.p_code_hash!==body.p_code_hash||challenge.p_phone_hash!==body.p_phone_hash)return false;
      challenge.p_code_hash=null;
      return true;
    }
    assert.equal(table,'garansi');
    return [];
  };
  const ask=phone=>c.handle(request({action:'requestTrackingCode',trackId:ticket.id_tiket,phone}));
  const wrong=await ask('081111111111');
  assert.equal(sentCount,0);
  const right=await ask(ticket.no_wa_klien);
  assert.deepEqual(await right.json(),await wrong.json());
  await ask(ticket.no_wa_klien);
  assert.equal(sentCount,1);
  assert.match(challenge.p_code_hash,/^[a-f0-9]{64}$/);
  const verify=verificationCode=>c.handle(request({action:'trackTicketPublic',trackId:ticket.id_tiket,verificationCode}));
  assert.equal((await verify(sentCode==='111111'?'222222':'111111')).status,401);
  const result=await verify(sentCode);
  assert.equal(result.status,200);
  assert.match((await result.json()).trackingToken,/^[a-f0-9-]{36}$/);
  assert.equal((await verify(sentCode)).status,401);
});
test('public tracking returns a single verified ticket without internal data and preserves zero days',async()=>{
  const c=harness();let signs=0;
  c.rest=async table=>table.startsWith('rpc/')?true:table==='tiket'||table==='sla_tracking_phone_challenges'?[ticket]:[{id_garansi:'G-1',durasi_hari:0,status:'Habis (Tanpa Garansi)'}];
  c.signDocument=async()=>{signs++;return 'https://project.supabase.co/storage/v1/object/sign/example?token=test';};
  const result=await c.publicTracking(verifiedClaim,request({}));
  assert.equal(result.tickets.length,1);assert.equal(result.tickets[0].id_tiket,'TKT-186');assert.equal(result.garansi[0].durasi_hari,0);assert.equal(signs,0);
  assert.equal(result.tickets[0].dokumen_ba,'tersedia');
  assert.deepEqual(Array.from(result.tickets[0].riwayat_aktivitas),[]);
  for(const field of ['no_wa_klien','nama_customer','nilai_penjualan','poin_performa','keterangan','tanda_tangan','link_pdf_ba'])assert.equal(field in result.tickets[0],false);
});

test('verified tracking includes recent work notes and excludes internal ticket notes',async()=>{
  const c=harness();
  const history=[
    'Catatan internal lama',
    '[09/12/2026, 17.18] ➔ On Progress',
    '[10/12/2026, 12.57] ➔ On Progress\r\n mainboard sedang diperiksa\r\n pengujian dilanjutkan',
    '[2026-12-10 13:14:00] 🔄 PERGANTIAN TEKNISI\nDari: data serah terima',
    '[10/12/2026, 14.15] ➔ Pending\n alasan internal',
    '[10/12/2026, 15.15] ➔ Selesai\n Perangkat sudah diuji'
  ].join('\r\n\r\n');
  let select='';
  c.rest=async(table,query)=>{
    if(table.startsWith('rpc/'))return true;
    if(table==='tiket'){
      select=query;
      return [{...ticket,keterangan:history}];
    }
    return table==='sla_tracking_phone_challenges'?[{ticket_id:ticket.id_tiket}]:[];
  };
  const action='trackTicketPublic';
  assert.equal((await c.handle(request({action,trackId:ticket.id_tiket}))).status,401);
  const response=await c.handle(request({action,...verifiedClaim}));
  assert.equal(response.status,200);
  assert.match(new URLSearchParams(select).get('select'),/(^|,)keterangan(,|$)/);
  const [tracked]=(await response.json()).tickets;
  assert.deepEqual(tracked.riwayat_aktivitas,[
    {waktu:'10/12/2026, 15.15',status:'Selesai',catatan:'Perangkat sudah diuji'},
    {waktu:'10/12/2026, 14.15',status:'Pending',catatan:''},
    {waktu:'10/12/2026, 12.57',status:'On Progress',catatan:'mainboard sedang diperiksa\n pengujian dilanjutkan'},
    {waktu:'09/12/2026, 17.18',status:'On Progress',catatan:''}
  ]);
  assert.equal('keterangan' in tracked,false);
});

test('public document is signed on demand for a session bound to the current WhatsApp number',async()=>{
  const c=harness();
  let currentTicket=ticket,signs=0;
  c.fixtureTicket=ticket;
  const phoneHash=await vm.runInContext("trackingPhoneHash(fixtureTicket,'6281234567890')",c);
  const tokenHash=await c.sha(trackingToken);
  c.rest=async(table,query)=>{
    if(table.startsWith('rpc/'))return true;
    if(table==='tiket')return [currentTicket];
    if(table==='sla_tracking_phone_challenges'&&query.includes('session_phone_hash=eq.'+phoneHash)&&query.includes('session_hash=eq.'+tokenHash))return [ticket];
    return [];
  };
  c.signDocument=async()=>{signs++;return 'https://project.supabase.co/storage/v1/object/sign/sla-ticket-documents/example?token=sample';};
  const download=payload=>c.handle(request({action:'getPublicTicketDocument',trackId:ticket.id_tiket,...payload}));
  assert.equal((await download({trackKey:ticket.nama_customer,documentPhone:ticket.no_wa_klien})).status,401);
  assert.equal((await download({verificationCode:'111111'})).status,401);
  assert.equal(signs,0);
  assert.equal((await download({trackingToken})).status,200);
  currentTicket={...ticket,no_wa_klien:'081293456789'};
  assert.equal((await download({trackingToken})).status,401);
  assert.equal(signs,1);
});

test('verified Kendari tracking returns the public admin WhatsApp separately from the technician',async()=>{
  const c=harness();
  c.rest=async table=>{
    if(table==='rpc/sla_kontak_kepala_teknisi_tiket')return '6281111111111';
    if(table.startsWith('rpc/'))return true;
    return table==='tiket'||table==='sla_tracking_phone_challenges'?[ticket]:[];
  };
  const response=await c.handle(request({...verifiedClaim,action:'trackTicketPublic'}));
  assert.equal(response.status,200);
  const [result]=(await response.json()).tickets;
  assert.deepEqual(result.kontak_admin,{phone:'6285190682025',label:'Admin Alfacom'});
  assert.equal(result.kontak_kepala_teknisi,'6281111111111');
});
test('document storage failure leaves tracking status and branch contact available',async()=>{
  const c=harness();
  let branchContactAvailable=true;
  c.rest=async table=>{
    if(table==='rpc/sla_ops_branch_contact'){
      if(!branchContactAvailable)throw Error('Branch contact not configured');
      return '\nAdmin Raha\nhttps://wa.me/6281111111111';
    }
    if(table.startsWith('rpc/'))return true;
    return table==='tiket'||table==='sla_tracking_phone_challenges'?[{...ticket,cabang:'Raha'}]:[];
  };
  c.signDocument=async()=>{throw Object.assign(new Error('Storage temporarily unavailable'),{status:503});};
  const body=verifiedClaim;
  const doc=await c.handle(request({...body,action:'getPublicTicketDocument'}));
  assert.equal(doc.status,503);
  const tracking=await c.handle(request({...body,action:'trackTicketPublic'}));
  assert.equal(tracking.status,200);
  const [publicTicket]=(await tracking.json()).tickets;
  assert.equal(publicTicket.status,'Selesai');
  assert.deepEqual(publicTicket.kontak_admin,{phone:'6281111111111',label:'Admin Raha'});
  branchContactAvailable=false;
  const fallback=await c.handle(request({...body,action:'trackTicketPublic'}));
  assert.equal(fallback.status,200);
  assert.deepEqual((await fallback.json()).tickets[0].kontak_admin,{phone:'6285190682025',label:'Admin Alfacom'});
});
test('incorrect identity and missing ticket share a response and never sign documents',async()=>{
  const c=harness();let found=true,signs=0;
  c.rest=async table=>table==='rpc/sla_consume_tracking_limit'?true:table==='tiket'&&found?[ticket]:[];
  c.signDocument=async()=>{signs++;return '';};
  const body={action:'trackTicketPublic',trackId:'TKT-186',verificationCode:'111111'};
  const first=await c.handle(request(body));
  found=false;const second=await c.handle(request(body));
  assert.equal(first.status,401);assert.deepEqual(await first.json(),await second.json());assert.equal(signs,0);
});

test('verified public tracking includes item expiry and partial claim history without adding internal card fields',async()=>{
  const c=harness();let selected='';
  const warranty={id_garansi:'G-ITEM',status:'Aktif',item_garansi:[{id:'os',nama:'Instal ulang',status:'Diklaim (Hangus)',tanggal_habis:'2026-10-20T00:00:00Z'},{id:'ssd',nama:'SSD',status:'Aktif',tanggal_habis:'2027-01-01T00:00:00Z'}],riwayat_klaim_item:[{id_tiket:'TKT-KG-1',item_ids:['os'],waktu_klaim:'2026-10-15T00:00:00Z'}]};
  c.rest=async(table,query)=>{if(table.startsWith('rpc/'))return true;if(table==='tiket'||table==='sla_tracking_phone_challenges')return [ticket];selected=query;return [warranty];};
  c.signDocument=async()=>null;
  const result=await c.publicTracking(verifiedClaim,request({}));
  assert.equal(result.garansi[0].item_garansi[1].tanggal_habis,'2027-01-01T00:00:00Z');assert.equal(result.garansi[0].riwayat_klaim_item.length,1);
  assert.match(selected,/referensi_tiket_nota=eq.TKT-186&select=/);assert.match(selected,/item_garansi,riwayat_klaim_item/);assert.doesNotMatch(selected,/omzet|sales|admin_sla/);
});
test('rate limiting applies before a public ticket is read',async()=>{
  const c=harness();let reads=0;
  c.rest=async table=>{if(!table.startsWith('rpc/'))reads++;return false;};
  const response=await c.handle(request({action:'trackTicketPublic',...verifiedClaim}));
  assert.equal(response.status,429);assert.equal(reads,0);
});
test('unknown origins and unauthenticated document or migration actions are denied',async()=>{
  const c=harness();
  for(const action of ['getTicketDocument','createTicketDocument','migrateLegacyDocuments']){
    const response=await c.handle(request({action,idTiket:'TKT-186',user:{role:'direktur'}}));assert.equal(response.status,401);
  }
  const foreign=new Request('https://project.supabase.co',{method:'OPTIONS',headers:{Origin:'https://untrusted.test'}});
  assert.equal((await c.handle(foreign)).status,403);
});
test('a technician signed in as Sales cannot edit technician documents',async()=>{
  for(const role of ['sales','teknisi',null]){
    const c=harness();
    c.rest=async()=>[{auth_id:'actor',username:'tech',role:'teknisi',nama_asli:'Teknisi Satu',hak_akses_cabang:'Kendari'}];
    c.fetch=async url=>{
      if(url.endsWith('/auth/v1/user'))return Response.json({id:'actor',email:'tech@alfacom.local'});
      if(url.endsWith('/sla_assert_account_session'))return Response.json(true);
      if(url.endsWith('/sla_work_role_context'))return Response.json({dual:true,role});
      throw Error('Unexpected '+url);
    };
    const actor=c.authenticate(new Request('https://edge.test',{headers:{authorization:'Bearer one.two.three'}}));
    if(!role){await assert.rejects(actor,/Peran kerja/);continue;}
    assert.equal(c.canAccessTicket(await actor,ticket,true),role==='teknisi');
  }
});

test('document permissions use a trusted role, branch and assigned technician',()=>{
  const c=harness(),base={role:'admin',home:'kendari',hak_akses_cabang:'Kendari',nama_asli:'Teknisi Dua'};
  assert.equal(c.canAccessTicket(base,ticket,true),true);
  assert.equal(c.canAccessTicket({...base,role:'admin_raha',home:'raha',hak_akses_cabang:'Semua'},ticket),false);
  assert.equal(c.canAccessTicket({...base,role:'teknisi'},ticket,true),true);
  assert.equal(c.canAccessTicket({...base,role:'teknisi',nama_asli:'Teknisi'},ticket,true),false);
  assert.equal(c.canAccessTicket({...base,role:'sales'},ticket),true);
  assert.equal(c.canAccessTicket({...base,role:'sales'},ticket,true),false);
  assert.equal(c.canAccessTicket({...base,home:'raha'},ticket),false);
});

test('Logistik may read existing BA only in its stored branch and cannot create documents',()=>{
  const c=harness(),actor={role:'logistik',home:'kendari',hak_akses_cabang:'Kendari'};
  assert.equal(c.canAccessTicket(actor,ticket),true);
  assert.equal(c.canAccessTicket(actor,ticket,true),false);
  assert.equal(c.canAccessTicket({...actor,home:'raha',hak_akses_cabang:'Raha'},ticket),false);
  assert.equal(c.canAccessTicket({...actor,hak_akses_cabang:'Semua'},ticket),false);
});
test('document signing checks its ticket association, origin and 15 minute lifetime',async()=>{
  const c=harness();let payload;
  c.rest=async()=>[{object_path:ticket.link_pdf_ba.slice(8)}];
  c.fetch=async(url,options)=>{payload=JSON.parse(options.body);return Response.json({signedURL:'/object/sign/sla-ticket-documents/ba/TKT-186/document.pdf?token=test'});};
  assert.match(await c.signDocument(ticket),/^https:\/\/project\.supabase\.co\/storage\/v1\/object\/sign\//);assert.equal(payload.expiresIn,900);
  assert.equal(await c.signDocument({...ticket,link_pdf_ba:'storage:ba/TKT-999/111.pdf'}),'');
  c.rest=async()=>[];assert.equal(await c.signDocument(ticket),'');
});
test('legacy downloads reject arbitrary hosts and unsafe redirects',async()=>{
  const c=harness();
  for(const value of ['http://drive.google.com/file/d/123456789012/view','https://evil.test/file/d/123456789012','https://drive.google.com@127.0.0.1/file/d/123456789012']){
    assert.equal(c.driveId(value),'');
  }
  c.fetch=async()=>new Response(null,{status:302,headers:{Location:'http://127.0.0.1/private'}});
  await assert.rejects(c.downloadLegacy('https://drive.google.com/file/d/123456789012/view'),/Pengalihan dokumen tidak diizinkan/);
  c.fetch=async()=>new Response('<html>login</html>',{status:200});
  await assert.rejects(c.downloadLegacy('https://drive.google.com/file/d/123456789012/view'),/bukan dokumen PDF/);
});
test('confirmed stale document commit cleans its unused upload without replacing the pointer',async()=>{
  const c=harness();let removed=0;
  c.putPdf=async()=>{};c.cleanup=async()=>{removed++;};
  c.rest=async table=>{if(table==='sla_ticket_documents')return [];throw Object.assign(Error('Changed'),{databaseHttpStatus:400});};
  await assert.rejects(c.createTicketDocument({...ticket,link_pdf_ba:null},{role:'manager',home:'kendari',hak_akses_cabang:'Kendari',auth_id:'actor'}),/Changed/);
  assert.equal(removed,1);assert.equal(ticket.link_pdf_ba.startsWith('storage:'),true);
});
test('a timeout after commit does not delete a document that may already be referenced',async()=>{
  const c=harness();let removed=0;
  c.putPdf=async()=>{};c.cleanup=async()=>{removed++;};
  c.rest=async table=>{if(table==='sla_ticket_documents')return [];throw Error('Timeout');};
  await assert.rejects(c.createTicketDocument({...ticket,link_pdf_ba:null},{role:'manager',home:'kendari',hak_akses_cabang:'Kendari',auth_id:'actor'}),/Timeout/);
  assert.equal(removed,0);
});

test('save can return a committed BA without signing a download link',async()=>{
  const c=harness();
  const actor={role:'teknisi',home:'kendari',hak_akses_cabang:'Kendari',nama_asli:'Teknisi Satu',auth_id:'actor'};
  c.putPdf=async()=>{};
  c.signDocument=async()=>{throw Error('Signing failed');};
  c.rest=async(table,_query,_method,payload)=>{
    assert.equal(table,'rpc/sla_commit_ticket_document');
    assert.equal(payload.p_ticket,ticket.id_tiket);
    return {reference:'storage:'+payload.p_path};
  };
  const result=await c.createTicketDocument({...ticket,link_pdf_ba:null},actor,false);
  assert.equal(result.status,'sukses');
  assert.match(result.reference,/^storage:ba\/TKT-186\//);
  assert.equal('url' in result,false);
});

test('the save recovery endpoint confirms the latest BA only for a user who can read the ticket',async()=>{
  const c=harness();
  c.authenticate=async()=>({role:'teknisi',home:'kendari',hak_akses_cabang:'Kendari',nama_asli:'Teknisi Satu'});
  c.ticketById=async()=>ticket;
  c.signDocument=async()=>{throw Error('Signing must not run for a save check');};
  const current=await c.sha(JSON.stringify(c.snapshot(ticket)));
  let storedVersion=current;
  c.rest=async(table,query)=>{
    assert.equal(table,'sla_ticket_documents');
    return query.includes('source_version=eq.'+storedVersion)?[{object_path:ticket.link_pdf_ba.slice(8)}]:[];
  };
  const input={action:'getTicketDocument',idTiket:ticket.id_tiket,latestReferenceOnly:true};
  const confirmed=await c.handle(request(input));
  assert.equal(confirmed.status,200);
  assert.deepEqual(await confirmed.json(),{status:'sukses',reference:ticket.link_pdf_ba});
  storedVersion='different';
  assert.equal((await c.handle(request(input))).status,404);
  c.authenticate=async()=>({role:'teknisi',home:'kendari',hak_akses_cabang:'Kendari',nama_asli:'Teknisi Lain'});
  assert.equal((await c.handle(request(input))).status,403);
});

