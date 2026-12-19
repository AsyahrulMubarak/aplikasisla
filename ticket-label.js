const pilihanLabelTiketA4_ = new Set();
const pilihanKelengkapanA4_ = new Set();
const tombolLabelTiketA4_ = document.querySelectorAll('#ticket-label-toolbar [data-cetak-label-a4]');
let konteksLabelTiketA4_ = '';

const gayaLabelMesinCetak_ = `
:where(.bagian-label) article { border: 1pt solid #111; padding: 8mm; break-inside: avoid; }
.label-header { border-bottom: 1pt solid #111; padding-bottom: 5mm; }
.label-title { margin: 0 0 1mm; font-size: 12pt; font-weight: 600; }
:where(.bagian-label) h1 { margin: 0; font-size: 31pt; line-height: 1.1; overflow-wrap: anywhere; }
:where(.bagian-label) h1.label-id-panjang { font-size: 16pt; word-break: break-all; }
:where(.bagian-label) dl { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4mm 8mm; margin: 5mm 0 0; }
:where(.bagian-label) dl > :last-child { grid-column: 1 / -1; }
:where(.bagian-label) dt { font-size: 10pt; font-weight: 600; }
:where(.bagian-label) dd { margin: 1mm 0 0; font-weight: 650; overflow-wrap: anywhere; }
:where(.bagian-label) dd.label-isi-panjang { font-size: 11pt; line-height: 1.2; }
:where(.bagian-label) dd.label-keluhan { font-size: 12pt; line-height: 1.25; white-space: pre-line; }
.label-ukur { position: fixed; top: 0; left: -10000px; width: 192mm; height: 129mm; visibility: hidden; }
.label-ukur-empat { width: 91mm; }
.label-padat { padding: 4mm; }
.label-padat .label-header { padding-bottom: 2mm; }
.label-padat h1 { font-size: 24pt; }
.label-padat h1.label-id-panjang { font-size: 14pt; }
.label-padat dl { gap: 1.5mm 5mm; margin-top: 2.5mm; }
.label-padat dt { font-size: 9pt; line-height: 1.15; }
.label-padat dd { margin-top: .6mm; line-height: 1.15; }
.label-padat dd.label-isi-panjang { font-size: 9.5pt; }
.label-seperempat { padding: 4mm; }
.label-seperempat .label-header { padding-bottom: 2mm; }
.label-seperempat .label-title { font-size: 9pt; }
.label-seperempat h1 { font-size: 21pt; }
.label-seperempat h1.label-id-panjang { font-size: 12pt; }
.label-seperempat dl { gap: 2mm 3mm; margin-top: 3mm; }
.label-seperempat dt { font-size: 8.5pt; }
.label-seperempat dd { margin-top: .6mm; font-size: 10pt; line-height: 1.2; }
.label-seperempat dd.label-isi-panjang { font-size: 8.5pt; }
.label-seperempat dd.label-keluhan { font-size: 10.5pt; }
.label-seperempat.label-padat dl { gap: 1.5mm 3mm; margin-top: 2mm; }
`;
const templateLabelMesinCetak_ = `
<template id="contoh-label"><div class="bagian-label"><article>
                <header class="label-header"><p class="label-title">Tiket Servis Alfacom</p><h1></h1></header>
                <dl></dl>
            </article></div></template>
`;

function tiketUntukLabel_(id) {
    const idTiket = idAman_(id);
    const tiket = idTiket && (globalTickets || []).find(item =>
        item && String(item['ID Tiket'] || '').trim() === idTiket && dataSesuaiCabangAktif_(item));
    if (!penggunaAktif || !tiket) return null;
    const namaAktif = String(penggunaAktif?.['Nama Asli'] || '').trim().toLowerCase();
    const teknisiTiket = String(tiket['Teknisi'] || '').toLowerCase().split(',').map(nama => nama.trim());
    const bolehLihatCabang = ['admin', 'admin_raha', 'manager', 'direktur', 'sales', 'logistik'].includes(rolePengguna());
    return bolehLihatCabang || (namaAktif && teknisiTiket.includes(namaAktif)) ? tiket : null;
}

function sinkronkanPilihanLabelA4_() {
    const konteks = JSON.stringify([penggunaAktif?.Username, rolePengguna(), cabangAktif]);
    if (konteks !== konteksLabelTiketA4_) {
        pilihanLabelTiketA4_.clear();
        pilihanKelengkapanA4_.clear();
        konteksLabelTiketA4_ = konteks;
    }
    for (const id of pilihanLabelTiketA4_) {
        if (!tiketUntukLabel_(id)) pilihanLabelTiketA4_.delete(id);
    }
    const tiketKelengkapan = [];
    for (const id of pilihanKelengkapanA4_) {
        const tiket = tiketUntukLabel_(id);
        if (daftarKelengkapanTiket_(tiket).length) tiketKelengkapan.push(tiket);
        else pilihanKelengkapanA4_.delete(id);
    }
    return tiketKelengkapan;
}

function perbaruiPilihanLabelA4_() {
    const tiketKelengkapan = sinkronkanPilihanLabelA4_();
    const toolbar = document.getElementById('ticket-label-toolbar');
    if (!toolbar) return tiketKelengkapan;
    const jumlah = pilihanLabelTiketA4_.size;
    for (const input of document.querySelectorAll('#ticket-container [data-pilihan-label-a4]')) {
        input.checked = pilihanLabelTiketA4_.has(input.value);
        input.disabled = jumlah === 4 && !input.checked;
    }
    toolbar.hidden = jumlah === 0 && tiketKelengkapan.length === 0;
    const panelMesin = document.getElementById('ticket-label-machine');
    if (panelMesin) panelMesin.hidden = jumlah === 0;
    const status = document.getElementById('ticket-label-count');
    const teks = `${jumlah} dari 4 tiket dipilih`;
    if (status.textContent !== teks) status.textContent = teks;
    for (const tombol of tombolLabelTiketA4_) tombol.disabled = jumlah !== Number(tombol.dataset.cetakLabelA4);

    const panelKelengkapan = document.getElementById('ticket-label-accessories');
    if (panelKelengkapan) {
        for (const input of document.querySelectorAll('#ticket-container [data-pilihan-kelengkapan-a4]')) {
            input.checked = pilihanKelengkapanA4_.has(input.value);
        }
        panelKelengkapan.hidden = tiketKelengkapan.length === 0;
        const jumlahLabel = tiketKelengkapan.reduce((total, tiket) => total + daftarKelengkapanTiket_(tiket).length, 0);
        const statusKelengkapan = document.getElementById('ticket-label-accessory-count');
        const teksKelengkapan = `${tiketKelengkapan.length} tiket · ${jumlahLabel} label kelengkapan`;
        if (statusKelengkapan.textContent !== teksKelengkapan) statusKelengkapan.textContent = teksKelengkapan;
        document.getElementById('ticket-label-accessory-print').disabled = tiketKelengkapan.length < 2;
    }
    return tiketKelengkapan;
}

function cetakLabelTiketA5_(id) {
    const tiket = tiketUntukLabel_(id);
    if (!tiket) {
        showToast('Tiket tidak tersedia untuk dicetak.', 'warning');
        return;
    }
    bukaPratinjauLabelTiket_([tiket]);
}

function cetakLabelKelengkapanTiket_(id) {
    const tiket = tiketUntukLabel_(id);
    if (!daftarKelengkapanTiket_(tiket).length) {
        showToast('Tidak ada kelengkapan tiket yang dapat dicetak.', 'warning');
        return;
    }
    bukaPratinjauLabelKelengkapan_([tiket]);
}

function bukaPratinjauLabelKelengkapan_(daftarTiket, sertakanTiket = false) {
    const daftar = daftarTiket.flatMap(tiket => {
        const barangTiket = daftarKelengkapanTiket_(tiket);
        return barangTiket.map((barang, indeks) => ({ tiket, barang, urutan: indeks + 1, jumlah: barangTiket.length }));
    });
    const pratinjau = window.open('', '_blank');
    if (!pratinjau) {
        showToast('Izinkan jendela baru untuk membuka label cetak.', 'warning');
        return;
    }
    pratinjau.opener = null;
    const dokumen = pratinjau.document;
    const judul = sertakanTiket ? 'Tiket + Kelengkapan' : 'Label Kelengkapan Tiket';
    dokumen.open();
    dokumen.write(`<!doctype html>
        <html lang="id"><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <title>${judul}</title>
        <style>
            @page { size: A4 portrait; margin: 10mm; }
            * { box-sizing: border-box; }
            body { max-width: 190mm; margin: 0 auto; color: #111; background: #fff; font: 10pt/1.3 system-ui, sans-serif; }
            .baris-label { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 3mm; break-inside: avoid; margin-bottom: 3mm; }
            .baris-label article { min-height: 28mm; padding: 3mm; border: 1px dashed #555; overflow-wrap: anywhere; }
            p { margin: 0; }
            .label-tiket { font-weight: 700; }
            h2 { margin: 1mm 0; font-size: 13pt; line-height: 1.2; }
            button { min-height: 44px; border: 0; padding: 10px 20px; border-radius: 6px; background: #173d64; color: #fff; font: 600 16px system-ui, sans-serif; cursor: pointer; }
            button:disabled { opacity: .65; cursor: default; }
            ${sertakanTiket ? gayaLabelMesinCetak_ : ''}
            .lembar-tiket-kelengkapan .bagian-label { margin-bottom: 4mm; font: 14pt/1.35 system-ui, sans-serif; break-inside: avoid; }
            .lembar-tiket-kelengkapan .label-ukur { width: 190mm; height: 240mm; font: 14pt/1.35 system-ui, sans-serif; }
            #label-status { margin-bottom: 10px; }
            @media screen {
                body { padding: 16px; }
                h1.aksi-label { margin: 0 0 12px; font-size: 19px; }
                .bagian-label h1 { font-size: 23pt; }
            }
            @media screen and (max-width: 460px) { .baris-label { grid-template-columns: minmax(0, 1fr); } }
            @media print {
                .aksi-label { display: none; }
                .label-tidak-muat #lembar-kelengkapan, .label-tidak-muat #label-cetak { display: none; }
                .label-tidak-muat .aksi-cetak { display: block; }
            }
        </style></head>
        <body${sertakanTiket ? ' class="lembar-tiket-kelengkapan"' : ''}>
            <h1 class="aksi-label">${judul}</h1>
            <main id="lembar-kelengkapan"></main>
            ${sertakanTiket ? templateLabelMesinCetak_ : ''}
            <template id="contoh-kelengkapan"><article>
                <p class="label-tiket"></p><h2></h2><p class="label-mesin"></p><p class="label-sn" hidden></p>
            </article></template>
            <div class="aksi-label aksi-cetak">
                <p id="label-status" role="status" hidden></p>
                <button id="label-cetak" type="button">${sertakanTiket ? 'Cetak Tiket + Kelengkapan A4' : 'Cetak Label Kelengkapan'}</button>
            </div>
        </body></html>`);
    dokumen.close();
    dokumen.title = daftarTiket.length === 1
        ? `${sertakanTiket ? judul : 'Label Kelengkapan'} ${daftarTiket[0]['ID Tiket']}`
        : `Label Kelengkapan ${daftarTiket.length} Tiket`;

    const lembar = dokumen.getElementById('lembar-kelengkapan');
    if (sertakanTiket) {
        const bagian = buatBagianLabelTiket_(dokumen, daftarTiket[0]);
        bagian.querySelector('article').classList.add('label-padat');
        if (!sesuaikanKeluhanLabelTiket_(dokumen, bagian, false)) {
            tampilkanPeringatanUkuranLabel_(dokumen, 'Keluhan terlalu panjang untuk dicetak lengkap dengan huruf yang terbaca pada label tiket A4.');
        }
        lembar.append(bagian);
    }
    const contoh = dokumen.getElementById('contoh-kelengkapan');
    for (let mulai = 0; mulai < daftar.length; mulai += 3) {
        const baris = dokumen.createElement('div');
        baris.className = 'baris-label';
        daftar.slice(mulai, mulai + 3).forEach(({ tiket, barang, urutan, jumlah }) => {
            const label = contoh.content.firstElementChild.cloneNode(true);
            label.querySelector('.label-tiket').textContent =
                `${tiket['ID Tiket']} · ${tiket.Cabang || cabangAktif} · ${urutan}/${jumlah}`;
            label.querySelector('h2').textContent = barang;
            label.querySelector('.label-mesin').textContent = tiket['Merek Mesin'];
            if (tiket['Serial Number']) {
                const sn = label.querySelector('.label-sn');
                sn.textContent = `SN ${tiket['Serial Number']}`;
                sn.hidden = false;
            }
            baris.append(label);
        });
        lembar.append(baris);
    }
    dokumen.getElementById('label-cetak').addEventListener('click', () => pratinjau.print());
}

document.getElementById('ticket-container')?.addEventListener('click', event => {
    const tombol = event.target.closest('button[data-cetak-tiket-kelengkapan]');
    if (!tombol) return;
    const tiket = tiketUntukLabel_(tombol.dataset.cetakTiketKelengkapan);
    if (!daftarKelengkapanTiket_(tiket).length) {
        showToast('Tidak ada kelengkapan tiket yang dapat dicetak.', 'warning');
        return;
    }
    bukaPratinjauLabelKelengkapan_([tiket], true);
});

document.getElementById('ticket-container')?.addEventListener('change', event => {
    const input = event.target;
    if (!input.matches('input[data-pilihan-label-a4], input[data-pilihan-kelengkapan-a4]')) return;
    const dipilih = input.checked;
    sinkronkanPilihanLabelA4_();
    if (input.hasAttribute('data-pilihan-kelengkapan-a4')) {
        if (!dipilih) pilihanKelengkapanA4_.delete(input.value);
        else if (daftarKelengkapanTiket_(tiketUntukLabel_(input.value)).length) pilihanKelengkapanA4_.add(input.value);
    } else {
        if (!dipilih) pilihanLabelTiketA4_.delete(input.value);
        else if (pilihanLabelTiketA4_.size < 4 && tiketUntukLabel_(input.value)) pilihanLabelTiketA4_.add(input.value);
    }
    perbaruiPilihanLabelA4_();
});
document.getElementById('ticket-label-clear')?.addEventListener('click', () => {
    pilihanLabelTiketA4_.clear();
    perbaruiPilihanLabelA4_();
});
document.getElementById('ticket-label-accessory-clear')?.addEventListener('click', () => {
    pilihanKelengkapanA4_.clear();
    perbaruiPilihanLabelA4_();
});
document.getElementById('ticket-label-accessory-print')?.addEventListener('click', () => {
    const tiket = perbaruiPilihanLabelA4_();
    if (tiket.length < 2) {
        showToast('Pilih kelengkapan dari minimal dua tiket.', 'warning');
        return;
    }
    bukaPratinjauLabelKelengkapan_(tiket);
});
for (const tombol of tombolLabelTiketA4_) {
    tombol.addEventListener('click', () => {
        perbaruiPilihanLabelA4_();
        const jumlah = Number(tombol.dataset.cetakLabelA4);
        if (pilihanLabelTiketA4_.size !== jumlah) {
            showToast(`Pilih ${jumlah} tiket berbeda untuk cetak A4.`, 'warning');
            return;
        }
        bukaPratinjauLabelTiket_([...pilihanLabelTiketA4_].map(tiketUntukLabel_));
    });
}

function bukaPratinjauLabelTiket_(daftarTiket) {
    const jumlah = daftarTiket.length;
    const kertasA4 = jumlah > 1;
    const empatLabel = jumlah === 4;
    const pratinjau = window.open('', '_blank');
    if (!pratinjau) {
        showToast('Izinkan jendela baru untuk membuka label cetak.', 'warning');
        return;
    }
    pratinjau.opener = null;
    const dokumen = pratinjau.document;
    dokumen.open();
    dokumen.write(`<!doctype html>
        <html lang="id"><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <title>Label Tiket Servis</title>
        <style>
            @page { size: ${kertasA4 ? 'A4 portrait; margin: 0' : 'A5 landscape; margin: 9mm'}; }
            * { box-sizing: border-box; }
            body { margin: 0; color: #111; background: #fff; font: 14pt/1.35 system-ui, sans-serif; }
            ${gayaLabelMesinCetak_}
            button { min-height: 44px; border: 0; padding: 10px 20px; border-radius: 6px; background: #173d64; color: #fff; font: 600 16px system-ui, sans-serif; cursor: pointer; }
            button:disabled { opacity: .65; cursor: default; }
            #label-status { margin: 0 0 10px; font-size: 11pt; }
            @media screen {
                body { padding: 16px; }
                .label-view { max-width: 192mm; margin: 0 auto; }
                .garis-potong { border-top: 1px dashed #555; margin: 14px 0; }
                .lembar-a4-empat { display: grid; gap: 12px; }
                .lembar-a4-empat .garis-potong { display: none; }
                .label-actions { margin-top: 16px; }
                @media (max-width: 400px) {
                    .label-view article { padding: 16px; }
                    .label-view h1 { font-size: 23pt; }
                    .label-view dl { gap: 12px; }
                }
                @media (min-width: 600px) { .lembar-a4-empat { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
            }
            @media print {
                .label-actions { display: none; }
                .label-tidak-muat #lembar-label, .label-tidak-muat #label-cetak { display: none; }
                .label-tidak-muat .label-actions { display: block; }
                .lembar-a4 { position: relative; }
                .lembar-a4 .bagian-label { height: 148mm; padding: 9mm; break-inside: avoid; }
                .lembar-a4-empat { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); row-gap: .5mm; }
                .lembar-a4-empat .bagian-label { padding-inline: 7mm; }
                .garis-potong { position: absolute; }
                .garis-potong-mendatar { top: 148.5mm; inset-inline: 9mm; border-top: 1px dashed #555; }
                .garis-potong-tegak { left: 105mm; inset-block: 9mm; border-left: 1px dashed #555; }
                .lembar-a4:not(.lembar-a4-empat) .garis-potong + .bagian-label { margin-top: .5mm; }
            }
        </style></head>
        <body><div class="label-view">
            <main id="lembar-label" class="${kertasA4 ? 'lembar-a4' : ''}${empatLabel ? ' lembar-a4-empat' : ''}"></main>
            ${templateLabelMesinCetak_}
            <div class="label-actions">
                <p id="label-status" role="status" hidden></p>
                <button id="label-cetak" type="button">${kertasA4 ? `Cetak ${jumlah} Label A4` : 'Cetak A5'}</button>
            </div>
        </div></body></html>`);
    dokumen.close();

    const lembar = dokumen.getElementById('lembar-label');
    dokumen.title = kertasA4 ? `${jumlah} Label Tiket Servis` : `Label ${String(daftarTiket[0]['ID Tiket']).trim()}`;
    const gagalMuat = [];
    daftarTiket.forEach((tiket, indeks) => {
        if (jumlah === 2 && indeks === 1) tambahkanGarisPotongLabel_(lembar, 'mendatar');
        const bagian = buatBagianLabelTiket_(dokumen, tiket);
        if (empatLabel) bagian.querySelector('article').classList.add('label-seperempat');
        if (!sesuaikanKeluhanLabelTiket_(dokumen, bagian, empatLabel)) gagalMuat.push(tiket['ID Tiket']);
        lembar.append(bagian);
    });
    if (empatLabel) {
        tambahkanGarisPotongLabel_(lembar, 'mendatar');
        tambahkanGarisPotongLabel_(lembar, 'tegak');
    }
    const tombolCetak = dokumen.getElementById('label-cetak');
    if (gagalMuat.length) {
        const ukuran = empatLabel ? 'seperempat' : 'setengah';
        tampilkanPeringatanUkuranLabel_(dokumen, `Keluhan tiket ${gagalMuat.join(', ')} terlalu panjang untuk dicetak lengkap dengan huruf yang terbaca dalam ${ukuran} lembar A4.`);
    }
    tombolCetak.addEventListener('click', () => pratinjau.print());
}

function tampilkanPeringatanUkuranLabel_(dokumen, pesan) {
    const status = dokumen.getElementById('label-status');
    dokumen.body.classList.add('label-tidak-muat');
    status.textContent = pesan;
    status.hidden = false;
    dokumen.getElementById('label-cetak').disabled = true;
}

function tambahkanGarisPotongLabel_(lembar, arah) {
    const garis = lembar.ownerDocument.createElement('div');
    garis.className = `garis-potong garis-potong-${arah}`;
    garis.setAttribute('aria-hidden', 'true');
    lembar.append(garis);
}

function buatBagianLabelTiket_(dokumen, tiket) {
    const bagian = dokumen.getElementById('contoh-label').content.firstElementChild.cloneNode(true);
    const idTiket = String(tiket['ID Tiket']).trim();
    const waktuLapor = parseSafeDate(tiket['Waktu Lapor']);
    const tanggalLapor = Number.isNaN(waktuLapor.getTime()) ? '' : new Intl.DateTimeFormat('id-ID', {
        timeZone: 'Asia/Makassar', dateStyle: 'medium', timeStyle: 'short'
    }).format(waktuLapor) + ' WITA';
    const namaCustomer = String(tiket['Nama Customer'] || '').trim();
    const namaUser = namaCustomer && namaCustomer !== '-' ? namaCustomer : tiket['Klien & Lokasi'];
    const keluhan = String(tiket['Jenis Pekerjaan'] || '').replace(/#[ \t]*kelengkapan[ \t]*[:=][ \t]*[^#\r\n]*/gi, '')
        .split(/\r\n?|\n/).map(baris => baris.trim()).filter(Boolean).join('\n');
    const heading = bagian.querySelector('h1');
    heading.textContent = idTiket;
    heading.classList.toggle('label-id-panjang', idTiket.length > 42);

    const rincian = bagian.querySelector('dl');
    let tataLetakPadat = idTiket.length > 42;
    for (const [judul, nilai, batas = 120] of [
        ['Merek Mesin', tiket['Merek Mesin']],
        ['Nomor Seri', tiket['Serial Number']],
        ['Nama User', namaUser, 100],
        ['Kontak User', tiket['No WA Klien'], 60],
        ['Cabang', normalisasiCabang(tiket.Cabang) || cabangAktif],
        ['Waktu Lapor', tanggalLapor],
        ['Keluhan User', keluhan]
    ]) {
        const baris = dokumen.createElement('div');
        const label = dokumen.createElement('dt');
        const isi = dokumen.createElement('dd');
        label.textContent = judul;
        const isKeluhan = judul === 'Keluhan User';
        const teks = isKeluhan ? nilai : String(nilai || '').replace(/\s+/g, ' ').trim();
        const isiPanjang = !isKeluhan && teks.length > 65;
        isi.textContent = !isKeluhan && teks.length > batas ? teks.slice(0, batas - 1) + '…' : teks || '—';
        isi.classList.toggle('label-isi-panjang', isiPanjang);
        isi.classList.toggle('label-keluhan', isKeluhan);
        tataLetakPadat ||= isiPanjang;
        baris.append(label, isi);
        rincian.append(baris);
    }
    bagian.querySelector('article').classList.toggle('label-padat', tataLetakPadat);
    return bagian;
}

function sesuaikanKeluhanLabelTiket_(dokumen, bagian, empatLabel) {
    // Ukur pada lebar cetak, terlepas dari lebar layar pratinjau.
    const pengukur = dokumen.createElement('div');
    pengukur.className = 'label-ukur';
    pengukur.classList.toggle('label-ukur-empat', empatLabel);
    pengukur.setAttribute('aria-hidden', 'true');
    const contoh = bagian.cloneNode(true);
    pengukur.append(contoh);
    dokumen.body.append(pengukur);

    const artikel = contoh.querySelector('article');
    const keluhan = contoh.querySelector('.label-keluhan');
    const tinggiMaksimum = pengukur.getBoundingClientRect().height;
    const muat = () => artikel.getBoundingClientRect().height <= tinggiMaksimum;
    try {
        if (muat()) return true;
        artikel.classList.add('label-padat');
        bagian.querySelector('article').classList.add('label-padat');
        for (let ukuran = empatLabel ? 10.5 : 12; ukuran >= 7.5; ukuran -= 0.5) {
            keluhan.style.fontSize = `${ukuran}pt`;
            if (muat()) {
                bagian.querySelector('.label-keluhan').style.fontSize = keluhan.style.fontSize;
                return true;
            }
        }
        return false;
    } finally {
        pengukur.remove();
    }
}
