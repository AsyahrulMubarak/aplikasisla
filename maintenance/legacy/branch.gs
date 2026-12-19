// Shared Kendari and Raha Apps Script excerpts for offline regression tests only.

function normalisasiCabangOperasional_(nilai) {
  var cabang = String(nilai || '').trim().toLowerCase();
  if (cabang === 'raha') return 'Raha';
  if (cabang === 'kendari') return 'Kendari';
  return '';
}

function cabangDeployment_() {
  var properties = PropertiesService.getScriptProperties();
  var cabang = normalisasiCabangOperasional_(properties.getProperty('CABANG_AKTIF') || properties.getProperty('CABANG_DEFAULT'));
  if (cabang) return cabang;
  try {
    var namaSpreadsheet = String(SpreadsheetApp.getActiveSpreadsheet().getName() || '').toLowerCase();
    if (namaSpreadsheet.indexOf('raha') !== -1) return 'Raha';
    if (namaSpreadsheet.indexOf('kendari') !== -1) return 'Kendari';
  } catch (error) { /* Fallback aman untuk deployment utama lama. */ }
  return 'Kendari';
}

function bandingkanStringKonstan_(nilaiA, nilaiB) {
  var a = String(nilaiA || '');
  var b = String(nilaiB || '');
  if (a.length !== b.length) return false;
  var beda = 0;
  for (var i = 0; i < a.length; i++) beda |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return beda === 0;
}

function tautkanProfilSupabaseAuth_(usernameTarget, authId, wajibAda) {
  var username = String(usernameTarget || '').trim().toLowerCase().replace(/\s+/g, '');
  var userId = String(authId || '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{1,80}$/.test(username)) throw new Error('Username profil Auth tidak valid.');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(userId)) {
    throw new Error('UID Supabase Auth tidak valid.');
  }

  var endpointProfil = 'users?username_login=eq.' + encodeURIComponent(username);
  var profilRows = callSupabaseServiceRole_(endpointProfil + '&select=username,auth_id&limit=2', 'get', null);
  if (!Array.isArray(profilRows) || profilRows.length === 0) {
    if (wajibAda) throw new Error('Profil pengguna belum ditemukan untuk ditautkan ke Supabase Auth.');
    return false;
  }
  if (profilRows.length !== 1) throw new Error('Profil pengguna ambigu; Auth ID tidak diubah.');

  var authIdLama = String(profilRows[0].auth_id || '').trim().toLowerCase();
  if (authIdLama && authIdLama !== userId) {
    throw new Error('Profil pengguna sudah tertaut ke akun Auth yang berbeda.');
  }
  if (authIdLama === userId) return true;

  callSupabaseServiceRole_(endpointProfil, 'patch', { auth_id: userId });
  var konfirmasi = callSupabaseServiceRole_(endpointProfil + '&select=username,auth_id&limit=2', 'get', null);
  if (!Array.isArray(konfirmasi) || konfirmasi.length !== 1 ||
      String(konfirmasi[0].auth_id || '').trim().toLowerCase() !== userId) {
    throw new Error('Penautan Auth ID ke profil belum terkonfirmasi.');
  }
  return true;
}

function updateStatusProspekOtomatis_(namaKlien, noWaKlien, statusBaru) {
  try {
    var namaBersih = String(namaKlien || '').trim().toLowerCase().replace(/\s+/g, ' ');
    var noWATarget = normalisasiNoWA_(noWaKlien);
    var statusBersih = String(statusBaru || '').trim();
    if (namaBersih === '' || !/^628\d{7,12}$/.test(noWATarget) || statusBersih === '') return false;

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheetProspek = ss.getSheetByName('Prospek');
    if (!sheetProspek) return false;

    var dataProspek = sheetProspek.getDataRange().getValues();
    if (dataProspek.length < 2) return false;

    var headerProspek = dataProspek[0] || [];

    function cariKolomProspek_(namaHeader) {
      var targetHeader = String(namaHeader || '').trim().toLowerCase();
      for (var h = 0; h < headerProspek.length; h++) {
        if (String(headerProspek[h] || '').trim().toLowerCase() === targetHeader) return h;
      }
      return -1;
    }

    var colNamaCustomer = cariKolomProspek_('Nama Calon Customer');
    var colNoWA = cariKolomProspek_('No WA');
    var colStatusProspek = cariKolomProspek_('Status Prospek');
    if (colStatusProspek === -1 || (colNamaCustomer === -1 && colNoWA === -1)) return false;

    // Data baru selalu di-append; cari dari bawah agar prospek terbaru yang diperbarui.
    for (var i = dataProspek.length - 1; i >= 1; i--) {
      var statusSaatIni = String(dataProspek[i][colStatusProspek] || '').trim().toLowerCase();
      if (['tahap penawaran', 'kunjungan toko', 'on progress', 'pending', 'proses servis', 'proses service'].indexOf(statusSaatIni) === -1) continue;

      var namaCustomer = colNamaCustomer !== -1
        ? String(dataProspek[i][colNamaCustomer] || '').trim().toLowerCase().replace(/\s+/g, ' ')
        : '';
      var noWANormal = colNoWA !== -1 ? normalisasiNoWA_(dataProspek[i][colNoWA]) : '';

      if (namaCustomer === namaBersih && noWANormal === noWATarget) {
        sheetProspek.getRange(i + 1, colStatusProspek + 1).setValue(statusBersih);
        return true;
      }
    }

    return false;
  } catch (error) {
    // Best-effort: kegagalan sinkronisasi Prospek tidak boleh membatalkan transaksi utama.
    return false;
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

function doPost(e) {
  try {
    var data = JSON.parse(e.postData.contents);
    if (!fixture.apiKey || typeof data.apiKey !== 'string' || !bandingkanStringKonstan_(data.apiKey, fixture.apiKey)) {
      return ContentService.createTextOutput(JSON.stringify({"status": "gagal", "pesan": "Akses Ditolak!"})).setMimeType(ContentService.MimeType.JSON);
    }

    if (['getKlaimSales', 'getBuktiKlaimSales', 'ajukanBanding', 'responBanding'].indexOf(data.action) !== -1) {
      return ContentService.createTextOutput(JSON.stringify(prosesKlaimSales_(data))).setMimeType(ContentService.MimeType.JSON);
    }

    if (['trackTicketPublic', 'relayWA', 'syncCRM', 'buatPDF', 'login', 'beginBiometricRegistration',
      'registerBiometric', 'beginBiometricLogin', 'verifyBiometric', 'lupaSandi', 'addUser', 'editUser',
      'deleteUser', 'manageSupabaseAuthUser', 'reconcileSupabaseAuthProfiles', 'laporBug', 'addFollowUpProspek'].indexOf(data.action) !== -1 ||
      (data.action === 'addProspek' && data.buktiChat) || (data.action === 'updateProspekStatus' && data.suratPenawaran)) {
      return layananSlaPindah_();
    }

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheetUsers = ss.getSheetByName("Users");
    var sheetTiket = ss.getSheetByName("Tiket") || ss.getSheets()[0];
    var usersData = sheetUsers ? sheetUsers.getDataRange().getValues() : [];

    // Peran dan cabang berasal dari profil Supabase yang terikat dengan sesi aktif.
    var otorisasi = otorisasiAction_(data, ss);
    // Only the claims entry point is included in this archive fixture.
    // PENUTUP FALLBACK
    return ContentService.createTextOutput(JSON.stringify({"status": "gagal", "pesan": "Aksi tidak valid!"})).setMimeType(ContentService.MimeType.JSON);

  } catch (error) {
    return ContentService.createTextOutput(JSON.stringify({"status": "gagal", "pesan": "Error Internal doPost: " + error.toString()})).setMimeType(ContentService.MimeType.JSON);
  }


}
