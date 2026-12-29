const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const root = path.resolve(__dirname, '..', process.env.WARRANTY_SOURCE_DIR || '.');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
function extract(source, name) {
  const match = source.match(new RegExp('^([ \\t]*)(?:async )?function ' + name + '\\([^]*?^\\1\\}', 'm'));
  assert.ok(match, `Missing function: ${name}`);
  return match[0];
}
const now = '2026-09-07T08:56:00+08:00';
let clock = now;
class FixedDate extends Date {
  constructor(...args) { super(...(args.length ? args : [clock])); }
  static now() { return new Date(clock).getTime(); }
}
const original = Object.freeze({
  id_garansi: 'TEST-GARANSI', referensi_tiket_nota: 'TEST-TICKET',
  barang_jasa: 'Contoh barang', durasi_hari: 7, status: 'Aktif',
  tanggal_mulai: '2026-08-25T20:50:00+08:00',
  tanggal_habis: '2026-09-01T20:50:00+08:00'
});
function harness() {
  clock = now;
  const elements = {};
  const element = () => ({
    style: {}, value: '', children: [], focus() {}, removeAttribute(name) { delete this[name]; },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; }
  });
  const context = vm.createContext({
    Date: FixedDate, URL, console, navigator: { onLine: true },
    SUPABASE_URL: 'https://project.supabase.co',
    currentTrackTicket: 'TEST-TICKET', currentTrackVerificationKey_: 'fixture-tracking-session',
    trackingPublikSedangMuat_: false, trackingGaransiHtml_: '',
    globalTickets: [], globalGaransi: [],
    document: { getElementById(id) { return elements[id] ||= element(); }, createElement: element },
    tetapkanHtmlAman_(element, value) { element.innerHTML = value; }
  });
  vm.runInContext(html.match(/const TRACKING_ADMIN_DEFAULT_ = '[0-9]+';/)[0], context);
  const functions = [
    'hariMengendapWita_', 'penitipanGaransi_', 'peringatanPenitipanGaransi_', 'statusGaransiEfektif_', 'terapkanHasilTrackingPublik_',
    'tampilkanDataPelacakanKlien', 'parseSafeDate', 'amanTeks_', 'formatWaktuTracking_', 'linkAdminTracking_',
    'statusPelangganTracking_', 'htmlGaransiTracking_', 'tampilkanBeritaAcaraTracking_', 'aturPesanTracking_',
    'tampilkanAktivitasTracking_',
    'pesanGagalTracking_', 'muatUlangTrackingPublik_', 'unduhBeritaAcaraTracking_',
    'itemGaransi_', 'namaItemGaransiDenganJumlah_', 'statusItemGaransi_',
    'ringkasanItemGaransi_', 'riwayatKlaimItemGaransi_', 'htmlItemGaransi_'
  ];
  if (html.includes('function tampilkanKontakKepalaTeknisiTracking_(')) functions.push('tampilkanKontakKepalaTeknisiTracking_');
  for (const name of functions) {
    vm.runInContext(extract(html, name), context);
  }
  const ticket = { id_tiket: 'TEST-TICKET', status: 'Selesai', jenis_pekerjaan: 'Contoh pekerjaan', teknisi: 'Contoh teknisi' };
  return { context, render(garansi) {
    const mapped = context.terapkanHasilTrackingPublik_({ tickets: [ticket], garansi });
    context.tampilkanDataPelacakanKlien(mapped);
    return elements['track-warranties']?.innerHTML || '';
  }, elements };
}

test('unverified tracking and missing admin details use the public WhatsApp for ticket questions', () => {
  const { context, elements, render } = harness();
  const check = href => {
    const link = new URL(href);
    assert.equal(link.origin, 'https://wa.me');
    assert.equal(link.pathname, '/6285190682025');
    assert.equal(link.searchParams.get('text'), 'Halo Admin Alfacom, saya ingin menanyakan status tiket TEST-TICKET. Terima kasih.');
  };
  check(context.linkAdminTracking_());
  check(context.linkAdminTracking_({'Kontak Admin': {phone: 'invalid'}}));
  render([]);
  check(elements['track-admin-link'].href);
});

test('all inline scripts retain valid JavaScript syntax', () => {
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(match => match[1]).filter(script => script.trim());
  assert.ok(scripts.length > 0);
  scripts.forEach(script => new vm.Script(script));
});

test('old backend response with expired active warranty shows expired and no claim button', () => {
  const { render } = harness();
  const output = render([original]);
  assert.match(output, /badge-habis/);
  assert.match(output, /Habis \(Expired\)/);
  assert.doesNotMatch(output, /Klaim via WhatsApp/);
  assert.equal(original.status, 'Aktif', 'Rendering must not alter the source record');
  assert.equal(original.tanggal_habis, '2026-09-01T20:50:00+08:00');
});

test('unexpired active warranty still shows its claim button', () => {
  const { render } = harness();
  const output = render([{ ...original, tanggal_habis: '2026-09-08T08:56:00+08:00' }]);
  assert.match(output, /badge-aktif/);
  assert.match(output, /Klaim via WhatsApp/);
  assert.doesNotMatch(output, /Habis \(Expired\)/);
});

test('tracking displays saved names and counts from warranty item details', () => {
  const { render } = harness();
  const output = render([{ ...original, item_garansi: [{ id: 'ram', nama: 'Memori 16 GB', jumlah: 2, durasi_hari: 7, status: 'Aktif' }] }]);
  assert.match(output, /Memori 16 GB × 2/);
});

test('late pickup keeps customer claims open until the surviving item reaches its own expiry', () => {
  const { render, context } = harness();
  const start='2026-09-06T12:10:00+08:00',end='2026-10-06T12:10:00+08:00';
  const output = render([{...original,waktu_siap_diambil:'2026-08-29T10:00:00+08:00',waktu_diambil:start,
    durasi_hari:30,tanggal_mulai:start,tanggal_habis:end,biaya_penitipan:1000,item_garansi:[
      {id:'part',nama:'Cartridge',durasi_hari:30,status:'Aktif',tanggal_mulai:start,tanggal_habis:end},
      {id:'work',nama:'Servis',durasi_hari:7,status:'Hangus (Lewat 7 Hari)'}
    ]}]);
  assert.match(output,/1 item aktif · 1 item hangus penitipan/);
  assert.match(output,/Klaim via WhatsApp/);
  assert.match(output,/Rp 1\.000/);
  assert.doesNotMatch(output,/Garansi hangus karena/);
  clock=end;
  const expired=context.htmlGaransiTracking_({});
  assert.doesNotMatch(expired,/Klaim via WhatsApp/);
  assert.match(expired,/Habis \(Expired\)/);
});

test('waiting, claimed and no-warranty states keep their meaning', () => {
  for (const status of ['Masa Tunggu', 'Belum Diambil', 'Diklaim (Hangus)', 'Habis (Tanpa Garansi)', 'Habis (Expired)']) {
    const { context, render } = harness();
    const output = render([{ ...original, status }]);
    assert.equal(context.globalGaransi[0].Status, status);
    assert.doesNotMatch(output, /Klaim via WhatsApp/);
    assert.ok(output.includes(status));
  }
});

test('status calculation preserves the current expiry boundary and handles bad dates', () => {
  const { context } = harness();
  const status = context.statusGaransiEfektif_;
  for (const expiry of [null, '', 'Invalid Date', 'not-a-date']) assert.equal(status('Aktif', expiry, now), 'Aktif');
  assert.equal(status('Aktif', now, now), 'Aktif');
  assert.equal(status('Aktif', now, new Date(new Date(now).getTime() + 1)), 'Habis (Expired)');
  assert.equal(status('Aktif', '2026-09-07T00:55:59Z', now), 'Habis (Expired)');
  assert.equal(status('Aktif', '2026-09-07T00:56:01Z', now), 'Aktif');
  assert.equal(status('  Aktif  ', original.tanggal_habis, now), 'Habis (Expired)');
  assert.equal(status('', original.tanggal_habis, now), '');
});

test('displayed status changes when an already-loaded warranty expires', () => {
  const { context, render, elements } = harness();
  const expiry = '2026-09-07T08:56:01+08:00';
  assert.match(render([{ ...original, tanggal_habis: expiry }]), /Klaim via WhatsApp/);
  clock = '2026-09-07T08:56:02+08:00';
  context.tampilkanDataPelacakanKlien(context.globalTickets[0]);
  assert.match(elements['track-warranties'].innerHTML, /Habis \(Expired\)/);
  assert.doesNotMatch(elements['track-warranties'].innerHTML, /Klaim via WhatsApp/);
});

test('header-style response, mixed warranties and another ticket stay isolated', () => {
  const { render, elements } = harness();
  const output = render([
    { 'ID Garansi': 'EXPIRED', 'Referensi (Tiket/Nota)': 'TEST-TICKET', 'Barang / Jasa': 'Expired item', 'Durasi (Hari)': 7, Status: 'Aktif', 'Tanggal Habis': original.tanggal_habis },
    { ...original, id_garansi: 'ACTIVE', tanggal_habis: '2026-10-01T00:00:00Z' },
    { ...original, referensi_tiket_nota: 'ANOTHER-TICKET', barang_jasa: 'Must not appear' }
  ]);
  assert.match(output, /Habis \(Expired\)/);
  assert.equal((output.match(/Klaim via WhatsApp/g) || []).length, 1);
  assert.doesNotMatch(output, /Must not appear/);
  assert.equal(elements['track-status-badge'].textContent, 'Selesai');
});

test('refresh uses Indonesian status and preserves the last result on a service failure', async () => {
  const { context, elements } = harness();
  context.ambilTrackingPublik_ = async () => {
    throw Object.assign(new Error('Unavailable'), { status: 503 });
  };
  assert.equal(await context.muatUlangTrackingPublik_('123456'), false);
  assert.match(elements['track-auth-error'].textContent, /Status tiket gagal dimuat/);
  let aktivitas;
  context.ambilTrackingPublik_ = async () => ({
    trackingToken: 'fixture-tracking-session',
    tiket: [{
      id_tiket: 'TEST-TICKET', status: 'Pending', waktu_lapor: '2026-11-12T04:17:00Z',
      jenis_pekerjaan: 'Perawatan CCTV = Rekaman kadang buram',
      riwayat_aktivitas: aktivitas,
      kontak_admin: { phone: '6281111111112', label: 'Admin Raha' }
    }]
  });
  assert.equal(await context.muatUlangTrackingPublik_('123456'), true);
  assert.equal(elements['track-status-badge'].textContent, 'Ditunda');
  assert.equal(elements['track-work-title'].textContent, 'Perawatan CCTV');
  assert.equal(elements['track-work-description'].textContent, 'Rekaman kadang buram');
  assert.match(elements['track-work-reported'].textContent, /12 November 2026.*12\.17 WITA/);
  const adminLink = new URL(elements['track-admin-link'].href);
  assert.equal(adminLink.pathname, '/6281111111112');
  assert.match(adminLink.searchParams.get('text'), /TEST-TICKET/);
  assert.equal(elements['track-activity-empty'].hidden, false);
  assert.equal(elements['track-activity-list'].hidden, true);
  aktivitas = [
    { waktu: '10/12/2026, 12.57', status: 'On Progress', catatan: 'Memeriksa <mainboard>\nDan power supply' },
    { waktu: '09/12/2026, 17.18', status: 'On Progress', catatan: '' }
  ];
  assert.equal(await context.muatUlangTrackingPublik_(), true);
  assert.equal(elements['track-activity-empty'].hidden, true);
  assert.equal(elements['track-activity-list'].hidden, false);
  const [latest, first] = elements['track-activity-list'].children;
  assert.deepEqual(latest.children[0].children.map(child => child.textContent), ['Sedang dikerjakan', aktivitas[0].waktu]);
  assert.equal(latest.children[1].textContent, aktivitas[0].catatan);
  assert.equal(first.children.length, 1);
  const lastLoaded = elements['track-last-loaded'].textContent;
  context.ambilTrackingPublik_ = async () => { throw new Error('Offline'); };
  context.navigator.onLine = false;
  assert.equal(await context.muatUlangTrackingPublik_(), false);
  assert.match(elements['track-refresh-error'].textContent, /offline/);
  assert.equal(elements['track-last-loaded'].textContent, lastLoaded);
  assert.equal(elements['track-status-badge'].textContent, 'Ditunda');
  assert.equal(elements['track-activity-list'].children[0], latest);
});

test('document download uses the verified session and keeps its own retry state', async () => {
  const { context, elements, render } = harness();
  render([]);
  assert.match(elements['track-document-hint'].textContent, /belum tersedia/);
  assert.equal(elements['track-document-form'].hidden, true);
  context.tampilkanBeritaAcaraTracking_('tersedia', true);
  const submit = () => context.unduhBeritaAcaraTracking_({ preventDefault() {} });
  context.kirimPelacakanSupabase_ = async (action, payload) => {
    assert.equal(action, 'getPublicTicketDocument');
    assert.equal(payload.trackingToken, 'fixture-tracking-session');
    assert.deepEqual(Object.keys(payload).sort(), ['trackId', 'trackingToken']);
    throw Object.assign(new Error('Storage unavailable'), { status: 503 });
  };
  await submit();
  assert.match(elements['track-document-error'].textContent, /gagal disiapkan/);
  assert.equal(elements['track-result-section'].hidden, false);
  const signedUrl = 'https://project.supabase.co/storage/v1/object/sign/sla-ticket-documents/test.pdf?token=test';
  context.kirimPelacakanSupabase_ = async () => ({ url: signedUrl });
  let download;
  context.window = { location: { assign(url) { download = url; } } };
  await submit();
  assert.equal(download, signedUrl);
  assert.equal(elements['track-document-error'].hidden, true);
  assert.match(elements['track-document-feedback'].textContent, /Unduhan dimulai/);
});
