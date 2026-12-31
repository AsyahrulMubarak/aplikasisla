'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
process.env.TZ = 'Asia/Makassar';
const read = file => fs.readFileSync(__dirname + '/../' + file, 'utf8');
const edge = read('supabase/functions/sla-payroll-attendance/index.ts');
const html = read('slipgaji.html');
const payroll = html.slice(html.indexOf('        function normalisasiCabangPayroll'), html.indexOf('        function generateSlipIndividu'));
const nama = 'Pegawai Uji';
const at = (d, t) => d + 'T' + t + '+08:00';
const record = (d, t, type, status = '') => ({
  nama_pegawai: nama, waktu_absen: at(d, t), tipe_absen: type, status_disiplin: status
});
const leave = (d, jenis = 'Sakit', t = '07:00:00') => ({
  id_pengajuan: 'PGJ-' + d, nama_pegawai: nama, status: 'Disetujui', jenis,
  tanggal_mulai: d, tanggal_selesai: jenis === 'Izin' ? d : null, waktu_pengajuan: at(d, t)
});
const returned = (d, t, end = '17:00:00') => [
  record(d, t, t < '12:00:00' ? 'Masuk' : 'Masuk Setelah Istirahat'), record(d, end, 'Keluar')
];
const manual = d => [record(d,'13:30:00','Koreksi - Absen Masuk','Koreksi Manual'),
  record(d,'17:00:00','Koreksi - Absen Keluar','Koreksi Manual')];

// Exercise the actual API projection and the slip's column mapping together.
async function slip(leaves, rows, {period = '2026-12', now = '2027-01-31T23:00:00+08:00', outside = '',
  role = 'admin', branch = 'Kendari', holidays = ''} = {}) {
  class Clock extends Date { constructor(...args) { super(...(args.length ? args : [now])); } }
  const api = vm.createContext({Date: Clock, Intl, Deno: {env: {get() {}}, serve() {}}});
  vm.runInContext(edge, api);
  api.allRows = async (table, query) => {
    if (table === 'pengajuan_cuti') return leaves;
    assert.equal(table, 'absensi');
    return decodeURIComponent(query).includes('waktu_absen=gte.' + period) ? rows : [];
  };
  const {data: [headers, ...values]} = await api.getAbsence({periode: period}, {role:'manager', access:'Semua'});
  const attendance = values.map(row => Object.fromEntries(headers.map((key, i) => [key, row[i]])));
  const ctx = vm.createContext({
    Date: Clock, globalAbsen: attendance, globalTickets: [], formatRp: n => 'Rp ' + Math.round(n),
    globalUsers: [{'Nama Asli': nama, 'Gaji Pokok': 2700000, 'Bonus Tambahan': 'Bonus Disiplin=300000',
      Role: role, Hak_Akses_Cabang: branch}],
    ambilVariabelPayroll: () => ({luarKota: outside, liburTambahan: holidays, fee: 0, kasbon: 0})
  });
  vm.runInContext(payroll, ctx);
  const result = ctx.kalkulasiGajiPegawai(nama, period, 27);
  const cells = d => {
    const row = result.barisHTML.split('<tr ').find(line => line.includes(d.split('-').reverse().join('/')));
    return [...row.matchAll(/<td(?:\s[^>]*)?>([\s\S]*?)<\/td>/g)].map(m => m[1].replace(/<[^>]*>/g,''));
  };
  return {result, cells, attendance};
}

test('Sakit pagi disetujui dan masuk siang membayar dari 08.00 tanpa menggandakan sesi', async () => {
  const d = '2026-12-16';
  const {cells, result, attendance} = await slip([leave(d,'Sakit','08:11:12')], returned(d,'14:16:10','17:53:27'));
  assert.deepEqual(cells(d).slice(1,6), ['08:00','-','14:16:10','17:53:27','09:53:27']);
  assert.match(cells(d)[8], /00:53:27.*4454/);
  assert.equal(result.countTelatPagi, 0);
  assert.equal(result.totalPotongan, 0);
  assert.equal(attendance.length, 3);
  assert.equal(new Date(attendance[0]['Waktu Absen']).toISOString(), '2026-12-16T00:11:12.000Z');
});

for (const [hour, first, exempt] of [
  ['08:40:33','08:40:33',true], ['11:59:59','11:59:59',true], ['12:00:00','-',true],
  ['12:00:01','08:00',true], ['13:30:00','08:00',true], ['13:30:01','08:00',false]
]) test('Batas kembali sakit lanjutan pada ' + hour + ' WITA', async () => {
  const d = '2026-12-18';
  const {cells, attendance} = await slip([leave('2026-12-16')], returned(d,hour));
  assert.equal(attendance.find(r => r['Waktu Absen'].startsWith(d))['Tanggal Mulai Sakit'], '2026-12-16');
  assert.equal(cells(d)[1], first);
  if (hour >= '12:00:00') assert.equal(cells(d)[3], hour);
  const next = await slip([leave('2026-12-16'), leave('2026-12-28')], returned(d,hour));
  assert.equal(next.cells('2026-12-28')[1], exempt ? '08:00' : '-');
  assert.match(next.cells('2026-12-29')[7], /Kuota Habis/);
});

test('Lanjutan menunggu sampai 13.30 sebelum memberi autofill sehari penuh', async () => {
  const d = '2026-12-18';
  for (const [time, start] of [['13:30:00','-'],['13:30:01','08:00']]) {
    const {cells} = await slip([leave('2026-12-17')], [], {now: at(d,time)});
    assert.equal(cells(d)[1], start);
    assert.doesNotMatch(cells(d)[7], /Alpa|Kuota Habis/);
  }
});

test('Perangkat di luar WITA tetap membaca waktu kerja dan batas kembali dalam WITA', async () => {
  const zone = process.env.TZ;
  try {
    process.env.TZ = 'Asia/Jakarta';
    const d = '2026-12-18';
    const {cells} = await slip([leave('2026-12-16'), leave('2026-12-28')], returned(d,'13:30:01'));
    assert.deepEqual(cells(d).slice(1,6), ['08:00','-','13:30:01','17:00:00','09:00:00']);
    // Kembali setelah 13.30 menggunakan jatah pagi ketiga, menyisakan jatah siang.
    assert.deepEqual(cells('2026-12-28').slice(1,6), ['-','-','13:30','17:00','03:30:00']);
  } finally { process.env.TZ = zone; }
});

test('Sakit pagi dengan absen siang dan keluar asli menyisakan satu sesi siang untuk sakit berikutnya', async () => {
  const {cells, result} = await slip([
    leave('2026-12-16','Sakit','08:11:12'), leave('2026-12-17','Sakit','08:10:33'),
    leave('2026-12-28','Sakit','13:57:14')
  ], [
    ...returned('2026-12-16','14:16:10','17:53:27'),
    ...returned('2026-12-18','08:40:33','17:02:45'),
    ...returned('2026-12-31','08:04:08')
  ]);
  assert.deepEqual(cells('2026-12-16').slice(1,6), ['08:00','-','14:16:10','17:53:27','09:53:27']);
  assert.match(cells('2026-12-16')[8], /00:53:27.*4454/);
  for (const day of ['17','28'])
    assert.deepEqual(cells('2026-12-'+day).slice(1,6), ['08:00','-','13:30','17:00','09:00:00']);
  const partial = cells('2026-12-29');
  assert.deepEqual(partial.slice(1,7), ['-','-','13:30','17:00','03:30:00','Rp 38889']);
  assert.doesNotMatch(partial[7], /Kuota Habis|Alpa|Lupa/);
  assert.deepEqual(partial.slice(8), ['+ Rp 0','- Rp 0']);
  assert.deepEqual(cells('2026-12-30').slice(1,7), ['-','-','-','-','-','-']);
  assert.match(cells('2026-12-30')[7], /Kuota Habis/);
  assert.equal(result.countTelatPagi, 0);
});

test('Masuk sebelum sakit tidak ditimpa autofill saat kembali siang', async () => {
  const d = '2026-12-16';
  const {cells} = await slip([leave(d,'Sakit','09:10:00')],
    [record(d,'08:15:00','Masuk'), ...returned(d,'13:00:00')]);
  assert.deepEqual(cells(d).slice(1,6), ['08:15:00','09:10:00','13:00:00','17:00:00','08:45:00']);
});

test('Tiga kali sakit pagi menyisakan tiga sesi siang. Hari libur dan pengajuan ganda tidak mengurangi jatah lagi', async () => {
  const days = ['01','02','03'].map(d => '2026-12-' + d);
  const leaves = [...days.map(d => leave(d)), leave('2026-12-04'), leave('2026-12-05')];
  const rows = days.flatMap(d => returned(d,'13:30:00'));
  const {cells} = await slip(leaves, rows, {holidays:'7'});
  for (const day of ['04','05','08']) {
    assert.deepEqual(cells('2026-12-'+day).slice(1,6), ['-','-','13:30','17:00','03:30:00']);
  }
  for (const day of ['06','07','09']) assert.equal(cells('2026-12-'+day)[5], '-');
  assert.match(cells('2026-12-09')[7], /Kuota Habis/);
});

test('Sisa siang mengikuti jam selesai teknisi Raha dan tidak menghasilkan lembur', async () => {
  const {cells} = await slip([leave('2026-12-01'),leave('2026-12-02')],
    returned('2026-12-01','13:00:00','20:00:00'), {role:'teknisi', branch:'Raha'});
  const day = cells('2026-12-04');
  assert.deepEqual(day.slice(1,7), ['-','-','13:30','20:00','06:30:00','Rp 54167']);
  assert.deepEqual(day.slice(8), ['+ Rp 0','- Rp 0']);
  assert.match(cells('2026-12-05')[7], /Kuota Habis/);
});

test('Sakit setelah bekerja menyisakan jatah pagi tanpa memberikan jam pulang tambahan', async () => {
  const {cells} = await slip([leave('2026-12-01','Sakit','13:30:00')], [record('2026-12-01','08:00:00','Masuk')]);
  assert.deepEqual(cells('2026-12-04').slice(1,7), ['08:00','-','-','-','05:30:00','Rp 61111']);
  assert.match(cells('2026-12-05')[7], /Kuota Habis/);
});

test('Pengajuan baru yang berakhir sebelum 13.30 memakai kuota, hari keempat hanya membayar sesi fisik', async () => {
  const d = '2026-12-18';
  const {cells} = await slip([leave('2026-12-15'),leave('2026-12-16')], [
    ...returned('2026-12-15','12:15:00'), ...returned(d,'12:35:00')
  ]);
  assert.deepEqual(cells(d).slice(1,6), ['-','-','12:35:00','17:00:00','04:25:00']);
  assert.match(cells(d)[7], /Kuota Habis/);
});

test('Lanjutan dari bulan sebelumnya dibebaskan, kuota baru tetap tiga hari', async () => {
  const {cells} = await slip([leave('2026-12-31'), leave('2027-01-04')],
    returned('2027-01-01','13:30:00'), {period:'2027-01'});
  assert.equal(cells('2027-01-01')[1], '08:00');
  assert.equal(cells('2027-01-06')[1], '08:00');
  assert.match(cells('2027-01-07')[7], /Kuota Habis/);
});

test('Izin dengan koreksi sah dihitung sebagian, baik hari biasa maupun luar kota', async () => {
  const d = '2026-12-23';
  const rows = [];
  for (let i=1; i<=31; i++) {
    const date = '2026-12-' + String(i).padStart(2,'0');
    if (![11,12,23].includes(i) && new Date(at(date,'12:00:00')).getDay() !== 0)
      rows.push(...returned(date,i===15 ? '09:00:37' : '08:00:00'));
  }
  for (const outside of ['', '23,24']) {
    const {result, cells} = await slip([leave('2026-12-11','Izin'),leave('2026-12-12','Izin'),leave(d,'Izin')],
      [...rows,...manual(d)], {outside});
    assert.deepEqual([result.countTelatPagi, result.countIzinFull, result.countAlpa], [1,2,0]);
    assert.equal(result.arrayTunjangan[0].nominal, 300000);
    assert.equal(result.bonusKehadiranPenuh, 0);
    assert.equal(cells(d)[5], '03:30:00');
    assert.equal(cells(d)[6], outside ? 'Rp 77778' : 'Rp 38889');
  }
});

test('Autofill, koreksi keluar saja, dan sesi setelah jam kerja tidak membatalkan izin penuh', async () => {
  const d = '2026-12-23';
  for (const rows of [[record(d,'13:30:00','Masuk','Lupa Absen Masuk (Auto)'), manual(d)[1]],
    [manual(d)[1]], [record(d,'17:10:00','Koreksi - Absen Masuk','Koreksi Manual'),record(d,'18:00:00','Keluar')]]) {
    assert.equal((await slip([leave(d,'Izin')], rows)).result.countIzinFull, 1);
  }
});

test('Koreksi masuk setelah istirahat yang sah mempertahankan bonus hadir tanpa izin penuh', async () => {
  const d = '2026-12-01';
  const {result} = await slip([leave(d,'Izin')], [
    record(d,'13:30:00','Koreksi - Masuk (Setelah Istirahat)','Koreksi Manual'), record(d,'17:00:00','Keluar')
  ], {now: at(d,'18:00:00')});
  assert.equal(result.countIzinFull, 0);
  assert.equal(result.bonusKehadiranPenuh, 200000);
});

test('Slip November tetap memakai perhitungan lama untuk sakit, kuota, dan izin', async () => {
  const d = '2026-11-18', i = '2026-11-23';
  const {cells, result} = await slip([leave('2026-11-16'), leave('2026-11-19'), leave(i,'Izin')],
    [...returned(d,'12:30:00'),...manual(i)], {period:'2026-11'});
  assert.equal(cells(d)[1], '-');
  assert.match(cells('2026-11-19')[7], /Kuota Habis/);
  assert.equal(result.countIzinFull, 1);
});
