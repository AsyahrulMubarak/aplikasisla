// Jobs share client details and enter the admin inbox as separate requests.
const PengajuanTiket = (() => {
    const el = id => document.getElementById(id);
    const panel = el('pengajuan-tiket');
    const formDialog = el('pt-form');
    const detailDialog = el('pt-detail');
    const form = formDialog.querySelector('form');
    const detail = detailDialog.querySelector('form');
    const jobs = el('pt-jobs');
    const addJobButton = el('pt-tambah-pekerjaan');
    const jobLimit = 10;
    const isAdmin = () => cabangAktif === 'Kendari' && penggunaAdalahAdminCabangTiket_(penggunaAktif, 'Kendari');
    const scope = () => {
        if (!penggunaAktif || currentTabId !== 'tiket') return '';
        const role = kepalaTeknisiKendariAktif_() ? 'kepala' : isAdmin() ? 'admin' : '';
        return role && role + '/' + penggunaAktif.Username;
    };
    let generation = 0;
    let activeScope = '';
    let refreshTimer;
    let selected;
    let requestId;
    let nextJob = 0;

    async function api(action, params = {}) {
        const token = await pastikanTokenSupabaseAktif_();
        const response = await fetch(SUPABASE_URL + '/functions/v1/sla-ticket-workflow', {
            method: 'POST', signal: AbortSignal.timeout(35000),
            headers: { apikey: SUPABASE_ANON_KEY, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
            body: JSON.stringify({ action, ...params })
        });
        const result = await response.json();
        if (!response.ok || result.status !== 'sukses') throw Error(result.pesan || 'Pengajuan belum dapat diproses.');
        return result;
    }

    function node(tag, text) {
        const item = document.createElement(tag);
        item.textContent = text;
        return item;
    }

    function row(item) {
        const button = node('button','');
        button.type = 'button';
        button.className = 'pt-row';
        const label = node('span','');
        const data = item.data;
        label.append(node('strong', data.klien_lokasi), node('small',
            data.jenis_pekerjaan && data.jenis_pekerjaan.length > 120 ? data.jenis_pekerjaan.slice(0, 117) + '…' : data.jenis_pekerjaan || ''));
        label.append(node('small',
            [data.jenis_layanan, data.grade && 'Grade ' + data.grade, data.nama_teknisi || 'Belum ditugaskan'].filter(Boolean).join(' · ')),
            node('small', item.nama_pengaju + ' · ' + formatJadwalTiket_(item.dibuat)));
        const status = node('span', item.id_tiket || (isAdmin() && item.status === 'Menunggu' ? 'Tinjau' : item.status));
        status.className = 'pt-status';
        status.dataset.status = item.status;
        button.append(label, status);
        button.addEventListener('click', () => showDetail(item));
        return button;
    }

    async function refresh() {
        const active = scope();
        const version = ++generation;
        if (!active) { panel.hidden = true; return; }
        el('pt-muat').disabled = true;
        try {
            const { data } = await api('listRequests');
            if (version !== generation || scope() !== active) return;
            const waiting = data.filter(r => r.status === 'Menunggu');
            const history = data.filter(r => r.status !== 'Menunggu');
            el('pt-ringkasan').textContent = waiting.length ? waiting.length + ' menunggu keputusan' : 'Tidak ada pengajuan tertunda';
            el('pt-menunggu').replaceChildren(...waiting.map(row));
            el('pt-selesai').replaceChildren(...history.map(row));
            el('pt-riwayat').hidden = !history.length;
        } catch (error) {
            if (version === generation && scope() === active) el('pt-ringkasan').textContent = 'Daftar gagal dimuat. Coba muat ulang.';
        } finally {
            if (version === generation) el('pt-muat').disabled = false;
        }
    }

    function pindahTab(tab) {
        const next = tab === 'tiket' ? scope() : '';
        if (!next && !activeScope) return;
        activeScope = next;
        clearInterval(refreshTimer);
        ++generation;
        if (formDialog.open) formDialog.close();
        if (detailDialog.open) detailDialog.close();
        selected = null;
        panel.hidden = true;
        el('pt-menunggu').replaceChildren();
        el('pt-selesai').replaceChildren();
        el('pt-riwayat').hidden = true;
        el('pt-riwayat').open = false;
        if (!activeScope) return;
        panel.hidden = false;
        el('pt-baru').hidden = !kepalaTeknisiKendariAktif_();
        el('pt-ringkasan').textContent = 'Memuat pengajuan…';
        void refresh();
        refreshTimer = setInterval(() => {
            if (!document.hidden && !formDialog.open && !detailDialog.open && !el('pt-muat').disabled &&
                !panel.contains(document.activeElement) && el('page-tiket').offsetWidth) void refresh();
        }, 60000);
    }

    function roster(parent, name) {
        const users = (globalUsers || []).filter(u => u['Akun Aktif'] && !u['Sinkron Akses Akun'] && u.Username && u['Nama Asli']
            && (name === 'sales' ? rolePengguna(u) === 'sales' || u.PeranGanda
                : hakAksesCabangPengguna(u) === 'Kendari' && (['teknisi','freelance'].includes(rolePengguna(u)) || u.PeranGanda)));
        parent.replaceChildren(...users.sort((a,b) => a['Nama Asli'].localeCompare(b['Nama Asli'], 'id')).map(user => {
            const label = node('label', '');
            const check = document.createElement('input');
            check.type = 'checkbox';
            check.name = name;
            check.value = user.Username;
            label.append(check, user['Nama Asli']);
            return label;
        }));
        if (!users.length) parent.textContent = 'Belum ada ' + name + ' aktif.';
    }

    function labelJobs() {
        const count = jobs.childElementCount;
        Array.from(jobs.children).forEach((job, index) => {
            const heading = 'Pekerjaan ' + (index + 1);
            job.querySelector('h4').textContent = heading;
            const remove = job.querySelector('[data-pt-remove]');
            remove.hidden = count === 1;
            remove.setAttribute('aria-label', 'Hapus ' + heading.toLowerCase());
        });
        addJobButton.disabled = count >= jobLimit;
        el('pt-jumlah-pekerjaan').textContent = count === jobLimit ? 'Batas 10 pekerjaan per pengajuan tercapai.'
            : count + ' pekerjaan · Admin meninjau setiap pekerjaan secara terpisah.';
    }

    function addJob() {
        if (jobs.childElementCount >= jobLimit) return;
        const job = el('pt-job-template').content.firstElementChild.cloneNode(true);
        const local = id => job.querySelector('#pt-' + id);
        const suffix = nextJob ? '-' + (nextJob + 1) : '';
        nextJob++;
        pasangPilihanJenisLayanan_(local('layanan'));
        const service = local('layanan').querySelector('select');
        service.name = 'jenis_layanan';
        roster(local('teknisi'), 'teknisi');
        roster(local('sales'), 'sales');
        const schedule = local('terjadwal');
        const appointment = local('janji');
        const scheduleDate = local('jadwal');
        const confirmation = local('konfirmasi');
        const serial = local('sn');
        const serialReason = local('alasan-sn');
        const heading = job.querySelector('h4');
        heading.id = 'pt-job-heading' + suffix;
        job.setAttribute('aria-labelledby', heading.id);
        for (const item of job.querySelectorAll('[id], label[for], [aria-controls]')) {
            if (item === heading) continue;
            if (item.id) item.id += suffix;
            if (item.htmlFor) item.htmlFor += suffix;
            if (item.hasAttribute('aria-controls')) item.setAttribute('aria-controls', item.getAttribute('aria-controls') + suffix);
        }
        pasangKolomLokasiPemasangan_(job.querySelector('.pt-location'));
        schedule.addEventListener('change', () => {
            appointment.hidden = appointment.disabled = !schedule.checked;
        });
        serial.addEventListener('input', () => serialReason.hidden = !serial.value.trim());
        job.querySelector('[data-pt-remove]').addEventListener('click', () => {
            const neighbor = job.nextElementSibling || job.previousElementSibling;
            if (!neighbor) return;
            job.remove();
            labelJobs();
            neighbor.querySelector('select').focus();
        });
        job.appointmentInputs = { schedule, scheduleDate, confirmation };
        jobs.append(job);
        labelJobs();
        if (jobs.childElementCount > 1) service.focus();
    }

    function showForm() {
        if (!kepalaTeknisiKendariAktif_()) return;
        jobs.replaceChildren();
        nextJob = 0;
        form.reset();
        form.querySelector('[role=alert]').textContent = '';
        requestId = crypto.randomUUID();
        addJob();
        formDialog.showModal();
        formDialog.scrollTop = 0;
    }

    function readForm() {
        const klien = { klien_lokasi: el('pt-klien').value.trim(), no_wa_klien: el('pt-wa').value.trim() };
        if (!klien.klien_lokasi) throw Error('Lengkapi nama klien dan lokasi.');
        if (klien.no_wa_klien && !nomorWATiketAdmin_(klien.no_wa_klien)) throw Error('Periksa kembali nomor WhatsApp klien.');
        const pekerjaan = Array.from(jobs.children).map((job, index) => {
            try {
                const data = Object.fromEntries(Array.from(job.querySelectorAll('[name]:not([type=checkbox]):enabled'),
                    input => [input.name, input.value.trim()]));
                if (!data.jenis_pekerjaan) throw Error('Lengkapi deskripsi pekerjaan.');
                for (const name of ['teknisi','sales']) {
                    data[name] = Array.from(job.querySelectorAll('input[name="' + name + '"]:checked'), input => input.value);
                }
                data.kelengkapan = data.kelengkapan.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
                if (!data.serial_number) delete data.alasan_serial;
                const point = koordinatPemasangan_(job.querySelector('.input-koordinat-pemasangan').value);
                if (point) {
                    data.lokasi_pemasangan_latitude = point.latitude;
                    data.lokasi_pemasangan_longitude = point.longitude;
                }
                const { schedule, scheduleDate, confirmation } = job.appointmentInputs;
                if (schedule.checked) Object.assign(data, dataJadwalTiket_(scheduleDate.id,confirmation.id));
                return data;
            } catch (error) {
                throw Error('Pekerjaan ' + (index + 1) + ': ' + error.message);
            }
        });
        return { klien, pekerjaan };
    }

    function showDetail(item) {
        if (!scope()) return;
        selected = item;
        const data = item.data;
        const pending = isAdmin() && item.status === 'Menunggu';
        detail.reset();
        detail.querySelector('[role=alert]').textContent = '';
        el('pt-klien-detail').textContent = data.klien_lokasi;
        el('pt-info').textContent = [item.status, item.nama_pengaju, formatJadwalTiket_(item.dibuat)].join(' · ');
        const point = titikPemasanganTiket_({
            'Latitude Pemasangan': data.lokasi_pemasangan_latitude,
            'Longitude Pemasangan': data.lokasi_pemasangan_longitude
        });
        const coordinates = point && node('a', point.latitude + ', ' + point.longitude);
        if (coordinates) {
            coordinates.href = 'https://www.google.com/maps?q=' + encodeURIComponent(coordinates.textContent);
            coordinates.target = '_blank';
            coordinates.rel = 'noopener noreferrer';
        }
        const fields = [
            ['Layanan', data.jenis_layanan], ['Pekerjaan', data.jenis_pekerjaan], ['WhatsApp', data.no_wa_klien],
            ['Usulan grade', data.grade || 'Belum diusulkan'], ['Usulan teknisi', data.nama_teknisi || 'Belum diusulkan'],
            ['SLA', 'Respons ' + data.target_sla_respon_jam + ' jam · Pengerjaan ' + data.target_sla_jam + ' jam'],
            ['Merek mesin', data.merk_mesin], ['Serial number', data.serial_number], ['Alasan servis', data.alasan_serial],
            ['Kelengkapan', data.kelengkapan?.join(', ')], ['No. transaksi', data.no_transaksi], ['Sales', data.nama_sales],
            ['Koordinat lokasi', coordinates],
            ['Jadwal', data.jadwal_klien && formatJadwalTiket_(data.jadwal_klien)], ['Konfirmasi', data.konfirmasi_jadwal_klien],
            ['ID tiket', item.id_tiket], ['Diputuskan oleh', item.nama_admin], ['Waktu keputusan', item.diputuskan && formatJadwalTiket_(item.diputuskan)],
            ['Alasan penolakan', item.alasan]
        ];
        el('pt-rincian').replaceChildren(...fields.filter(([,v]) => v).flatMap(([k,v]) => {
            const value = node('dd','');
            value.append(v);
            return [node('dt',k),value];
        }));
        el('pt-keputusan').hidden = !pending;
        detail.querySelectorAll('[type=submit]').forEach(btn => btn.hidden = !pending);
        detailDialog.showModal();
        detailDialog.scrollTop = 0;
    }

    async function save(event) {
        event.preventDefault();
        const dialog = event.currentTarget.closest('dialog');
        const active = scope();
        if (!active || dialog.hasAttribute('aria-busy')) return;
        const submit = dialog === formDialog;
        const action = submit ? 'submitRequests' : event.submitter?.value;
        if (submit ? !kepalaTeknisiKendariAktif_() : !isAdmin() || selected?.status !== 'Menunggu' || !action) return;
        const error = dialog.querySelector('[role=alert]');
        error.textContent = '';
        dialog.setAttribute('aria-busy', 'true');
        try {
            const params = submit ? { requestId, data: readForm() } : { requestId: selected.id, alasan: el('pt-alasan').value.trim() };
            dialog.querySelectorAll('button').forEach(btn => btn.disabled = true);
            const result = await api(action, params);
            dialog.close();
            if (active !== scope()) return;
            const warning = result.waAdmin === false;
            let message = result.idTiket ? 'Pengajuan diterima. Tiket ' + result.idTiket + ' dibuat.' :
                result.keputusan === 'Ditolak' ? 'Pengajuan ditolak.' : 'Pengajuan dikirim ke Admin Kendari.';
            if (submit && result.jumlah > 1) message = result.jumlah + ' pekerjaan dikirim ke Admin Kendari.';
            if (result.replayed) message = submit ? result.jumlah + ' pekerjaan sudah tercatat.' : 'Pengajuan sudah tercatat. Status ' + result.keputusan + '.';
            if (warning) message += ' Nomor WhatsApp admin belum tersedia.';
            showToast(message, warning ? 'warning' : 'success');
            void refresh();
            if (result.idTiket) void ambilSemuaData(true);
        } catch (err) {
            error.textContent = err.name === 'TimeoutError' || err.name === 'TypeError'
                ? 'Hasil belum terkonfirmasi. Coba lagi di form ini atau muat ulang daftar sebelum mengajukan ulang.' : err.message;
            error.scrollIntoView({block:'nearest'});
        } finally {
            dialog.removeAttribute('aria-busy');
            dialog.querySelectorAll('button').forEach(btn => btn.disabled = false);
            if (submit) labelJobs();
        }
    }

    el('pt-baru').addEventListener('click', showForm);
    el('pt-muat').addEventListener('click', refresh);
    addJobButton.addEventListener('click', addJob);
    for (const dialog of [formDialog, detailDialog]) {
        dialog.addEventListener('cancel', event => { if (dialog.hasAttribute('aria-busy')) event.preventDefault(); });
        dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
        dialog.querySelector('form').addEventListener('submit', save);
    }
    // The designated head's role may arrive after the ticket tab is opened.
    function sinkronkanAkses() {
        if (scope() !== activeScope) pindahTab(currentTabId);
    }
    return { pindahTab, sinkronkanAkses };
})();
