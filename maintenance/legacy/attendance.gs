// Offline attendance rules. The test harness supplies synthetic data and transport.
const KEBIJAKAN_JAM_ABSENSI = {
  Kendari: { cabang: "Kendari", mulaiMenit: 8 * 60, selesaiMenit: 17 * 60, batasTelatMenit: 8 * 60 + 45 },
  Raha: { cabang: "Raha", mulaiMenit: 8 * 60, selesaiMenit: 20 * 60, batasTelatMenit: 9 * 60 + 45 }
};
const RADIUS_ABSENSI_MAKSIMAL = 100;

// ==========================================
// 1. HELPER FUNGSI DASAR & SUPABASE
// ==========================================
function headerSupabaseAbsensi_(contentType) {
  if (!fixture.storageKey) throw new Error('Test storage key missing.');
  var headers = { apikey: fixture.storageKey, 'Content-Type': contentType };
  if (!fixture.storageKey.startsWith('sb_secret_')) headers.Authorization = 'Bearer ' + fixture.storageKey;
  return headers;
}

function adalahMasukNyataPengajuan_(row) {
  return ['Masuk', 'Masuk Setelah Istirahat'].indexOf(String(row.tipe_absen || '')) !== -1 &&
    !/Lupa Absen Masuk|Koreksi|Auto/i.test(String(row.status_disiplin || ''));
}

function proyeksikanAbsensiPengajuan_(rows, pengajuan, mulai, selesai, sekarang) {
  var hariIni = formatKunciTanggal_(sekarang || new Date());
  var daftar = (pengajuan || []).filter(function(p) { return p.status === 'Disetujui' && ['Sakit', 'Izin'].indexOf(p.jenis) !== -1; });
  var idTerproyeksi = {};
  daftar.forEach(function(p) { idTerproyeksi[String(p.id_pengajuan)] = true; });
  var hasil = (rows || []).filter(function(row) {
    if (['Sakit', 'Izin'].indexOf(String(row.tipe_absen || '')) === -1 || row.status_disiplin !== 'Pengajuan Disetujui') return true;
    var cocok = String(row.id_absen || '').match(/^ABS-(PGJ-[A-Za-z0-9_-]+)-\d{8}$/);
    return !(cocok && idTerproyeksi[cocok[1]]);
  });
  daftar.forEach(function(p) {
    var batasAwal = String(p.tanggal_mulai || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(batasAwal)) return;
    // Sakit lama juga berlangsung sampai masuk kembali; tanggal akhir asli hanya riwayat.
    var selesaiDisetujui = p.tanggal_selesai_disetujui || p.tanggal_selesai;
    var batasAkhir = p.jenis === 'Sakit' ? hariIni : (selesaiDisetujui ? String(selesaiDisetujui).slice(0, 10) : hariIni);
    var kembali = p.kembali_bekerja_pada ? new Date(p.kembali_bekerja_pada) : null;
    if (kembali && isNaN(kembali.getTime())) kembali = null;
    // Cadangan untuk pembacaan yang bertepatan dengan transaksi absen masuk.
    (rows || []).forEach(function(row) {
      if (row.nama_pegawai !== p.nama_pegawai || !adalahMasukNyataPengajuan_(row)) return;
      var waktu = new Date(row.waktu_absen), hari = formatKunciTanggal_(waktu);
      if (hari < batasAwal || (p.jenis !== 'Sakit' && selesaiDisetujui && hari > String(selesaiDisetujui).slice(0, 10))) return;
      if (!isNaN(waktu.getTime()) && (!kembali || waktu < kembali)) kembali = waktu;
    });
    var hariKembali = kembali ? formatKunciTanggal_(kembali) : '';
    if (hariKembali && hariKembali < batasAkhir) batasAkhir = hariKembali;
    if (batasAkhir > selesai) batasAkhir = selesai;
    var awal = batasAwal > mulai ? batasAwal : mulai;
    if (awal > batasAkhir) return;
    var cursor = buatTanggalMakassar_(awal, 8 * 60);
    while (formatKunciTanggal_(cursor) <= batasAkhir) {
      var hari = formatKunciTanggal_(cursor);
      // Masuk sebelum/pada awal jam kerja berarti tidak ada waktu izin hari itu.
      if (!kembali || hari !== hariKembali || kembali.getTime() > cursor.getTime()) {
        var note = '[ID Pengajuan: ' + p.id_pengajuan + '] Disetujui oleh ' + (p.disetujui_oleh || '-') + '. Alasan: ' + (p.alasan || '-');
        if (kembali) note += '\nBerakhir otomatis karena kembali masuk pada ' + Utilities.formatDate(kembali, 'Asia/Makassar', 'dd/MM/yyyy HH:mm:ss') + '.';
        hasil.push({
          id_absen: 'ABS-' + p.id_pengajuan + '-' + hari.replace(/-/g, ''),
          waktu_absen: cursor.toISOString(), nama_pegawai: p.nama_pegawai, role: p.role,
          tipe_absen: p.jenis, status_disiplin: 'Pengajuan Disetujui', keterangan: note,
          lokasi_maps: '-', bukti_foto: p.bukti_foto || '-',
          kembali_bekerja_pada: kembali ? kembali.toISOString() : ''
        });
      }
      cursor = new Date(cursor.getTime() + 24 * 60 * 60 * 1000);
    }
  });
  return hasil.sort(function(a, b) { return new Date(a.waktu_absen) - new Date(b.waktu_absen); });
}

function bacaAbsensiEfektifPengajuan_(rows, mulai, selesai, namaPegawai) {
  var query = 'pengajuan_cuti?status=eq.Disetujui&tanggal_mulai=lte.' + encodeURIComponent(selesai) +
    '&or=(jenis.eq.Sakit,tanggal_selesai.is.null,tanggal_selesai.gte.' + encodeURIComponent(mulai) + ')' + '&order=tanggal_mulai.asc';
  if (namaPegawai) query += '&nama_pegawai=eq.' + encodeURIComponent(namaPegawai);
  var pengajuan = callSupabase_(fixture.restUrl + query);
  return proyeksikanAbsensiPengajuan_(rows, pengajuan, mulai, selesai, new Date());
}

function buatOutputJson_(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(ContentService.MimeType.JSON);
}

function formatKunciTanggal_(tanggal) {
  var objekTanggal = new Date(tanggal);
  if (isNaN(objekTanggal.getTime())) return "";
  return Utilities.formatDate(objekTanggal, "Asia/Makassar", "yyyy-MM-dd");
}

function normalisasiCabangAbsensi_(nilai) {
  var cabang = String(nilai || '').trim().toLowerCase();
  if (cabang === 'kendari') return 'Kendari';
  if (cabang === 'raha') return 'Raha';
  return '';
}

function normalisasiNamaAbsensi_(nilai) {
  return String(nilai || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function bolehBacaSlipPribadiKendari_(userLogin) {
  return pegawaiBergajiAbsensi_(userLogin);
}

function pegawaiBergajiAbsensi_(userLogin) {
  var cabang = normalisasiCabangAbsensi_(userLogin && userLogin.hakAksesCabang);
  var gaji = Number(userLogin && userLogin.gajiPokok);
  var role = String(userLogin && userLogin.role || '').trim().toLowerCase();
  return !!String(userLogin && userLogin.namaAsli || '').trim() && (!!cabang || ['admin', 'manager'].indexOf(role) !== -1) &&
    isFinite(gaji) && gaji > 0;
}

function koordinatKantorAbsensi_(cabang) {
  return fixture.locations[cabang] || null;
}

function jarakMeterAbsensi_(lat1, lon1, lat2, lon2) {
  var rad = Math.PI / 180;
  var dLat = (lat2 - lat1) * rad;
  var dLon = (lon2 - lon1) * rad;
  var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return Math.round(6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

function kebijakanJamUntukUser_(userLogin) {
  var role = String(userLogin.role || '').trim().toLowerCase();
  var cabang = normalisasiCabangAbsensi_(userLogin.hakAksesCabang);
  // Admin Raha secara eksplisit memakai jam kerja Kendari.
  var adminRaha = role === 'admin_raha' || (role === 'admin' && cabang === 'Raha');
  var kebijakan = cabang === 'Raha' && !adminRaha ? KEBIJAKAN_JAM_ABSENSI.Raha : KEBIJAKAN_JAM_ABSENSI.Kendari;
  return {
    cabang: cabang || kebijakan.cabang,
    mulaiMenit: kebijakan.mulaiMenit,
    selesaiMenit: kebijakan.selesaiMenit,
    batasTelatMenit: kebijakan.batasTelatMenit
  };
}

function bolehAbsen_(userLogin) {
  var role = String(userLogin && userLogin.role || '').trim().toLowerCase();
  return role === 'direktur' || pegawaiBergajiAbsensi_(userLogin);
}

function bolehKelolaAbsensi_(userLogin) {
  var role = String(userLogin.role || '').trim().toLowerCase();
  var cabang = normalisasiCabangAbsensi_(userLogin.hakAksesCabang);
  return bolehAbsen_(userLogin) && ['admin', 'manager', 'direktur'].indexOf(role) !== -1 && !(role === 'admin' && cabang === 'Raha');
}

// Satu kebijakan untuk penerima WA, antrean, dan keputusan pengajuan sakit/izin.
function adalahAdminKendariPengajuan_(user) {
  var role = String(user && user.role || '').trim().toLowerCase();
  var cabang = String(user && (user.hakAksesCabang || user.hak_akses_cabang) || '').trim().toLowerCase();
  // Akun admin pusat lama memakai akses Semua (atau kosong); admin Raha terpisah.
  return role === 'admin' && ['', 'semua', 'kendari'].indexOf(cabang) !== -1;
}

function bolehMemutuskanPengajuan_(user, pengajuan) {
  if (!user || !pengajuan) return false;
  var role = String(user.role || '').trim().toLowerCase();
  var rolePengaju = String(pengajuan.role || '').trim().toLowerCase();
  if (role === 'direktur') return true;
  if (rolePengaju === 'manager') return adalahAdminKendariPengajuan_(user);
  if (adalahAdminKendariPengajuan_(pengajuan)) return role === 'manager';
  return role === 'manager' || adalahAdminKendariPengajuan_(user);
}

function formatJamMenit_(menit) {
  return String(Math.floor(menit / 60)).padStart(2, '0') + ':' + String(menit % 60).padStart(2, '0');
}

function buatTanggalMakassar_(kunciTanggal, menit) {
  return new Date(kunciTanggal + 'T' + formatJamMenit_(menit) + ':00+08:00');
}

function menitPadaMakassar_(tanggal) {
  var jam = Number(Utilities.formatDate(new Date(tanggal), 'Asia/Makassar', 'H'));
  var menit = Number(Utilities.formatDate(new Date(tanggal), 'Asia/Makassar', 'm'));
  return jam * 60 + menit;
}

function detikPadaMakassar_(tanggal) {
  var jam = Number(Utilities.formatDate(new Date(tanggal), 'Asia/Makassar', 'H'));
  var menit = Number(Utilities.formatDate(new Date(tanggal), 'Asia/Makassar', 'm'));
  var detik = Number(Utilities.formatDate(new Date(tanggal), 'Asia/Makassar', 's'));
  return jam * 3600 + menit * 60 + detik;
}

function formatDurasiDetikAbsensi_(totalDetik) {
  var nilai = Math.max(0, Math.round(Number(totalDetik) || 0));
  var jam = Math.floor(nilai / 3600);
  var menit = Math.floor((nilai % 3600) / 60);
  var detik = nilai % 60;
  return String(jam).padStart(2, '0') + ':' + String(menit).padStart(2, '0') + ':' + String(detik).padStart(2, '0');
}

function statusDisiplinServer_(tipe, waktu, kebijakan) {
  var menit = menitPadaMakassar_(waktu);
  if (tipe === 'Masuk') {
    if (menit > kebijakan.batasTelatMenit) return 'Terlambat Masuk';
    return 'Tepat Waktu';
  }
  if (tipe === 'Masuk Setelah Istirahat') {
    if (detikPadaMakassar_(waktu) > (13 * 60 + 30) * 60) return 'Terlambat Setelah Istirahat';
    return 'Tepat Waktu';
  }
  if (tipe === 'Keluar') return menit > kebijakan.selesaiMenit ? 'Lembur' : 'Keluar Normal';
  return 'Aman';
}

// Sama dengan slip gaji: keluar pukul 00:00–05:59 WITA milik hari kerja sebelumnya.
const BATAS_DINI_HARI_ABSENSI = 6 * 60;

function geserTanggalAbsensi_(tanggal, jumlahHari) {
  return formatKunciTanggal_(new Date(buatTanggalMakassar_(tanggal, 0).getTime() + jumlahHari * 86400000));
}

function tanggalKerjaAbsensi_(waktu, tipe) {
  var tanggal = formatKunciTanggal_(waktu);
  if (/Keluar|Pulang/.test(String(tipe || '')) && menitPadaMakassar_(waktu) < BATAS_DINI_HARI_ABSENSI) {
    return geserTanggalAbsensi_(tanggal, -1);
  }
  return tanggal;
}

function ambilSemuaBarisAbsensi_(query) {
  var hasil = [], halaman;
  do {
    halaman = callSupabase_(fixture.restUrl + query + '&limit=500&offset=' + hasil.length);
    hasil = hasil.concat(halaman);
  } while (halaman.length === 500);
  return hasil;
}

function ambilAbsenHariKerja_(nama, tanggal) {
  var akhir = geserTanggalAbsensi_(tanggal, 1);
  return ambilSemuaBarisAbsensi_('absensi?nama_pegawai=eq.' + encodeURIComponent(nama) +
    '&waktu_absen=gte.' + encodeURIComponent(tanggal + 'T00:00:00+08:00') +
    '&waktu_absen=lt.' + encodeURIComponent(akhir + 'T06:00:00+08:00') + '&order=waktu_absen.asc,id_absen.asc')
    .filter(function(r) { return tanggalKerjaAbsensi_(r.waktu_absen, r.tipe_absen) === tanggal; });
}

// Pemanggil memegang ScriptLock agar trigger dan kirim absen tidak menulis bersamaan.
// dryRun mengembalikan rencana tanpa mengubah database, juga dipakai untuk audit data lama.
function tutupAbsenTerbukaSebelumnya_(userLogin, waktuSekarang, kebijakan, dryRun) {
  var riwayat = ambilSemuaBarisAbsensi_('absensi?nama_pegawai=eq.' + encodeURIComponent(userLogin.namaAsli) +
    '&waktu_absen=lt.' + encodeURIComponent(new Date(waktuSekarang).toISOString()) + '&order=waktu_absen.asc,id_absen.asc');
  var perHari = {};
  riwayat.forEach(function(r) {
    var tanggal = tanggalKerjaAbsensi_(r.waktu_absen, r.tipe_absen);
    if (!perHari[tanggal]) perHari[tanggal] = [];
    perHari[tanggal].push(r);
  });
  var tambahan = [];
  Object.keys(perHari).sort().forEach(function(tanggal) {
    // Jangan menutup lembur yang masih dapat berlangsung sampai dini hari.
    var batas = buatTanggalMakassar_(geserTanggalAbsensi_(tanggal, 1), BATAS_DINI_HARI_ABSENSI);
    if (new Date(waktuSekarang).getTime() < batas.getTime()) return;
    var masukTerbuka = null, sudahAuto = false;
    perHari[tanggal].forEach(function(r) {
      var tipe = String(r.tipe_absen || '');
      if (String(r.status_disiplin || '').indexOf('Auto Keluar') !== -1) sudahAuto = true;
      if (tipe.indexOf('Masuk') !== -1) masukTerbuka = r;
      else if (/Keluar|Pulang/.test(tipe)) masukTerbuka = null;
    });
    if (!masukTerbuka || sudahAuto) return;
    // Hitung kejadian sebelum tanggal target dalam bulan yang sama, bukan lintas bulan.
    var jumlahAuto = riwayat.concat(tambahan).filter(function(r) {
      var tgl = tanggalKerjaAbsensi_(r.waktu_absen, r.tipe_absen);
      return tgl.slice(0, 7) === tanggal.slice(0, 7) && tgl < tanggal &&
        String(r.status_disiplin || '').indexOf('Auto Keluar') !== -1;
    }).length;
    var penalti = jumlahAuto >= 3;
    var waktuKeluar = buatTanggalMakassar_(tanggal, kebijakan.selesaiMenit - (penalti ? 90 : 0));
    // Absen masuk sesudah batas kerja tidak boleh mendapat jam keluar sebelum masuk.
    if (waktuKeluar.getTime() < new Date(masukTerbuka.waktu_absen).getTime()) waktuKeluar = new Date(masukTerbuka.waktu_absen);
    tambahan.push({
      id_absen: 'ABS-AUTO-KELUAR-' + tanggal + '-' + encodeURIComponent(userLogin.namaAsli),
      waktu_absen: waktuKeluar.toISOString(), nama_pegawai: userLogin.namaAsli, role: userLogin.role,
      tipe_absen: 'Keluar', jarak_meter: 0,
      status_disiplin: penalti ? 'Auto Keluar Penalti (Potongan 90 Menit)' : 'Auto Keluar (Lupa Absen Keluar)',
      keterangan: 'Ditutup otomatis setelah batas lembur dini hari (06:00 WITA) karena absen keluar belum tercatat.' +
        (penalti ? ' Setelah tiga kali lupa keluar dalam bulan yang sama, berlaku potongan 90 menit.' : ''),
      bukti_foto: '-', lokasi_maps: '-'
    });
  });
  if (!dryRun && tambahan.length) callSupabase_(fixture.restUrl + 'absensi', 'POST', tambahan);
  return tambahan;
}

function finalisasiAbsensiOtomatis() {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    // Trigger Apps Script dapat berjalan beberapa menit lebih awal dari jadwal.
    var sekarang = new Date();
    if (menitPadaMakassar_(sekarang) < BATAS_DINI_HARI_ABSENSI) return 0;
    var users = ambilSemuaBarisAbsensi_('users?select=username,nama_asli,role,hak_akses_cabang,gaji_pokok&order=username.asc');
    var jumlah = 0;
    users.forEach(function(r) {
      var user = { username: r.username, namaAsli: r.nama_asli, role: r.role, hakAksesCabang: r.hak_akses_cabang, gajiPokok: r.gaji_pokok };
      if (user.namaAsli && bolehAbsen_(user)) jumlah += tutupAbsenTerbukaSebelumnya_(user, sekarang, kebijakanJamUntukUser_(user)).length;
    });
    return jumlah;
  } finally {
    lock.releaseLock();
  }
}

function byteArrayToHex_(bytes) {
  return bytes.map(function(b) { return ('0' + (b & 0xFF).toString(16)).slice(-2); }).join('');
}

function normalisasiTanggalLuarKotaAbsensi_(nilai) {
  var unik = {};
  String(nilai || '').split(',').forEach(function(item) {
    var teksTanggal = String(item || '').trim();
    if (!/^\d{1,2}$/.test(teksTanggal)) return;
    var tanggal = parseInt(teksTanggal, 10);
    if (!isNaN(tanggal) && tanggal >= 1 && tanggal <= 31) unik[tanggal] = true;
  });
  return Object.keys(unik).map(Number).sort(function(a, b) { return a - b; });
}

function kunciPengecualianKoreksiLuarKota_(periode, namaPegawai) {
  var namaNormal = String(namaPegawai || '').trim().toLowerCase().replace(/\s+/g, ' ');
  var digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    namaNormal,
    Utilities.Charset.UTF_8
  );
  return 'KOREKSI_LUAR_KOTA_' + String(periode || '').replace(/[^0-9]/g, '') + '_' + byteArrayToHex_(digest).slice(0, 24);
}

function simpanPengecualianKoreksiLuarKota_(periode, daftarPayroll, diubahOleh) {
  var periodeBersih = String(periode || '').trim();
  var periodeSekarang = Utilities.formatDate(new Date(), 'Asia/Makassar', 'yyyy-MM');
  if (!/^\d{4}-\d{2}$/.test(periodeBersih) || periodeBersih !== periodeSekarang) {
    throw new Error('Pengecualian kuota koreksi hanya dapat disinkronkan untuk bulan berjalan.');
  }
  if (!Array.isArray(daftarPayroll) || daftarPayroll.length > 200) {
    throw new Error('Daftar payroll untuk pengecualian koreksi tidak valid.');
  }

  var properties = PropertiesService.getScriptProperties();
  var tersimpan = 0;
  daftarPayroll.forEach(function(item) {
    var nama = String(item && item.namaPegawai || '').trim();
    if (!nama) return;
    var tanggal = normalisasiTanggalLuarKotaAbsensi_(item.luarKota);
    properties.setProperty(kunciPengecualianKoreksiLuarKota_(periodeBersih, nama), JSON.stringify({
      periode: periodeBersih,
      namaPegawai: nama,
      tanggal: tanggal,
      diperbaruiPada: new Date().toISOString(),
      diperbaruiOleh: String(diubahOleh || '').trim()
    }));
    tersimpan++;
  });
  return tersimpan;
}

function ambilPengecualianKoreksiLuarKota_(periode, namaPegawai) {
  if (!/^\d{4}-\d{2}$/.test(String(periode || '')) || !String(namaPegawai || '').trim()) return [];
  try {
    var raw = PropertiesService.getScriptProperties().getProperty(
      kunciPengecualianKoreksiLuarKota_(periode, namaPegawai)
    );
    if (!raw) return [];
    var data = JSON.parse(raw);
    if (String(data.periode || '') !== String(periode)) return [];
    return normalisasiTanggalLuarKotaAbsensi_((data.tanggal || []).join(','));
  } catch (error) {
    return [];
  }
}

function koreksiMengurangiKuota_(row, periode, tanggalLuarKota) {
  if (String(row && row.status_disiplin || '') !== 'Koreksi Manual') return false;
  var waktu = new Date(row && row.waktu_absen);
  if (isNaN(waktu.getTime())) return true;
  var tanggal = Utilities.formatDate(waktu, 'Asia/Makassar', 'yyyy-MM-dd');
  if (tanggal.slice(0, 7) !== String(periode || '')) return true;
  return (tanggalLuarKota || []).indexOf(parseInt(tanggal.slice(8, 10), 10)) === -1;
}

function tokenSamaAman_(nilaiA, nilaiB) {
  var a = String(nilaiA || ''); var b = String(nilaiB || '');
  if (a.length !== b.length) return false;
  var beda = 0;
  for (var i = 0; i < a.length; i++) beda |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return beda === 0;
}

function normalisasiUsernameLogin_(nilai) {
  return String(nilai || '').trim().toLowerCase().replace(/\s+/g, '');
}

function verifikasiSessionToken_(sessionUser) {
  try {
    if (!sessionUser || typeof sessionUser.Username !== 'string' || typeof sessionUser.SessionToken !== 'string') return null;
    var login = normalisasiUsernameLogin_(sessionUser.Username);
    var token = sessionUser.SessionToken;
    if (!/^[a-z0-9._-]{1,80}$/.test(login) || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) return null;
    var restUrl = fixture.restUrl.replace(/\/$/, '');
    var headers = { apikey: fixture.publicKey, Authorization: 'Bearer ' + token };
    var auth = UrlFetchApp.fetch(restUrl.replace(/\/rest\/v1$/, '') + '/auth/v1/user', {
      method: 'get', headers: headers, muteHttpExceptions: true
    });
    if (auth.getResponseCode() !== 200) return null;
    var identity = JSON.parse(auth.getContentText());
    if (!identity || !/^[0-9a-f-]{36}$/i.test(String(identity.id || '')) ||
        String(identity.email || '').toLowerCase() !== login + '@alfacom.local') return null;
    var session = UrlFetchApp.fetch(restUrl + '/rpc/sla_assert_account_session', {
      method: 'post', headers: headers, contentType: 'application/json', payload: '{}', muteHttpExceptions: true
    });
    if (session.getResponseCode() !== 200 || JSON.parse(session.getContentText()) !== true) return null;

    var profiles = callSupabase_(restUrl + '/users?auth_id=eq.' + encodeURIComponent(identity.id) +
      '&select=auth_id,username,username_login,nama_asli,role,no_wa,hak_akses_cabang,cabang,gaji_pokok,account_active&limit=2');
    if (!Array.isArray(profiles) || profiles.length !== 1) return null;
    var profile = profiles[0];
    if (profile.auth_id !== identity.id || profile.username_login !== login || profile.account_active !== true) return null;
    return profile;
  } catch (error) {
    return null;
  }
}

function unggahFotoBuktiAbsensi_(input, jenis, authId) {
  if (['attendance', 'leave'].indexOf(jenis) < 0 || !/^[a-f0-9-]{36}$/i.test(String(authId || ''))) throw new Error('Identitas foto bukti tidak valid.');
  var data = String(input || '');
  var maksByte = 5 * 1024 * 1024;
  if (data.length > Math.ceil(maksByte / 3) * 4 + 64) throw new Error('Foto bukti melebihi 5 MB.');
  var match = data.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!match) throw new Error('Format foto bukti tidak valid.');
  var bytes = Utilities.base64Decode(match[2]);
  if (!bytes.length || bytes.length > maksByte) throw new Error('Foto bukti melebihi 5 MB.');
  var ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[match[1]];
  var path = jenis + '/' + authId + '/' + Utilities.getUuid() + '.' + ext;
  var origin = fixture.restUrl.replace(/\/rest\/v1\/?$/, '');
  var response = UrlFetchApp.fetch(origin + '/storage/v1/object/' + fixture.bucket + '/' + path, {
    method: 'post', headers: Object.assign(headerSupabaseAbsensi_(match[1]), { 'x-upsert': 'false' }),
    payload: bytes, muteHttpExceptions: true
  });
  if (response.getResponseCode() < 200 || response.getResponseCode() >= 300) throw new Error('Foto bukti gagal disimpan.');
  return 'storage:' + path;
}

function tautanFotoBuktiAbsensi_(rows) {
  var prefix = 'storage:';
  var paths = Array.from(new Set(rows.map(function(row) { return String(row.bukti_foto || ''); })
    .filter(function(value) { return value.indexOf(prefix) === 0; })
    .map(function(value) { return value.slice(prefix.length); })
    .filter(function(path) { return /^(?:(?:attendance|leave)\/[a-f0-9-]{36}\/[a-f0-9-]{36}|legacy\/[a-f0-9]{64})\.(?:jpg|png|webp)$/i.test(path); })));
  var origin = fixture.restUrl.replace(/\/rest\/v1\/?$/, '');
  var base = origin + '/storage/v1';
  var result = new Map();
  for (var start = 0; start < paths.length; start += 100) {
    var batch = paths.slice(start, start + 100);
    try {
      var response = UrlFetchApp.fetch(base + '/object/sign/' + fixture.bucket, {
        method: 'post', headers: headerSupabaseAbsensi_('application/json'),
        payload: JSON.stringify({ expiresIn: 3600, paths: batch }), muteHttpExceptions: true
      });
      if (response.getResponseCode() !== 200) continue;
      JSON.parse(response.getContentText()).forEach(function(item) {
        if (!item.signedURL || item.error || batch.indexOf(item.path) < 0) return;
        var url = String(item.signedURL);
        if (url.indexOf('/') === 0) url = base + url;
        if (url.indexOf(base + '/object/sign/' + fixture.bucket + '/') === 0) result.set(item.path, url);
      });
    } catch (error) {
      // Keep the attendance response usable when a link cannot be signed.
    }
  }
  return rows.map(function(row) {
    var value = String(row.bukti_foto || '');
    return value.indexOf(prefix) === 0 ? Object.assign({}, row, { bukti_foto: result.get(value.slice(prefix.length)) || '' }) : row;
  });
}

function bersihkanFotoBuktiDitolak_(reference, error) {
  if (!String(reference || '').startsWith('storage:') ||
      [400, 401, 403, 404, 409, 422].indexOf(error && error.databaseHttpStatus) < 0) return;
  var origin = fixture.restUrl.replace(/\/rest\/v1\/?$/, '');
  try {
    var response = UrlFetchApp.fetch(origin + '/storage/v1/object/' + fixture.bucket, {
      method: 'delete', headers: headerSupabaseAbsensi_('application/json'),
      payload: JSON.stringify({ prefixes: [reference.slice(8)] }), muteHttpExceptions: true
    });
    if (response.getResponseCode() < 200 || response.getResponseCode() >= 300) console.warn('Pembersihan foto bukti belum berhasil.');
  } catch (cleanupError) {
    console.warn('Pembersihan foto bukti belum berhasil.');
  }
}

function doPost(e) {
  var output = { status: 'gagal', pesan: 'Terjadi kesalahan sistem.' };
  var lockAbsensi = null;
  try {
    var data = JSON.parse(e.postData.contents);

    // Validasi API Key
    if (!fixture.apiKey || typeof data.apiKey !== 'string' || !tokenSamaAman_(data.apiKey, fixture.apiKey)) return buatOutputJson_({ status: 'gagal', pesan: 'API Key Tidak Valid!' });

    var profile = verifikasiSessionToken_(data && data.user);
    if (!profile) return buatOutputJson_({ status: 'gagal', pesan: 'Sesi tidak sah atau telah kedaluwarsa. Silakan login kembali.' });
    var userLogin = {
      authId: profile.auth_id,
      username: profile.username,
      namaAsli: profile.nama_asli,
      role: profile.role,
      hakAksesCabang: profile.hak_akses_cabang || profile.cabang,
      gajiPokok: profile.gaji_pokok,
      noWA: profile.no_wa
    };
    var punyaHakAbsen = bolehAbsen_(userLogin);
    var punyaHakKelola = bolehKelolaAbsensi_(userLogin);
    var bolehSlipPribadi = data.action === 'getAbsen' && bolehBacaSlipPribadiKendari_(userLogin);
    if (!punyaHakAbsen && !bolehSlipPribadi) {
      return buatOutputJson_({ status: 'gagal', pesan: 'Akses Ditolak: Absensi dan Slip Gaji hanya untuk pegawai yang memiliki gaji pokok, kecuali Direktur.' });
    }

    // ----------------------------------------------------
    if (data.action === 'syncPengecualianKoreksiLuarKota') {
      if (!punyaHakKelola) return buatOutputJson_({ status: 'gagal', pesan: 'Akses Ditolak: sinkronisasi Luar Kota khusus Manajemen.' });
      var jumlahPengecualian = simpanPengecualianKoreksiLuarKota_(
        data.periode,
        data.daftarPayroll,
        userLogin.namaAsli
      );
      return buatOutputJson_({ status: 'sukses', jumlah: jumlahPengecualian });
    }

    // ----------------------------------------------------
    // MENU: AMBIL DATA ABSEN (Digunakan Slip Gaji) - SEMUA CABANG
    // ----------------------------------------------------
    if (data.action === 'getKonfigurasiAbsensi') {
      var kebijakanKonfigurasi = kebijakanJamUntukUser_(userLogin);
      var kantorKonfigurasi = koordinatKantorAbsensi_(kebijakanKonfigurasi.cabang);
      if (!kantorKonfigurasi) return buatOutputJson_({ status: 'gagal', pesan: 'Koordinat toko Cabang ' + kebijakanKonfigurasi.cabang + ' belum dikonfigurasi oleh administrator.' });
      return buatOutputJson_({
        status: 'sukses',
        kebijakan: {
          cabang: kebijakanKonfigurasi.cabang,
          mulaiMenit: kebijakanKonfigurasi.mulaiMenit,
          selesaiMenit: kebijakanKonfigurasi.selesaiMenit,
          batasTelatMenit: kebijakanKonfigurasi.batasTelatMenit,
          radiusMeter: RADIUS_ABSENSI_MAKSIMAL,
          kantor: kantorKonfigurasi,
          kantorDiizinkan: String(userLogin.role || '').trim().toLowerCase() === 'manager'
            ? [Object.assign({cabang:'Kendari'},koordinatKantorAbsensi_('Kendari')),Object.assign({cabang:'Raha'},koordinatKantorAbsensi_('Raha'))]
            : [Object.assign({cabang:kebijakanKonfigurasi.cabang},kantorKonfigurasi)]
        }
      });
    }

    if (data.action === 'getAbsen') {
      if (!punyaHakKelola && !bolehSlipPribadi) return buatOutputJson_({ status: 'gagal', pesan: 'Akses Ditolak: Modul Slip Gaji belum diizinkan untuk akun ini.' });

      var periodeAbsen = String(data.periode || '').trim();
      if (!/^\d{4}-\d{2}$/.test(periodeAbsen)) {
        return buatOutputJson_({ status: 'gagal', pesan: 'Format periode absensi tidak valid.' });
      }
      var bagianPeriode = periodeAbsen.split('-');
      var tahunAbsen = parseInt(bagianPeriode[0], 10);
      var bulanAbsen = parseInt(bagianPeriode[1], 10);
      if (bulanAbsen < 1 || bulanAbsen > 12) {
        return buatOutputJson_({ status: 'gagal', pesan: 'Bulan absensi tidak valid.' });
      }
      var periodeBerikutnya = bulanAbsen === 12
        ? String(tahunAbsen + 1) + '-01'
        : String(tahunAbsen) + '-' + String(bulanAbsen + 1).padStart(2, '0');
      var waktuMulai = periodeAbsen + '-01T00:00:00+08:00';
      // Tambahan enam jam mempertahankan absen pulang dini hari pada hari terakhir bulan.
      var waktuSelesai = periodeBerikutnya + '-01T06:00:00+08:00';
      var queryAbsen = 'absensi?select=id_absen,waktu_absen,nama_pegawai,tipe_absen,keterangan,status_disiplin,bukti_foto,lokasi_maps' +
        '&waktu_absen=gte.' + encodeURIComponent(waktuMulai) +
        '&waktu_absen=lt.' + encodeURIComponent(waktuSelesai) +
        '&order=waktu_absen.asc';
      // Slip pribadi hanya dapat membaca baris absensi milik akun yang login.
      if (bolehSlipPribadi && !punyaHakKelola) {
        queryAbsen += '&nama_pegawai=eq.' + encodeURIComponent(userLogin.namaAsli);
      }
      var dataAbsen = callSupabase_(fixture.restUrl + queryAbsen);
      var hariAkhirPeriode = formatKunciTanggal_(new Date(new Date(periodeBerikutnya + '-01T00:00:00+08:00').getTime() - 1));
      dataAbsen = bacaAbsensiEfektifPengajuan_(dataAbsen, periodeAbsen + '-01', hariAkhirPeriode,
        bolehSlipPribadi && !punyaHakKelola ? userLogin.namaAsli : '');
      var headers = ["Waktu Absen", "Nama Pegawai", "Tipe Absen", "Keterangan", "Status Disiplin", "Kembali Bekerja", "Bukti Foto", "Lokasi Maps"];
      var result2D = [headers];

      tautanFotoBuktiAbsensi_(dataAbsen).forEach(function(row) {
        result2D.push([row.waktu_absen, row.nama_pegawai, row.tipe_absen, row.keterangan, row.status_disiplin || '', row.kembali_bekerja_pada || '', row.bukti_foto || '', row.lokasi_maps || '']);
      });
      return buatOutputJson_({ status: 'sukses', periode: periodeAbsen, data: result2D });
    }

    // ----------------------------------------------------
    // MENU: TINJAUAN ABSENSI HARI INI - SEMUA CABANG
    // ----------------------------------------------------
    if (data.action === 'getTinjauanAbsen') {
      var waktuSekarangTinjauan = new Date();
      var tglHariIni = Utilities.formatDate(waktuSekarangTinjauan, "Asia/Makassar", "yyyy-MM-dd");
      var tglBesok = Utilities.formatDate(new Date(waktuSekarangTinjauan.getTime() + 24 * 60 * 60 * 1000), "Asia/Makassar", "yyyy-MM-dd");
      var tglTampil = Utilities.formatDate(waktuSekarangTinjauan, "Asia/Makassar", "dd MMM yyyy");
      // Timestamp tanpa zona dianggap UTC oleh PostgreSQL dan membuat absen
      // sebelum 08.00 WITA terlewat. Gunakan rentang hari WITA yang eksplisit.
      var queryTinjauan = 'absensi?select=id_absen,waktu_absen,nama_pegawai,tipe_absen,keterangan,status_disiplin,lokasi_maps,bukti_foto' +
        '&waktu_absen=gte.' + encodeURIComponent(tglHariIni + 'T00:00:00+08:00') +
        '&waktu_absen=lt.' + encodeURIComponent(tglBesok + 'T00:00:00+08:00') +
        '&order=waktu_absen.asc';
      if (!punyaHakKelola) queryTinjauan += '&nama_pegawai=eq.' + encodeURIComponent(userLogin.namaAsli);
      var dataAbsenHariIni = callSupabase_(fixture.restUrl + queryTinjauan);
      dataAbsenHariIni = bacaAbsensiEfektifPengajuan_(dataAbsenHariIni, tglHariIni, tglHariIni, !punyaHakKelola ? userLogin.namaAsli : '');

      var rekapHariIni = {};
      tautanFotoBuktiAbsensi_(dataAbsenHariIni).forEach(function(row) {
        var tglObj = new Date(row.waktu_absen);
        var rowDateStr = Utilities.formatDate(tglObj, "Asia/Makassar", "yyyy-MM-dd");
        if (rowDateStr === tglHariIni) {
          var namaPegawai = String(row.nama_pegawai).trim();
          var jamTampil = Utilities.formatDate(tglObj, "Asia/Makassar", "HH:mm");
          var tipe = String(row.tipe_absen).trim();
          var keterangan = row.keterangan || "-";
          var mapsLink = row.lokasi_maps || "-";

          if (!rekapHariIni[namaPegawai]) {
            rekapHariIni[namaPegawai] = { tanggal: tglTampil, nama: namaPegawai, status: "Hadir", masuk1: "-", keluar1: "-", masuk2: "-", keluar2: "-", keterangan: keterangan, gps: mapsLink, foto: [] };
          }

          var linkFotoTinjauan = String(row.bukti_foto || '').trim();
          if (/^https?:\/\/[^\s]+$/i.test(linkFotoTinjauan) && !rekapHariIni[namaPegawai].foto.some(function(f) { return f.url === linkFotoTinjauan; })) {
            rekapHariIni[namaPegawai].foto.push({ url: linkFotoTinjauan, tipe: tipe, waktu: row.waktu_absen });
          }

          var jamFloat = parseInt(jamTampil.split(':')[0]) + (parseInt(jamTampil.split(':')[1])/60);
          if (tipe.indexOf("Masuk") !== -1) {
            // Masuk kembali sebelum istirahat menempati slot Masuk 2 tanpa
            // menimpa absen masuk pertama. Checkpoint siang memakai slot yang sama.
            if ((jamFloat < 12.0 || String(row.status_disiplin || '') === 'Terlambat Masuk') && rekapHariIni[namaPegawai].masuk1 === "-") {
              rekapHariIni[namaPegawai].masuk1 = jamTampil;
            } else if (rekapHariIni[namaPegawai].masuk2 === "-") {
              rekapHariIni[namaPegawai].masuk2 = jamTampil;
            }
          }
          else if (tipe.indexOf("Setelah Istirahat") !== -1) { rekapHariIni[namaPegawai].masuk2 = jamTampil; }
          else if (tipe.indexOf("Keluar") !== -1 || tipe.indexOf("Pulang") !== -1 || tipe === "Absen Keluar") {
            if (jamFloat <= 14.0) rekapHariIni[namaPegawai].keluar1 = jamTampil; else rekapHariIni[namaPegawai].keluar2 = jamTampil;
          }
          if(keterangan !== "-" && keterangan !== "") rekapHariIni[namaPegawai].keterangan = keterangan;
          if(mapsLink !== "-" && mapsLink !== "") rekapHariIni[namaPegawai].gps = mapsLink;
        }
      });
      var result = Object.keys(rekapHariIni).sort().map(function(k) { return rekapHariIni[k]; });
      return buatOutputJson_({status: "sukses", data: result});
    }

    // ----------------------------------------------------
    // MENU: GET PENGAJUAN (Menunggu & Riwayat) - SEMUA CABANG
    // ----------------------------------------------------
    if (data.action === 'getDaftarPengajuan' || data.action === 'getRiwayatPengajuan') {
      if (!punyaHakKelola) return buatOutputJson_({ status: 'gagal', pesan: 'Akses Ditolak: Approval absensi khusus Manajemen.' });

      var endpointCuti = data.action === 'getDaftarPengajuan'
        ? 'pengajuan_cuti?status=eq.Menunggu&order=waktu_pengajuan.desc'
        : 'pengajuan_cuti?status=neq.Menunggu&order=waktu_disetujui.desc&limit=50';
      var dbCuti = callSupabase_(fixture.restUrl + endpointCuti);
      if (data.action === 'getDaftarPengajuan') {
        dbCuti = dbCuti.filter(function(row) { return bolehMemutuskanPengajuan_(userLogin, row); });
      }

      var resCuti = tautanFotoBuktiAbsensi_(dbCuti).map(function(row) {
        return {
          "ID Pengajuan": row.id_pengajuan, "Waktu Pengajuan": row.waktu_pengajuan, "Nama Pegawai": row.nama_pegawai, "Role": row.role,
          "Jenis (Sakit/Izin)": row.jenis, "Tanggal Mulai": row.tanggal_mulai, "Selesai": row.tanggal_selesai, "Kembali Bekerja": row.kembali_bekerja_pada || null, "Alasan": row.alasan,
          "Bukti Foto": row.bukti_foto, "Status (Menunggu/Disetujui/Ditolak)": row.status, "Disetujui Oleh": row.disetujui_oleh, "Waktu Disetujui": row.waktu_disetujui
        };
      });
      return buatOutputJson_({ status: 'sukses', data: resCuti });
    }

    // ----------------------------------------------------
    // MENU: AJUKAN SAKIT / IZIN
    // ----------------------------------------------------
    if (data.action === 'ajukanSakitIzin') {
      var jenis = (data.jenis || '').trim();
      var tanggalMulai = String(data.tanggalMulai || '').trim();
      var tanggalSelesai = jenis === 'Sakit' ? null : String(data.selesai || '').trim();
      var alasanPengajuan = String(data.alasan || '').trim();
      if (['Sakit', 'Izin'].indexOf(jenis) === -1) return buatOutputJson_({ status: 'gagal', pesan: "Jenis pengajuan tidak valid." });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(tanggalMulai) || (jenis === 'Izin' && (!/^\d{4}-\d{2}-\d{2}$/.test(tanggalSelesai) || tanggalSelesai < tanggalMulai))) {
        return buatOutputJson_({ status: 'gagal', pesan: "Rentang tanggal pengajuan tidak valid." });
      }
      if (!alasanPengajuan) return buatOutputJson_({ status: 'gagal', pesan: "Alasan pengajuan wajib diisi." });
      if (!data.buktiFotoBase64 || String(data.buktiFotoBase64).length <= 50) {
        return buatOutputJson_({ status: 'gagal', pesan: "Bukti foto pengajuan wajib dilampirkan." });
      }

      var linkBukti = unggahFotoBuktiAbsensi_(data.buktiFotoBase64, 'leave', userLogin.authId);

      var idPengajuan = "PGJ-" + Utilities.formatDate(new Date(), "Asia/Makassar", "yyyyMMddHHmmss") + "-" + Utilities.getUuid().substring(0, 5).toUpperCase();
      try {
        callSupabase_(fixture.restUrl + 'pengajuan_cuti', 'POST', {
          id_pengajuan: idPengajuan, waktu_pengajuan: new Date().toISOString(), nama_pegawai: userLogin.namaAsli, role: userLogin.role,
          jenis: jenis, tanggal_mulai: tanggalMulai, tanggal_selesai: tanggalSelesai, alasan: alasanPengajuan, bukti_foto: linkBukti, status: 'Menunggu'
        });
      } catch (error) {
        bersihkanFotoBuktiDitolak_(linkBukti, error);
        throw error;
      }

      return buatOutputJson_({ status: 'sukses', pesan: 'Pengajuan berhasil disimpan dan menunggu approval.' });
    }

    // ----------------------------------------------------
    // MENU: RESPON PENGAJUAN CUTI (APPROVAL)
    // ----------------------------------------------------
    if (data.action === 'responPengajuan') {
      if (!punyaHakKelola) return buatOutputJson_({ status: 'gagal', pesan: 'Akses Ditolak: hanya Manajemen yang dapat memutuskan pengajuan.' });
      var keputusan = String(data.keputusan || '').trim();
      var idPengajuan = data.idPengajuan;
      if (['Disetujui', 'Ditolak'].indexOf(keputusan) === -1) return buatOutputJson_({ status: 'gagal', pesan: "Keputusan tidak valid." });

      var dbPengajuan = callSupabase_(fixture.restUrl + 'pengajuan_cuti?id_pengajuan=eq.' + encodeURIComponent(idPengajuan));
      if (!dbPengajuan || dbPengajuan.length === 0) return buatOutputJson_({ status: 'gagal', pesan: "ID Pengajuan tidak ditemukan." });
      var targetCuti = dbPengajuan[0];
      if (!bolehMemutuskanPengajuan_(userLogin, targetCuti)) return buatOutputJson_({ status: 'gagal', pesan: 'Akses Ditolak: Anda tidak berhak memutuskan pengajuan ini.' });
      if (String(targetCuti.status || '') !== 'Menunggu') return buatOutputJson_({ status: 'gagal', pesan: 'Pengajuan ini sudah diputuskan sebelumnya.' });

      // Catatan harian dibentuk saat pembacaan dari rentang efektif pengajuan.
      // Trigger database menetapkan waktu kembali, termasuk jika approval terlambat.
      callSupabase_(fixture.restUrl + 'pengajuan_cuti?id_pengajuan=eq.' + encodeURIComponent(idPengajuan), 'PATCH', {
        status: keputusan, disetujui_oleh: userLogin.namaAsli, waktu_disetujui: new Date().toISOString()
      });

      return buatOutputJson_({ status: 'sukses', pesan: "Pengajuan berhasil " + keputusan.toLowerCase() + " oleh " + userLogin.namaAsli });
    }

    // ----------------------------------------------------
    // MENU: INPUT ABSENSI UTAMA (Kirim Absen)
    // ----------------------------------------------------
    var tipeInput = String(data.tipeAbsen || '').trim();
    var tipeDiizinkan = ['Masuk', 'Masuk Setelah Istirahat', 'Keluar', 'Koreksi Absen'];
    if (tipeDiizinkan.indexOf(tipeInput) === -1) {
      return buatOutputJson_({ status: 'gagal', pesan: "Tipe absensi tidak valid." });
    }

    var waktuSekarang = new Date();
    var waktuRekam = waktuSekarang;
    var kebijakanUser = kebijakanJamUntukUser_(userLogin);
    var tipeRekam = tipeInput;
    var statusDisiplinFinal = statusDisiplinServer_(tipeInput, waktuRekam, kebijakanUser);
    var adalahKoreksi = tipeInput === 'Koreksi Absen';

    if (adalahKoreksi) {
      var statusKoreksi = String(data.koreksiStatus || '').trim();
      var tanggalKoreksi = String(data.koreksiTanggal || '').trim();
      var jamKoreksi = String(data.koreksiJam || '').trim();
      if (['Absen Masuk', 'Masuk (Setelah Istirahat)', 'Absen Keluar'].indexOf(statusKoreksi) === -1 ||
          !/^\d{4}-\d{2}-\d{2}$/.test(tanggalKoreksi) || !/^\d{2}:\d{2}$/.test(jamKoreksi)) {
        return buatOutputJson_({ status: 'gagal', pesan: 'Data Koreksi Absen tidak lengkap atau tidak valid.' });
      }
      waktuRekam = new Date(tanggalKoreksi + 'T' + jamKoreksi + ':00+08:00');
      if (isNaN(waktuRekam.getTime()) || formatKunciTanggal_(waktuRekam).slice(0, 7) !== formatKunciTanggal_(waktuSekarang).slice(0, 7)) {
        return buatOutputJson_({ status: 'gagal', pesan: 'Afwan, Koreksi Absen hanya diizinkan untuk bulan yang sedang berjalan.' });
      }
      tipeRekam = 'Koreksi - ' + statusKoreksi;
      statusDisiplinFinal = 'Koreksi Manual';
      if (!String(data.keterangan || '').trim()) return buatOutputJson_({ status: 'gagal', pesan: 'Alasan Koreksi Absen wajib diisi.' });
    }

    // Gunakan identitas dan cabang dari database, bukan data yang dikirim browser.
    var kantor = koordinatKantorAbsensi_(kebijakanUser.cabang);
    var latitude = Number(data.latitude);
    var longitude = Number(data.longitude);
    var jarakTervalidasi = 0;
    var diLuarRadius = false;
    if (!adalahKoreksi) {
      if (!kantor) return buatOutputJson_({ status: 'gagal', pesan: 'Koordinat toko Cabang ' + kebijakanUser.cabang + ' belum dikonfigurasi oleh administrator.' });
      if (!isFinite(latitude) || !isFinite(longitude) || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
        return buatOutputJson_({ status: 'gagal', pesan: 'Lokasi GPS tidak valid. Aktifkan GPS presisi lalu coba kembali.' });
      }
      jarakTervalidasi = jarakMeterAbsensi_(kantor.lat, kantor.lon, latitude, longitude);
      if (String(userLogin.role || '').trim().toLowerCase() === 'manager') {
        ['Kendari','Raha'].forEach(function(cabangKantor) {
          var titikKantor = koordinatKantorAbsensi_(cabangKantor);
          if (titikKantor) jarakTervalidasi = Math.min(jarakTervalidasi,jarakMeterAbsensi_(titikKantor.lat,titikKantor.lon,latitude,longitude));
        });
      }
      diLuarRadius = jarakTervalidasi > RADIUS_ABSENSI_MAKSIMAL;
      if (diLuarRadius && (!String(data.keterangan || '').trim() || !data.fotoBase64 || String(data.fotoBase64).length <= 50)) {
        return buatOutputJson_({ status: 'gagal', pesan: 'Di luar radius 100 meter wajib mengisi keterangan dan melampirkan foto.' });
      }
      if (tipeInput === 'Keluar' && kebijakanUser.selesaiMenit === 17 * 60 && menitPadaMakassar_(waktuRekam) > 20 * 60 &&
          (!String(data.keterangan || '').trim() || !data.fotoBase64 || String(data.fotoBase64).length <= 50)) {
        return buatOutputJson_({ status: 'gagal', pesan: 'Absen keluar setelah 20:00 wajib mengisi keterangan dan melampirkan foto.' });
      }
    }

    // Validasi Koreksi Max 7x berdasarkan data tersimpan pada bulan aktif.
    if (adalahKoreksi) {
      var periodeKoreksi = formatKunciTanggal_(waktuSekarang).slice(0, 7);
      var tglAwalBulan = periodeKoreksi + '-01T00:00:00+08:00';
      var dbKoreksi = callSupabase_(fixture.restUrl + 'absensi?nama_pegawai=eq.' + encodeURIComponent(userLogin.namaAsli) + '&waktu_absen=gte.' + encodeURIComponent(tglAwalBulan));
      var tanggalLuarKota = ambilPengecualianKoreksiLuarKota_(periodeKoreksi, userLogin.namaAsli);
      var targetLuarKota = tanggalLuarKota.indexOf(parseInt(tanggalKoreksi.slice(8, 10), 10)) !== -1;
      var countKoreksi = dbKoreksi.filter(function(r) {
        return koreksiMengurangiKuota_(r, periodeKoreksi, tanggalLuarKota);
      }).length;
      if (!targetLuarKota && countKoreksi >= 7) return buatOutputJson_({ status: 'gagal', pesan: 'Jatah Koreksi Absen antum bulan ini sudah habis (Max 7x). Koreksi pada tanggal Luar Kota tidak dihitung dalam kuota.' });
    }

    var lockKandidat = LockService.getScriptLock();
    lockKandidat.waitLock(30000);
    lockAbsensi = lockKandidat;
    var tanggalKerja = tanggalKerjaAbsensi_(waktuRekam, tipeRekam);
    var dbAbsenHariIni = ambilAbsenHariKerja_(userLogin.namaAsli, tanggalKerja);
    var absenTambahan = [];

    // Masuk siang hanya menjadi checkpoint setelah istirahat jika sudah ada
    // masuk pagi atau status izin/sakit yang lebih dahulu berlaku pada hari itu.
    // Tanpa keduanya, pegawai wajib memilih Masuk; waktunya menjadi masuk pagi
    // yang terlambat, sekalipun absen dilakukan sesudah pukul 12:00.
    if (!adalahKoreksi && tipeInput !== 'Keluar' && menitPadaMakassar_(waktuRekam) >= 12 * 60) {
      var sudahMasukPagi = dbAbsenHariIni.some(function(r) {
        var tipeRow = String(r.tipe_absen || '');
        return tipeRow.indexOf('Masuk') !== -1 && tipeRow.indexOf('Setelah Istirahat') === -1 &&
          menitPadaMakassar_(r.waktu_absen) < 12 * 60;
      });
      var sudahIzinSakit = false;
      if (!sudahMasukPagi) {
        var absensiEfektif = bacaAbsensiEfektifPengajuan_(dbAbsenHariIni, tanggalKerja, tanggalKerja, userLogin.namaAsli);
        sudahIzinSakit = absensiEfektif.some(function(r) {
          return ['Izin', 'Sakit'].indexOf(String(r.tipe_absen || '')) !== -1 &&
            new Date(r.waktu_absen).getTime() < waktuRekam.getTime();
        });
      }
      if (tipeInput === 'Masuk Setelah Istirahat' && !sudahMasukPagi && !sudahIzinSakit) {
        return buatOutputJson_({ status: 'gagal', pesan: 'Absen Masuk Setelah Istirahat ditolak: lakukan Absen Masuk terlebih dahulu karena belum ada absen masuk maupun izin/sakit sebelumnya hari ini.' });
      }
      if (tipeInput === 'Masuk' && (sudahMasukPagi || sudahIzinSakit)) tipeRekam = 'Masuk Setelah Istirahat';
      statusDisiplinFinal = statusDisiplinServer_(tipeRekam, waktuRekam, kebijakanUser);
    }

    // Jika hanya absen keluar, masukkan catatan masuk otomatis pukul 13:30 sebagai dasar argo upah.
    if (tipeInput === 'Keluar') {
      var adaMasuk = dbAbsenHariIni.some(function(r) { return String(r.tipe_absen || '').indexOf('Masuk') !== -1; });
      var waktuAutoMasuk = buatTanggalMakassar_(tanggalKerja, 13 * 60 + 30);
      if (!adaMasuk && waktuAutoMasuk.getTime() < waktuRekam.getTime()) {
        absenTambahan.push({
          id_absen: 'ABS-AUTO-MASUK-' + new Date().getTime(), waktu_absen: waktuAutoMasuk.toISOString(), nama_pegawai: userLogin.namaAsli, role: userLogin.role,
          tipe_absen: 'Masuk', jarak_meter: 0, status_disiplin: 'Lupa Absen Masuk (Auto)',
          keterangan: 'Otomatis oleh sistem karena absen masuk belum tercatat.', bukti_foto: '-', lokasi_maps: '-'
        });
        dbAbsenHariIni.push({ waktu_absen: waktuAutoMasuk.toISOString(), tipe_absen: 'Masuk' });
      }
    }

    // Validasi anti-input ganda tetap berlaku untuk absensi normal; koreksi dicatat terpisah.
    if (!adalahKoreksi) {
      var lastAbsenRecord = dbAbsenHariIni.filter(function(r) { return String(r.tipe_absen || '').indexOf('Koreksi') === -1; }).pop();
      if (lastAbsenRecord) {
        var lastTipe = String(lastAbsenRecord.tipe_absen || '');
        if (tipeRekam === 'Masuk' && (lastTipe === 'Masuk' || lastTipe === 'Masuk Setelah Istirahat')) return buatOutputJson_({ status: 'gagal', pesan: "Sistem Menolak: Status terakhir Anda sudah di dalam kantor." });
        if (tipeRekam === 'Masuk Setelah Istirahat' && lastTipe === 'Masuk Setelah Istirahat') return buatOutputJson_({ status: 'gagal', pesan: "Sistem Menolak: Anda sudah absen 'Masuk Setelah Istirahat' hari ini." });
        if (tipeRekam === 'Masuk Setelah Istirahat' && lastTipe === 'Masuk' && menitPadaMakassar_(lastAbsenRecord.waktu_absen) >= 12 * 60) return buatOutputJson_({ status: 'gagal', pesan: "Sistem Menolak: Anda sudah absen masuk kembali setelah waktu istirahat; tidak perlu absen kedua." });
        if (tipeRekam === 'Keluar' && lastTipe === 'Keluar') return buatOutputJson_({ status: 'gagal', pesan: "Sistem Menolak: Anda sudah 'Keluar'." });
      }
    }

    var linkFoto = '';
    if (data.fotoBase64 && data.fotoBase64.length > 50) {
      try { linkFoto = unggahFotoBuktiAbsensi_(data.fotoBase64, 'attendance', userLogin.authId); }
      catch (errFoto) { linkFoto = 'Gagal upload foto'; }
    }
    if (!adalahKoreksi && (diLuarRadius || (tipeInput === 'Keluar' && kebijakanUser.selesaiMenit === 17 * 60 && menitPadaMakassar_(waktuRekam) > 20 * 60)) &&
        (!linkFoto || linkFoto === 'Gagal upload foto')) {
      return buatOutputJson_({ status: 'gagal', pesan: 'Foto bukti wajib berhasil diunggah sebelum absensi dapat disimpan.' });
    }

    // Semua tipe absen normal menjadi cadangan trigger, termasuk Masuk Setelah Istirahat.
    // Simpan penutupan lama, auto masuk, dan absen utama dalam satu batch.
    // Request yang ditolak atau gagal upload tidak meninggalkan catatan otomatis yatim.
    if (!adalahKoreksi) absenTambahan = tutupAbsenTerbukaSebelumnya_(userLogin, waktuSekarang, kebijakanUser, true).concat(absenTambahan);
    absenTambahan.push({
      id_absen: "ABS-" + new Date().getTime(), waktu_absen: waktuRekam.toISOString(), nama_pegawai: userLogin.namaAsli, role: userLogin.role,
      tipe_absen: tipeRekam, jarak_meter: jarakTervalidasi, status_disiplin: statusDisiplinFinal, keterangan: String(data.keterangan || '').trim(),
      bukti_foto: linkFoto, lokasi_maps: !adalahKoreksi ? "https://map.test/?q=" + latitude + "," + longitude : "-"
    });

    // Catat potongan lupa absen setelah istirahat dalam batch yang sama. Argo
    // dimulai setelah 13:30:00, dihitung per detik, dan berhenti maksimal 1,5 jam.
    if (tipeRekam === 'Keluar') {
      var detikSekarang = detikPadaMakassar_(waktuRekam);
      var batasIstirahatDetik = (13 * 60 + 30) * 60;
      if (detikSekarang > batasIstirahatDetik) {
        var adaMasukPagi = false, adaMasukSiang = false, adaHukumanIstirahat = false;
        dbAbsenHariIni.forEach(function(r) {
          var tipeRow = String(r.tipe_absen || '');
          if (tipeRow === 'Hukuman Sistem' && /Absen Istirahat/i.test(String(r.status_disiplin || '') + ' ' + String(r.keterangan || ''))) adaHukumanIstirahat = true;
          if (tipeRow.indexOf('Masuk') !== -1) {
            var menitRow = menitPadaMakassar_(r.waktu_absen);
            if (tipeRow.indexOf('Setelah Istirahat') !== -1 || menitRow >= 12 * 60) adaMasukSiang = true;
            else if (menitRow < 12 * 60) adaMasukPagi = true;
          }
        });
        if (adaMasukPagi && !adaMasukSiang && !adaHukumanIstirahat) {
          var potonganIstirahatDetik = Math.min(90 * 60, detikSekarang - batasIstirahatDetik);
          var durasiPotonganIstirahat = formatDurasiDetikAbsensi_(potonganIstirahatDetik);
          absenTambahan.push({
            id_absen: "ABS-AUTO-IST-" + new Date().getTime(), waktu_absen: waktuRekam.toISOString(), nama_pegawai: userLogin.namaAsli, role: userLogin.role,
            tipe_absen: "Hukuman Sistem", jarak_meter: 0, status_disiplin: "Lupa Absen Istirahat (Potongan " + durasiPotonganIstirahat + ")",
            keterangan: "Otomatis sistem; potongan istirahat " + durasiPotonganIstirahat, bukti_foto: "-", lokasi_maps: "-"
          });
        }
      }
    }

    try {
      callSupabase_(fixture.restUrl + 'absensi', 'POST', absenTambahan);
    } catch (error) {
      bersihkanFotoBuktiDitolak_(linkFoto, error);
      throw error;
    }

    return buatOutputJson_({ status: 'sukses', pesan: 'Absen berhasil dicatat.' });

  } catch (e) {
    return buatOutputJson_({ status: "gagal", pesan: "Error Backend: " + e.message });
  } finally {
    if (lockAbsensi) lockAbsensi.releaseLock();
  }
}

function normalisasiNoWA_(nilai) {
  var digit = String(nilai || '').replace(/\D/g, '');
  if (digit.indexOf('0062') === 0) digit = digit.substring(2);
  if (digit.indexOf('620') === 0) digit = '62' + digit.substring(3);
  if (digit.indexOf('0') === 0) digit = '62' + digit.substring(1);
  else if (digit.indexOf('8') === 0) digit = '62' + digit;
  return digit;
}
