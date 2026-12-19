// @ts-nocheck
import {phone, norm, branchOf, ticketReminders, prospectReminders, warrantyReminders, storageReminders} from './reminders.ts';
const BASE=(Deno.env.get('SUPABASE_URL')||'').replace(/\/$/,'');
const SECRET_KEYS = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}');
const SECRET = SECRET_KEYS.sla_rotation_20261128 || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || SECRET_KEYS.default;
const PUBLIC=JSON.parse(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS')||'{}').default||Deno.env.get('SUPABASE_ANON_KEY');
const APP_ORIGIN = 'https://aplikasisla.vercel.app';
const ORIGINS=new Set([APP_ORIGIN,'http://localhost:3000','http://127.0.0.1:3000']);
const ROLES=['admin','admin_raha','manager','direktur','sales','teknisi','freelance'];
const RELAY_ROLES = ['admin','admin_raha','manager','direktur'];
const ACTIONS={relayWA:RELAY_ROLES,ticketNotice:ROLES,laporBug:[...ROLES,'logistik'],syncCRM:['admin','admin_raha','manager','teknisi'],broadcastCRM:['admin','admin_raha'],invoiceReminder:['admin','admin_raha'],ticketInvoices:['admin','admin_raha','manager','direktur'],invoiceFollowups:['admin','admin_raha'],getBugReports:['admin','admin_raha'],getOperationsStatus:['admin','admin_raha']};
class ApiError extends Error{constructor(status,message){super(message);this.status=status;}}
function serviceHeaders(){const h={apikey:SECRET};if(!String(SECRET).startsWith('sb_secret_'))h.Authorization='Bearer '+SECRET;return h;}
async function rest(path,method='GET',body,prefer='return=representation'){
 const r=await fetch(BASE+'/rest/v1/'+path,{method,headers:{...serviceHeaders(),'Content-Type':'application/json',Prefer:prefer},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
 if(!r.ok){const d=await r.json().catch(()=>({}));console.error('operations database',path.split('?')[0],r.status,d.code||'');throw Object.assign(new ApiError(r.status===400?400:503,r.status===400&&d.message?d.message:'Penyimpanan operasional belum berhasil.'),{databaseResource:path.split('?')[0],databaseCode:d.code,upstreamStatus:r.status,databaseMessage:d.message});}
 const raw=await r.text();return raw?JSON.parse(raw):null;
}
const rpc=(name,body)=>rest('rpc/'+name,'POST',body);
async function allRows(table,query='select=*'){
 const rows=[];for(;;){const page=await rest(table+'?'+query+'&limit=500&offset='+rows.length);if(!Array.isArray(page))throw new ApiError(503,'Data operasional tidak valid.');rows.push(...page);if(page.length<500)return rows;if(rows.length>50000)throw new ApiError(503,'Data operasional melebihi batas pemrosesan.');}
}
async function actorFor(request){
 const bearer=request.headers.get('Authorization')||'';if(!/^Bearer \S+$/i.test(bearer))throw new ApiError(401,'Sesi login diperlukan.');
 const r=await fetch(BASE+'/auth/v1/user',{headers:{apikey:PUBLIC,Authorization:bearer},signal:AbortSignal.timeout(15000)});
 if(!r.ok)throw new ApiError(401,'Sesi login telah berakhir.');
 const auth=await r.json();
 const active=await fetch(BASE+'/rest/v1/rpc/sla_assert_account_session',{method:'POST',headers:{apikey:PUBLIC,Authorization:bearer,'Content-Type':'application/json'},body:'{}',signal:AbortSignal.timeout(15000)});
 if(!active.ok||await active.json()!==true)throw new ApiError(401,'Akun nonaktif atau sesi sudah dicabut.');
 const rows=await rest('users?auth_id=eq.'+encodeURIComponent(auth.id)+'&select=username,nama_asli,role,cabang,hak_akses_cabang,account_active&limit=2');
 if(rows.length!==1||rows[0].account_active===false)throw new ApiError(403,'Profil login tidak tersedia.');
 const p=rows[0];
 let role=norm(p.role);
 if(role==='sales'||role==='teknisi'){
  const scoped=await fetch(BASE+'/rest/v1/rpc/sla_work_role_context',{method:'POST',headers:{apikey:PUBLIC,Authorization:bearer,'Content-Type':'application/json'},body:'{}',signal:AbortSignal.timeout(15000)});
  const context=await scoped.json().catch(()=>null);
  if(!scoped.ok||!['sales','teknisi'].includes(context?.role))throw new ApiError(403,'Peran kerja pada sesi ini tidak tersedia.');
  role=context.role;
 }
 return {username:p.username,name:p.nama_asli,role,access:p.hak_akses_cabang||p.cabang||'Kendari',branch:p.cabang||p.hak_akses_cabang||'Kendari'};
}
function requireAction(p,a){
 if(!Object.hasOwn(ACTIONS,p.action))throw new ApiError(400,'Tindakan operasional tidak tersedia.');
 if(!ACTIONS[p.action].includes(a.role))throw new ApiError(403,'Akses tindakan operasional ditolak.');
 const b=String(p.cabang||a.branch);
 if(!['Kendari','Raha'].includes(b)||!(a.access==='Semua'||a.access===b||a.role==='sales'))throw new ApiError(403,'Cabang tidak sesuai hak akses.');
 if(a.role==='admin_raha'&&b!=='Raha')throw new ApiError(403,'Admin Raha hanya dapat mengakses Raha.');
 return b;
}
function requestId(p){const id=String(p.requestId||crypto.randomUUID());if(!/^[A-Za-z0-9_-]{8,120}$/.test(id))throw new ApiError(400,'ID permintaan tidak valid.');return id;}
async function digest(text){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),b=>b.toString(16).padStart(2,'0')).join('');}
async function enqueue(key,b,messages,kind,actor=null,guard={},marker=null){return rpc('sla_ops_enqueue',{p_key:key,p_branch:b,p_messages:messages,p_kind:kind,p_actor:actor,p_guard:guard,p_marker:marker});}
async function jobAuthorized(request){
 const key=request.headers.get('x-sla-job-key')||'';if(!key)return false;
 if(key===SECRET||Object.values(JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS')||'{}')).includes(key))return true;
 if(!key.startsWith('sb_secret_'))return false;
 const r=await fetch(BASE+'/rest/v1/sla_ops_control?select=id&limit=1',{headers:{apikey:key},signal:AbortSignal.timeout(10000)});return r.ok;
}
async function sendQueue(key=null,limit=5){
 const events=await rpc('sla_ops_lease',{p_key:key,p_limit:limit}),result={terkirim:0,gagal:0,dilewati:0,perluPemeriksaan:0,tertunda:0};
 for(const e of events){
  let outcome='retry',error=null,provider=null;
  try{
   if((e.kind==='warranty_followup'&&e.guard?.warrantyMessageVersion!==3)||!await rpc('sla_ops_guard_valid',{p_guard:e.guard,p_branch:e.cabang})){outcome='obsolete';result.dilewati++;}
   else{
    const token=Deno.env.get('FONNTE_TOKEN_'+e.cabang.toUpperCase())||Deno.env.get('FONNTE_TOKEN')||Deno.env.get('FONNTE_TOKEN_CADANGAN');
    if(!token)throw new Error('Konfigurasi Fonnte belum tersedia.');
    const prepare=e.kind==='client_notification'&&(e.guard?.invoiceNumber||e.guard?.invoicePaymentId)
     ?'sla_ops_prepare_invoice_delivery':'sla_ops_prepare_delivery';
    const delivery=await rpc(prepare,{p_id:e.id,p_lease:e.lease});
    if(!delivery.allowed){if(delivery.obsolete)result.dilewati++;else result.tertunda++;continue;}
    // Once the request starts, an ambiguous response must not be retried blindly.
    outcome='uncertain';
    const r=await fetch('https://api.fonnte.com/send',{method:'POST',headers:{Authorization:token,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({target:e.phone,message:delivery.message,delay:'2'}),signal:AbortSignal.timeout(15000)});
    const data=await r.json().catch(()=>null);
    if(r.ok&&data?.status===true){outcome='sent';provider=Array.isArray(data.id)?data.id.join(','):String(data.id||'');result.terkirim++;}
    else if(data?.status===false){outcome='retry';error='Provider menolak pengiriman.';result.gagal++;}
    else{error='Hasil provider belum pasti; periksa sebelum mengirim ulang.';result.perluPemeriksaan++;}
   }
  }catch(err){error=outcome==='uncertain'?'Koneksi provider terputus; hasil pengiriman perlu diperiksa.':'Layanan notifikasi belum siap.';if(outcome==='uncertain')result.perluPemeriksaan++;else result.gagal++;}
  await rpc('sla_ops_ack',{p_id:e.id,p_lease:e.lease,p_outcome:outcome,p_error:error,p_provider:provider});
 }
 return result;
}
async function scan(kind,dryRun=false,shared=null){
 const control=await rest('sla_ops_control?select=enabled&limit=1');
 if(!control[0]?.enabled&&!dryRun)return {status:'sukses',dilewati:true,pesan:'Pengingat menunggu pengalihan dari GAS.'};
 if(kind==='storage'&&!dryRun)await rpc('sla_perbarui_penitipan',{});
 const {tickets,users,warranties,prospects,previous}=shared||await rpc('sla_ops_snapshot',{});
 const now=new Date(),events=kind==='prospect'?prospectReminders(prospects,users,now):kind==='warranty'?await warrantyReminders(warranties,tickets,now):kind==='storage'?storageReminders(warranties,tickets,previous,now):ticketReminders(tickets,users,warranties,now);
 if(dryRun){const source=kind==='prospect'?prospects:kind==='warranty'||kind==='storage'?warranties:tickets;return {status:'sukses',dryRun:true,jenis:kind,scanned:{Kendari:source.filter(r=>branchOf(r)==='Kendari').length,Raha:source.filter(r=>branchOf(r)==='Raha').length},counts:{Kendari:events.filter(e=>e.branch==='Kendari').length,Raha:events.filter(e=>e.branch==='Raha').length},penerima:events.reduce((n,e)=>n+e.messages.length,0)};}
 let queued=0,expired=0;
 for(const e of events){
  if(e.kind==='storage_expired'){await rpc('sla_ops_expire_storage',{p_id:e.guard.id,p_branch:e.branch,p_guard:e.guard});}
  else if(e.kind==='prospect_expired'){await rpc('sla_ops_expire_prospect',{p_id:e.guard.id,p_branch:e.branch,p_expected:e.guard.expected,p_key:e.key,p_messages:e.messages});expired++;}
  else{await enqueue(e.key,e.branch,e.messages,e.kind,null,e.guard,e.marker||null);queued+=e.messages.length;}
 }
 return {status:'sukses',jenis:kind,terantre:queued,prospekHangus:expired};
}
async function relay(p,a,b){
 const to=phone(p.nomorTujuan),message=String(p.pesan||'').trim();
 if(!to||!message||message.length>6000)throw new ApiError(400,'Nomor atau pesan WhatsApp tidak valid.');
 if(!await rpc('sla_ops_recipient_allowed',{p_phone:to,p_branch:b}))throw new ApiError(403,'Penerima tidak terdaftar pada cabang ini.');
 const id=requestId(p),key=`relay:${a.username}:${id}`;
 const kind=/(?:^|\n)Tiket instalasi Anda telah terdaftar:\r?\n/.test(message)?'client_notification':'relay';
 await enqueue(key,b,[{phone:to,message}],kind,a.username);
 await sendQueue(key,1);
 const rows=await rest('sla_ops_outbox?event_key=eq.'+encodeURIComponent(key)+'&select=state');
 const state=rows[0]?.state;
 return {status:'sukses',terkirim:state==='sent',terantre:state==='pending'||state==='sending',perluPemeriksaan:state==='uncertain',requestId:id};
}
const FOLLOW_UP_QUESTIONS = {
  menunggu: 'Kapan tiket ini akan mulai dikerjakan? Mohon informasikan rencana tanggal dan jam pengerjaan.',
  'on progress': 'Mohon jelaskan progres terbaru, rencana melanjutkan pekerjaan, dan perkiraan selesai.',
  pending: 'Apa kendalanya, dan kapan pekerjaan diperkirakan dapat dilanjutkan?'
};

const technicianKey = value => norm(value) === 'syawal' ? 'muhammad syawal' : norm(value);
function ticketTechnicians(value) {
  return String(value || '').split(',').map(technicianKey).filter(name => name && !['-', 'belum ditugaskan'].includes(name));
}

function activeFollowUpTechnicians(ticket) {
  const current = ticketTechnicians(ticket.teknisi);
  const history = ticket.riwayat_penggantian_teknisi;
  let last;
  if (Array.isArray(history)) {
    last = history.filter(event => typeof event?.dari === 'string' && typeof event.ke === 'string').at(-1);
  } else {
    const legacy = [...String(ticket.keterangan || '').matchAll(/\[[^\]\r\n]+\][^\r\n]*PERGANTIAN TEKNISI[\r\n]+Dari: ([^\r\n]*)[\r\n]+Ke: ([^\r\n]*)/g)].at(-1);
    if (legacy) last = { dari: legacy[1], ke: legacy[2] };
  }
  const previous = new Set(ticketTechnicians(last?.dari || ticket.teknisi_sebelumnya));
  const replacements = current.filter(name => !previous.has(name));
  if (replacements.length || last?.sumber !== 'server') return replacements;
  const confirmed = new Set(ticketTechnicians(last.ke));
  return current.filter(name => confirmed.has(name));
}

async function ticketNotice(request, payload, actor, branch) {
  const { mode, idTiket } = payload;
  if (!['followUp', 'completedAdmin', 'completedCustomer', 'cancelledCustomer'].includes(mode)
      || typeof idTiket !== 'string' || !/^[A-Za-z0-9._-]{1,120}$/.test(idTiket)) {
    throw new ApiError(400, 'Permintaan notifikasi tiket tidak valid.');
  }
  const isFollowUp = mode === 'followUp';
  const allowedRoles = isFollowUp ? [...RELAY_ROLES, 'sales'] : [...RELAY_ROLES, 'teknisi', 'freelance'];
  if (!allowedRoles.includes(actor.role)) throw new ApiError(403, 'Akses notifikasi tiket ditolak.');

  const projection = 'id_tiket,cabang,status,teknisi,teknisi_sebelumnya,riwayat_penggantian_teknisi,keterangan,versi_workflow,waktu_selesai,no_wa_klien,klien_lokasi,jenis_pekerjaan';
  const ticketResponse = await fetch(BASE + '/rest/v1/tiket?select=' + projection + '&id_tiket=eq.' + encodeURIComponent(idTiket) + '&limit=2', {
    headers: { apikey: PUBLIC, Authorization: request.headers.get('authorization') }, signal: AbortSignal.timeout(20000)
  });
  if (!ticketResponse.ok) throw new ApiError(ticketResponse.status === 401 ? 401 : 403, 'Tiket tidak dapat diakses.');
  const tickets = await ticketResponse.json();
  const ticket = tickets.length === 1 ? tickets[0] : null;
  if (!ticket || branchOf(ticket) !== branch) throw new ApiError(404, 'Tiket tidak ditemukan pada cabang ini.');
  if (['teknisi', 'freelance'].includes(actor.role) && !ticketTechnicians(ticket.teknisi).includes(technicianKey(actor.name))) {
    throw new ApiError(403, 'Tiket ini tidak ditugaskan kepada akun Anda.');
  }

  const status = norm(ticket.status);
  const expected = mode === 'cancelledCustomer' ? 'cancel' : 'selesai';
  if (isFollowUp ? !Object.hasOwn(FOLLOW_UP_QUESTIONS, status) : status !== expected) {
    throw new ApiError(409, 'Status tiket sudah berubah. Muat ulang tiket.');
  }

  const field = value => String(value || '-').replace(/\s+/g, ' ').trim().slice(0, 200) || '-';
  const detail = 'Tiket: *' + idTiket + '*\nCabang: ' + branch + '\nPekerjaan: ' + field(ticket.jenis_pekerjaan);
  const trackingUrl = APP_ORIGIN + '/?track=' + encodeURIComponent(idTiket);
  let recipients;
  let message;
  if (isFollowUp || mode === 'completedAdmin') {
    const targetRole = isFollowUp ? 'teknisi' : branch === 'Raha' ? 'admin_raha' : 'admin';
    const users = await allRows('users', 'select=username,nama_asli,role,no_wa,cabang,hak_akses_cabang&account_active=eq.true&account_sync_pending=eq.false&role=eq.' + targetRole + '&order=username.asc');
    const scoped = users.filter(user => ['semua', norm(branch)].includes(norm(user.hak_akses_cabang || user.cabang)));
    if (isFollowUp) {
      const names = [...new Set(activeFollowUpTechnicians(ticket))];
      if (!names.length) throw new ApiError(409, 'Teknisi aktif belum ditetapkan.');
      recipients = names.map(name => {
        const matches = scoped.filter(user => [user.nama_asli, user.username].some(value => technicianKey(value) === name));
        if (matches.length !== 1 || !phone(matches[0].no_wa)) {
          throw new ApiError(409, 'Nomor WhatsApp teknisi aktif belum tersedia atau profilnya ambigu.');
        }
        return { name: field(matches[0].nama_asli || matches[0].username), phone: phone(matches[0].no_wa) };
      });
      message = '💬 *FOLLOW UP TIKET*\n\n' + detail + '\nKlien / Lokasi: ' + field(ticket.klien_lokasi) +
        '\nStatus: *' + field(ticket.status) + '*\nDiminta oleh: ' + field(actor.name || actor.username) + '\n\n' + FOLLOW_UP_QUESTIONS[status];
    } else {
      recipients = scoped.map(user => ({ name: field(user.nama_asli || user.username), phone: phone(user.no_wa) }));
      message = '✅ *PEKERJAAN SELESAI*\n\n' + detail + '\nKlien / Lokasi: ' + field(ticket.klien_lokasi) +
        '\nTeknisi: ' + field(ticket.teknisi) + '\n\nMohon verifikasi tiket dan proses Nota/Garansi di aplikasi SLA.';
    }
  } else {
    recipients = [{ name: 'Pelanggan', phone: phone(ticket.no_wa_klien) }];
    message = (mode === 'cancelledCustomer'
      ? '❌ *TIKET DIBATALKAN*\n\nBismillah. Pelanggan Yth,\nKami informasikan bahwa tiket Anda telah dibatalkan.\n\n'
      : '✅ *PEKERJAAN SELESAI*\n\nBismillah. Pelanggan Yth,\nPekerjaan pada tiket Anda telah selesai.\n\n') +
      detail + '\n\nSilakan cek status tiket atau Berita Acara melalui:\n' + trackingUrl;
  }

  const byPhone = new Map(recipients.filter(recipient => recipient.phone).map(recipient => [recipient.phone, recipient.name]));
  if (!byPhone.size || byPhone.size > 50) throw new ApiError(409, 'Penerima notifikasi tiket tidak tersedia.');
  const revision = isFollowUp || mode === 'cancelledCustomer'
    ? ticket.versi_workflow : ticket.waktu_selesai || ticket.versi_workflow;
  const eventId = await digest(JSON.stringify([branch, idTiket, mode, revision, isFollowUp ? [actor.username, requestId(payload)] : null]));
  const key = 'ticket-notice:' + eventId;
  const evidence = { status: ticket.status, teknisi: ticket.teknisi ?? null };
  if (isFollowUp || mode === 'cancelledCustomer') evidence.versi_workflow = ticket.versi_workflow ?? null;
  else evidence.waktu_selesai = ticket.waktu_selesai ?? null;
  if (mode === 'completedCustomer' || mode === 'cancelledCustomer') evidence.no_wa_klien = ticket.no_wa_klien;
  await enqueue(key, branch, [...byPhone.keys()].map(phone => ({ phone, message })), 'relay', isFollowUp ? actor.username : null,
    { table: 'tiket', id: idTiket, expected: evidence });
  await sendQueue(key, Math.min(byPhone.size, 5));
  const outbox = await rest('sla_ops_outbox?event_key=eq.' + key + '&select=phone,state');
  const accepted = new Set(outbox.filter(row => ['sent', 'pending', 'sending'].includes(row.state)).map(row => row.phone));
  return { status: 'sukses', terkirim: [...byPhone].filter(([phone]) => accepted.has(phone)).map(([, name]) => name),
    gagal: [...byPhone].filter(([phone]) => !accepted.has(phone)).map(([, name]) => name) };
}

const INVOICE_BUCKET = 'sla-invoice-private';
const INVOICE_MAX_BYTES = 5 * 1024 * 1024;
const INVOICE_LINK_TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const INVOICE_OBJECT_PATH = /^[0-9a-f-]{36}\.(pdf|jpg|png)$/;

function parseInvoiceFile(dataUrl){
 if(typeof dataUrl!=='string'||dataUrl.length>Math.ceil(INVOICE_MAX_BYTES/3)*4+40)
  throw new ApiError(400,'File nota maksimal 5 MB.');
 const match=/^data:(application\/pdf|image\/jpeg|image\/png);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
 if(!match)throw new ApiError(400,'Pilih file nota PDF, JPG, atau PNG.');
 let bytes;
 try{bytes=Uint8Array.from(atob(match[2]),char=>char.charCodeAt(0));}
 catch{throw new ApiError(400,'File nota tidak dapat dibaca.');}
 if(bytes.length>INVOICE_MAX_BYTES)throw new ApiError(400,'File nota maksimal 5 MB.');
 const mime=match[1];
 const signature={
  'application/pdf':{ext:'pdf',bytes:[37,80,68,70,45]},
  'image/jpeg':{ext:'jpg',bytes:[255,216,255]},
  'image/png':{ext:'png',bytes:[137,80,78,71,13,10,26,10]}
 }[mime];
 if(!signature.bytes.every((byte,index)=>bytes[index]===byte))
  throw new ApiError(400,'Isi file tidak sesuai dengan format nota yang dipilih.');
 return {mime,bytes,ext:signature.ext};
}

async function removeInvoiceFile(path){
 if(!INVOICE_OBJECT_PATH.test(path))return;
 try{
  const r=await fetch(BASE+'/storage/v1/object/'+INVOICE_BUCKET,{method:'DELETE',
   headers:{...serviceHeaders(),'Content-Type':'application/json'},body:JSON.stringify({prefixes:[path]}),
   signal:AbortSignal.timeout(10000)});
  if(!r.ok)console.error('Invoice file cleanup pending',r.status);
 }catch{console.error('Invoice file cleanup pending');}
}

async function uploadInvoiceDocument(payload,branch,ticket,actor){
 const file=parseInvoiceFile(payload.file);
 const source=await rpc('sla_ops_invoice_reminder_source',{p_branch:branch,p_ticket:ticket,p_invoice:payload.invoiceNumber});
 if(!source)throw new ApiError(400,'Pastikan tiket selesai, nota iPOS masih terbuka, dan nomor WhatsApp klien valid.');
 if(source.invoiceNumber!==payload.invoiceNumber||source.phone!==payload.phone)
  throw new ApiError(400,'Data nota berubah. Buka kembali pengingat sebelum mengunggah.');
 const path=crypto.randomUUID()+'.'+file.ext;
 const r=await fetch(BASE+'/storage/v1/object/'+INVOICE_BUCKET+'/'+path,{method:'POST',
  headers:{...serviceHeaders(),'Content-Type':file.mime,'Cache-Control':'max-age=0'},
  body:file.bytes,signal:AbortSignal.timeout(20000)});
 if(!r.ok)throw new ApiError(503,'File nota belum berhasil disimpan.');
 let saved;
 try{
  saved=await rpc('sla_ops_commit_invoice_document',{p_branch:branch,p_ticket:ticket,p_actor:actor,
   p_invoice:source.invoiceNumber,p_phone:source.phone,p_path:path});
 }catch(error){
  // An ambiguous database timeout can occur after commit. Keep its object available.
  if(error.upstreamStatus===400)await removeInvoiceFile(path);
  throw error;
 }
 if(saved.previousPath)await removeInvoiceFile(saved.previousPath);
 return {status:'sukses',documentUrl:saved.url};
}

async function openInvoiceDocument(token, download){
 const unavailable=()=>new ApiError(404,'Tautan nota tidak tersedia. Hubungi admin Alfacom.');
 if(typeof token!=='string'||!INVOICE_LINK_TOKEN.test(token))throw unavailable();
 const columns=download?'object_path,invoice_number':'object_path';
 const [invoice]=await rest('sla_ops_current_invoice_documents?select='+columns+'&token=eq.'+token+'&limit=1');
 const path=invoice?.object_path;
 const extension=typeof path==='string' ? INVOICE_OBJECT_PATH.exec(path)?.[1] : null;
 if(!extension)throw unavailable();
 const signedPath='/storage/v1/object/sign/'+INVOICE_BUCKET+'/'+path;
 const r=await fetch(BASE+signedPath,{method:'POST',headers:{...serviceHeaders(),'Content-Type':'application/json'},
  body:JSON.stringify({expiresIn:300}),signal:AbortSignal.timeout(15000)});
 if(!r.ok)throw new ApiError(503,'Nota belum dapat dibuka. Silakan coba kembali.');
 const {signedURL}=await r.json();
 const url=new URL(signedURL?.startsWith('/object/')?'/storage/v1'+signedURL:signedURL,BASE);
 if(url.origin!==new URL(BASE).origin||url.pathname!==signedPath||!url.searchParams.get('token'))
  throw new ApiError(503,'Nota belum dapat dibuka. Silakan coba kembali.');
 if(download){
  const number=ticketInvoiceNumber(invoice.invoice_number).replaceAll('/','-');
  url.searchParams.set('download',`Nota-${number}.${extension}`);
 }
 return {status:'sukses',url:url.href};
}

async function invoiceReminder(p,a,b){
 const {mode,idTiket,amount,due,approval}=p;
 if(!['detail','preview','approve','upload','recordPayment'].includes(mode)||typeof idTiket!=='string'||!/^[A-Za-z0-9._-]{1,120}$/.test(idTiket))
  throw new ApiError(400,'Permintaan pengingat pembayaran tidak valid.');
 const invoice=p.invoiceNumber==null?null:ticketInvoiceNumber(p.invoiceNumber);
 const invoiceSelector=invoice===null?{}:{p_invoice:invoice};
 if(mode==='upload')return uploadInvoiceDocument(p,b,idTiket,a.username);
 if(mode==='recordPayment'){
  const {balanceBefore,requestId}=p;
  if(typeof requestId!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(requestId))
   throw new ApiError(400,'ID pencatatan cicilan tidak valid.');
  if(!Number.isSafeInteger(amount)||!Number.isSafeInteger(balanceBefore)||amount<1||
    amount>=balanceBefore||balanceBefore>999999999999)
   throw new ApiError(400,'Jumlah cicilan harus lebih dari nol dan lebih kecil dari sisa tagihan sebelum cicilan.');
  const payment=await rpc('sla_ops_record_invoice_payment',{
   p_branch:b,p_ticket:idTiket,p_actor:a.username,p_id:requestId,p_amount:amount,p_balance_before:balanceBefore,
   ...invoiceSelector
  });
  return {status:'sukses',...payment};
 }
 if(mode!=='detail'){
  const dueTime=typeof due==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(due)&&!due.startsWith('0000')
   ?Date.parse(due):NaN;
  if(!Number.isSafeInteger(amount)||amount<1||amount>999999999999||
    !Number.isFinite(dueTime)||new Date(dueTime).toISOString().slice(0,10)!==due)
   throw new ApiError(400,'Isi sisa tagihan dalam rupiah dan tanggal jatuh tempo sesuai iPOS.');
 }
 if(mode==='approve'&&(typeof approval!=='string'||!/^[a-f0-9-]{36}:[a-f0-9]{64}$/.test(approval)))
  throw new ApiError(400,'Tampilkan pratinjau pengingat sebelum menyetujui.');
 const data=await rpc('sla_ops_invoice_reminder',{
  p_mode:mode,p_branch:b,p_ticket:idTiket,p_actor:a.username,
  p_amount:mode==='detail'?null:amount,p_due:mode==='detail'?null:due,
  p_approval:mode==='approve'?approval:null,...invoiceSelector
 });
 if(mode==='approve'&&data.deliveryKey){
  const {deliveryKey,state}=data;
  if(state!=='pending')return {status:'sukses',state};
  try{
   await sendQueue(deliveryKey,1);
  }catch{
   console.error('Initial invoice reminder dispatch status unavailable');
  }
  try{
   const rows=await rest('sla_ops_outbox?event_key=eq.'+encodeURIComponent(deliveryKey)+'&cabang=eq.'+b+'&select=state');
   return {status:'sukses',state:rows[0]?.state||'unavailable'};
  }catch{
   return {status:'sukses',state:'unavailable'};
  }
 }
 const documentUrl=mode==='detail'?await rpc('sla_ops_invoice_document_link',{
  p_branch:b,p_invoice:data.invoiceNumber
 }):null;
 return {status:'sukses',...data,...(mode==='detail'?{documentUrl}:{})};
}
function ticketInvoiceNumber(value){
 const invoice=typeof value==='string'?value.trim().toUpperCase():'';
 if(!/^[A-Z0-9][A-Z0-9/._-]{0,119}$/.test(invoice))
  throw new ApiError(400,'Masukkan satu nomor nota iPOS yang valid.');
 return invoice;
}
async function ticketInvoices(p,a,b){
 const {mode,idTiket}=p;
 if(!['list','add','settle'].includes(mode)||typeof idTiket!=='string'||!/^[A-Za-z0-9._-]{1,120}$/.test(idTiket))
  throw new ApiError(400,'Permintaan kelola nota tidak valid.');
 if(mode==='add'&&!ACTIONS.invoiceReminder.includes(a.role))
  throw new ApiError(403,'Penambahan nota hanya tersedia untuk admin cabang.');
 const scope={p_branch:b,p_ticket:idTiket};
 const invoices=mode==='list'?await rpc('sla_ops_ticket_invoices',scope):await rpc('sla_ops_change_ticket_invoice',{
  ...scope,p_mode:mode,p_invoice:ticketInvoiceNumber(p.invoiceNumber)
 });
 return {status:'sukses',invoices,canManageReminders:ACTIONS.invoiceReminder.includes(a.role)};
}
async function broadcast(p,a,b){
 if(!Array.isArray(p.klien)||p.klien.length<1||p.klien.length>50)throw new ApiError(400,'Pilih 1 sampai 50 pelanggan per batch.');
 const template=String(p.pesan||'').trim();if(!template||template.length>2000)throw new ApiError(400,'Pesan broadcast maksimal 2.000 karakter.');
 const id=requestId(p),hash=await digest(JSON.stringify({b,template,phones:p.klien.map(k=>phone(k.noWa)).sort()}));
 const batch=await rpc('sla_ops_start_broadcast',{p_request:id,p_branch:b,p_actor:a.username,p_hash:hash});
 const clients=await allRows('database_klien','select=nama_klien,no_wa,cabang&order=no_wa.asc');
 const registered=new Map(clients.filter(c=>branchOf(c)===b).map(c=>[phone(c.no_wa),c]));
 const valid=new Map(),invalid=[];
 for(const c of p.klien){const n=phone(c.noWa),stored=registered.get(n);if(!n||!stored)invalid.push({nama:String(c.nama||'Pelanggan'),noWa:n});else valid.set(n,{phone:n,message:template.replace(/\[Nama\]/g,stored.nama_klien||'Pelanggan')});}
 const key='broadcast:'+batch;
 if(valid.size)await enqueue(key,b,[...valid.values()],'broadcast',a.username);
 await sendQueue(key,2);
 const rows=await rest('sla_ops_outbox?event_key=eq.'+encodeURIComponent(key)+'&select=state'),sent=rows.filter(r=>r.state==='sent').length,pending=rows.filter(r=>['pending','sending'].includes(r.state)).length;
 return {status:valid.size?'sukses':'gagal',requestId:id,total:valid.size,terkirim:sent,tertunda:pending,gagal:invalid.length,daftarGagal:invalid,pesan:`Broadcast diterima untuk ${valid.size} pelanggan. Diterima provider: ${sent}; menunggu antrean: ${pending}; penerima tidak valid: ${invalid.length}.`};
}
function evidence(value){
 if(!value)return null;
 const m=String(value).match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
 if(!m||m[2].length>7*1024*1024)throw new ApiError(400,'Bukti bug harus berupa JPEG, PNG, atau WebP maksimal 5 MB.');
 const bytes=Uint8Array.from(atob(m[2]),c=>c.charCodeAt(0));if(bytes.length>5*1024*1024)throw new ApiError(400,'Bukti bug maksimal 5 MB.');
 const valid=m[1]==='image/jpeg'?bytes[0]===255&&bytes[1]===216&&bytes[2]===255:m[1]==='image/png'?bytes.slice(0,8).join(',')==='137,80,78,71,13,10,26,10':new TextDecoder().decode(bytes.slice(0,4))==='RIFF'&&new TextDecoder().decode(bytes.slice(8,12))==='WEBP';
 if(!valid)throw new ApiError(400,'Isi gambar bukti tidak sesuai jenis file.');
 return {mime:m[1],bytes,ext:m[1].split('/')[1]};
}
async function bugReport(p,a,b){
 const description=String(p.deskripsi||'').trim(),id=requestId(p),file=evidence(p.buktiBug);
 if(!description||description.length>5000)throw new ApiError(400,'Deskripsi bug wajib diisi, maksimal 5.000 karakter.');
 const report=await rpc('sla_ops_create_bug',{p_request:id,p_branch:b,p_actor:a.username,p_reporter:a.name||a.username,p_description:description});
 let warning=null;
 if(file&&!report.evidence_path){
  const path=`${b}/${report.id}.${file.ext}`;
  const r=await fetch(BASE+'/storage/v1/object/sla-bug-private/'+path,{method:'POST',headers:{...serviceHeaders(),'Content-Type':file.mime,'x-upsert':'true'},body:file.bytes,signal:AbortSignal.timeout(20000)});
  if(r.ok)await rest('sla_ops_bug_reports?id=eq.'+report.id,'PATCH',{evidence_path:path});else warning='Laporan tersimpan, tetapi bukti gambar belum berhasil disimpan.';
 }
 const users=await allRows('users','select=username,nama_asli,role,no_wa,hak_akses_cabang,cabang,account_active&order=username.asc');
 const recipients=users.filter(u=>u.account_active!==false&&(u.hak_akses_cabang==='Semua'||(u.hak_akses_cabang||u.cabang)===b)&&[b==='Raha'?'admin_raha':'admin','admin'].includes(norm(u.role)));
 const unique=[...new Set(recipients.map(u=>phone(u.no_wa)).filter(Boolean))];
 const key='bug:'+report.id;
 if(unique.length)await enqueue(key,b,unique.map(n=>({phone:n,message:`🐞 *LAPORAN BUG APLIKASI*\n\nCabang: ${b}\nPelapor: ${a.name||a.username}\nID laporan: ${report.id}\n\n${description}\n\nBukti tersimpan privat di Supabase.`})),'bug_report',a.username);
 await sendQueue(key,1);
 return {status:'sukses',idLaporan:report.id,requestId:id,peringatan:warning};
}
async function reports(b){
 const rows=await rest('sla_ops_bug_reports?cabang=eq.'+b+'&select=*&order=created_at.desc&limit=50');
 for(const r of rows)if(r.evidence_path){const response=await fetch(BASE+'/storage/v1/object/sign/sla-bug-private/'+r.evidence_path,{method:'POST',headers:{...serviceHeaders(),'Content-Type':'application/json'},body:JSON.stringify({expiresIn:300})});const d=await response.json();if(response.ok)r.evidence_url=BASE+'/storage/v1'+d.signedURL;}
 return {status:'sukses',data:rows};
}
async function migrateBugEvidence(){
 const rows=await rest('sla_ops_bug_reports?legacy_evidence_url=not.is.null&evidence_path=is.null&select=id,cabang,legacy_evidence_url&limit=10');
 const result={status:'sukses',dipindahkan:0,gagal:0};
 for(const report of rows){
  try{
   const url=new URL(report.legacy_evidence_url);
   if(url.hostname!=='drive.google.com')throw Error('Unsupported archive source');
   const id=url.pathname.match(/\/d\/([A-Za-z0-9_-]+)/)?.[1]||url.searchParams.get('id');
   if(!/^[A-Za-z0-9_-]{10,150}$/.test(id||''))throw Error('Invalid archive identifier');
   const r=await fetch('https://drive.google.com/uc?export=download&id='+encodeURIComponent(id),{signal:AbortSignal.timeout(15000)});
   const mime=(r.headers.get('content-type')||'').split(';')[0];
   if(!r.ok||!['image/jpeg','image/png','image/webp'].includes(mime)||Number(r.headers.get('content-length')||0)>5242880)throw Error('Archive is not an image');
   const bytes=new Uint8Array(await r.arrayBuffer());if(bytes.length>5242880)throw Error('Archive image too large');
   const path=`${report.cabang}/${report.id}.${mime.split('/')[1]}`;
   const upload=await fetch(BASE+'/storage/v1/object/sla-bug-private/'+path,{method:'POST',headers:{...serviceHeaders(),'Content-Type':mime,'x-upsert':'true'},body:bytes,signal:AbortSignal.timeout(20000)});
   if(!upload.ok)throw Error('Archive upload failed');
   await rest('sla_ops_bug_reports?id=eq.'+report.id,'PATCH',{evidence_path:path});result.dipindahkan++;
  }catch{result.gagal++;}
 }
 return result;
}
async function importBugEvidence(p){
 const file=evidence(p.buktiBug),id=String(p.idLaporan||'');
 if(!file||!/^[0-9a-f-]{36}$/i.test(id))throw new ApiError(400,'Data pemulihan bukti tidak valid.');
 const rows=await rest('sla_ops_bug_reports?id=eq.'+encodeURIComponent(id)+'&legacy_evidence_url=not.is.null&select=id,cabang,evidence_path&limit=1');
 if(rows.length!==1)throw new ApiError(404,'Laporan arsip tidak ditemukan.');
 if(rows[0].evidence_path)return {status:'sukses',sudahDipindahkan:true};
 const path=`${rows[0].cabang}/${id}.${file.ext}`;
 const r=await fetch(BASE+'/storage/v1/object/sla-bug-private/'+path,{method:'POST',headers:{...serviceHeaders(),'Content-Type':file.mime,'x-upsert':'true'},body:file.bytes,signal:AbortSignal.timeout(20000)});
 if(!r.ok)throw new ApiError(503,'Bukti arsip belum berhasil disimpan.');
 const verify=await fetch(BASE+'/storage/v1/object/authenticated/sla-bug-private/'+path,{headers:serviceHeaders(),signal:AbortSignal.timeout(20000)});
 const bytes=new Uint8Array(await verify.arrayBuffer());
 if(!verify.ok||bytes.length!==file.bytes.length||bytes.some((b,i)=>b!==file.bytes[i]))throw new ApiError(503,'Verifikasi bukti arsip belum cocok.');
 await rest('sla_ops_bug_reports?id=eq.'+id,'PATCH',{evidence_path:path});
 return {status:'sukses',dipindahkan:1,bytes:bytes.length,diverifikasi:true};
}
Deno.serve(async request=>{
 const origin=request.headers.get('Origin')||'',headers={'Content-Type':'application/json','Cache-Control':'no-store',Vary:'Origin','X-SLA-Revision':'operations-supabase-20261204-invoice-immediate'};
 const reply=(data,status=200)=>Response.json(data,{status,headers});
 if(origin&&!ORIGINS.has(origin))return reply({status:'gagal',pesan:'Origin tidak diizinkan.'},403);
 if(origin){headers['Access-Control-Allow-Origin']=origin;headers['Access-Control-Allow-Headers']='authorization,apikey,content-type';headers['Access-Control-Allow-Methods']='POST,OPTIONS';}
 if(request.method==='OPTIONS')return new Response(null,{status:204,headers});
 if(request.method!=='POST')return reply({status:'gagal',pesan:'Gunakan POST.'},405);
 let scheduler=false;
 try{
  const raw=await request.text();if(raw.length>8*1024*1024)throw new ApiError(413,'Permintaan terlalu besar.');
  let p;try{p=JSON.parse(raw);}catch{throw new ApiError(400,'Permintaan tidak valid.');}if(!p||typeof p!=='object'||Array.isArray(p))throw new ApiError(400,'Permintaan tidak valid.');
  if(p.action==='openInvoiceDocument')return reply(await openInvoiceDocument(p.token,p.download===true));
  if(['processQueue','scanTickets','scanProspects','scanWarranty','scanStorage','dryRunReminders','health','migrateBugEvidence','importBugEvidence'].includes(p.action)){
   if(!await jobAuthorized(request))throw new ApiError(401,'Akses scheduler ditolak.');
   scheduler=true;
   if(p.action==='importBugEvidence')return reply(await importBugEvidence(p));
   if(p.action==='migrateBugEvidence')return reply(await migrateBugEvidence());
   if(p.action==='health'){const c=await rest('sla_ops_control?select=enabled,cutover_at&limit=1');return reply({status:'sukses',control:c[0],providerConfigured:!!(Deno.env.get('FONNTE_TOKEN')||Deno.env.get('FONNTE_TOKEN_CADANGAN')),runtime:'supabase'});}
   if(p.action==='dryRunReminders'){const snapshot=await rpc('sla_ops_snapshot',{});return reply({status:'sukses',results:await Promise.all(['ticket','prospect','warranty','storage'].map(k=>scan(k,true,snapshot)))});}
   return reply(p.action==='processQueue'?{status:'sukses',...await sendQueue(null,5)}:await scan({scanTickets:'ticket',scanProspects:'prospect',scanWarranty:'warranty',scanStorage:'storage'}[p.action]));
  }
  const a=await actorFor(request),b=requireAction(p,a);
  if(p.action==='relayWA')return reply(await relay(p,a,b));
  if(p.action==='ticketNotice')return reply(await ticketNotice(request,p,a,b));
   if(p.action==='syncCRM'){
    const response=await fetch(BASE+'/rest/v1/rpc/sla_sync_workspace_crm',{
     method:'POST',headers:{apikey:PUBLIC,Authorization:request.headers.get('authorization'),'Content-Type':'application/json'},
     body:JSON.stringify({p_branch:b,p_source:String(p.sumberTransaksi||''),p_reference:String(p.referensiTransaksi||'')}),
     signal:AbortSignal.timeout(20000)
    });
    const result=await response.json().catch(()=>null);
    if(!response.ok||result?.status!=='sukses'){
     const status=[400,401,403,404].includes(response.status)?response.status:503;
     throw new ApiError(status,status===503?'Sinkronisasi CRM belum berhasil.':result?.message||'Akses sinkronisasi CRM ditolak.');
    }
    return reply({status:'sukses',mode:result.mode});
   }
  if(p.action==='broadcastCRM')return reply(await broadcast(p,a,b));
  if(p.action==='invoiceReminder')return reply(await invoiceReminder(p,a,b));
  if(p.action==='ticketInvoices')return reply(await ticketInvoices(p,a,b));
  if(p.action==='invoiceFollowups'){
   const taskId=p.taskId??null;
   if(taskId!==null&&(typeof taskId!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(taskId)))
    throw new ApiError(400,'ID tugas follow-up tidak valid.');
   const tasks=await rpc('sla_ops_invoice_followup',{p_branch:b,p_task:taskId,p_actor:a.username});
   return reply({status:'sukses',tasks});
  }
  if(p.action==='laporBug')return reply(await bugReport(p,a,b));
  if(p.action==='getBugReports')return reply(await reports(b));
  if(p.action==='getOperationsStatus'){const rows=await rest('sla_ops_outbox?cabang=eq.'+b+'&state=in.(failed,uncertain)&select=id,kind,state,last_error,created_at&order=created_at.desc&limit=50');return reply({status:'sukses',data:rows});}
  throw new ApiError(400,'Tindakan tidak tersedia.');
 }catch(e){console.error('operations request error',e.name,e.message);return reply({status:'gagal',pesan:e instanceof ApiError?e.message:'Layanan operasional belum berhasil. Silakan coba lagi.',...(scheduler?{diagnostic:{resource:e.databaseResource,code:e.databaseCode,httpStatus:e.upstreamStatus,message:e.databaseMessage||e.message}}:{})},e instanceof ApiError?e.status:503);}
});

