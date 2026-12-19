const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const html = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');

function extract(source, name) {
  const match = source.match(new RegExp('^([ \\t]*)(?:async )?function ' + name + '\\([^]*?^\\1\\}', 'm'));
  assert.ok(match, `Missing function: ${name}`);
  return match[0];
}

function createHarness() {
  const context = vm.createContext({ String, kepalaTeknisiKendariAktif_: () => false });
  for (const name of [
    'statusPoinSudahCair_',
    'normalisasiNoTransaksiNota_',
    'nomorTransaksiNotaGratis_',
    'notaTiketSudahLunas_',
    'statusNotaTiket_',
    'statusTiketUntukFilter_',
    'tiketCocokFilterTambahan_',
  ]) {
    vm.runInContext(extract(html, name), context);
  }
  return context;
}

test('ticket page exposes status and invoice filters', () => {
  assert.match(html, /id="filter-status-tiket"[^>]*onchange="renderTickets\(\)"/);
  assert.match(html, /id="filter-pembayaran-tiket"[^>]*onchange="renderTickets\(\)"/);
  assert.match(html, /<option value="lunas">Nota Lunas<\/option>/);
  assert.match(html, /<option value="belum_lunas">Nota Belum Lunas<\/option>/);
  assert.match(html, /<option value="tidak_berlaku">Nota Tidak Berlaku<\/option>/);
  assert.match(html, /Tidak ada tiket yang cocok dengan status, nota, grade, periode, atau pencarian terpilih/);
});

test('ticket status filter recognizes unassigned work without mutating its source', () => {
  const context = createHarness();
  const ticket = { Status: 'Menunggu', Teknisi: 'Belum Ditugaskan', 'Status Pembayaran': '' };
  assert.equal(context.statusTiketUntukFilter_(ticket), 'Menunggu Teknisi');
  assert.equal(context.tiketCocokFilterTambahan_(ticket, 'Menunggu Teknisi', 'all'), true);
  assert.equal(context.tiketCocokFilterTambahan_(ticket, 'Menunggu', 'all'), false);
  assert.equal(ticket.Status, 'Menunggu');
  assert.equal(ticket.Teknisi, 'Belum Ditugaskan');
});

test('invoice filter treats canonical Lunas and exact free transaction labels as paid', () => {
  const context = createHarness();
  const paid = { Status: 'Selesai', Teknisi: 'Syawal', 'Status Pembayaran': ' LUNAS ' };
  const unpaid = { Status: 'Selesai', Teknisi: 'Syawal', 'Status Pembayaran': 'Poin Beku' };
  const specialPaid = ['free', ' GRATIS ', 'Garansi'].map(noTransaksi => ({
    Status: 'Selesai',
    Teknisi: 'Syawal',
    'No Transaksi': noTransaksi,
    'Status Pembayaran': 'Poin Beku',
  }));

  assert.equal(context.tiketCocokFilterTambahan_(paid, 'Selesai', 'lunas'), true);
  assert.equal(context.tiketCocokFilterTambahan_(paid, 'all', 'belum_lunas'), false);
  assert.equal(context.tiketCocokFilterTambahan_(unpaid, 'Selesai', 'belum_lunas'), true);
  assert.equal(context.tiketCocokFilterTambahan_(unpaid, 'all', 'lunas'), false);
  for (const ticket of specialPaid) {
    assert.equal(context.notaTiketSudahLunas_(ticket), true);
    assert.equal(context.tiketCocokFilterTambahan_(ticket, 'Selesai', 'lunas'), true);
    assert.equal(context.tiketCocokFilterTambahan_(ticket, 'all', 'belum_lunas'), false);
  }
});

test('cancelled tickets have a separate invoice filter regardless of stored payment status', () => {
  const context = createHarness();
  for (const payment of ['', 'Poin Beku', 'Lunas']) {
    for (const transaction of ['INV-001', 'FREE', 'GRATIS', 'GARANSI']) {
      const ticket = { Status: 'Cancel', Teknisi: 'Teknisi Uji', 'Status Pembayaran': payment, 'No Transaksi': transaction };
      const original = { ...ticket };
      assert.equal(context.statusNotaTiket_(ticket), 'tidak_berlaku');
      assert.equal(context.tiketCocokFilterTambahan_(ticket, 'Cancel', 'tidak_berlaku'), true);
      assert.equal(context.tiketCocokFilterTambahan_(ticket, 'Cancel', 'all'), true);
      assert.equal(context.tiketCocokFilterTambahan_(ticket, 'all', 'lunas'), false);
      assert.equal(context.tiketCocokFilterTambahan_(ticket, 'all', 'belum_lunas'), false);
      assert.deepEqual(ticket, original);
      ticket.Status = 'Selesai';
      assert.equal(context.tiketCocokFilterTambahan_(ticket, 'all', 'tidak_berlaku'), false);
      assert.equal(context.statusNotaTiket_(ticket), context.notaTiketSudahLunas_(ticket) ? 'lunas' : 'belum_lunas');
    }
  }
  assert.equal(context.statusNotaTiket_({ Status: ' cancel ', 'Status Pembayaran': 'Lunas' }), 'tidak_berlaku');
});

test('free transaction matching is exact after trimming and ignores case', () => {
  const context = createHarness();

  for (const noTransaksi of ['FREE-001', 'gratisan', 'klaim garansi']) {
    const ticket = { 'No Transaksi': noTransaksi, 'Status Pembayaran': 'Poin Beku' };
    assert.equal(context.notaTiketSudahLunas_(ticket), false);
  }

  assert.match(html, /const notaSudahLunas = notaTiketSudahLunas_\(ticket\);/);
});

test('ticket search matches device brand and serial number within the selected ticket list', () => {
  const context = createHarness();
  const search = { value: '' };
  const container = { innerHTML: '', dataset: {}, querySelectorAll: () => [] };
  const active = {
    'ID Tiket': 'TKT-101', 'Klien & Lokasi': 'Klien Uji', 'Jenis Pekerjaan': 'Servis printer',
    Cabang: 'Kendari', Status: 'Pending', Teknisi: 'Teknisi Uji',
    'Merek Mesin': 'Epson', 'Serial Number': 'X8K-123456',
  };
  const history = { ...active, 'ID Tiket': 'TKT-102', Status: 'Cancel', 'Serial Number': 'Y9M-654321' };
  const legacy = { ...active, 'ID Tiket': 'TKT-103', 'Jenis Pekerjaan': 'Lanjutan TKT-101', 'Merek Mesin': null, 'Serial Number': '' };
  const otherBranch = { ...active, 'ID Tiket': 'TKT-104', Cabang: 'Raha' };
  Object.assign(context, {
    document: { getElementById: id => ({ 'search-tiket': search, 'ticket-container': container })[id] },
    globalTickets: [active, history, legacy, otherBranch],
    globalGaransi: [],
    currentTicketFilter: 'aktif',
    cabangAktif: 'Kendari',
    rolePengguna: () => 'logistik',
    roleAdalahAdminOperasional_: () => false,
    penggunaAktif: { Role: 'logistik' },
    dataSesuaiCabangAktif_: ticket => ticket.Cabang === 'Kendari',
    perbaruiStatusSLAAktualTiket_: () => {},
    parseSafeDate: value => new Date(value),
    formatWaktu: () => '-',
    bolehVerifikasiPelunasanTiket_: () => false,
    tombolFollowUpTiket_: () => '',
    idAman_: id => id,
    tambahkanHtmlAman_: (element, markup) => { element.innerHTML += markup; },
  });
  for (const name of ['dataMasukPeriodeDaftar_', 'renderTickets']) {
    vm.runInContext(extract(html, name), context);
  }

  const searchIds = value => {
    search.value = value;
    context.renderTickets();
    return [...container.innerHTML.matchAll(/data-ticket-id="([^"]+)"/g)].map(match => match[1]);
  };

  assert.deepEqual(searchIds('  ePS  '), ['TKT-101']);
  assert.deepEqual(searchIds('k-123'), ['TKT-101']);
  assert.deepEqual(searchIds('   '), ['TKT-103', 'TKT-101']);
  assert.deepEqual(searchIds('lanjutan'), ['TKT-103']);
  assert.deepEqual(searchIds('  tkt-101  '), ['TKT-101']);

  context.currentTicketFilter = 'riwayat';
  assert.deepEqual(searchIds('epson'), ['TKT-102']);
  assert.deepEqual(searchIds(' y9m-654321 '), ['TKT-102']);
  assert.deepEqual(searchIds('x8k-123456'), []);
});
