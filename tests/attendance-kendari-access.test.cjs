const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const root = path.resolve(__dirname, '..');
const backend = fs.readFileSync(path.join(root, 'maintenance/legacy/attendance.gs'), 'utf8');
const lobby = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const attendance = fs.readFileSync(path.join(root, 'absen.html'), 'utf8');

function extractFunction(source, name) {
  const match = source.match(new RegExp('^([ \\t]*)function ' + name + '\\([^]*?^\\1\\}', 'm'));
  assert.ok(match, `Missing function: ${name}`);
  return match[0];
}

const allowedNames = [
  'Alif', 'Ardan', 'Ardi S', 'Asyahrul Mubarak', 'Dafa', 'Fauzan', 'Juna',
  'Muaz', 'Mubarak', 'Muhammad Bintang Restu Prabowo', 'Muhammad Syawal',
  'Rendi', 'Wawan'
];

test('backend grants attendance to salaried staff and preserves management approval', () => {
  const context = vm.createContext({ String, Array });
  vm.runInContext([
    extractFunction(backend, 'normalisasiCabangAbsensi_'),
    extractFunction(backend, 'normalisasiNamaAbsensi_'),
    extractFunction(backend, 'pegawaiBergajiAbsensi_'),
    extractFunction(backend, 'bolehAbsen_'),
    extractFunction(backend, 'bolehKelolaAbsensi_')
  ].join('\n'), context);

  for (const name of allowedNames) {
    const user = { namaAsli: name, role: name === 'Ardan' || name === 'Juna' ? 'sales' : 'teknisi', hakAksesCabang: 'Kendari', gajiPokok: 1500000 };
    assert.equal(context.bolehAbsen_(user), true, `${name} should be able to attend`);
    assert.equal(context.bolehKelolaAbsensi_(user), false, `${name} must not manage approvals`);
  }
  assert.equal(context.bolehAbsen_({ namaAsli: 'Alif', role: 'teknisi', hakAksesCabang: 'Raha' }), false);
  assert.equal(context.bolehAbsen_({ namaAsli: 'Pegawai Lain', role: 'teknisi', hakAksesCabang: 'Kendari' }), false);
  assert.equal(context.bolehAbsen_({ namaAsli: 'Abu Naura', role: 'admin_raha', hakAksesCabang: 'Raha' }), false);
  assert.equal(context.bolehAbsen_({ namaAsli: 'Muhammad Saharullah Raiya', role: 'teknisi', hakAksesCabang: 'Kendari', gajiPokok: 1500000 }), true);
  assert.equal(context.bolehAbsen_({ namaAsli: 'Pegawai Baru', role: 'teknisi', hakAksesCabang: 'Raha', gajiPokok: 1500000 }), true);
  assert.equal(context.bolehAbsen_({ namaAsli: 'Pegawai Baru', role: 'teknisi', hakAksesCabang: 'Raha', gajiPokok: 0 }), false);
  assert.equal(context.bolehKelolaAbsensi_({ namaAsli: 'Pegawai Baru', role: 'teknisi', hakAksesCabang: 'Raha', gajiPokok: 1500000 }), false);
  assert.equal(context.bolehKelolaAbsensi_({ namaAsli: 'Abu Abdillah', role: 'manager', hakAksesCabang: 'Kendari', gajiPokok: 1500000 }), true);
  assert.match(backend, /getDaftarPengajuan'[\s\S]*?if \(!punyaHakKelola\).*?Approval absensi khusus Manajemen/);
  assert.match(backend, /data\.action === 'responPengajuan'[\s\S]*?if \(!punyaHakKelola\)/);
});

test('lobby and attendance page use the same access boundary, with approval hidden and guarded', () => {
  const lobbyContext = vm.createContext({
    rolePengguna: user => String(user && user.Role || '').trim().toLowerCase(),
    hakAksesCabangPengguna: user => {
      const value = String(user && user.Hak_Akses_Cabang || '').trim().toLowerCase();
      return value === 'kendari' ? 'Kendari' : value === 'raha' ? 'Raha' : value === 'semua' ? 'Semua' : '';
    }
  });
  vm.runInContext([
    extractFunction(lobby, 'penggunaBergajiDiizinkanModul_'),
    extractFunction(lobby, 'penggunaBolehMengaksesAbsensi_')
  ].join('\n'), lobbyContext);

  for (const name of allowedNames) {
    assert.equal(lobbyContext.penggunaBolehMengaksesAbsensi_({ 'Nama Asli': name, Role: 'teknisi', Hak_Akses_Cabang: 'Kendari', 'Gaji Pokok': 1500000 }), true);
  }
  assert.equal(lobbyContext.penggunaBolehMengaksesAbsensi_({ 'Nama Asli': 'Alif', Role: 'teknisi', Hak_Akses_Cabang: 'Raha' }), false);
  assert.equal(lobbyContext.penggunaBolehMengaksesAbsensi_({ 'Nama Asli': 'Abu Naura', Role: 'admin_raha', Hak_Akses_Cabang: 'Raha' }), false);
  assert.equal(lobbyContext.penggunaBolehMengaksesAbsensi_({ 'Nama Asli': 'Muhammad Saharullah Raiya', Role: 'teknisi', Hak_Akses_Cabang: 'Kendari', 'Gaji Pokok': 1500000 }), true);
  assert.equal(lobbyContext.penggunaBolehMengaksesAbsensi_({ 'Nama Asli': 'Pegawai Baru', Role: 'teknisi', Hak_Akses_Cabang: 'Raha', 'Gaji Pokok': 1500000 }), true);

  const pageContext = vm.createContext({ penggunaAktif: null, String, Array });
  vm.runInContext([
    extractFunction(attendance, 'normalisasiNamaAbsensi'),
    extractFunction(attendance, 'normalisasiCabangSesi'),
    extractFunction(attendance, 'pegawaiBergajiBolehAbsenLokal_'),
    extractFunction(attendance, 'penggunaBolehAbsenLokal')
  ].join('\n'), pageContext);
  pageContext.penggunaAktif = { 'Nama Asli': 'Alif', Role: 'teknisi', Hak_Akses_Cabang: 'Kendari', 'Gaji Pokok': 1500000 };
  assert.equal(pageContext.penggunaBolehAbsenLokal(), true);
  pageContext.penggunaAktif = { 'Nama Asli': 'Alif', Role: 'teknisi', Hak_Akses_Cabang: 'Raha' };
  assert.equal(pageContext.penggunaBolehAbsenLokal(), false);
  pageContext.penggunaAktif = { 'Nama Asli': 'Muhammad Saharullah Raiya', Role: 'teknisi', Hak_Akses_Cabang: 'Kendari', 'Gaji Pokok': 1500000 };
  assert.equal(pageContext.penggunaBolehAbsenLokal(), true);
  pageContext.penggunaAktif = { 'Nama Asli': 'Pegawai Baru', Role: 'teknisi', Hak_Akses_Cabang: 'Raha', 'Gaji Pokok': 1500000 };
  assert.equal(pageContext.penggunaBolehAbsenLokal(), true);

  assert.match(attendance, /btn-approval-manajemen[\s\S]*?style="display:none/);
  assert.match(attendance, /btn-approval-manajemen'\)\.style\.display = isManajemen \? 'block' : 'none'/);
  assert.match(attendance, /function bukaModalApproval\(\)[\s\S]*?if \(!roleManajemenAktif\(\)\)/);
  assert.match(attendance, /function prosesApproval\([^]*?if \(!roleManajemenAktif\(\)\)/);
});
