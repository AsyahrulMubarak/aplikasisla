(() => {
    const dialog = document.getElementById('invoice-reminder-dialog');
    const title = document.getElementById('invoice-reminder-title');
    const summary = document.getElementById('invoice-reminder-summary');
    const last = document.getElementById('invoice-reminder-last');
    const status = document.getElementById('invoice-reminder-status');
    const form = document.getElementById('invoice-reminder-form');
    const amountInput = document.getElementById('invoice-reminder-amount');
    const dueInput = document.getElementById('invoice-reminder-due');
    const documentSection = document.getElementById('invoice-reminder-document');
    const fileInput = document.getElementById('invoice-reminder-file');
    const documentLink = document.getElementById('invoice-reminder-document-link');
    const upload = document.getElementById('invoice-reminder-upload');
    const clearFile = document.getElementById('invoice-reminder-clear-file');
    const preview = document.getElementById('invoice-reminder-preview');
    const submit = document.getElementById('invoice-reminder-submit');
    const approve = document.getElementById('invoice-reminder-approve');
    const notePanel = document.getElementById('invoice-note-panel');
    const noteSelect = document.getElementById('invoice-note-select');
    const noteAdd = document.getElementById('invoice-note-add');
    const noteAddForm = document.getElementById('invoice-note-add-form');
    const noteNumber = document.getElementById('invoice-note-number');
    const noteSettle = document.getElementById('invoice-note-settle');
    const noteStatus = document.getElementById('invoice-note-status');
    const payment = document.getElementById('invoice-payment');
    const paymentForm = document.getElementById('invoice-payment-form');
    const paymentLast = document.getElementById('invoice-payment-last');
    const paymentBalance = document.getElementById('invoice-payment-balance');
    const paymentAmount = document.getElementById('invoice-payment-amount');
    const paymentResult = document.getElementById('invoice-payment-result');
    const paymentStatus = document.getElementById('invoice-payment-status');
    const paymentSubmit = document.getElementById('invoice-payment-submit');
    const rupiah = new Intl.NumberFormat('id-ID');
    const waktuWita = new Intl.DateTimeFormat('id-ID', {
        dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Makassar'
    });
    const statusPengiriman = {
        scheduled: 'Jadwal WhatsApp aktif.',
        pending: 'Pengingat masuk antrean WhatsApp.',
        sending: 'Sedang diproses untuk dikirim.',
        sent: 'Diterima penyedia WhatsApp.',
        uncertain: 'Hasil pengiriman belum pasti. Hubungi pengelola WhatsApp untuk memeriksa pesan ini.',
        failed: 'Pengiriman gagal. Periksa data sebelum menyetujui pengingat baru.',
        obsolete: 'Pengingat dibatalkan karena data berubah.',
        unavailable: 'Jadwal aktif. Buka kembali pengingat untuk memeriksa status pengiriman.'
    };
    const statusKonfirmasi = {
        pending: 'Konfirmasi WhatsApp masuk antrean jam kerja cabang.',
        sending: 'Konfirmasi WhatsApp sedang dikirim.',
        sent: 'Konfirmasi diterima penyedia WhatsApp.',
        uncertain: 'Hasil kirim WhatsApp belum pasti. Periksa status sebelum mengirim ulang.',
        failed: 'Konfirmasi WhatsApp gagal dikirim.',
        obsolete: 'Konfirmasi WhatsApp dibatalkan karena data nota atau penerima berubah.'
    };
    let opened = null;

    window.htmlTombolPengingatNota_ = ticket => {
        if (!(bolehChatAdminTiket_(ticket) || (['manager', 'direktur'].includes(rolePengguna()) && dataSesuaiCabangAktif_(ticket))) ||
            String(ticket.Status || '').trim().toLowerCase() !== 'selesai') return '';
        const ticketId = idAman_(ticket['ID Tiket']);
        if (!ticketId) return '';
        return `<button type="button" class="btn-action-primary" data-invoice-reminder="${ticketId}">Pengingat Pembayaran</button>`;
    };

    function resetPreview(current) {
        current.approval = null;
        preview.hidden = true;
        preview.replaceChildren();
        submit.hidden = false;
        approve.hidden = true;
    }

    function showRecipient(result) {
        summary.textContent = `Nota ${result.invoiceNumber} · ${result.client || 'Klien'} · WhatsApp +${result.phone}`;
        summary.hidden = false;
    }

    function showDocument(url) {
        documentLink.hidden = !url;
        if (url) documentLink.href = url;
        else documentLink.removeAttribute('href');
        upload.textContent = url ? 'Ganti Nota' : 'Unggah Nota';
    }

    function showPreview(message) {
        preview.replaceChildren();
        message.split(/\*([^*\n]+)\*/).forEach((part, index) => {
            if (index % 2 === 0) {
                preview.append(document.createTextNode(part));
                return;
            }
            const strong = document.createElement('strong');
            strong.textContent = part;
            preview.append(strong);
        });
        preview.hidden = false;
    }

    function readRupiah(field) {
        const input = field.value.trim().replace(/^rp\s*/i, '');
        if (!/^(?:\d{1,12}|\d{1,3}(?:\.\d{3}){1,3})$/.test(input)) return 0;
        return Number(input.replace(/\./g, ''));
    }

    function showLastPayment(record) {
        const time = waktuWita.format(new Date(record.recordedAt));
        const message = statusKonfirmasi[record.notificationState] || 'Status konfirmasi WhatsApp belum tersedia.';
        paymentLast.textContent = `Cicilan terakhir Rp${rupiah.format(record.amount)} · ${time} WITA · Sisa tagihan Rp${rupiah.format(record.balanceAfter)}. ${message}`;
        paymentLast.hidden = false;
    }

    function updatePaymentResult() {
        const balance = readRupiah(paymentBalance);
        const received = readRupiah(paymentAmount);
        paymentResult.value = received > 0 && received < balance
            ? `Sisa tagihan setelah cicilan Rp${rupiah.format(balance - received)}.`
            : '';
    }

    function setBusy(current, busy) {
        current.busy = busy;
        amountInput.readOnly = paymentBalance.readOnly = busy || current.hasPayments;
        dueInput.readOnly = submit.disabled = approve.disabled = paymentAmount.readOnly = paymentSubmit.disabled = busy;
        fileInput.disabled = busy;
        upload.disabled = busy || !fileInput.files.length;
        clearFile.disabled = busy;
        clearFile.hidden = !fileInput.files.length;
        noteSelect.disabled = busy || !current.invoices?.length;
        noteNumber.readOnly = busy;
        noteAddForm.querySelector('button').disabled = noteSettle.disabled = busy;
        documentSection.setAttribute('aria-busy', String(busy));
        form.setAttribute('aria-busy', String(busy));
        paymentForm.setAttribute('aria-busy', String(busy));
    }

    function request(current, mode, payload = {}) {
        return kirimKeBackend_(API_URL_CABANG[current.branch], 'invoiceReminder', {
            idTiket: current.ticketId, mode, invoiceNumber: current.invoiceNumber, ...payload
        });
    }

    function requestNotes(current, mode, invoiceNumber) {
        return kirimKeBackend_(API_URL_CABANG[current.branch], 'ticketInvoices', {
            idTiket: current.ticketId, mode, invoiceNumber
        });
    }

    function showNotes(current, result, selected) {
        current.invoices = result.invoices;
        current.canManageReminders = result.canManageReminders;
        noteSelect.replaceChildren();
        for (const note of current.invoices) {
            const state = note.paid ? 'Lunas' : 'Belum lunas';
            noteSelect.append(new Option(`${note.invoiceNumber} · ${state}`, note.invoiceNumber));
        }
        if (current.invoices.some(note => note.invoiceNumber === selected)) noteSelect.value = selected;
        noteAdd.hidden = !current.canManageReminders;
        if (!current.invoices.length) noteSelect.append(new Option('Belum ada nota iPOS', ''));
        notePanel.hidden = false;
    }

    function resetReminder(current) {
        current.hasPayments = false;
        current.paymentRequestId = null;
        form.reset();
        paymentForm.reset();
        payment.open = false;
        paymentResult.value = paymentStatus.textContent = '';
        fileInput.value = '';
        showDocument(null);
        form.hidden = summary.hidden = last.hidden = documentSection.hidden = payment.hidden = paymentLast.hidden = true;
        noteSettle.hidden = true;
        resetPreview(current);
        status.textContent = '';
    }

    async function loadSelectedNote(current) {
        resetReminder(current);
        current.invoiceNumber = noteSelect.value;
        const selected = current.invoices.find(note => note.invoiceNumber === current.invoiceNumber);
        if (!selected) return;
        noteSettle.hidden = selected.paid;
        if (selected.paid || !current.canManageReminders) return;
        if (!selected.canRemind) {
            status.textContent = 'Pengingat dan cicilan belum tersedia. Periksa status nota dan nomor WhatsApp klien.';
            return;
        }
        status.textContent = 'Memuat data nota dan penerima WhatsApp…';
        const result = await request(current, 'detail');
        if (opened !== current || !dialog.open) return;
        showRecipient(result);
        current.phone = result.phone;
        showDocument(result.documentUrl);
        documentSection.hidden = false;
        const previous = result.lastReminder;
        const lastPayment = result.lastPayment;
        if (previous) {
            const time = waktuWita.format(new Date(previous.sentAt || previous.createdAt));
            const activity = previous.state === 'scheduled' ? 'Jadwal diaktifkan' : 'Pengingat terakhir';
            const approvedBalance = lastPayment ? '' : ` · Saldo saat disetujui Rp${rupiah.format(previous.amount)}`;
            last.textContent = `${activity} ${time} WITA${approvedBalance} · Jatuh tempo ${previous.due.split('-').reverse().join('/')}. ${statusPengiriman[previous.state]}`;
            last.hidden = false;
            dueInput.value = previous.due;
        }
        const balance = lastPayment?.balanceAfter ?? previous?.amount;
        if (balance != null) amountInput.value = paymentBalance.value = rupiah.format(balance);
        if (lastPayment) {
            current.hasPayments = true;
            showLastPayment(lastPayment);
        }
        payment.hidden = false;
        status.textContent = '';
        form.hidden = result.blocked;
    }

    async function runNoteAction(current, action) {
        setBusy(current, true);
        try {
            await action();
        } catch (error) {
            if (opened === current && dialog.open) noteStatus.textContent = error.message;
        } finally {
            if (opened === current && dialog.open) setBusy(current, false);
        }
    }

    document.addEventListener('click', async event => {
        const button = event.target.closest('[data-invoice-reminder]');
        if (!button || !cabangAktif || dialog.open) return;
        const current = { ticketId: button.dataset.invoiceReminder, branch: cabangAktif };
        opened = current;
        notePanel.hidden = true;
        noteAdd.open = false;
        noteAddForm.reset();
        resetReminder(current);
        noteStatus.textContent = 'Memuat daftar nota…';
        dialog.showModal();
        await runNoteAction(current, async () => {
            const result = await requestNotes(current, 'list');
            if (opened !== current || !dialog.open) return;
            showNotes(current, result);
            noteStatus.textContent = '';
            await loadSelectedNote(current);
        });
    });

    noteSelect.addEventListener('change', () => {
        const current = opened;
        if (!current || current.busy) return;
        noteStatus.textContent = '';
        runNoteAction(current, () => loadSelectedNote(current));
    });

    async function changeNote(current, mode, invoiceNumber) {
        noteStatus.textContent = 'Menyimpan nota…';
        await runNoteAction(current, async () => {
            const result = await requestNotes(current, mode, invoiceNumber);
            if (cabangAktif === current.branch) ambilSemuaData(true, null, { paksaBaru: true }).catch(() => {});
            if (opened !== current || !dialog.open) return;
            showNotes(current, result, invoiceNumber);
            noteAdd.open = false;
            noteAddForm.reset();
            noteStatus.textContent = mode === 'add' ? 'Nota tersimpan.' : `Nota ${invoiceNumber} sudah diverifikasi lunas.`;
            await loadSelectedNote(current);
            noteSelect.focus();
        });
    }

    noteAddForm.addEventListener('submit', event => {
        event.preventDefault();
        const current = opened;
        if (!current || current.busy || !current.canManageReminders) return;
        const invoiceNumber = noteNumber.value.trim().toUpperCase();
        if (!/^[A-Z0-9][A-Z0-9/._-]{0,119}$/.test(invoiceNumber)) {
            noteStatus.textContent = 'Masukkan satu nomor nota iPOS yang valid.';
            noteNumber.focus();
            return;
        }
        changeNote(current, 'add', invoiceNumber);
    });

    noteSettle.addEventListener('click', () => {
        const current = opened;
        if (!current || current.busy || !current.invoiceNumber) return;
        const invoiceNumber = current.invoiceNumber;
        if (!window.confirm(`Verifikasi pelunasan nota ${invoiceNumber}? Pastikan seluruh pembayaran untuk nota ini sudah diterima.`)) return;
        changeNote(current, 'settle', invoiceNumber);
    });

    fileInput.addEventListener('change', () => {
        setBusy(opened, opened.busy);
        status.textContent = '';
    });

    clearFile.addEventListener('click', () => {
        fileInput.value = '';
        setBusy(opened, false);
        status.textContent = '';
        fileInput.focus();
    });

    upload.addEventListener('click', async () => {
        const current = opened;
        const file = fileInput.files[0];
        if (!current || current.busy || !file) return;
        if (!['application/pdf', 'image/jpeg', 'image/png'].includes(file.type)) {
            status.textContent = 'Pilih file nota dengan format PDF, JPG, atau PNG.';
            return;
        }
        if (file.size === 0 || file.size > 5 * 1024 * 1024) {
            status.textContent = 'Pilih file nota yang berisi data dan berukuran maksimal 5 MB.';
            return;
        }
        setBusy(current, true);
        status.textContent = 'Mengunggah nota…';
        try {
            const dataUrl = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result);
                reader.onerror = () => reject(new Error('File nota tidak dapat dibaca.'));
                reader.readAsDataURL(file);
            });
            if (opened !== current || !dialog.open) return;
            const result = await request(current, 'upload', {
                file: dataUrl, invoiceNumber: current.invoiceNumber, phone: current.phone
            });
            if (opened !== current || !dialog.open) return;
            fileInput.value = '';
            showDocument(result.documentUrl);
            resetPreview(current);
            status.textContent = 'Nota tersimpan. Tautannya siap disertakan dalam pengingat WhatsApp.';
            documentLink.focus();
        } catch (error) {
            if (opened === current && dialog.open) status.textContent = error.message;
        } finally {
            if (opened === current && dialog.open) setBusy(current, false);
        }
    });

    form.addEventListener('input', () => {
        if (!opened) return;
        resetPreview(opened);
        status.textContent = '';
    });

    paymentForm.addEventListener('input', () => {
        if (!opened) return;
        opened.paymentRequestId = null;
        paymentStatus.textContent = '';
        updatePaymentResult();
    });

    paymentForm.addEventListener('submit', async event => {
        event.preventDefault();
        const current = opened;
        if (!current || current.busy || payment.hidden) return;
        const balanceBefore = readRupiah(paymentBalance);
        const amount = readRupiah(paymentAmount);
        if (balanceBefore < 1) {
            paymentStatus.textContent = 'Masukkan sisa tagihan sebelum cicilan dalam rupiah.';
            paymentBalance.focus();
            return;
        }
        if (amount < 1 || amount >= balanceBefore) {
            paymentStatus.textContent = amount === balanceBefore
                ? 'Pembayaran sebesar sisa tagihan harus dicatat melalui Verifikasi Status Lunas.'
                : 'Masukkan jumlah cicilan yang positif dan lebih kecil dari sisa tagihan.';
            paymentAmount.focus();
            return;
        }
        const requestId = current.paymentRequestId ||= crypto.randomUUID();
        setBusy(current, true);
        paymentStatus.textContent = 'Menyimpan cicilan…';
        try {
            const result = await request(current, 'recordPayment', { amount, balanceBefore, requestId });
            if (opened !== current || !dialog.open) return;
            current.hasPayments = true;
            current.paymentRequestId = null;
            amountInput.value = paymentBalance.value = rupiah.format(result.currentBalance);
            paymentAmount.value = '';
            updatePaymentResult();
            resetPreview(current);
            status.textContent = '';
            if (result.currentBalance === result.balanceAfter) {
                showLastPayment(result);
                paymentStatus.textContent = 'Cicilan tersimpan. Jadwal pengingat tetap sama.';
            } else {
                paymentLast.hidden = true;
                paymentStatus.textContent = `Cicilan sudah tercatat. Sisa tagihan saat ini Rp${rupiah.format(result.currentBalance)}.`;
            }
            paymentAmount.focus();
        } catch (error) {
            if (opened === current && dialog.open) paymentStatus.textContent = error.message;
        } finally {
            if (opened === current && dialog.open) setBusy(current, false);
        }
    });

    async function submitReminder(mode) {
        const current = opened;
        if (!current || current.busy || form.hidden) return;
        if (fileInput.files.length) {
            status.textContent = 'Unggah nota yang dipilih sebelum melanjutkan.';
            upload.focus();
            return;
        }
        if (documentLink.hidden) {
            status.textContent = 'Unggah file nota iPOS sebelum membuat pengingat pembayaran.';
            fileInput.focus();
            return;
        }
        const approval = current.approval;
        if ((mode === 'approve') !== Boolean(approval)) return;
        const amount = readRupiah(amountInput);
        if (amount < 1) {
            status.textContent = 'Masukkan sisa tagihan positif dalam rupiah, misalnya 250.000.';
            amountInput.focus();
            return;
        }
        const due = dueInput.value;
        setBusy(current, true);
        status.textContent = approval ? 'Mengirim pengingat WhatsApp…' : 'Menyiapkan pratinjau…';
        try {
            const result = await request(current, mode, { amount, due, approval });
            if (opened !== current || !dialog.open) return;
            if (approval) {
                form.hidden = true;
                status.textContent = statusPengiriman[result.state];
                title.focus();
            } else {
                current.approval = result.approval;
                showRecipient(result);
                showPreview(result.message);
                submit.hidden = true;
                approve.hidden = false;
                status.textContent = '';
                preview.focus();
            }
        } catch (error) {
            if (opened !== current || !dialog.open) return;
            resetPreview(current);
            status.textContent = error.message;
        } finally {
            if (opened === current && dialog.open) setBusy(current, false);
        }
    }

    form.addEventListener('submit', event => {
        event.preventDefault();
        submitReminder('preview');
    });
    approve.addEventListener('click', () => submitReminder('approve'));
})();
