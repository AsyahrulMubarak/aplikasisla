import {test} from 'node:test';import assert from 'node:assert/strict';import {calculate} from '../supabase/functions/sla-performance-credit/engine.mjs';
export function source(){return {period:'2026-11',profile:{username:'tech',name:'Teknisi A',branch:'Kendari'},tickets:[{id_tiket:'TKT-1',teknisi:'Teknisi A, Teknisi B',status:'Selesai',waktu_lapor:'2026-11-02T08:00:00+08:00',waktu_selesai:'2026-11-05T10:00:00+08:00',tenggat_waktu:'2026-11-05T17:00:00+08:00',tenggat_respon:'2026-11-02T12:00:00+08:00',waktu_respon:'2026-11-02T09:00:00+08:00',penilaian_teknisi:{achievement:{grade:'S',points:16,completedAt:'2026-11-05T10:00:00+08:00',members:[{name:'Teknisi A',share:50},{name:'Teknisi B',share:50}]}}}],warranties:[{id_garansi:'GRS-1',referensi_tiket_nota:'TKT-1',tanggal_mulai:'2026-11-05T10:00:00+08:00',tanggal_habis:'2026-12-05T10:00:00+08:00'}]};}

test('warranty claims and Cancel/Batal give zero achievement; warranty work still has SLA accountability',()=>{
 for(const patch of [{garansi_asal:'GRS-OLD'},{referensi_tiket_asal:'TKT-OLD'},{status:'Cancel'},{status:'Batal'},{status:'Outsource'}]){
  const s=source();Object.assign(s.tickets[0],patch);let r=calculate(s);assert.equal(r.achieved,0);assert.equal(r.points.length,0);assert.equal(r.unfinished.length,0);
  delete s.tickets[0].penilaian_teknisi.achievement;r=calculate(s);assert.equal(r.unfinished.length,0);
  if(patch.garansi_asal||patch.referensi_tiket_asal)assert.equal(r.counts.workTotal,1);
 }
});
test('November calendar in WITA, target and exact achievement shares; bonus inputs ignored',()=>{const s=source();let r=calculate(s);assert.equal(r.days,25);assert.equal(r.achieved,8);assert.equal(r.target,25.9615);s.tickets[0].bobot_poin=100000;s.tickets[0].poin_performa=999;assert.deepEqual(calculate(s),r);s.tickets[0].penilaian_teknisi.achievement.members[0].share=75;assert.equal(calculate(s).achieved,12);});
test('grade without posted achievement earns zero and blocks premature review',()=>{const s=source();s.tickets[0].penilaian_teknisi={grade:{value:'S',points:16,status:'approved'}};const r=calculate(s);assert.equal(r.achieved,0);assert.equal(r.unfinished.length,1);assert.equal(r.complete,false);});
test('credit follows total 80 without a separate SLA minimum',()=>{const s=source();s.tickets[0].penilaian_teknisi.achievement.points=64;s.tickets[0].waktu_selesai='2026-11-06T10:00:00+08:00';s.tickets[0].penilaian_teknisi.achievement.completedAt=s.tickets[0].waktu_selesai;const r=calculate(s);assert.equal(r.values.P,100);assert.equal(r.values.K,0);assert.equal(r.score,80);assert.equal(r.pass,true);assert.equal(r.credit,1);});
test('passes all six aspects and generates at most one performance credit',()=>{const s=source();s.tickets[0].penilaian_teknisi.achievement.points=64;const r=calculate(s);assert.equal(r.complete,true);assert.equal(r.score,100);assert.equal(r.credit,1);});

test('exactly 80 earns credit; below 80 does not, regardless of display rounding',()=>{
 const s=source(),t=s.tickets[0];t.penilaian_teknisi.achievement.points=32;
 for(let n=2;n<=4;n++){const next=structuredClone(t);next.id_tiket='TKT-'+n;next.tenggat_waktu='2026-11-04T17:00:00+08:00';if(n>=3)next.waktu_respon='2026-11-02T13:00:00+08:00';s.tickets.push(next);}
 let r=calculate(s);assert.equal(r.complete,true);assert.equal(r.values.K,25);assert.equal(r.values.R,50);assert.equal(r.score,80);assert.equal(r.credit,1);
 t.penilaian_teknisi.achievement.points=(27*25/26)*(1-.000001818182)*2;s.tickets.slice(1).forEach(x=>x.penilaian_teknisi.achievement.points=0);
 r=calculate(s);assert.equal(r.score,79.9999);assert.equal(r.pass,false);assert.equal(r.credit,0);assert.match(r.reasons.join(' '),/di bawah 80/);
});
test('zero denominator remains missing, never assumed perfect or reweighted',()=>{const s=source();s.warranties=[];const r=calculate(s);assert.equal(r.values.G,null);assert.equal(r.score,null);assert.equal(r.pass,false);});
test('pending needs evidence; external dependency does not penalize',()=>{const s=source();s.tickets[0].keterangan='Pending: menunggu part';assert.equal(calculate(s).complete,false);const r=calculate(s,{decisions:{'T:TKT-1':{outcome:'exempt',note:'Menunggu part dari pemasok; dokumen pengadaan'}}});assert.equal(r.values.T,100);assert.equal(r.complete,true);});
test('verified fault applies once per root; unknown/forged cases rejected',()=>{const s=source();s.tickets[0].keterangan='Pending';s.tickets[0].riwayat_penggantian_teknisi=[{dari:'Teknisi A',ke:'Teknisi B',waktu:'2026-11-06T10:00:00+08:00'}];const input={decisions:{'T:TKT-1':{outcome:'fault',note:'Persiapan alat terbukti kurang',root:'insiden-1'},'U:TKT-1':{outcome:'fault',note:'Pergantian akibat persiapan yang sama',root:'insiden-1'}}};assert.throws(()=>calculate(s,input),/Satu akar/);input.decisions['U:TKT-1'].outcome='exempt';const r=calculate(s,input);assert.equal(r.values.T,0);assert.equal(r.values.U,100);assert.throws(()=>calculate(s,{decisions:{'T:FORGED':{}}}),/Kasus sudah berubah/);});
test('proration requires evidence and never grants points or reduces target for lateness',()=>{const s=source();assert.throws(()=>calculate(s,{effectiveDays:10}),/bukti/);const r=calculate(s,{effectiveDays:13,targetReason:'Izin penuh disetujui dan tugas kantor tercatat'});assert.equal(r.target,13.5);assert.equal(r.achieved,8);assert.throws(()=>calculate(s,{effectiveDays:26}),/Hari penugasan/);});
test('month attribution uses completion snapshot, not approval or bonus-payment date',()=>{const s=source();s.tickets[0].penilaian_teknisi.achievement.completedAt='2026-12-01T00:00:00+08:00';assert.equal(calculate(s).achieved,0);s.tickets[0].waktu_selesai=s.tickets[0].penilaian_teknisi.achievement.completedAt='2026-11-30T23:59:59+08:00';assert.equal(calculate(s).achieved,8);});
test('reopened ticket or changed completion date requires correction before credit',()=>{const s=source();s.tickets[0].status='On Progress';assert.equal(calculate(s).achieved,0);assert.match(calculate(s).reasons.join(' '),/koreksi hasil/);});
test('old episode deadlines survive replacement; operational handover before deadline is not a failed job',()=>{const s=source();s.tickets[0].teknisi='Teknisi B';s.episodes=[{id:1,id_tiket:'TKT-1',teknisi:'Teknisi A',pengganti:'Teknisi B',waktu_pergantian:'2026-11-03T10:00:00+08:00',tenggat_waktu:'2026-11-05T17:00:00+08:00',tenggat_respon:'2026-11-02T12:00:00+08:00',waktu_respon:'2026-11-02T09:00:00+08:00',status:'On Progress'}];let r=calculate(s);assert.equal(r.counts.workTotal,0);assert.equal(r.counts.responseGood,1);assert.equal(r.cases[0].kind,'U');s.episodes[0].waktu_pergantian='2026-11-06T10:00:00+08:00';r=calculate(s);assert.equal(r.counts.workTotal,1);assert.equal(r.counts.workGood,0);});
test('a preserved response follows its original technician through repeated team changes',()=>{
 const s=source(),t=s.tickets[0];
 t.sla_respon_teknisi='Teknisi A';
 const episode={id:1,id_tiket:t.id_tiket,teknisi:'Teknisi A',pengganti:'Teknisi B',waktu_pergantian:'2026-11-03T10:00:00+08:00',tenggat_respon:t.tenggat_respon,waktu_respon:t.waktu_respon,status:'On Progress'};
 s.episodes=[episode,{...episode,id:2,teknisi:'Teknisi B',pengganti:t.teknisi,waktu_pergantian:'2026-11-04T10:00:00+08:00'}];
 assert.deepEqual(calculate(s).responseTickets.map(x=>x.id),['TKT-1']);
 assert.equal(calculate({...s,profile:{username:'tech2',name:'Teknisi B'}}).counts.responseTotal,0);
 t.teknisi='Teknisi B';
 assert.deepEqual(calculate(s).responseTickets.map(x=>x.id),['TKT-1 · episode 1']);
 assert.equal(calculate({...s,profile:{username:'tech2',name:'Teknisi B'}}).counts.responseTotal,0);
});
