// Synthetic records used only by the attendance regression tests.
function perbaikiDuaKasusAbsensiSeptember2026() {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var nama = 'Pegawai Uji';
    var idSalah = 'ABS-AUTO-MASUK-ERR-SUN';
    var salah = callSupabase_(fixture.restUrl + 'absensi?id_absen=eq.' + idSalah);
    var masukSabtu = callSupabase_(fixture.restUrl + 'absensi?id_absen=eq.ABS-START-SAT');
    var keluarSabtu = callSupabase_(fixture.restUrl + 'absensi?id_absen=eq.ABS-END-SAT');
    if (masukSabtu.length !== 1 || keluarSabtu.length !== 1 || masukSabtu[0].nama_pegawai !== nama || keluarSabtu[0].nama_pegawai !== nama ||
        new Date(masukSabtu[0].waktu_absen).getTime() !== new Date('2026-09-05T04:39:22.355Z').getTime() ||
        new Date(keluarSabtu[0].waktu_absen).getTime() !== new Date('2026-09-05T16:20:16.468Z').getTime()) throw new Error('Sesi Sabtu berubah; koreksi dibatalkan.');
    if (salah.length > 1 || (salah.length === 1 && (salah[0].nama_pegawai !== nama || salah[0].tipe_absen !== 'Masuk' ||
        salah[0].status_disiplin !== 'Lupa Absen Masuk (Auto)' ||
        new Date(salah[0].waktu_absen).getTime() !== new Date('2026-09-06T05:00:00Z').getTime()))) throw new Error('Catatan target berubah; koreksi dibatalkan.');
    var ahadNyata = ambilAbsenHariKerja_(nama, '2026-09-06').filter(function(r) {
      return r.id_absen !== idSalah && /Masuk|Keluar|Pulang/.test(String(r.tipe_absen || ''));
    });
    if (ahadNyata.length) throw new Error('Ada sesi Ahad baru; koreksi memerlukan audit ulang.');
    var profiles = callSupabase_(fixture.restUrl + 'users?username=eq.pegawai-uji&select=username,nama_asli,role,hak_akses_cabang');
    if (profiles.length !== 1 || profiles[0].nama_asli !== nama) throw new Error('Profil target tidak sesuai.');
    var u = { username: 'pegawai-uji', namaAsli: nama, role: profiles[0].role, hakAksesCabang: profiles[0].hak_akses_cabang };
    var rencana = tutupAbsenTerbukaSebelumnya_(u, new Date(), kebijakanJamUntukUser_(u), true).filter(function(r) {
      return formatKunciTanggal_(r.waktu_absen) === '2026-09-04';
    });
    if (rencana.length > 1 || (rencana.length === 1 && rencana[0].waktu_absen !== '2026-09-04T09:00:00.000Z')) throw new Error('Rencana tanggal 4 berubah; koreksi dibatalkan.');
    var properti = PropertiesService.getScriptProperties();
    var kunciBackup = 'ABSENSI_BACKUP_DUA_KASUS_20260906';
    if (!properti.getProperty(kunciBackup)) properti.setProperty(kunciBackup, JSON.stringify({
      dibuat: new Date().toISOString(), salah: salah, tanggal4: ambilAbsenHariKerja_(nama, '2026-09-04'),
      masukSabtu: masukSabtu, keluarSabtu: keluarSabtu
    }));
    if (rencana.length) callSupabase_(fixture.restUrl + 'absensi', 'POST', rencana);
    if (salah.length) callSupabase_(fixture.restUrl + 'absensi?id_absen=eq.' + idSalah + '&nama_pegawai=eq.' + encodeURIComponent(nama) +
      '&tipe_absen=eq.Masuk&status_disiplin=eq.' + encodeURIComponent('Lupa Absen Masuk (Auto)'), 'DELETE');
    var akhir4 = ambilAbsenHariKerja_(nama, '2026-09-04');
    if (!akhir4.some(function(r) { return r.tipe_absen === 'Keluar' && new Date(r.waktu_absen).getTime() === new Date('2026-09-04T09:00:00Z').getTime(); })) throw new Error('Verifikasi keluar tanggal 4 gagal.');
    if (callSupabase_(fixture.restUrl + 'absensi?id_absen=eq.' + idSalah).length) throw new Error('Verifikasi catatan Ahad gagal.');
    if (JSON.stringify(callSupabase_(fixture.restUrl + 'absensi?id_absen=eq.ABS-START-SAT')) !== JSON.stringify(masukSabtu) ||
        JSON.stringify(callSupabase_(fixture.restUrl + 'absensi?id_absen=eq.ABS-END-SAT')) !== JSON.stringify(keluarSabtu)) throw new Error('Verifikasi keutuhan sesi Sabtu gagal.');
    console.log(JSON.stringify({ sukses: true, keluarTanggal4Ditambahkan: rencana.length, masukAhadSalahDihapus: salah.length, sesiSabtuTetapUtuh: true, backup: kunciBackup }));
  } finally {
    lock.releaseLock();
  }
}
