const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const root = path.resolve(__dirname, '..');
const lobbyHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const slipHtml = fs.readFileSync(path.join(root, 'slipgaji.html'), 'utf8');
const backend = fs.readFileSync(path.join(root, 'supabase/functions/sla-payroll-attendance/index.ts'), 'utf8');

function extractFunction(source, name) {
  const match = source.match(new RegExp('^([ \\t]*)function ' + name + '\\([^]*?^\\1\\}', 'm'));
  assert.ok(match, `Missing function: ${name}`);
  return match[0];
}

test('Kendari technicians can open only the personal read-only payroll view', () => {
  const lobbyContext = vm.createContext({
    penggunaAktif: null,
    rolePengguna: user => String(user && user.Role || '').trim().toLowerCase(),
    hakAksesCabangPengguna: user => {
      const value = String(user && user.Hak_Akses_Cabang || '').trim().toLowerCase();
      return value === 'kendari' ? 'Kendari' : value === 'raha' ? 'Raha' : value === 'semua' ? 'Semua' : '';
    },
    roleAdalahManajemenUtama_: role => ['admin', 'manager', 'direktur'].includes(role)
  });
  vm.runInContext(['penggunaBergajiDiizinkanModul_', 'penggunaBolehMengaksesSlipGaji_']
    .map(name => extractFunction(lobbyHtml, name)).join('\n'), lobbyContext);
  const slipContext = vm.createContext({ penggunaAktif: null, String, Array });
  vm.runInContext(['normalisasiCabangSesi', 'penggunaAdalahPegawaiKendariPayroll_',
    'penggunaBolehMembukaSlipGaji_', 'penggunaBolehKelolaPayroll_']
    .map(name => extractFunction(slipHtml, name)).join('\n'), slipContext);
  for (const [role, branch, salary, allowed] of [
    ['teknisi', 'Kendari', 2600000, true], ['teknisi', 'Raha', 0, false],
    ['sales', 'Kendari', 0, false], ['sales', 'Kendari', 2600000, true],
    ['teknisi', 'Raha', 2600000, true]
  ]) {
    const employee = { Role: role, Hak_Akses_Cabang: branch, 'Nama Asli': 'Alif', 'Gaji Pokok': salary };
    slipContext.penggunaAktif = employee;
    assert.equal(lobbyContext.penggunaBolehMengaksesSlipGaji_(employee), allowed);
    assert.equal(slipContext.penggunaBolehMembukaSlipGaji_(), allowed);
    assert.equal(slipContext.penggunaBolehKelolaPayroll_(), false);
  }
  assert.match(slipHtml, /input\.disabled = isLocked \|\| !bolehKelola/);
  assert.match(slipHtml, /Komponen payroll hanya dapat dilihat. Perubahan khusus Manajemen/);
  assert.match(slipHtml, /btn-simpan-variabel'\)\.style\.display = 'none'/);
});

test('backend scopes every technician payroll response to the authenticated employee', async () => {
  const users = [
    { username: 'alif', role: 'teknisi', nama_asli: 'Alif', gaji_pokok: 2600000, hak_akses_cabang: 'Kendari' },
    { username: 'rendi', role: 'teknisi', nama_asli: 'Rendi', gaji_pokok: 2600000, hak_akses_cabang: 'Kendari' }
  ];
  const tickets = [
    { id_tiket: 'A-1', status: 'Selesai', status_pembayaran: 'Lunas', teknisi: 'Alif', bobot_poin: 1, cabang: 'Kendari' },
    { id_tiket: 'R-1', status: 'Selesai', status_pembayaran: 'Lunas', teknisi: 'Rendi', bobot_poin: 1, cabang: 'Kendari' }
  ];
  const payrollCalls = [];
  const context = vm.createContext({
    console, Response, Request, URLSearchParams, AbortSignal, Date, Intl, crypto,
    Deno: { env: { get: key => ({ SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'test-only', SUPABASE_ANON_KEY: 'test-public' })[key] }, serve() {} },
    fetch: async url => {
      const { pathname, searchParams } = new URL(url);
      const table = pathname.split('/').at(-1);
      if (table === 'users') return Response.json(users);
      if (table === 'tiket') return Response.json(tickets.map(r => ({ ...r, tanggal_lunas: '2026-09-10' })));
      if (table === 'payroll_bulanan') {
        payrollCalls.push([searchParams.get('periode'), searchParams.get('nama_pegawai')]);
        return Response.json(users.map(r => ({ nama_pegawai: r.nama_asli, periode: '2026-09', tanggal_libur_tambahan: '5, 12' })));
      }
      if (['sla_transfer_gaji', 'sla_ringkasan_gaji'].includes(table)) return Response.json([]);
      throw Error('Unexpected request ' + table);
    }
  });
  vm.runInContext(backend, context);
  const actor = { username: 'alif', role: 'teknisi', authId: 'self', salary: 2600000,
    name: 'Alif', branch: 'Kendari', homeBranch: 'Kendari' };
  const body = { action: 'getPayrollData', periode: '2026-09', cabang: 'Kendari', namaPegawai: 'Rendi' };
  const result = await context.dispatch(body, actor);
  assert.equal(result.status, 'sukses');
  assert.deepEqual(Array.from(result.users, r => r.Username), ['alif']);
  assert.deepEqual(Array.from(result.tickets, r => r['ID Tiket']), ['A-1']);
  assert.deepEqual(payrollCalls, [['eq.2026-09', 'eq.Alif']]);
  assert.deepEqual(Array.from(result.payroll, r => [r.namaPegawai, r.liburTambahan]), [['Alif', '5, 12']]);
  await assert.rejects(context.dispatch(body, { ...actor, role: 'sales', salary: 0 }), /belum diizinkan/);
  await assert.rejects(context.dispatch({ ...body, cabang: 'Raha' }, actor), /cabang kerja/);
  await assert.rejects(context.dispatch({ ...body, action: 'simpanVariabelPayroll' }, actor), /Manajemen/);
});

test('outside-city dates are stored per month and return when an older month is selected', () => {
  const fields = {
    'pilih-bulan': { value: '2026-09' },
    'input-fee': { value: '' },
    'input-kasbon': { value: '' },
    'input-luar-kota': { value: '' },
    'input-libur-tambahan': { value: '' }
  };
  const context = vm.createContext({
    globalPayrollBulanan: {},
    periodePayrollTermuat: '',
    komponenPayrollKotor_: false,
    document: { getElementById: id => fields[id] },
    ambilDrafTanggalPayroll_: () => null,
    penggunaBolehKelolaPayroll_: () => true,
    periodePayrollSaatIni_: () => '2026-09',
    slipPayrollTerkunci_: period => period < '2026-09',
    setTimeout,
    String,
    parseFloat
  });
  vm.runInContext([
    extractFunction(slipHtml, 'normalisasiNamaPayroll'),
    extractFunction(slipHtml, 'terapkanVariabelPayrollKeForm'),
    extractFunction(slipHtml, 'simpanVariabelPayrollTermuat_')
  ].join('\n'), context);

  context.simpanVariabelPayrollTermuat_([
    { namaPegawai: 'Alif', fee: 0, kasbon: 0, luarKota: '21, 22, 23', liburTambahan: '5, 12' }
  ], '2026-09');
  context.terapkanVariabelPayrollKeForm('Alif');
  assert.equal(fields['input-luar-kota'].value, '21, 22, 23');
  assert.equal(fields['input-libur-tambahan'].value, '5, 12');

  fields['pilih-bulan'].value = '2026-10';
  context.simpanVariabelPayrollTermuat_([], '2026-10');
  context.terapkanVariabelPayrollKeForm('Alif');
  assert.equal(fields['input-luar-kota'].value, '');
  assert.equal(fields['input-libur-tambahan'].value, '');

  fields['pilih-bulan'].value = '2026-09';
  context.simpanVariabelPayrollTermuat_([
    { namaPegawai: 'Alif', fee: 0, kasbon: 0, luarKota: '21, 22, 23', liburTambahan: '5, 12' }
  ], '2026-09');
  context.terapkanVariabelPayrollKeForm('Alif');
  assert.equal(fields['input-luar-kota'].value, '21, 22, 23');
  assert.equal(fields['input-libur-tambahan'].value, '5, 12');

  assert.match(slipHtml, /jadwalkanSimpanLuarKota_\(\)/);
  assert.match(slipHtml, /setTimeout\(\(\) => \{[\s\S]*simpanVariabelPayroll\(\{ otomatis: true \}\)[\s\S]*\}, 800\)/);
  assert.doesNotMatch(slipHtml, /LIBUR_NASIONAL_PAYROLL|isLiburNasional/);
  assert.match(slipHtml, /let isHariLibur = isAhad \|\| isLiburTambahan/);
  assert.match(backend, /liburTambahan:r\.tanggal_libur_tambahan/);
  assert.match(backend, /tanggal_libur_tambahan:body\.liburTambahan===undefined\?.*?:dates\(body\.liburTambahan,period\)/);
});

test('technician and past-month views use saved server dates, never an unsaved local draft', () => {
  const fields = {
    'pilih-bulan': { value: '2026-08' },
    'input-fee': { value: '' },
    'input-kasbon': { value: '' },
    'input-luar-kota': { value: '' },
    'input-libur-tambahan': { value: '' }
  };
  let draftReads = 0;
  const context = vm.createContext({
    globalPayrollBulanan: { alif: { luarKota: '21, 22', liburTambahan: '5' } },
    document: { getElementById: id => fields[id] },
    penggunaBolehKelolaPayroll_: () => true,
    periodePayrollSaatIni_: () => '2026-09',
    slipPayrollTerkunci_: period => period < '2026-09',
    ambilDrafTanggalPayroll_: () => { draftReads++; return '31'; },
    String,
    parseFloat
  });
  vm.runInContext([
    extractFunction(slipHtml, 'normalisasiNamaPayroll'),
    extractFunction(slipHtml, 'terapkanVariabelPayrollKeForm')
  ].join('\n'), context);
  context.terapkanVariabelPayrollKeForm('Alif');
  assert.equal(fields['input-luar-kota'].value, '21, 22');
  assert.equal(fields['input-libur-tambahan'].value, '5');
  assert.equal(draftReads, 0);
  fields['pilih-bulan'].value = '2026-09';
  context.penggunaBolehKelolaPayroll_ = () => false;
  context.terapkanVariabelPayrollKeForm('Alif');
  assert.equal(fields['input-luar-kota'].value, '21, 22');
  assert.equal(fields['input-libur-tambahan'].value, '5');
  assert.equal(draftReads, 0);
});
