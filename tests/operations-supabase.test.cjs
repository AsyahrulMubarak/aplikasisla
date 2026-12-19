const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto').webcrypto;
const dir=__dirname+'/../supabase/functions/sla-operations/';
const rules=fs.readFileSync(dir+'reminders.ts','utf8').replaceAll('export ','');
function ruleContext(){const c=vm.createContext({Date,Set,Map,crypto,TextEncoder});vm.runInContext(rules,c);return c;}
const user=(role='teknisi',branch='Kendari')=>({username:'fixture',nama_asli:'Teknisi Contoh',role,no_wa:'081234567890',cabang:branch,hak_akses_cabang:branch,account_active:true});
const ticket=(branch='Kendari')=>({id_tiket:'TKT-FIXTURE',status:'Menunggu',teknisi:'Teknisi Contoh',cabang:branch,waktu_lapor:'2026-10-19T08:00:00+08:00',waktu_penugasan:'2026-10-19T08:00:00+08:00',tenggat_respon:'2026-10-22T10:00:00+08:00',tenggat_waktu:'2026-10-22T11:00:00+08:00',no_wa_klien:'081234567899'});
test('work hours preserve both branches, prayer breaks, Sunday and exact boundaries',()=>{
 const c=ruleContext();assert.equal(c.workHours('2026-10-22T08:00:00+08:00','2026-10-22T20:00:00+08:00','Kendari'),6.5);assert.equal(c.workHours('2026-10-22T08:00:00+08:00','2026-10-22T20:00:00+08:00','Raha'),9.5);
 assert.equal(c.workHours('2026-10-25T08:00:00+08:00','2026-10-25T20:00:00+08:00','Raha'),0);assert.equal(c.workHours('2026-10-22T12:00:00+08:00','2026-10-22T13:30:00+08:00','Raha'),0);
 assert.equal(c.workHours('2026-10-22T09:45:00+08:00','2026-10-22T10:00:00+08:00','Kendari'),0.25);
});
test('ticket reminders operate for Kendari and Raha and suppress closed/pending/outsource/cancel',()=>{
 const c=ruleContext();for(const b of ['Kendari','Raha']){assert.equal(c.ticketReminders([ticket(b)],[user('teknisi',b)],[],new Date('2026-10-22T09:50:00+08:00')).length,2);for(const status of ['Pending','Outsource','Cancel'])assert.equal(c.ticketReminders([{...ticket(b),status}],[user('teknisi',b)],[],new Date('2026-10-22T09:50:00+08:00')).length,0);}
});
test('On Progress replacement technicians never receive a first-response alert even when response fields were reset',()=>{
 const c=ruleContext(),now=new Date('2026-10-22T09:50:00+08:00');
 for(const branch of ['Kendari','Raha']){
  const t={...ticket(branch),status:'On Progress',teknisi_sebelumnya:'Teknisi Lama',waktu_respon:null};
  const events=c.ticketReminders([t],[user('teknisi',branch)],[],now);
  assert.equal(events.some(e=>e.marker==='RESPON_WARNED'),false);assert.equal(events.some(e=>e.marker==='PENGERJAAN_WARNED'),true);
  for(const status of ['Menunggu','Claim Garansi'])assert.equal(c.ticketReminders([{...t,status}],[user('teknisi',branch)],[],now).some(e=>e.marker==='RESPON_WARNED'),true);
 }
});
test('response reminder stops after a response; old successful markers prevent repeats',()=>{
 const c=ruleContext(),t={...ticket(),waktu_respon:'2026-10-22T09:00:00+08:00',status_peringatan:'[PENGERJAAN_WARNED]'};
 assert.equal(c.ticketReminders([t],[user()],[],new Date('2026-10-22T09:50:00+08:00')).length,0);
});
test('technician reminders use remaining SLA seconds after closing while admin reminders keep branch hours',()=>{
 const c=ruleContext(),now=new Date('2026-10-22T17:20:00+08:00');
 const t={...ticket(),tenggat_respon:'2026-10-22T17:30:00+08:00',tenggat_waktu:'2026-10-22T19:00:00+08:00'};
 const unassigned={...t,id_tiket:'UNASSIGNED',teknisi:'-',waktu_lapor:'2026-10-10T08:00:00+08:00'};
 const clocks=new Map([[t.id_tiket,{sisa_respon_detik:600,sisa_pengerjaan_detik:6000}]]);
 assert.equal(c.ticketReminders([t,unassigned],[user(),user('admin')],[],now,clocks).length,2);
 assert.equal(c.ticketReminders([t],[user()],[],now,new Map()).length,0);
});
test('unassigned escalation reaches only active branch admins/managers',()=>{
 const c=ruleContext(),t={...ticket('Raha'),status:'Menunggu',teknisi:'-',waktu_lapor:'2026-10-10T08:00:00+08:00'};
 const users=[user('admin_raha','Raha'),{...user('manager','Kendari'),no_wa:'081234567891'}, {...user('manager','Raha'),no_wa:'081234567892'}];
 const events=c.ticketReminders([t],users,[],new Date('2026-10-22T09:00:00+08:00'));assert.equal(events.length,2);assert.equal(events[1].messages[0].phone,'6281234567892');
});
test('completed tickets need a note reminder only when no same-branch warranty exists',()=>{
 const c=ruleContext(),t={...ticket(),status:'Selesai',waktu_selesai:'2026-10-19T08:00:00+08:00'};assert.equal(c.ticketReminders([t],[user('admin')],[],new Date('2026-10-22T09:00:00+08:00')).length,1);assert.equal(c.ticketReminders([t],[user('admin')],[{referensi_tiket_nota:t.id_tiket,cabang:'Kendari'}],new Date('2026-10-22T09:00:00+08:00')).length,0);
});
const prospect={id_prospek:'PRP-FIXTURE',tanggal_input:'2026-10-19T10:00:00+08:00',status_prospek:'Tahap Penawaran',sales_penanggung_jawab:'Teknisi Contoh',cabang:'Raha'};
test('prospect reminders repeat every three calendar days and deduplicate each WITA date',()=>{
 const c=ruleContext(),now=new Date('2026-10-22T07:00:00+08:00');assert.equal(c.prospectReminders([prospect],[user('sales','Raha')],now).length,1);assert.equal(c.prospectReminders([{...prospect,waktu_peringatan_crm_terakhir:now.toISOString()}],[user()],now).length,0);assert.equal(c.prospectReminders([prospect],[user()],new Date('2026-10-23T07:00:00+08:00')).length,0);
});
test('prospect reminder respects new followup, valid legacy history and terminal statuses',()=>{
 const c=ruleContext();for(const status of ['Closing / Deal','Deal','Cancel','Batal','Tanpa Keterangan','On Progress','Proses Servis','Pending'])assert.equal(c.prospectReminders([{...prospect,status_prospek:status}],[user()],new Date('2026-10-22T07:00:00+08:00')).length,0);
 assert.equal(c.lastFollowUp({...prospect,riwayat_follow_up:'[21/10/2026] Hubungi pelanggan'}),'2026-10-20T16:00:00.000Z');assert.equal(c.lastFollowUp({...prospect,riwayat_follow_up:'[32/13/2026] Tidak valid'}),prospect.tanggal_input);
});
test('prospects expire at seven WITA calendar days, with reminders on days 3 and 6 and fresh followups restarting the clock',()=>{
 const c=ruleContext(),now=new Date('2026-10-22T00:00:00+08:00');
 const old={...prospect,tanggal_input:'2026-10-15T23:59:59+08:00'};
 const before=c.prospectReminders([old],[user()],new Date('2026-10-21T23:59:59+08:00'));assert.equal(before[0].kind,'prospect_reminder');assert.match(before[0].messages[0].message,/Sisa waktu: 1 hari/);
 const expired=c.prospectReminders([old],[],now);assert.equal(expired[0].kind,'prospect_expired');assert.equal(expired[0].messages.length,0);
 assert.match(c.prospectReminders([old],[user()],now)[0].messages[0].message,/7 HARI/);
 const refreshed={...old,waktu_follow_up_terakhir:'2026-10-21T15:00:00+08:00',riwayat_follow_up:'[01/10/2026] Riwayat lama'};
 assert.equal(c.lastFollowUp(refreshed),refreshed.waktu_follow_up_terakhir);assert.equal(c.prospectReminders([refreshed],[user()],now).length,0);
});
test('after-sales follows 7→5, 30→7 and 90–365→30 day rules and skips claimed/expired',async()=>{
 const c=ruleContext();for(const [duration,days]of [[7,5],[30,7],[90,30],[365,30]]){const now=new Date('2026-10-22T09:00:00+08:00'),t={...ticket('Raha'),status:'Selesai',waktu_selesai:new Date(now-days*86400000).toISOString()},w={id_garansi:'GRS-FIXTURE',referensi_tiket_nota:t.id_tiket,cabang:'Raha',durasi_hari:duration,status:'Aktif',barang_jasa:'SSD',tanggal_mulai:t.waktu_selesai,tanggal_habis:new Date(Date.parse(t.waktu_selesai)+duration*86400000).toISOString()};assert.equal((await c.warrantyReminders([w],[t],now)).length,1);for(const status of ['Diklaim','Habis','Hangus'])assert.equal((await c.warrantyReminders([{...w,status}],[t],now)).length,0);assert.equal((await c.warrantyReminders([{...w,follow_up_after_sales_terkirim:'HARI_'+days}],[t],now)).length,0);}
});
test('after-sales only accepts active warranties, including waiting cards with stale expiry dates',async()=>{
 const c=ruleContext(),now=new Date('2026-10-22T09:00:00+08:00');
 for(const branch of ['Kendari','Raha'])for(const [duration,days]of [[7,5],[30,7],[90,30],[365,30]]){
  const t={...ticket(branch),status:'Selesai',waktu_selesai:new Date(now-days*86400000).toISOString()};
  const w={id_garansi:'GRS-WAIT',referensi_tiket_nota:t.id_tiket,cabang:branch,durasi_hari:duration,barang_jasa:'SSD',tanggal_mulai:t.waktu_selesai,tanggal_habis:'2027-01-01T00:00:00Z'};
  for(const status of ['Masa Tunggu','Belum Diambil',' masa   tunggu ',null,'','Unknown','Diklaim (Hangus)','Habis (Expired)'])
   assert.equal((await c.warrantyReminders([{...w,status}],[t],now)).length,0,branch+' '+duration+' '+status);
  assert.equal((await c.warrantyReminders([{...w,status:' Aktif '}],[t],now)).length,1);
 }
});
test('storage reminders cover both branches at days 5 and 28 and expire at 31; prior GAS/Supabase sends suppress duplicates',()=>{
 const c=ruleContext(),now=new Date('2026-10-22T09:00:00+08:00');
 for(const branch of ['Kendari','Raha'])for(const age of [5,28,31]){
  const ready=new Date(now-age*86400000).toISOString(),t={...ticket(branch),status:'Selesai',waktu_selesai:ready},w={id_garansi:'GRS-FIXTURE',referensi_tiket_nota:t.id_tiket,cabang:branch,status:'Belum Diambil',waktu_siap_diambil:ready};
  const e=c.storageReminders([w],[t],[],now);assert.equal(e.length,1);assert.equal(e[0].kind,age===31?'storage_expired':'storage_reminder');
  if(age===5){assert.equal(c.storageReminders([w],[t],[{id_garansi:w.id_garansi,terkirim_pada:now.toISOString()}],now).length,0);assert.equal(c.storageReminders([{...w,riwayat_follow_up:'[PENITIPAN_H5:DIANTREKAN 21/10/2026]'}],[t],[],now).length,0);}
  if(age===28)assert.equal(c.storageReminders([{...w,riwayat_follow_up:'[PENITIPAN_H28:DIPROSES 21/10/2026]'}],[t],[],now).length,0);
  assert.equal(c.storageReminders([{...w,waktu_diambil:now.toISOString()}],[t],[],now).length,0);
 }
});
test('pickup reminder separates service notes and gives the last free pickup date in WITA',()=>{
 const c=ruleContext();
 const t={...ticket('Raha'),status:'Selesai',waktu_selesai:'2026-12-26T16:30:00Z',jenis_pekerjaan:'Cadangan'};
 const w={id_garansi:'GRS-FIXTURE',referensi_tiket_nota:t.id_tiket,cabang:'Raha',status:'Belum Diambil',barang_jasa:' Epson L3210#PENAMPUNGAN TINTA FULL +\nPENARIK KERTAS RUSAK '};
 for(const now of ['2027-01-01T09:00:00+08:00','2027-01-03T09:00:00+08:00']){
  const [event]=c.storageReminders([w],[t],[],new Date(now));
  assert.equal(event.key,'storage:Raha:GRS-FIXTURE:H5');
  const message=event.messages[0].message;
  assert.match(message,/^Assalamu'alaikum, Sahabat Alfacom\./);
  assert.match(message,/siap diambil di \*Alfacom Raha\*/);
  assert.match(message,/\*No\. tiket:\* TKT-FIXTURE\n\*Barang:\* Epson L3210\n\*Detail:\* PENAMPUNGAN TINTA FULL \+ PENARIK KERTAS RUSAK/);
  assert.match(message,/\*Batas pengambilan tanpa biaya:\* 3 Januari 2027 \(WITA\)\nMulai hari ke-8.*garansi servis hangus.*\*Rp1\.000 per hari\*/);
  assert.match(message,/https:\/\/aplikasisla\.vercel\.app\/\?track=TKT-FIXTURE/);
 }
 const [fallback]=c.storageReminders([{...w,barang_jasa:' # '}],[t],[],new Date('2027-01-01T09:00:00+08:00'));
 assert.match(fallback.messages[0].message,/\*Barang:\* Cadangan\n\n\*Batas pengambilan tanpa biaya:/);
 const item_garansi=[{durasi_hari:7},{durasi_hari:30}];
 const [mixed]=c.storageReminders([{...w,item_garansi}],[t],[],new Date('2027-01-01T09:00:00+08:00'));
 assert.match(mixed.messages[0].message,/hari ke-8.*tiap item.*berlaku penuh sejak barang diambil/);
 assert.doesNotMatch(mixed.messages[0].message,/garansi servis hangus/);
 assert.deepEqual(mixed.guard.expected.item_garansi,item_garansi);
 assert.equal(c.storageReminders([w],[t],[],new Date('2027-01-04T00:00:00+08:00')).length,0);
});
function harness(options={}){
 const calls=[];let handler;const state={outcome:options.state||'sent'};
 const RuntimeDate=options.now?class extends Date{constructor(...args){super(...(args.length?args:[options.now]));}static now(){return new Date(options.now).getTime();}}:Date;
 const context=vm.createContext({Date:RuntimeDate,Request,Response,AbortSignal,URL,URLSearchParams,TextEncoder,TextDecoder,Uint8Array,atob,crypto,console:{...console,error(){}},
 Deno:{env:{get:key=>({SUPABASE_URL:'https://db.test',SUPABASE_SERVICE_ROLE_KEY:'sb_secret_fixture',SUPABASE_ANON_KEY:'public_fixture',FONNTE_TOKEN:'fixture_provider'})[key]},serve:fn=>handler=fn},
 fetch:async(url,init={})=>{
  calls.push({url,...init});const p=init.body&&typeof init.body==='string'?JSON.parse(init.body):{};
  if(url.includes('/sla_ops_control?'))return Response.json([{enabled:true}]);
  if(url.endsWith('/rpc/sla_ops_snapshot'))return Response.json(options.snapshot);
  if(url.endsWith('/rpc/sla_ops_jam_tiket'))return Response.json((options.snapshot?.tickets||[])
   .map(t=>({id_tiket:t.id_tiket,sisa_respon_detik:600,sisa_pengerjaan_detik:3600})));
  if(url.endsWith('/rpc/sla_perbarui_penitipan'))return Response.json(0);
  if(url.endsWith('/auth/v1/user'))return Response.json({id:'auth-fixture'},{status:options.authStatus||200});
  if(url.endsWith('/rpc/sla_assert_account_session'))return Response.json(!options.revoked);
  if(url.endsWith('/rpc/sla_work_role_context'))return Response.json(options.workRole||{dual:false,role:options.role});
  if(url.includes('/users?')&&url.includes('role=eq.'))return Response.json(options.recipients||[]);
  if(url.includes('/users?'))return Response.json([user(options.role||'admin',options.branch||'Kendari')]);
  if(url.includes('/rest/v1/tiket?'))return Response.json(options.ticket?[options.ticket]:[]);
  if(url.endsWith('/rpc/sla_ops_recipient_allowed'))return Response.json(options.recipient!==false);
  if(url.endsWith('/rpc/sla_ops_enqueue'))return Response.json([{id:'event-fixture',state:'pending'}]);
  if(url.endsWith('/rpc/sla_sync_workspace_crm'))return options.crmDenied ? Response.json({message:'Denied'}, {status:404}) : Response.json({status:'sukses',mode:'diperbarui',data:{privateFixture:true}});
  if(url.endsWith('/rpc/sla_ops_invoice_reminder'))return Response.json(options.invoiceReminder||{state:'scheduled'});
  if(url.endsWith('/rpc/sla_ops_ticket_invoices')||url.endsWith('/rpc/sla_ops_change_ticket_invoice'))
   return Response.json(options.invoices||[]);
  if(url.endsWith('/rpc/sla_ops_record_invoice_payment'))return Response.json({currentBalance:500000});
  if(url.endsWith('/rpc/sla_ops_invoice_reminder_source'))return Response.json(options.invoiceSource||null);
  if(url.endsWith('/rpc/sla_ops_commit_invoice_document')){
   if(options.invoiceCommitError)return Response.json({message:'Data nota berubah.'},{status:400});
   return Response.json({url:options.invoiceLink,previousPath:options.previousInvoicePath});
  }
  if(url.includes('/sla_ops_current_invoice_documents?'))return Response.json(options.invoicePath?[{object_path:options.invoicePath,invoice_number:options.invoiceNumber}]:[]);
  if(url.includes('/storage/v1/object/sign/sla-invoice-private/')){
   return Response.json({signedURL:'/object/sign/sla-invoice-private/'+options.invoicePath+'?token=fixture'});
  }
  if(url.includes('/storage/v1/object/sla-invoice-private'))return Response.json({});
  if(url.endsWith('/rpc/sla_ops_invoice_followup'))return Response.json([]);
  if(url.endsWith('/rpc/sla_ops_lease'))return Response.json([{id:'event-fixture',lease:'lease-fixture',cabang:options.branch||'Kendari',phone:'6281234567890',message:'Fixture',kind:options.queueKind,guard:options.queueGuard||{}}]);
  if(url.endsWith('/rpc/sla_ops_guard_valid'))return Response.json(!options.obsolete);
  if(url.endsWith('/rpc/sla_ops_prepare_delivery'))return Response.json({allowed:!options.deferred&&!options.inactiveWarranty,obsolete:!!options.inactiveWarranty,message:options.preparedMessage||'Fixture'});
  if(url.endsWith('/rpc/sla_ops_prepare_invoice_delivery')){
   if(options.changedInvoice)state.outcome='obsolete';
   return Response.json({allowed:!options.changedInvoice,obsolete:!!options.changedInvoice,message:options.preparedMessage});
  }
  if(url==='https://api.fonnte.com/send'){if(options.timeout)throw Error('private provider failure');return Response.json({status:!options.rejected,id:['fixture-id']});}
  if(url.endsWith('/rpc/sla_ops_ack')){state.outcome=p.p_outcome;return Response.json(true);}
  if(url.includes('/sla_ops_outbox?'))return options.outboxUnavailable ? Response.json({}, {status:503}) :
   Response.json([{state:state.outcome==='retry'?'pending':state.outcome,phone:'6281234567890'}]);
  throw Error('Unexpected URL '+url);
 }});
 vm.runInContext(rules+'\n'+fs.readFileSync(dir+'index.ts','utf8').replace(/^import .*;\r?\n/m,''),context);
 return {calls,state,run:(p,headers={})=>handler(new Request('https://db.test/functions/v1/sla-operations',{method:'POST',headers:{Origin:'https://aplikasisla.vercel.app',Authorization:'Bearer fixture.jwt.token',...headers},body:JSON.stringify(p)}))};
}
const relay={action:'relayWA',nomorTujuan:'081234567890',pesan:'Fixture only',requestId:'fixture-request-123'};
test('active auth session is mandatory before any operation, including forged JWT identity',async()=>{
 const h=harness();assert.equal((await h.run(relay,{Authorization:''})).status,401);assert.equal(h.calls.length,0);
 for(const options of [{authStatus:401},{revoked:true}]){const h=harness(options);assert.equal((await h.run({...relay,user:{Role:'admin'}})).status,401);assert.equal(h.calls.some(c=>c.url.includes('sla_ops_enqueue')),false);}
});
test('branch and action authorization cannot be overridden by payload',async()=>{
 for(const [o,p]of [[{role:'teknisi'},{...relay,cabang:'Raha'}],[{role:'logistik'},relay],[{role:'sales'},{action:'syncCRM'}],[{role:'admin_raha',branch:'Raha'},{...relay,cabang:'Kendari'}]]){const h=harness(o);assert.equal((await h.run(p)).status,403);assert.equal(h.calls.some(c=>c.url.includes('sla_ops_enqueue')),false);}
});
test('operations uses active work role over the primary Sales profile', async () => {
 const work = {action:'syncCRM',cabang:'Kendari'};
 const sales = harness({role:'sales',workRole:{dual:true,role:'sales'}});
 assert.equal((await sales.run(work)).status,403);
 assert.equal((await sales.run({...relay,cabang:'Raha'})).status,403);
 const technician = harness({role:'sales',workRole:{dual:true,role:'teknisi'}});
 assert.equal((await technician.run({...work,cabang:'Raha'})).status,403);
 assert.equal((await technician.run({...relay,cabang:'Raha'})).status,403);
 assert.equal((await technician.run(work)).status,200);
 const secondarySales = harness({role:'teknisi',workRole:{dual:true,role:'sales'}});
 assert.equal((await secondarySales.run(work)).status,403);
 const primaryTech = harness({role:'teknisi',workRole:{dual:true,role:'teknisi'}});
 assert.equal((await primaryTech.run(work)).status,200);
});
test('sync CRM forwards authenticated provenance and only returns the result status',async()=>{
 const h=harness({role:'teknisi'});
 const result=await h.run({action:'syncCRM',sumberTransaksi:'Tiket Selesai',referensiTransaksi:'TKT-FIXTURE'});
 assert.equal(result.status,200);
 assert.deepEqual(await result.json(),{status:'sukses',mode:'diperbarui'});
 const request=h.calls.find(call=>call.url.endsWith('/rpc/sla_sync_workspace_crm'));
 assert.equal(request.headers.Authorization,'Bearer fixture.jwt.token');
 assert.equal(request.headers.apikey,'public_fixture');
 assert.deepEqual(JSON.parse(request.body),{p_branch:'Kendari',p_source:'Tiket Selesai',p_reference:'TKT-FIXTURE'});
 const forbidden=harness({role:'teknisi',crmDenied:true});
 assert.equal((await forbidden.run({action:'syncCRM',sumberTransaksi:'Tiket Selesai',referensiTransaksi:'TKT-FIXTURE'})).status,404);
});
test('technicians can notify a completed ticket only with the saved recipient and assigned account',async()=>{
 const technician=user('teknisi','Kendari');
 const ticket={id_tiket:'TKT-FIXTURE',cabang:'Kendari',status:'Selesai',teknisi:technician.nama_asli,no_wa_klien:'081234567890',waktu_selesai:'2026-11-28T02:40:00Z',jenis_pekerjaan:'Perbaikan'};
 const body={action:'ticketNotice',mode:'completedCustomer',idTiket:ticket.id_tiket};
 const h=harness({role:'teknisi',ticket});
 assert.equal((await h.run(relay)).status,403);
 const result=await h.run(body);
 assert.equal(result.status,200);
 assert.deepEqual(await result.json(),{status:'sukses',terkirim:['Pelanggan'],gagal:[]});
 const events=h.calls.filter(call=>call.url.endsWith('/rpc/sla_ops_enqueue'));
 assert.equal(events.length,1);
 const event=JSON.parse(events[0].body);
 assert.equal(event.p_messages[0].phone,'6281234567890');
 assert.match(event.p_messages[0].message,/PEKERJAAN SELESAI/);
 assert.equal(event.p_guard.expected.status,'Selesai');
 const unassigned=harness({role:'teknisi',ticket:{...ticket,teknisi:'Rekan lain'}});
 assert.equal((await unassigned.run(body)).status,403);
 assert.ok(!unassigned.calls.some(call=>call.url.endsWith('/rpc/sla_ops_enqueue')));
 const draft=harness({role:'teknisi',ticket:{...ticket,status:'Pending'}});
 assert.equal((await draft.run(body)).status,409);
});
test('invoice preview never sends and only the branch admin can dispatch the approved initial reminder',async()=>{
 const approval='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa:'+ 'b'.repeat(64);
 const deliveryKey='invoice-initial:'+approval.split(':')[0];
 const preparedMessage='Pengingat yang disetujui';
 const payload={action:'invoiceReminder',mode:'approve',idTiket:'TKT-001',cabang:'Raha',amount:250000,due:'2026-11-30',approval};
 for(const options of [{role:'sales',branch:'Raha'},{role:'admin',branch:'Kendari'}]){
  const h=harness(options);
  assert.equal((await h.run(payload)).status,403);
  assert.equal(h.calls.some(c=>c.url.includes('sla_ops_invoice_reminder')),false);
 }
 const preview=harness({role:'admin_raha',branch:'Raha',invoiceReminder:{message:preparedMessage,approval}});
 assert.deepEqual(await (await preview.run({...payload,mode:'preview'})).json(),{status:'sukses',message:preparedMessage,approval});
 assert.ok(!preview.calls.some(c=>c.url.includes('fonnte.com')||c.url.includes('sla_ops_lease')));

 const admin={role:'admin_raha',branch:'Raha',queueKind:'client_notification',
  queueGuard:{invoiceNumber:'PJ-1/1126',invoiceImmediate:true},preparedMessage};
 const h=harness({...admin,invoiceReminder:{state:'pending',deliveryKey}});
 assert.equal((await h.run({...payload,approval:null})).status,400);
 assert.equal((await h.run({...payload,due:'2026-02-31'})).status,400);
 const activation=await h.run({...payload,nomorTujuan:'081234567899',pesan:'Teks pengganti'});
 assert.equal(activation.status,200);
 assert.deepEqual(await activation.json(),{status:'sukses',state:'sent'});
 const calls=h.calls.filter(c=>c.url.endsWith('/rpc/sla_ops_invoice_reminder'));
 assert.equal(calls.length,1);
 assert.deepEqual(JSON.parse(calls[0].body),{
  p_mode:'approve',p_branch:'Raha',p_ticket:'TKT-001',p_actor:'fixture',p_amount:250000,p_due:'2026-11-30',p_approval:approval
 });
 const lease=h.calls.find(c=>c.url.endsWith('/rpc/sla_ops_lease'));
 assert.deepEqual(JSON.parse(lease.body),{p_key:deliveryKey,p_limit:1});
 assert.ok(h.calls.indexOf(lease)>h.calls.indexOf(calls[0]));
 const sent=h.calls.filter(c=>c.url==='https://api.fonnte.com/send');
 assert.equal(sent.length,1);
 assert.equal(sent[0].body.get('target'),'6281234567890');
 assert.equal(sent[0].body.get('message'),preparedMessage);

 const replay=harness({...admin,invoiceReminder:{state:'sent',deliveryKey}});
 assert.deepEqual(await (await replay.run(payload)).json(),{status:'sukses',state:'sent'});
 assert.ok(!replay.calls.some(c=>c.url.includes('fonnte.com')||c.url.includes('sla_ops_lease')));
 for(const [options,state] of [[{timeout:true},'uncertain'],[{rejected:true},'pending'],
  [{changedInvoice:true},'obsolete'],[{outboxUnavailable:true},'unavailable']]){
  const attempt=harness({...admin,...options,invoiceReminder:{state:'pending',deliveryKey}});
  assert.deepEqual(await (await attempt.run(payload)).json(),{status:'sukses',state});
  if(options.changedInvoice)assert.ok(!attempt.calls.some(c=>c.url.includes('fonnte.com')));
 }
});
test('ticket invoice management checks branch, role and the explicit invoice selector',async()=>{
 const payload={action:'ticketInvoices',idTiket:'TKT-MULTI',cabang:'Raha',invoiceNumber:' pj-b/1226 '};
 const manager=harness({role:'manager',branch:'Raha'});
 assert.equal((await manager.run({...payload,mode:'add'})).status,403);
 assert.equal((await manager.run({...payload,mode:'settle',cabang:'Kendari'})).status,403);
 assert.equal((await manager.run({...payload,mode:'settle',invoiceNumber:'PJ-A, PJ-B'})).status,400);
 assert.deepEqual(await (await manager.run({...payload,mode:'settle'})).json(),{status:'sukses',invoices:[],canManageReminders:false});
 const call=manager.calls.find(c=>c.url.endsWith('/rpc/sla_ops_change_ticket_invoice'));
 assert.deepEqual(JSON.parse(call.body),{p_branch:'Raha',p_ticket:'TKT-MULTI',p_mode:'settle',p_invoice:'PJ-B/1226'});
 const admin=harness({role:'admin_raha',branch:'Raha',invoices:[{invoiceNumber:'PJ-B/1226'}]});
 assert.deepEqual(await (await admin.run({...payload,mode:'list'})).json(),{
  status:'sukses',invoices:[{invoiceNumber:'PJ-B/1226'}],canManageReminders:true
 });
 const payment=await admin.run({...payload,action:'invoiceReminder',mode:'recordPayment',
  amount:250000,balanceBefore:750000,requestId:'897fcb85-7441-4bdc-8b14-e77f2b3c80b1'});
 assert.equal(payment.status,200);
 const record=admin.calls.find(c=>c.url.endsWith('/rpc/sla_ops_record_invoice_payment'));
 assert.equal(JSON.parse(record.body).p_invoice,'PJ-B/1226');
});
test('only a branch admin can attach an invoice and storage writes require the displayed recipient to match',async()=>{
 const source={invoiceNumber:'PJ-01/1226',phone:'6281234567890'};
 const link='https://aplikasisla.vercel.app/nota.html#0a54629c-23fe-4985-ae39-3077f8302b8a';
 const previous='dd1e326c-9c25-42a1-ba6c-ee49e671a725.jpg';
 const request={action:'invoiceReminder',mode:'upload',idTiket:'TKT-001',cabang:'Raha',
  ...source,file:'data:application/pdf;base64,JVBERi0xLjQK'};
 for(const [options,payload,expected] of [
  [{role:'teknisi',branch:'Raha'},request,403],
  [{role:'admin_raha',branch:'Raha'}, {...request,cabang:'Kendari'},403],
  [{role:'admin_raha',branch:'Raha'}, {...request,phone:'6281234567891'},400],
  [{role:'admin_raha',branch:'Raha'}, {...request,file:'data:application/pdf;base64,PGh0bWw+'},400]
 ]){
  const h=harness({...options,invoiceSource:source});
  assert.equal((await h.run(payload)).status,expected);
  assert.equal(h.calls.some(c=>c.url.includes('/storage/')),false);
 }
 const h=harness({role:'admin_raha',branch:'Raha',invoiceSource:source,invoiceLink:link,previousInvoicePath:previous});
 assert.deepEqual(await (await h.run(request)).json(),{status:'sukses',documentUrl:link});
 const file=h.calls.find(c=>c.url.includes('/storage/v1/object/sla-invoice-private/'));
 assert.equal(file.headers['Content-Type'],'application/pdf');
 const commit=h.calls.find(c=>c.url.endsWith('/rpc/sla_ops_commit_invoice_document'));
 assert.equal(JSON.parse(commit.body).p_path,file.url.split('/').at(-1));
 const cleanup=h.calls.find(c=>c.method==='DELETE');
 assert.deepEqual(JSON.parse(cleanup.body),{prefixes:[previous]});
 assert.equal(h.calls.some(c=>c.url.includes('fonnte')),false);

 const stale=harness({role:'admin_raha',branch:'Raha',invoiceSource:source,invoiceCommitError:true});
 assert.equal((await stale.run(request)).status,400);
 const staleCommit=JSON.parse(stale.calls.find(c=>c.url.endsWith('/rpc/sla_ops_commit_invoice_document')).body);
 assert.deepEqual(JSON.parse(stale.calls.find(c=>c.method==='DELETE').body),{prefixes:[staleCommit.p_path]});
});

test('a client can open only the private invoice selected by the link token without a login',async()=>{
 const token='0a54629c-23fe-4985-ae39-3077f8302b8a';
 const path='dd1e326c-9c25-42a1-ba6c-ee49e671a725.pdf';
 const body={action:'openInvoiceDocument',token};
 const h=harness({invoicePath:path});
 const response=await h.run(body,{Authorization:''});
 assert.equal(response.headers.get('Cache-Control'),'no-store');
 assert.deepEqual(await response.json(),{status:'sukses',url:`https://db.test/storage/v1/object/sign/sla-invoice-private/${path}?token=fixture`});
 assert.equal(h.calls.length,2);
 assert.ok(h.calls[0].url.includes('token=eq.'+token));
 assert.deepEqual(JSON.parse(h.calls[1].body),{expiresIn:300});
 for(const [invoiceNumber,extension,filename] of [
  ['PJ-01/1226','pdf','Nota-PJ-01-1226.pdf'],
  ['PJ-02/1226','jpg','Nota-PJ-02-1226.jpg'],
  ['PJ-03/1226','png','Nota-PJ-03-1226.png']
 ]){
  const download=harness({invoicePath:path.replace('pdf',extension),invoiceNumber});
  const file=await download.run({...body,download:true,invoiceNumber:'PILIHAN-BROWSER'},{Authorization:''});
  assert.equal(file.status,200);
  const url=new URL((await file.json()).url);
  assert.equal(url.searchParams.get('token'),'fixture');
  assert.equal(url.searchParams.get('download'),filename);
  const lookup=new URL(download.calls[0].url);
  assert.equal(lookup.searchParams.get('select'),'object_path,invoice_number');
  assert.equal(lookup.searchParams.get('token'),'eq.'+token);
 }
 const missing=harness();
 assert.equal((await missing.run(body,{Authorization:''})).status,404);
 assert.equal(missing.calls.length,1);
 const malformed=harness();
 assert.equal((await malformed.run({...body,token:'PJ-01/1226'},{Authorization:''})).status,404);
 assert.equal(malformed.calls.length,0);
});

test('invoice delivery checks the approved message and recipient before calling the provider',async()=>{
 const preparedMessage='Saya *Abdullah, Asisten SLA Alfacom*.';
 for(const changedInvoice of [true,false]){
  const h=harness({queueKind:'client_notification',queueGuard:{invoiceNumber:'PJ-1/1126',invoiceStage:-3},preparedMessage,changedInvoice});
  const r=await h.run({action:'processQueue'},{'x-sla-job-key':'sb_secret_fixture'});
  assert.equal((await r.json())[changedInvoice?'dilewati':'terkirim'],1);
  assert.equal(h.calls.some(c=>c.url.endsWith('/rpc/sla_ops_prepare_invoice_delivery')),true);
  const send=h.calls.find(c=>c.url.includes('api.fonnte.com'));
  if(changedInvoice)assert.equal(send,undefined);
  else assert.equal(new URLSearchParams(send.body).get('message'),preparedMessage);
 }
});
test('invoice follow-up tasks can be read and completed only by admins of the active branch',async()=>{
 const taskId='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
 const payload={action:'invoiceFollowups',cabang:'Raha'};
 for(const opts of [{role:'manager',branch:'Raha'},{role:'admin',branch:'Kendari'}]){
  const h=harness(opts);
  assert.equal((await h.run({...payload,taskId})).status,403);
  assert.equal(h.calls.some(c=>c.url.includes('sla_ops_invoice_followup')),false);
 }
 const h=harness({role:'admin_raha',branch:'Raha'});
 assert.equal((await h.run({...payload,taskId:'invalid'})).status,400);
 for(const value of [undefined,taskId]){
  const res=await h.run({...payload,taskId:value,actor:'override'});
  assert.equal(res.status,200);
  assert.deepEqual((await res.json()).tasks,[]);
 }
 const calls=h.calls.filter(c=>c.url.endsWith('/rpc/sla_ops_invoice_followup'));
 assert.deepEqual(calls.map(c=>JSON.parse(c.body)),[
  {p_branch:'Raha',p_task:null,p_actor:'fixture'},
  {p_branch:'Raha',p_task:taskId,p_actor:'fixture'}
 ]);
 assert.equal(h.calls.some(c=>c.url.includes('fonnte.com')),false);
});
test('both branches relay only through Supabase queue and Fonnte; credentials stay server-side',async()=>{
 for(const branch of ['Kendari','Raha']){const h=harness({branch}),r=await h.run({...relay,cabang:branch});assert.equal(r.status,200);assert.equal((await r.json()).terkirim,true);assert.equal(h.state.outcome,'sent');assert.equal(h.calls.some(c=>/google|gateway_lama/.test(c.url)),false);}
});
test('installation registration uses the customer WhatsApp queue and respects deferred delivery',async()=>{
 const h=harness({queueKind:'client_notification',deferred:true});
 const message="Assalamu'alaikum, Sahabat Alfacom.\n\nTiket instalasi Anda telah terdaftar:\n🎫 *ID Tiket:* TKT-TEST";
 assert.equal((await h.run({...relay,pesan:message})).status,200);
 const call=h.calls.find(c=>c.url.endsWith('/rpc/sla_ops_enqueue'));
 assert.equal(JSON.parse(call.body).p_kind,'client_notification');
 assert.equal(h.calls.some(c=>c.url.includes('fonnte.com')),false);
});
test('invalid recipient is denied; stale reminders never reach provider',async()=>{
 const denied=harness({recipient:false});assert.equal((await denied.run(relay)).status,403);const stale=harness({obsolete:true});await stale.run(relay);assert.equal(stale.state.outcome,'obsolete');assert.equal(stale.calls.some(c=>c.url.includes('fonnte')),false);
});
test('provider rejection retries; ambiguous transport failures require review rather than duplicate resend',async()=>{
 for(const [opts,outcome]of [[{rejected:true},'retry'],[{timeout:true},'uncertain']]){const h=harness(opts);await h.run(relay);assert.equal(h.state.outcome,outcome);}
});

test('delivery gate holds a batch at closing time without sending or acknowledging it',async()=>{
 const h=harness({deferred:true}),r=await h.run({action:'processQueue'},{'x-sla-job-key':'sb_secret_fixture'});
 assert.equal(r.status,200);assert.equal((await r.json()).tertunda,1);
 assert.equal(h.calls.some(c=>c.url.includes('api.fonnte.com')||c.url.endsWith('/rpc/sla_ops_ack')),false);
});
test('the provider receives the prepared friendly message instead of the original payload',async()=>{
 const preparedMessage="Assalamu'alaikum, Sahabat Alfacom.\n\nDetail tiket.";
 const h=harness({preparedMessage});await h.run(relay);
 const send=h.calls.find(c=>c.url.includes('api.fonnte.com'));assert.equal(new URLSearchParams(send.body).get('message'),preparedMessage);
 const gate=h.calls.findIndex(c=>c.url.endsWith('/rpc/sla_ops_prepare_delivery'));
 assert.ok(gate>=0&&gate<h.calls.indexOf(send));
});
test('inactive warranty cancelled by the delivery gate is skipped without contacting the provider',async()=>{
 const h=harness({inactiveWarranty:true}),r=await h.run({action:'processQueue'},{'x-sla-job-key':'sb_secret_fixture'});
 const result=await r.json();assert.equal(result.dilewati,1);assert.equal(result.tertunda,0);
 assert.equal(h.calls.some(c=>c.url.includes('api.fonnte.com')||c.url.endsWith('/rpc/sla_ops_ack')),false);
});
test('queued warranty messages with all active items are retired while due-only messages can send',async()=>{
 for(const version of [undefined,2,3]){
  const h=harness({queueKind:'warranty_followup',queueGuard:{warrantyMessageVersion:version}}),response=await h.run({action:'processQueue'},{'x-sla-job-key':'sb_secret_fixture'});
  assert.equal(response.status,200);assert.equal(h.state.outcome,version===3?'sent':'obsolete');
  assert.equal(h.calls.some(c=>c.url.includes('api.fonnte.com')),version===3);
 }
});
test('invalid bug image and scheduler request cannot create records or send messages',async()=>{
 const h=harness({role:'admin'});assert.equal((await h.run({action:'laporBug',deskripsi:'Fixture',buktiBug:'data:image/png;base64,YWJj',requestId:'fixture-request-123'})).status,400);assert.equal((await h.run({action:'scanTickets'})).status,401);assert.equal(h.calls.some(c=>c.url.includes('sla_ops_enqueue')),false);
});
test('hostile origin and non-object payload are rejected before authentication',async()=>{const h=harness();assert.equal((await h.run(relay,{Origin:'https://evil.test'})).status,403);assert.equal((await h.run([])).status,400);assert.equal(h.calls.length,0);});
test('all four scheduler actions enqueue eligible Kendari and Raha records through the deployed HTTP handler',async()=>{
 for(const action of ['scanTickets','scanProspects','scanWarranty','scanStorage']){
  const tickets=['Kendari','Raha'].map(b=>({...ticket(b),...(action==='scanWarranty'||action==='scanStorage'?{status:'Selesai',waktu_selesai:'2026-10-17T09:00:00+08:00'}:{})}));
  const snapshot={tickets,users:[user(),{...user('teknisi','Raha'),no_wa:'081234567891'}],warranties:['Kendari','Raha'].map(b=>({id_garansi:'GRS-'+b,referensi_tiket_nota:'TKT-FIXTURE',cabang:b,status:action==='scanStorage'?'Belum Diambil':'Aktif',waktu_siap_diambil:'2026-10-17T09:00:00+08:00',durasi_hari:7,barang_jasa:'SSD',tanggal_mulai:'2026-10-17T09:00:00+08:00',tanggal_habis:'2026-10-24T09:00:00+08:00'})),prospects:['Kendari','Raha'].map(b=>({...prospect,id_prospek:'PRP-'+b,cabang:b})),previous:[]};
  const h=harness({snapshot,now:'2026-10-22T09:50:00+08:00'}),response=await h.run({action},{'x-sla-job-key':'sb_secret_fixture'});
  assert.equal(response.status,200,action);assert.equal((await response.json()).status,'sukses');
  const queued=h.calls.filter(c=>c.url.endsWith('/rpc/sla_ops_enqueue')).map(c=>JSON.parse(c.body));assert.deepEqual([...new Set(queued.map(q=>q.p_branch))].sort(),['Kendari','Raha'],action);
  assert.equal(h.calls.some(c=>/google|fonnte/.test(c.url)),false);
 }
});
