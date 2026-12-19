// Pure planning rules shared by the scheduler and its regression tests.
export const norm = value => String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
export const branchOf = row => norm(row.cabang) === 'raha' ? 'Raha' : 'Kendari';
export function phone(value) {
 const n=String(value||'').replace(/[\s().+-]/g,'').replace(/^0062/,'62').replace(/^0/,'62').replace(/^8/,'628');
 return /^62\d{8,13}$/.test(n)?n:'';
}
export const day = value => new Date(new Date(value).getTime()+8*3600000).toISOString().slice(0,10);
const at=(d,h)=>Date.parse(d+'T00:00:00+08:00')+h*3600000;
export function workHours(start,end,branch) {
 const a=Date.parse(start),b=Date.parse(end);if(!Number.isFinite(a)||!Number.isFinite(b)||a>=b)return 0;
 let total=0;
 for(let d=day(a),count=0;at(d,0)<b&&count<36600;d=day(at(d,36)),count++){
  if(new Date(d+'T12:00:00+08:00').getUTCDay()===0)continue;
  for(const [from,to] of [[8,12],[13.5,15],[16,branch==='Raha'?20:17]])total+=Math.max(0,Math.min(b,at(d,to))-Math.max(a,at(d,from)));
 }
 return total/3600000;
}
const names = text => [...new Set(String(text||'').split(/[,;\n]/).map(norm).filter(Boolean))];
const scope=(u,b)=>norm(u.hak_akses_cabang||u.cabang)==='semua'||branchOf({cabang:u.hak_akses_cabang||u.cabang})===b;
function namedRecipients(users,text){
 const wanted=names(text);
 return users.filter(u=>u.account_active!==false&&wanted.includes(norm(u.nama_asli||u.username)));
}
function managers(users,b){return users.filter(u=>u.account_active!==false&&['manager','direktur'].includes(norm(u.role))&&scope(u,b));}
function admins(users,b){return users.filter(u=>u.account_active!==false&&scope(u,b)&&(norm(u.role)===(b==='Raha'?'admin_raha':'admin')||(norm(u.role)==='admin'&&norm(u.hak_akses_cabang)==='semua')));}
export function messages(users,text){return [...new Set(users.map(u=>phone(u.no_wa)).filter(Boolean))].map(p=>({phone:p,message:text}));}
const pick=(r,keys)=>Object.fromEntries(keys.map(k=>[k,r[k]??null]));
const guard=(table,id,row,keys)=>({table,id,expected:pick(row,keys)});
const markerExists=(row,m)=>String(row.status_peringatan||'').includes(m);
const ticketText=(t,title,detail)=>`${title}\n\nCabang ${branchOf(t)}\n🎫 *ID Tiket:* ${t.id_tiket}\n🏢 *Klien:* ${t.klien_lokasi||'-'}\n🛠️ *Pekerjaan:* ${t.jenis_pekerjaan||'-'}\n\n${detail}\n🌐 https://aplikasisla.vercel.app/`;
const appointmentTime = new Intl.DateTimeFormat('id-ID', {
 timeZone:'Asia/Makassar', dateStyle:'long', timeStyle:'short',
});
export function ticketReminders(tickets,users,warranties,now=new Date(),technicianClocks=null){
 const events=[],h=Number(new Date(now.getTime()+8*3600000).getUTCHours()),sunday=new Date(now.getTime()+8*3600000).getUTCDay()===0;
 for(const t of tickets){
  const b=branchOf(t),status=norm(t.status),close=b==='Raha'?20:17;
  const branchOpen=!sunday&&h>=8&&h<close;
  const unassigned=['','-','belum ditugaskan'].includes(norm(t.teknisi));
  const appointment=Date.parse(t.jadwal_klien);
  const untilAppointment=appointment-now.getTime();
  if(unassigned&&untilAppointment>0&&untilAppointment<=2*3600000&&!['selesai','closed','cancel','batal'].includes(status)){
   const target=messages(admins(users,b),ticketText(t,'*PENGINGAT JANJI KLIEN*',
    `Jadwal ${appointmentTime.format(appointment)} WITA. Teknisi masih belum ditentukan. Mohon tugaskan teknisi sebelum jadwal.`));
   if(target.length)events.push({key:`ticket:${b}:${t.id_tiket}:janji:${t.versi_jadwal}`,branch:b,kind:'ticket_reminder',
    guard:{...guard('tiket',t.id_tiket,t,['jadwal_klien','versi_jadwal']),appointmentReminder:true},messages:target});
  }
  if(['cancel','batal','pending','outsource'].includes(status))continue;
  const g=guard('tiket',t.id_tiket,t,['status','teknisi','waktu_lapor','waktu_penugasan','waktu_selesai','waktu_respon','tenggat_respon','tenggat_waktu','tenggat_pengganti']);
  if(t.jadwal_klien) Object.assign(g.expected,pick(t,['jadwal_klien','versi_jadwal']));
  const add=(marker,recipients,text,extra={})=>{
   if(markerExists(t,marker))return;
   const target=messages(recipients,text);if(!target.length)return;
   // Deadline/assignment changes start a new reminder cycle; retries reuse the same key.
   const cycle=[t.waktu_penugasan||t.waktu_lapor,t.tenggat_respon,t.tenggat_pengganti||t.tenggat_waktu];
   if(t.jadwal_klien&&['ADMIN_SLA_FAILED','MANAJEMEN_MENUNGGU_3H'].includes(marker))cycle.push(t.versi_jadwal);
   events.push({key:`ticket:${b}:${t.id_tiket}:${marker}:${cycle.join('|')}`,branch:b,kind:'ticket_reminder',guard:{...g,...extra},marker,messages:target});
  };
  if(['selesai','closed'].includes(status)){
   if(branchOpen&&!warranties.some(w=>w.referensi_tiket_nota===t.id_tiket&&branchOf(w)===b)&&workHours(t.waktu_selesai,now,b)>=9)
    add('ADMIN_NOTA_FAILED',[...admins(users,b),...managers(users,b)],ticketText(t,'🚨 *SLA ADMIN GAGAL (BUAT NOTA)*','Tiket selesai sudah lebih dari 9 jam kerja belum dibuatkan nota dan garansi. Mohon segera diproses.'),{noWarranty:true});
   continue;
  }
  if(unassigned){
   const late=t.jadwal_klien
    ? t.distribusi_terlambat||(!t.waktu_distribusi_pertama&&Date.parse(t.tenggat_distribusi_jadwal)<=now.getTime())
    : workHours(t.waktu_lapor,now,b)>=27;
   if(branchOpen&&late){
    add('ADMIN_SLA_FAILED',admins(users,b),ticketText(t,'⚠️ *SLA ADMIN GAGAL (BUTUH TEKNISI)*','Tiket sudah menunggu penugasan lebih dari 3 hari kerja. Mohon segera tugaskan teknisi.'));
    add('MANAJEMEN_MENUNGGU_3H',managers(users,b),ticketText(t,'⚠️ *ESKALASI TIKET MENUNGGU TEKNISI*','Tiket sudah menunggu penugasan lebih dari 3 hari kerja. Mohon evaluasi dan arahkan Admin untuk menetapkan teknisi.'));
   }
   continue;
  }
  const clock=technicianClocks?.get(t.id_tiket);
  if(technicianClocks ? !clock : !branchOpen)continue;
  const tech=namedRecipients(users,t.teknisi);
  const responseHours=clock ? (clock.sisa_respon_detik ?? Infinity)/3600 : workHours(now,t.tenggat_respon,b);
  if(['menunggu','claim garansi'].includes(status)&&!t.waktu_respon&&t.tenggat_respon&&Number.isFinite(Date.parse(t.tenggat_respon))&&responseHours<=0.25)
   add('RESPON_WARNED',tech,ticketText(t,'🚨 *DARURAT: SLA RESPON*',t.jadwal_klien
    ? 'Waktu respons pertama tersisa paling lama 15 menit kerja atau telah lewat. Segera konfirmasi terima tugas.'
    : 'Waktu respons pertama tersisa paling lama 15 menit kerja atau telah lewat. Segera tekan On Progress.'));
  const deadline=t.tenggat_pengganti||t.tenggat_waktu;
  const workRemaining=clock ? (clock.sisa_pengerjaan_detik ?? Infinity)/3600 : workHours(now,deadline,b);
  if(deadline&&Number.isFinite(Date.parse(deadline))&&!(untilAppointment>0)&&workRemaining<=2)
   add('PENGERJAAN_WARNED',tech,ticketText(t,'⏰ *PERINGATAN SLA PENGERJAAN*','Waktu pengerjaan tersisa paling lama 2 jam kerja atau telah lewat. Segera selesaikan atau ajukan Pending beserta alasannya.'));
 }
 return events;
}
export function stoppedProspect(status){return !norm(status)||/closing|deal|cancel|batal|tanpa keterangan|on progress|proses servis|proses service|pending/.test(norm(status));}
export function lastFollowUp(p){
 let date=p.waktu_follow_up_terakhir||p.tanggal_input;
 const matches=[...String(p.riwayat_follow_up||'').matchAll(/\[(\d{2})\/(\d{2})\/(\d{4})/g)];
 for(const [,d,m,y] of matches){
  const candidate=`${y}-${m}-${d}`,parsed=Date.parse(candidate+'T00:00:00+08:00');
  if(Number.isFinite(parsed)&&day(parsed)===candidate&&(!Number.isFinite(Date.parse(date))||parsed>Date.parse(date)))date=new Date(parsed).toISOString();
 }
 return date;
}
export function prospectReminders(prospects,users,now=new Date()){
 const events=[];
 for(const p of prospects){
  if(stoppedProspect(p.status_prospek))continue;
  const last=lastFollowUp(p);if(!Number.isFinite(Date.parse(last)))continue;
  const age=Math.round((Date.parse(day(now))-Date.parse(day(last)))/86400000),b=branchOf(p);
  const g=guard('prospek',p.id_prospek,p,['status_prospek','tanggal_input','waktu_follow_up_terakhir','riwayat_follow_up','sales_penanggung_jawab']);
  if(age>=7){events.push({key:`prospect:${b}:${p.id_prospek}:expired:${day(last)}`,branch:b,kind:'prospect_expired',guard:g,messages:messages(namedRecipients(users,p.sales_penanggung_jawab),`⚠️ *PROSPEK HANGUS (7 HARI)*\n\nProspek ${p.nama_calon_customer||'-'} dibatalkan otomatis karena sudah 7 hari tanpa follow up/kejelasan.\n🌐 https://aplikasisla.vercel.app/`)});continue;}
  if(age<=0||age%3!==0||p.waktu_peringatan_crm_terakhir&&day(p.waktu_peringatan_crm_terakhir)===day(now))continue;
  const target=messages(namedRecipients(users,p.sales_penanggung_jawab),`⏰ *WAKTUNYA FOLLOW UP CRM*\n\nSudah ${age} hari belum ada follow up prospek:\n👤 ${p.nama_calon_customer||'-'}\n📦 ${p.kebutuhan||'-'}\n\nSegera hubungi klien dan catat hasilnya di aplikasi SLA. Prospek otomatis hangus setelah 7 hari tanpa follow up. Sisa waktu: ${7-age} hari.`);
  if(target.length)events.push({key:`prospect:${b}:${p.id_prospek}:${day(now)}`,branch:b,kind:'prospect_reminder',guard:g,messages:target});
 }
 return events;
}
const warrantyFollowUpDay=duration=>duration===7?5:duration===30?7:duration>=90&&duration<=365?30:0;
const warrantyCycle=item=>({id:String(item.id),start:new Date(item.tanggal_mulai).toISOString(),end:new Date(item.tanggal_habis).toISOString()});
const sameWarrantyCycle=(a,b)=>a.id===b.id&&Date.parse(a.start)===Date.parse(b.start)&&Date.parse(a.end)===Date.parse(b.end);
function warrantyDate(value){
 const local=new Date(Date.parse(value)+8*3600000),months=['Januari','Februari','Maret','April','Mei','Juni','Juli','Agustus','September','Oktober','November','Desember'];
 return `${local.getUTCDate()} ${months[local.getUTCMonth()]} ${local.getUTCFullYear()}, ${String(local.getUTCHours()).padStart(2,'0')}.${String(local.getUTCMinutes()).padStart(2,'0')} WITA`;
}
export async function warrantyReminders(warranties,tickets,now=new Date()){
 const events=[];
 for(const w of warranties){
  if(norm(w.status)!=='aktif'||w.garansi_hangus_pada)continue;
  const b=branchOf(w),t=tickets.find(t=>t.id_tiket===w.referensi_tiket_nota&&branchOf(t)===b);
  if(!t||norm(t.status)!=='selesai')continue;
  const p=phone(t.no_wa_klien);if(!p)continue;
  const detailed=Array.isArray(w.item_garansi)&&w.item_garansi.length>0;
  // Old cards retain their recorded coverage; job descriptions are never coverage.
  const items=detailed?w.item_garansi:[{id:'legacy',nama:w.barang_jasa,durasi_hari:w.durasi_hari,status:w.status,
   tanggal_mulai:w.tanggal_mulai||w.waktu_diambil||t.waktu_selesai,tanggal_habis:w.tanggal_habis}];
  const active=items.filter(i=>i&&i.id&&String(i.nama||'').trim()&&Number(i.durasi_hari)>0&&norm(i.status)==='aktif'&&
   Number.isFinite(Date.parse(i.tanggal_mulai))&&Date.parse(i.tanggal_mulai)<=now.getTime()&&Date.parse(i.tanggal_habis)>now.getTime());
  const attempts=Array.isArray(w.after_sales_item_attempts)?w.after_sales_item_attempts:[];
  const prior=attempts.flatMap(a=>['sending','sent','uncertain','failed'].includes(a.state)&&Array.isArray(a.items)?a.items:[]);
  const legacyMarker=String(w.follow_up_after_sales_terkirim||'').trim(),legacyDay=Number(legacyMarker.match(/^HARI_(\d+)\b/)?.[1]);
  const due=active.filter(i=>{
   const dueDay=warrantyFollowUpDay(Number(i.durasi_hari));
   if(!dueDay||Math.round((Date.parse(day(now))-Date.parse(day(i.tanggal_mulai)))/86400000)<dueDay)return false;
   if(prior.some(sent=>sameWarrantyCycle(sent,warrantyCycle(i))))return false;
   // Preserve old deliveries while letting other item durations follow their own schedule.
   if(legacyMarker&&!legacyMarker.startsWith('ITEMS_V2')&&(!detailed||legacyDay===dueDay))return false;
   return !attempts.some(a=>['sending','sent','uncertain','failed'].includes(a.state)&&!Array.isArray(a.items)&&
    (!detailed||Number(String(a.legacyMarker||'').match(/^HARI_(\d+)\b/)?.[1])===dueDay));
  });
  if(!due.length)continue;
  const g=guard('garansi',w.id_garansi,w,['status','durasi_hari','follow_up_after_sales_terkirim','tanggal_mulai','tanggal_habis','referensi_tiket_nota','barang_jasa','item_garansi','garansi_hangus_pada']);
  g.ticket=guard('tiket',t.id_tiket,t,['status','no_wa_klien']);
  g.warrantyItemsDue=due.map(warrantyCycle);
  g.warrantyMessageVersion=3;
  g.warrantyAsOfDate=day(now);
  g.warrantyExpiresAt=new Date(Math.min(...due.map(i=>Date.parse(i.tanggal_habis)))).toISOString();
  const lines=due.map((i,n)=>{
   const remaining=Math.round((Date.parse(day(i.tanggal_habis))-Date.parse(day(now)))/86400000);
   return `${n+1}. *${String(i.nama).trim().replace(/\s+/g,' ')}*\n   Masa garansi: ${Number(i.durasi_hari)} hari\n   Berakhir: ${warrantyDate(i.tanggal_habis)}\n   Sisa garansi: ${remaining>0?remaining+' hari kalender':'berakhir hari ini'}`;
  }).join('\n\n');
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(g)))),x=>x.toString(16).padStart(2,'0')).join('');
  const key=`warranty-items:v3:${b}:${hash}`;
  events.push({key,branch:b,kind:'warranty_followup',guard:g,marker:'ITEMS_V2',messages:[{phone:p,message:`Assalamu'alaikum, Sahabat Alfacom.\n\nKami dari *Alfacom Multi Solution* ingin memastikan item yang kami garansikan berfungsi dengan lancar.\n\n*Kartu garansi: ${w.id_garansi}*\n*Item garansi pada tindak lanjut ini:*\n\n${lines}\n\nSisa garansi dihitung berdasarkan tanggal WITA. Jika ada kendala pada item di atas, cek status dan ajukan klaim sebelum masa garansinya berakhir melalui:\nhttps://aplikasisla.vercel.app/?track=${encodeURIComponent(t.id_tiket)}\n\nTerima kasih atas kepercayaannya.`}]});
 }
 return events;
}
function pickupReminderText(warranty,ticket,branch,ready){
 const items=[warranty.barang_jasa,ticket.jenis_pekerjaan]
  .map(value=>String(value??'').split('#').map(part=>part.replace(/\s+/g,' ').trim()).filter(Boolean))
  .find(parts=>parts.length)??['Barang servis'];
 const deadline=new Intl.DateTimeFormat('id-ID',{dateStyle:'long',timeZone:'Asia/Makassar'})
  .format(new Date(Date.parse(day(ready))+7*86400000));
 const details=items.slice(1).join(' · ');
 const mixed=new Set((warranty.item_garansi||[]).map(i=>Number(i.durasi_hari)).filter(days=>days>0)).size>1;
 const policy=mixed
  ? 'Mulai hari ke-8 dikenakan biaya penitipan *Rp1.000 per hari*. Batas pengambilan mengikuti durasi tiap item, minimal 7 hari dan maksimal 30 hari. Garansi item yang belum hangus berlaku penuh sejak barang diambil.'
  : 'Mulai hari ke-8 sejak barang siap diambil, garansi servis hangus dan biaya penitipan *Rp1.000 per hari* berlaku.';
 return [
  "Assalamu'alaikum, Sahabat Alfacom.",
  `*Pengingat pengambilan barang servis*\nBarang Anda sudah siap diambil di *Alfacom ${branch}*.`,
  `*No. tiket:* ${ticket.id_tiket}\n*Barang:* ${items[0]}${details?'\n*Detail:* '+details:''}`,
  `*Batas pengambilan tanpa biaya:* ${deadline} (WITA)\n${policy}`,
  `*Cek status tiket:*\nhttps://aplikasisla.vercel.app/?track=${encodeURIComponent(ticket.id_tiket)}`,
  'Terima kasih.',
 ].join('\n\n');
}
export function storageReminders(warranties,tickets,previous=[],now=new Date()){
 const events=[];
 for(const w of warranties){
  if(!['masa tunggu','belum diambil'].includes(norm(w.status))||w.waktu_diambil)continue;
  const b=branchOf(w),t=tickets.find(t=>t.id_tiket===w.referensi_tiket_nota&&branchOf(t)===b);
  if(!t||norm(t.status)!=='selesai')continue;
  const ready=w.waktu_siap_diambil||t.waktu_selesai;if(!Number.isFinite(Date.parse(ready)))continue;
  const age=Math.round((Date.parse(day(now))-Date.parse(day(ready)))/86400000);
  const g=guard('garansi',w.id_garansi,w,['status','waktu_diambil','waktu_siap_diambil','riwayat_follow_up']);g.ticket=guard('tiket',t.id_tiket,t,['status','waktu_selesai','no_wa_klien']);
  if(age>=31){events.push({key:`storage:${b}:${w.id_garansi}:expired`,branch:b,kind:'storage_expired',guard:g,messages:[]});continue;}
  const due=age>=5&&age<8?5:age>=28&&age<31?28:0;if(!due)continue;
  if(due===5)g.expected.item_garansi=w.item_garansi??[];
  const history=String(w.riwayat_follow_up||''),marks=[...history.matchAll(new RegExp('\\[PENITIPAN_H'+due+':([A-Z]+)','g'))];
  if(marks.length&&['DIPROSES','DIANTREKAN'].includes(marks.at(-1)[1]))continue;
  if(due===5&&(previous.some(p=>p.id_garansi===w.id_garansi&&p.terkirim_pada)||/(HARI[_ ]?5|HARI KE-?5|H-5)/i.test(history)))continue;
  const p=phone(t.no_wa_klien);if(!p)continue;
  const message=due===5?pickupReminderText(w,t,b,ready):`Assalamu'alaikum, Sahabat Alfacom.\n\nBarang servis *${w.barang_jasa||t.jenis_pekerjaan||'-'}* (tiket ${t.id_tiket}) sudah menunggu pengambilan ${age} hari.\n\nMohon segera diambil. Barang mendekati batas penyimpanan 30 hari; mulai hari ke-31 tidak lagi menjadi tanggung jawab penyimpanan Alfacom.\n\nhttps://aplikasisla.vercel.app/?track=${encodeURIComponent(t.id_tiket)}`;
  events.push({key:`storage:${b}:${w.id_garansi}:H${due}`,branch:b,kind:'storage_reminder',guard:g,marker:`PENITIPAN_H${due}`,messages:[{phone:p,message}]});
 }
 return events;
}
