'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const html = fs.readFileSync(__dirname + '/../slipgaji.html', 'utf8');
const context = vm.createContext({});
vm.runInContext(html.slice(html.indexOf('function hitungRingkasanBayarGaji_('),
  html.indexOf('function buatKontrolPembayaranGaji_(')), context);

const partial = { gajiBersih: 5000000, sudahDibayar: 1500000 };
function summary(net, record) {
  return context.hitungRingkasanBayarGaji_({ gajiBersih: net }, record);
}

test('Partial payments use the latest slip after raises or deductions and preserve transaction amounts', () => {
  const original = Object.freeze({ ...partial });
  for (const net of [5500000, 4500000, 1500000, 1200000, 0]) {
    const result = summary(net, original);
    assert.equal(result.bersih, net);
    assert.equal(result.dibayar, original.sudahDibayar);
    assert.equal(result.sisa, Math.max(0, net - original.sudahDibayar));
    assert.equal(result.lebih, Math.max(0, original.sudahDibayar - net));
    assert.equal(result.status, net > 1500000 ? 'partial' : net === 1500000 ? 'paid' : 'overpaid');
    assert.equal(result.lunasTercatat, false);
  }
  assert.equal(summary(5100000, { ...partial, sudahDibayar: 0 }).sisa, 5100000);
  assert.equal(summary(5100000, null).sisa, 5100000);
});

test('Final settlement and legacy transfer stay closed, deleting a payment restores the live balance', () => {
  const paid = summary(5200000, { ...partial, sudahDibayar: 5000000 });
  assert.equal(paid.bersih, 5000000);
  assert.equal(paid.sisa, 0);
  assert.equal(paid.lunasTercatat, true);
  assert.equal(summary(5200000, partial).sisa, 3700000);
  assert.equal(summary(5200000, { gajiBersih:null, sudahDibayar:0, lunasLama:true }).sisa, 0);
  assert.equal(context.hitungRingkasanBayarGaji_({gajiBersih:5200000,lunasLama:true},
    {gajiBersih:null,sudahDibayar:0}).sisa, 0);
});

test('Payment API forwards the revised net and cumulative payments, rejects amounts above the new balance', async () => {
  const calls = [];
  const edge = vm.createContext({Intl, console, Response, Request, crypto, AbortSignal, URLSearchParams,
    Deno:{ env:{ get:key => key === 'SUPABASE_URL' ? 'https://payroll.test' : undefined }, serve(){} },
    fetch:async (url, options) => {
      assert.ok(url.endsWith('/rpc/sla_simpan_pembayaran_gaji'));
      calls.push(JSON.parse(options.body));
      return Response.json({status:'sukses'});
    }});
  vm.runInContext(fs.readFileSync(__dirname + '/../supabase/functions/sla-payroll-attendance/index.ts','utf8'),edge);
  const actor = {role:'admin',username:'admin',name:'Admin Kendari',access:'Semua',branch:'Kendari',homeBranch:'Kendari',salary:3000000,
    authId:'00000000-0000-4000-8000-000000000001'};
  const request = {action:'simpanPembayaranGaji',usernameTarget:'admin',periode:'2026-09',tanggalBayar:'2026-09-30',
    id:'00000000-0000-4000-8000-000000000002',nominal:3000000,metode:'transfer',referensi:'',
    gajiBersih:4500000,sudahDibayar:1500000};
  await assert.rejects(edge.dispatch({...request,nominal:3000001},actor),/pembayaran gaji tidak valid/);
  await edge.dispatch(request,actor);
  assert.equal(calls.length,1);
  assert.equal(calls[0].p_gaji_bersih,4500000);
  assert.equal(calls[0].p_sudah_dibayar,1500000);
  assert.equal(calls[0].p_nominal,3000000);
});

test('Admin Kendari dashboard, totals, history, projection and subsequent payment use the same updated slip',
  { skip:process.env.SLA_BROWSER_TESTS !== '1' }, async () => {
  const browser = await require('playwright').chromium.launch({channel:'chrome',headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1440,height:900}});
    page.setDefaultTimeout(4500);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => route.request().url() === 'https://payroll.test/'
      ? route.fulfill({contentType:'text/html',body:html.replace('</body>','<script>window.onload=null</script></body>')})
      : route.abort());
    await page.goto('https://payroll.test/');
    await page.evaluate(initial => {
      const period = '2026-12';
      document.getElementById('pilih-bulan').value = period;
      document.getElementById('pilih-pegawai').innerHTML = '<option value="Admin Kendari">Admin Kendari</option>';
      penggunaAktif = {Username:'admin',Role:'admin',Hak_Akses_Cabang:'Semua','Nama Asli':'Admin Kendari'};
      const other = {Username:'other',Role:'sales',Hak_Akses_Cabang:'Raha','Nama Asli':'Pegawai Uji'};
      window.fixture = {net:initial.gajiBersih, calls:[], refreshes:0};
      const history = { ...initial, riwayat:[{id:'first',nominal:initial.sudahDibayar,tanggalBayar:'2026-12-29',metode:'transfer'}] };
      let slip = initial.gajiBersih;
      periodeDataPayrollTermuat = period;
      currentTab = 'dash';
      tarikSemuaData = async (_,options) => {
        if (!options.bacaSaja) throw new Error('Expected read-only reload');
        fixture.refreshes++;
        slip = fixture.net;
        return true;
      };
      showToast = message => { fixture.message = message; };
      muatVariabelPayroll = async () => true;
      muatRekeningPegawai_ = muatStatusTransferGaji_ = pastikanTiketPayrollCabang_ = async () => {};
      daftarProfilPayroll = () => [penggunaAktif, other];
      profilLayakTampilPayroll_ = () => true;
      kalkulasiGajiPegawai = name => ({
        profil:name === 'Admin Kendari' ? penggunaAktif : other,
        countKehadiran:25, gajiPokok:3000000, totalPotongan:0, kasbon:0, totalLembur:0,
        totalBonusPoin:0, totalBonusPoinTeknisiRaha:0, totalInsentifPostingan:0, totalTunjanganTetap:0,
        feeMarketing:0, totalBersih:name === 'Admin Kendari' ? slip : 2000000
      });
      fetchJsonDenganTimeout_ = async (_,p) => {
        fixture.calls.push(p);
        if (p.action === 'getRingkasanPembayaranGaji') return {status:'sukses',periode:period,
          data:[{username:'admin',...initial},{username:'other',gajiBersih:1800000,sudahDibayar:1800000}]};
        if (p.action === 'simpanPembayaranGaji') {
          history.gajiBersih = p.gajiBersih;
          history.sudahDibayar += p.nominal;
          history.riwayat.push(p);
        }
        return {status:'sukses',periode:period,username:'admin',data:structuredClone(history)};
      };
    },partial);
    const render = net => page.evaluate(async net => {
      fixture.net = net;
      if (!await prosesData()) throw new Error(fixture.message || 'Rekap gagal dimuat');
    },net);
    const text = selector => page.locator(selector).innerText();
    const row = '#tabel-dashboard-kendari ';
    await render(4500000);
    assert.equal(await text(row+'td:last-child'),'Rp 4.500.000');
    assert.equal(await text(row+'.payroll-payment-meta small'),'Sisa Rp 3.000.000');
    assert.equal(await text('#dash-total-kendari'),'Rp 4.500.000');
    assert.equal(await text('#dash-total-raha'),'Rp 1.800.000');
    assert.equal(await text('#dash-grand-total'),'Rp 6.300.000');
    await render(1200000);
    assert.equal(await text(row+'.payroll-payment-status'),'Lebih Bayar');
    await page.locator(row+'.payroll-payment-action').click();
    assert.equal(await text('#payment-balance'),'Rp 0');
    assert.match(await text('#payment-notice'),/300\.000/);
    assert.equal(await page.locator('#payment-form').isVisible(),false);
    await page.locator('#payment-close').click();
    await render(4500000);
    assert.equal(await page.evaluate(() => fixture.refreshes),3);
    await page.locator(row+'.payroll-payment-action').click();
    assert.equal(await text('#payment-net'),'Rp 4.500.000');
    assert.equal(await text('#payment-paid'),'Rp 1.500.000');
    assert.equal(await text('#payment-balance'),'Rp 3.000.000');
    await page.locator('#payment-amount').fill('3.000.001');
    await page.locator('.payment-save').click();
    assert.match(await text('#payment-error'),/sisa gaji/);
    await page.locator('#payment-amount').fill('3.000.000');
    assert.equal(await text('#payment-projected'),'Rp 0');
    await page.locator('.payment-save').click();
    assert.equal(await text('#payment-status'),'Lunas');
    assert.equal(await text('#payment-balance'),'Rp 0');
    assert.equal(await page.locator('#payment-history li').count(),2);
    const saves = await page.evaluate(() => fixture.calls.filter(c=>c.action==='simpanPembayaranGaji'));
    assert.equal(saves.length,1);
    assert.equal(saves[0].gajiBersih,4500000);
    assert.equal(saves[0].sudahDibayar,1500000);
    assert.equal(await text('#dash-grand-total'),'Rp 6.300.000');
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
});
