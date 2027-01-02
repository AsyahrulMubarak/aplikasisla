'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { test, before, after } = require('node:test');
const { locationFixture } = require('../maintenance/installation-location-test-fixture.cjs');

const root = path.resolve(__dirname, '..');
const release = process.env.SLA_WORK_ROLE_RELEASE_DIR && path.resolve(process.env.SLA_WORK_ROLE_RELEASE_DIR);
const juna = '88888888-8888-4888-8888-888888888888';
const appOrigin = 'https://aplikasisla.vercel.app';
const apiOrigin = 'https://fixture.supabase.co';
const sessionMap = new Map();
let fixture;

async function newSession(authId) {
  // PGlite can give a new login and the preceding session revocation the same timestamp.
  await new Promise(resolve => setTimeout(resolve, 20));
  const id = crypto.randomUUID();
  const claims = { sub: authId, session_id: id, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 };
  const token = 'fixture.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.local';
  await fixture.db.query('insert into auth.sessions values($1,$2,clock_timestamp(),null)', [id, authId]);
  const session = { id, token, claims };
  sessionMap.set(token, session);
  return session;
}

function asUser(session, route, sql, args = []) {
  return fixture.db.transaction(async tx => {
    await tx.query("select set_config('request.jwt.claims',$1,true), set_config('request.path',$2,true)",
      [JSON.stringify(session.claims), route || '']);
    await tx.exec('set local role authenticated');
    if (route) await tx.query('select sla_account_pre_request()');
    return tx.query(sql, args);
  });
}

async function context(session, role = null) {
  return (await asUser(session, '/rpc/sla_work_role_context', 'select sla_work_role_context($1) result', [role])).rows[0].result;
}

function asService(sql, args) {
  return fixture.db.transaction(async tx => {
    await tx.exec("set local role service_role; set local request.jwt.claim.role = 'service_role'");
    return tx.query(sql, args);
  });
}

before(async () => {
  fixture = await locationFixture();
  const { db } = fixture;
  await db.exec(`
    create role authenticator;
    create table auth.users(id uuid primary key);
    create table auth.sessions(id uuid primary key, user_id uuid, created_at timestamptz, not_after timestamptz);
    create function auth.jwt() returns jsonb language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}') $$;
    create or replace function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
    create schema sla_sales_private;
    create schema storage;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    grant usage on schema sla_sales_private to authenticated, service_role;
    alter table tiket add column if not exists merk_mesin text, add column if not exists jenis_layanan text,
      add column if not exists kelengkapan text[], add column if not exists jadwal_klien timestamptz;
    alter table garansi add column if not exists tiket_klaim_garansi text, add column if not exists status text;
    alter table users add column username_login text;
    alter table users enable row level security;
    create policy staff_directory on users for select to authenticated using(true);
    update users set username_login=lower(username);
    insert into auth.users select auth_id from users;
    create table penjualan(id_penjualan text primary key,cabang text,sales text,nilai_penjualan numeric);
    create table prospek(id_prospek text primary key,cabang text,sales_penanggung_jawab text,status_prospek text);
    alter table prospek add column nama_calon_customer text, add column no_wa text, add column tanggal_input timestamptz;
    create table database_klien(id_klien text primary key,cabang text,nama_klien text,no_wa text);
    create view sla_prospek_workspace with(security_invoker=true) as select * from prospek;
    insert into penjualan values('SLS-JUNA','Kendari','Juna',200000),('SLS-RAHA','Raha','Juna',400000);
    alter table penjualan add column no_wa_pembeli text, add column waktu_lapor timestamptz;
    insert into prospek(id_prospek,cabang,sales_penanggung_jawab,status_prospek) values('PRP-JUNA','Kendari','Juna','Prospek'),('PRP-OTHER','Kendari','Sales Lain','Prospek'),
      ('PRP-RAHA','Raha','Juna','Prospek');
    alter table garansi enable row level security;
    alter table penjualan enable row level security;
    alter table prospek enable row level security;
    alter table database_klien enable row level security;
    create policy legacy_garansi on garansi for all to authenticated using(true) with check(true);
    create policy legacy_penjualan on penjualan for all to authenticated using(true) with check(true);
    create policy legacy_prospek on prospek for all to authenticated using(true) with check(true);
    create policy legacy_crm on database_klien for all to authenticated using(true) with check(true);
    grant select,insert,update,delete on garansi,penjualan,prospek,database_klien to authenticated;
    grant select on tiket,garansi,penjualan,prospek,database_klien to anon;
    grant select on sla_prospek_workspace to authenticated;
  `);
  const migration = name => fs.readFileSync(path.join(root, 'supabase', 'migrations', name), 'utf8');
  await db.exec(migration('20261022005850_employee_account_access.sql'));
  await db.exec(migration('20261022054308_sla_operations_supabase.sql'));
  await db.exec(migration('20261126013559_fix_ticket_location_user_permissions.sql'));
  await db.exec(migration('20261023063129_outsource_no_grade.sql').split(/\nCREATE OR REPLACE FUNCTION public\.sla_penilaian_tiket/)[0]);
  await db.exec('grant execute on function public.sla_gaji_sekarang() to service_role');
  await db.query('insert into auth.users(id) values($1)', [juna]);
  await db.query(`insert into users(username,username_login,auth_id,role,nama_asli,cabang,hak_akses_cabang,gaji_pokok)
    values('juna','juna',$1,'sales','Juna','Kendari','Kendari',2000000)`, [juna]);
  await db.exec(`
    insert into tiket(id_tiket,cabang,teknisi,status,jenis_pekerjaan,bobot_poin,lokasi_pemasangan_latitude,lokasi_pemasangan_longitude)
      values('TKT-JUNA-GPS','Kendari','Juna','Menunggu','Pekerjaan Juna',0,0,0),
        ('TKT-JUNA-PLAIN','Kendari','Juna','Menunggu','Pekerjaan Juna lain',0,null,null),
        ('TKT-R-JUNA','Raha','Juna','Menunggu','Pekerjaan luar cabang',0,0,0);
    update tiket set no_transaksi='INV-JUNA' where id_tiket='TKT-JUNA-PLAIN';
    insert into garansi(id_garansi,referensi_tiket_nota,cabang)
      values ('GRS-QA-ID','TKT-JUNA-PLAIN','Kendari'),('GRS-QA-INVOICE','INV-JUNA','Kendari'),
        ('GRS-QA-OTHER','TKT-1','Kendari'),('GRS-QA-OTHER-BRANCH','TKT-R-JUNA','Raha'),
        ('GRS-QA-CROSS-REF','INV-JUNA','Raha'),('GRS-QA-MISSING',null,'Kendari');
  `);
  await db.exec(migration('20261126024258_employee_work_roles.sql'));
  await db.exec(migration('20261202024148_restrict_raha_ticket_grade.sql'));
  await db.exec(migration('20261126033519_restore_sales_cross_branch_work_role.sql'));
  await db.exec(migration('20261126035257_optimize_work_role_warranty_scope.sql'));
  await db.exec(migration('20261027060014_prospect_auto_close_completed_ticket.sql'));
  await db.exec(migration('20261107034659_prospect_match_ticket_sales_membership.sql'));
  await db.exec(migration('20261114031246_close_expired_prospects_from_sales.sql'));
  await db.exec(fs.readFileSync(path.join(root, 'maintenance/logistik-access.sql'), 'utf8'));
  await db.exec(migration('20261126090146_sla_workspace_role_branch_rls.sql'));
  await db.exec(migration('20261126092607_sla_sync_ticket_prospect_status_backend.sql'));
  await db.exec(migration('20261127003314_sla_workspace_technician_performance.sql'));
  const section = (sql, start, end) => {
    const from = sql.indexOf(start), to = sql.indexOf(end, from + 1);
    assert.ok(from >= 0 && to > from, start);
    return sql.slice(from, to);
  };
  const targets = migration('20261022034741_sales_targets_followups.sql');
  const head = migration('20261214025236_kepala_teknisi_kendari.sql');
  const requests = migration('20261217032258_pengajuan_tiket_kepala_teknisi.sql');
  const claims = name => fs.readFileSync(path.join(root,'maintenance',name),'utf8');
  await db.exec(`
    grant execute on function public.sla_gaji_cabang(public.users), public.sla_penilaian_nama(text) to service_role;
    alter table users add column if not exists email text, add column if not exists target_sales_rp numeric;
    alter table tiket add column if not exists status_banding text, add column if not exists sales_pengaju text,
      add column if not exists bukti_banding text, add column if not exists keterangan_sales text,
      add column if not exists alasan_admin text, add column if not exists klaim_sales_id uuid,
      add column if not exists klaim_sales_username text, add column if not exists klaim_sales_admin text,
      add column if not exists klaim_sales_diajukan_pada timestamptz, add column if not exists klaim_sales_diputuskan_pada timestamptz;
    ${section(head, 'create table sla_account_private.kepala_teknisi ', 'create table sla_account_private.kepala_penugasan_awal')}
    ${section(head,'create function sla_account_private.is_kepala_teknisi(p_actor','create function sla_account_private.kepala_teknisi_tersedia')}
    ${section(head,'create function sla_account_private.kepala_notif_penugasan','-- Extend the existing ticket workflow')}
    ${section(targets,'create table public.sla_sales_targets','create table public.sla_sales_followups')}
    ${section(targets,'create function sla_sales_private.save_target','create function sla_sales_private.save_followup')}
    ${section(claims('sales-claims.sql'),'create or replace function public.sla_admin_kendari','create or replace function public.sla_jaga_klaim_sales')}
    ${section(claims('sales-claims-supabase.sql'),'create or replace function public.sla_ajukan_klaim_sales','create or replace function public.sla_respon_klaim_sales')}
    revoke all on function public.sla_ajukan_klaim_sales(text,text,text,text,text) from public, anon, authenticated;
    grant execute on function public.sla_ajukan_klaim_sales(text,text,text,text,text) to service_role;
  `);
  await db.exec(migration('20261010031528_manager_director_sales_claims.sql'));
  await db.exec(requests);
  await db.exec(migration('20261219070017_profile_technician_sales_roles.sql'));
  await db.exec(`
    create table sla_account_private.pengajuan_tiket_kelompok(id uuid primary key);
    grant select,insert,update on sla_account_private.pengajuan_tiket_kelompok to service_role;
    create function public.sla_pengajuan_tiket_banyak(uuid,text,uuid,jsonb) returns jsonb
      language sql as $$ select '{}'::jsonb $$;
    insert into sla_account_private.pengajuan_tiket(id,pengaju,nama_pengaju,data)
      values(gen_random_uuid(),gen_random_uuid(),'Pengaju lama','{}');
    insert into sla_ops_outbox(event_key,cabang,phone,message,kind) values
      ('pengajuan-tiket:admin:lama','Kendari','628000000000','Tinjau','pengajuan_tiket'),
      ('pengajuan-tiket:klien:lama','Kendari','628000000000','Tiket terdaftar','client_notification');
  `);
  await db.exec(migration('20261229040712_input_tiket_kepala_teknisi.sql'));
  await db.exec(migration('20270102084243_notifikasi_tiket_kendari.sql'));
});

after(async () => { await fixture?.db.close(); });

test('Admin Raha can read ticket grades but cannot submit or decide them', async () => {
  const { ids } = fixture;
  const action = async (actor, name, revision = 0, data = {}) =>
    (await asService('select sla_penilaian_tiket($1,$2,$3,$4,$5) result',
      [ids[actor], 'TKT-R-1', name, revision, JSON.stringify(data)])).rows[0].result;
  const grade = { grade: 'C', reason: 'Diagnosis perangkat di cabang Raha' };
  const before = await action('raha', 'read');
  for (const name of ['proposeGrade', 'approveGrade', 'rejectGrade', 'postAchievement']) {
    await assert.rejects(action('raha', name, 0, grade), {
      code: '42501', message: /Admin Raha tidak dapat mengisi atau mengesahkan grade tiket/,
    });
  }
  assert.deepEqual(await action('raha', 'read'), before);
  await fixture.db.exec("update users set role='admin' where username='raha'");
  try {
    await assert.rejects(action('raha', 'proposeGrade', 0, grade), { code: '42501' });
  } finally {
    await fixture.db.exec("update users set role='admin_raha' where username='raha'");
  }
  const approved = await action('manager', 'proposeGrade', 0, grade);
  assert.equal(approved.assessment.grade.status, 'approved');
  assert.equal((await action('raha', 'read')).assessment.grade.value, 'C');
});

test('Juna can select Sales or Teknisi per session and the database enforces both roles', async () => {
  const admin = await newSession(fixture.ids.admin);
  const adminRaha = await newSession(fixture.ids.raha);
  const beforeEnrollment = await newSession(juna);
  const manage = (session, enabled) => asUser(session, '/rpc/sla_set_work_roles',
    'select sla_set_work_roles($1,$2) enabled', ['juna', enabled]);
  assert.equal((await context(beforeEnrollment)).role, 'sales');
  await assert.rejects(context(beforeEnrollment, 'teknisi'), /Peran ini tidak tersedia/);
  await assert.rejects(manage(beforeEnrollment, true), /Hanya admin/);
  await assert.rejects(manage(adminRaha, true), /di luar hak akses/);
  assert.equal((await manage(admin, true)).rows[0].enabled, true);
  await assert.rejects(context(beforeEnrollment), /sesi sudah tidak aktif/);
  await assert.rejects(fixture.db.query("update users set role='manager' where username='juna'"), /Lepas peran Teknisi/);

  const sales = await newSession(juna);
  const technician = await newSession(juna);
  assert.deepEqual(await context(sales), { dual: true, role: null, sessionId: sales.id });
  await assert.rejects(asUser(sales, '/tiket', 'select id_tiket from tiket'), /Pilih peran kerja/);
  assert.equal((await asUser(sales, null, 'select id_tiket from tiket')).rowCount, 0);
  await assert.rejects(context(sales, 'admin'), /Peran ini tidak tersedia/);
  await assert.rejects(asUser(sales, null, 'select * from sla_account_private.work_role_sessions'), /permission denied/);
  await context(sales, 'sales');
  await context(technician, 'teknisi');
  await assert.rejects(context(sales, 'teknisi'), /sudah dipilih/);
  assert.equal((await context(sales, 'sales')).role, 'sales');

  assert.deepEqual((await asUser(sales, '/penjualan', 'select id_penjualan from penjualan order by id_penjualan')).rows.map(r => r.id_penjualan), ['SLS-JUNA','SLS-RAHA']);
  assert.deepEqual((await asUser(sales, '/sla_prospek_workspace', 'select id_prospek from sla_prospek_workspace order by id_prospek')).rows.map(r => r.id_prospek), ['PRP-JUNA','PRP-OTHER','PRP-RAHA']);
  assert.equal((await asUser(sales, '/sla_tiket_workspace', "select id_tiket from sla_tiket_workspace where id_tiket='TKT-R-JUNA'")).rowCount, 1);
  assert.equal((await asUser(sales, '/prospek', "update prospek set status_prospek='Follow Up' where id_prospek='PRP-JUNA'")).affectedRows, 1);
  assert.equal((await asUser(sales, '/prospek', "update prospek set status_prospek='Follow Up' where id_prospek='PRP-OTHER'")).affectedRows, 0);
  assert.equal((await asUser(sales, '/tiket', "update tiket set keterangan='Coba Sales' where id_tiket='TKT-JUNA-PLAIN'")).affectedRows, 0);
  assert.equal((await asUser(sales, '/tiket', "update tiket set keterangan='Coba Sales' where id_tiket='TKT-R-JUNA'")).affectedRows, 0);
  assert.equal((await asUser(sales, '/tiket', "update tiket set status='On Progress' where id_tiket in ('TKT-JUNA-PLAIN','TKT-R-JUNA')")).affectedRows, 0);
  assert.equal((await asUser(sales, '/database_klien', 'select * from database_klien')).rowCount, 0);
  assert.equal((await asUser(sales, '/garansi', "select id_garansi from garansi where cabang='Raha'")).rowCount, 2);

  const technicalRows = await asUser(technician, '/sla_tiket_workspace', 'select id_tiket from sla_tiket_workspace order by id_tiket');
  assert.deepEqual(technicalRows.rows.map(r => r.id_tiket), ['TKT-JUNA-GPS','TKT-JUNA-PLAIN']);
  assert.deepEqual((await asUser(technician, '/garansi', 'select id_garansi from garansi order by id_garansi')).rows.map(r => r.id_garansi),
    ['GRS-QA-ID','GRS-QA-INVOICE']);
  assert.equal((await asUser(technician, '/penjualan', 'select * from penjualan')).rowCount, 0);
  assert.equal((await asUser(technician, '/prospek', 'select * from prospek')).rowCount, 0);
  assert.equal((await asUser(technician, '/prospek', "update prospek set status_prospek='x'")).affectedRows, 0);
  assert.equal((await asUser(technician, '/tiket', "update tiket set keterangan='Diperiksa Juna' where id_tiket='TKT-JUNA-PLAIN'")).affectedRows, 1);
  assert.equal((await asUser(technician, '/tiket', "update tiket set keterangan='Luar cabang' where id_tiket='TKT-R-JUNA'")).affectedRows, 0);
  await assert.rejects(asUser(technician, '/tiket', "update tiket set bobot_poin=100 where id_tiket='TKT-JUNA-PLAIN'"), /hanya dapat memperbarui progres/);
  assert.equal((await asUser(technician, '/rpc/sla_sales_save_followup',
    "select sla_sales_private.can_scope('Kendari','Juna') allowed")).rows[0].allowed, false);

  await fixture.db.exec(`
    update tiket set no_wa_klien='6281234550010',sales='Juna',waktu_lapor=now()-interval '1 day' where id_tiket='TKT-JUNA-GPS';
    insert into prospek(id_prospek,cabang,sales_penanggung_jawab,status_prospek,no_wa,tanggal_input)
      values('PRP-JUNA-GPS','Kendari','Juna','Tahap Penawaran','081234550010',now()-interval '2 days');
  `);
  const start = async (session, id = 'TKT-JUNA-GPS') => asService('select sla_mulai_tiket_di_lokasi($1,$2,$3,$4,$5,$6) result', [
    juna, id, (await fixture.row(id)).versi_workflow, crypto.randomUUID(), JSON.stringify({ status: 'On Progress' }),
    JSON.stringify({latitude: 0, longitude: 0, accuracy: 5, capturedAt: new Date().toISOString(), workSessionId: session.id})
  ]);
  await assert.rejects(start(sales), /Hanya teknisi yang ditugaskan/);
  await assert.rejects(start(technician, 'TKT-R-JUNA'), /di luar hak akses/);
  await assert.rejects(start(await newSession(juna)), /Peran kerja pada sesi ini tidak tersedia/);
  assert.equal((await start(technician)).rows[0].result.data[0].status, 'On Progress');
  assert.equal((await fixture.db.query("select status_prospek from prospek where id_prospek='PRP-JUNA-GPS'")).rows[0].status_prospek, 'On Progress');
  assert.equal((await asUser(technician, '/prospek', 'select * from prospek')).rowCount, 0);

  const review = session => asService("select sla_penilaian_tiket($1,'TKT-JUNA-GPS','read',0,$2) result",
    [juna, JSON.stringify({workSessionId:session.id})]);
  await assert.rejects(review(sales), /Akses penilaian tiket ditolak/);
  assert.equal((await review(technician)).rows[0].result.candidates[0].username, 'juna');

  assert.equal((await manage(admin, false)).rows[0].enabled, false);
  await assert.rejects(context(technician), /sesi sudah tidak aktif/);
  const prior = await asService("select sla_penilaian_kandidat(t) candidates from tiket t where id_tiket='TKT-JUNA-GPS'", []);
  assert.equal(prior.rows[0].candidates[0].username, 'juna');
  const ordinary = await newSession(juna);
  assert.equal((await context(ordinary)).role, 'sales');
  assert.deepEqual((await fixture.db.query('select count(*)::integer count,min(gaji_pokok)::integer salary from users where auth_id=$1', [juna])).rows[0],
    {count:1,salary:2000000});
});

test('Local branch and row policies protect legacy roles and anonymous reads', async () => {
  const { db, ids } = fixture;
  const salesRahaId = crypto.randomUUID();
  await db.exec(`
    update users set hak_akses_cabang='Semua' where auth_id='${ids.raha}';
    update users set cabang='Raha', hak_akses_cabang='Raha' where auth_id='${ids.tech2}';
    insert into database_klien values
      ('KLIEN-K','Kendari','Klien Kendari'), ('KLIEN-R','Raha','Klien Raha'), ('KLIEN-L',null,'Klien Lama');
  `);
  await db.query('insert into auth.users(id) values($1)', [salesRahaId]);
  await db.query(`insert into users(username,username_login,auth_id,role,nama_asli,cabang,hak_akses_cabang)
    values('sales_raha_fixture','sales_raha_fixture',$1,'sales','Sales Raha','Raha','Raha')`, [salesRahaId]);
  const [raha, kendari, techK, techR, salesK, salesR, logistik, manager] = await Promise.all(
    [ids.raha, ids.admin, ids.tech, ids.tech2, juna, salesRahaId, ids.logistik, ids.manager].map(newSession)
  );
  const tables = ['tiket', 'penjualan', 'prospek', 'garansi', 'database_klien'];
  const rows = (actor, table, select) => asUser(actor, '/' + table, select);
  const distinctBranches = async (actor, table) => (await rows(actor, table,
    `select distinct coalesce(cabang,'Kendari') as branch from ${table} order by branch`)).rows.map(r => r.branch);

  await db.transaction(async tx => {
    await tx.exec("set local role anon; set local request.jwt.claims = '{}'");
    await tx.query('select sla_account_pre_request()');
    for (const table of tables) assert.equal((await tx.query(`select * from ${table}`)).rowCount, 0, table);
  });
  for (const table of tables) {
    assert.deepEqual(await distinctBranches(kendari, table), ['Kendari'], table);
    assert.deepEqual(await distinctBranches(raha, table), ['Raha'], table);
    assert.deepEqual(await distinctBranches(manager, table), ['Kendari', 'Raha'], table);
  }
  assert.equal((await rows(raha, 'sla_tiket_workspace', "select id_tiket from sla_tiket_workspace where id_tiket='TKT-1'")).rowCount, 0);
  assert.deepEqual(await distinctBranches(raha, 'sla_prospek_workspace'), ['Raha']);
  await assert.rejects(rows(raha, 'database_klien', "update database_klien set cabang='Kendari' where id_klien='KLIEN-R'"), /row-level security/);
  assert.equal((await rows(raha, 'database_klien', "delete from database_klien where id_klien='KLIEN-K'")).affectedRows, 0);
  assert.equal((await rows(raha, 'database_klien', "update database_klien set nama_klien='Klien Raha diperbarui' where id_klien='KLIEN-R'")).affectedRows, 1);

  const saveLocation = (actor, id, branch) => asUser(actor, '/tiket', `insert into tiket
    (id_tiket,cabang,teknisi,status,jenis_pekerjaan,bobot_poin,lokasi_pemasangan_latitude,lokasi_pemasangan_longitude)
    values($1,$2,'','Menunggu','Pemasangan',0,-4.01,122.5) returning cabang,lokasi_pemasangan_latitude,lokasi_pemasangan_longitude`, [id, branch]);
  for (const [actor, id, branch] of [[raha,'TKT-R-RLS','Raha'],[kendari,'TKT-K-RLS','Kendari']]) {
    const saved = (await saveLocation(actor,id,branch)).rows[0];
    assert.deepEqual([saved.cabang,Number(saved.lokasi_pemasangan_latitude),Number(saved.lokasi_pemasangan_longitude)], [branch,-4.01,122.5]);
  }
  await assert.rejects(saveLocation(raha, 'TKT-WRONG-RLS', 'Kendari'), /row-level security/);
  await assert.rejects(saveLocation(techK, 'TKT-TECH-RLS', 'Kendari'), /hanya dapat diatur admin/);
  await assert.rejects(rows(techK, 'tiket', "insert into tiket(id_tiket,cabang,teknisi) values('TKT-TECH-RLS','Kendari','Teknisi A')"), /row-level security/);
  assert.equal((await rows(raha, 'tiket', "update tiket set keterangan='Tidak boleh' where id_tiket='TKT-K-RLS'")).affectedRows, 0);
  await assert.rejects(rows(raha, 'tiket', "update tiket set cabang='Kendari' where id_tiket='TKT-R-RLS'"), /row-level security/);

  for (const sales of [salesK, salesR]) {
    for (const table of ['tiket', 'penjualan', 'prospek', 'garansi']) assert.deepEqual(await distinctBranches(sales, table), ['Kendari', 'Raha']);
    assert.deepEqual(await distinctBranches(sales, 'database_klien'), []);
    assert.equal((await rows(sales, 'tiket', "update tiket set status='Pending' where id_tiket='TKT-1'")).affectedRows, 0);
    assert.equal((await rows(sales, 'database_klien', "update database_klien set nama_klien='x'")).affectedRows, 0);
    await assert.rejects(rows(sales, 'database_klien', "insert into database_klien values('NO','Kendari','No')"), /row-level security/);
  }
  assert.equal((await rows(salesK, 'prospek', "update prospek set status_prospek='Follow Up' where id_prospek='PRP-RAHA'")).affectedRows, 1);
  assert.equal((await rows(salesK, 'prospek', "update prospek set status_prospek='Follow Up' where id_prospek='PRP-OTHER'")).affectedRows, 0);

  const ticketIds = async (actor, table) => (await rows(actor, table, `select id_tiket from ${table} order by id_tiket`)).rows.map(r => r.id_tiket);
  assert.deepEqual(await ticketIds(techK, 'tiket'), ['TKT-1', 'TKT-2', 'TKT-PAID']);
  assert.deepEqual(await ticketIds(techR, 'sla_tiket_workspace'), ['TKT-R-1']);
  assert.equal((await rows(techR, 'tiket', "update tiket set keterangan='Progres Raha' where id_tiket='TKT-R-1'")).affectedRows, 1);
  assert.equal((await rows(techK, 'tiket', "update tiket set keterangan='Tidak boleh' where id_tiket='TKT-R-1'")).affectedRows, 0);
  await assert.rejects(rows(techK, 'tiket', "update tiket set teknisi='Teknisi A, Sales Raha' where id_tiket='TKT-1'"), /hanya dapat memperbarui progres/);
  assert.equal((await rows(techK, 'tiket', "delete from tiket where id_tiket='TKT-1'")).affectedRows, 0);
  for (const tech of [techK,techR]) for (const table of ['penjualan','prospek','database_klien']) assert.deepEqual(await distinctBranches(tech, table), []);
  assert.deepEqual((await rows(techK, 'garansi', 'select id_garansi from garansi order by id_garansi')).rows.map(r => r.id_garansi), ['GRS-LOKASI', 'GRS-QA-OTHER']);

  await db.exec(`
    update tiket set sales='Juna',no_wa_klien='6281234500000',waktu_lapor=now()-interval '1 day' where id_tiket='TKT-2';
    insert into prospek(id_prospek,cabang,sales_penanggung_jawab,status_prospek,no_wa)
      values('PRP-LOCAL-CLOSE','Kendari','Juna','Tahap Penawaran','6281234500000'),
        ('PRP-REMOTE-CLOSE','Raha','Juna','Tahap Penawaran','6281234500000');
  `);
  assert.equal((await rows(techK, 'tiket', "update tiket set status='Selesai',waktu_selesai=now() where id_tiket='TKT-2'")).affectedRows, 1);
  assert.deepEqual((await db.query("select status_prospek from prospek where id_prospek in ('PRP-LOCAL-CLOSE','PRP-REMOTE-CLOSE') order by id_prospek")).rows.map(r => r.status_prospek),
    ['Closing / Deal', 'Tahap Penawaran']);
  assert.equal((await rows(techK, 'prospek', 'select * from prospek')).rowCount, 0);
  assert.equal((await db.query("select has_function_privilege('authenticated','sla_sales_private.close_prospects_from_completed_ticket()','EXECUTE') allowed")).rows[0].allowed, false);

  await db.exec(`insert into tiket(id_tiket,cabang,teknisi,status,waktu_selesai)
    values('TKT-COUNT-ONLY','Kendari','Teknisi Lain','Selesai',now()),
      ('TKT-COUNT-RAHA','Raha','Teknisi Lain','Selesai',now())`);
  const totals = async (actor, branch) => (await asUser(actor, '/rpc/sla_workspace_completed_ticket_totals',
    'select sla_workspace_completed_ticket_totals($1) as totals', [branch])).rows[0].totals;
  const kendariTotals = await totals(techK, 'Kendari');
  assert(Object.keys(kendariTotals).every(period => /^\d{4}-\d{2}$/.test(period)));
  assert.equal(Object.values(kendariTotals).reduce((sum,count) => sum+count,0), 2);
  assert.equal(Object.values(await totals(techR, 'Raha')).reduce((sum,count) => sum+count,0), 1);
  assert.equal((await rows(techK, 'tiket', "select id_tiket from tiket where id_tiket='TKT-COUNT-ONLY'")).rowCount, 0);
  await assert.rejects(totals(techK, 'Raha'), /di luar hak akses/);
  await assert.rejects(totals(salesK, 'Kendari'), /di luar hak akses/);
  await db.transaction(async tx => {
    await tx.exec('set local role anon');
    await assert.rejects(tx.query("select sla_workspace_completed_ticket_totals('Kendari')"), /permission denied/);
  });
  assert.deepEqual(await distinctBranches(logistik, 'tiket'), ['Kendari']);
  for (const table of tables.slice(1)) assert.deepEqual(await distinctBranches(logistik, table), []);

  const revoked = await newSession(ids.tech);
  await db.query('delete from auth.sessions where id=$1', [revoked.id]);
  assert.equal((await asUser(revoked, null, 'select id_tiket from tiket')).rowCount, 0);
  await assert.rejects(rows(revoked, 'tiket', 'select id_tiket from tiket'), /sesi sudah dicabut/);
});

test('Technician branch dashboard returns only operational aggregates and honors the active role', async () => {
  const { db, ids } = fixture;
  const admin = await newSession(ids.admin);
  await asUser(admin, '/rpc/sla_set_work_roles', 'select sla_set_work_roles($1,true)', ['juna']);
  const [sales, tech, unselected, raha] = await Promise.all([juna, juna, juna, ids.tech2].map(newSession));
  await context(sales, 'sales');
  await context(tech, 'teknisi');

  const colleague = (await db.query('select nama_asli from users where auth_id=$1', [ids.tech])).rows[0].nama_asli;
  const colleagueKey = colleague.toLowerCase();
  const [solo, team, otherBranch, replacement] = ['TKT-TEAM-DASH-1', 'TKT-TEAM-DASH-2', 'TKT-TEAM-DASH-3', 'TKT-TEAM-DASH-4'];
  const ticketIds = [solo, team, otherBranch, replacement];
  const profileRaha = (await db.query('select cabang,hak_akses_cabang from users where auth_id=$1', [ids.tech2])).rows[0];
  try {
    await db.query("update users set cabang='Raha', hak_akses_cabang='Raha' where auth_id=$1", [ids.tech2]);
    await db.query(`insert into tiket(id_tiket,cabang,teknisi,status,waktu_selesai,status_sla_respon,status_sla,keterangan,klien_lokasi)
      values ($1,'Kendari',$4,'Selesai','2024-01-03T08:00:00+08:00','TERPENUHI','TERPENUHI',null,'Private client'),
      ($2,null,'Juna, juna, ' || $4,'Selesai','2023-12-31T16:00:00Z','GAGAL','TERLAMBAT','[event] Pending','Private client'),
      ($3,'Raha',$4,'Selesai','2024-01-03T08:00:00+08:00','TERPENUHI','TERPENUHI',null,'Private client')`, [solo, team, otherBranch, colleague]);
    await db.query("insert into tiket(id_tiket,cabang,teknisi,status) values($1,'Kendari',$2,'Menunggu')", [replacement, colleague]);
    await db.query("update tiket set teknisi='Juna' where id_tiket=$1", [replacement]);
    await db.query(`insert into garansi(id_garansi,referensi_tiket_nota,cabang,status,riwayat_klaim_item)
      values ('GRS-TEAM-DASH',$1,'Kendari','Aktif',$2::jsonb)`, [solo, JSON.stringify([
      { waktu_klaim: '2024-02-03T08:00:00+08:00' }, { waktu_klaim: '2024-02-06T08:00:00+08:00' }, { waktu_klaim: 'tanggal lama' }
    ])]);
    const report = async (session, branch) => (await asUser(session, '/rpc/sla_workspace_technician_performance',
      'select sla_workspace_technician_performance($1) as report', [branch])).rows[0].report;
    const kendari = await report(tech, 'Kendari');
    assert.equal(kendari.roster.juna, 'Juna');
    assert.equal(kendari.roster[colleagueKey], colleague);
    const january = kendari.performance['2024-01'];
    assert.equal(january[colleagueKey].solo, 1);
    assert.equal(january[colleagueKey].tim, 1);
    assert.equal(january[colleagueKey].pending_count, 1);
    assert.equal(january.juna.tim, 1);
    assert.equal(january.juna.resp_telat, 1);
    assert.equal(january.juna.peng_telat, 1);
    assert.equal(kendari.performance['2024-02'][colleagueKey].garansi_bocor, 1);
    assert.equal(kendari.performance.all[colleagueKey].garansi_bocor, 1);
    assert.equal(kendari.performance.all[colleagueKey].penggantian_count, 1);
    assert.equal(kendari.performance.all[colleagueKey].penggantian_tiket, 1);
    assert.equal(kendari.performance.all.juna.tim, 1);
    assert.equal(kendari.completed['2024-01'], 2);
    assert(!JSON.stringify(kendari).match(/Private client|TKT-TEAM-DASH|admin|bonus|gaji|username/));
    assert.equal((await asUser(tech, '/sla_tiket_workspace', 'select id_tiket from sla_tiket_workspace where id_tiket=$1', [solo])).rowCount, 0);
    const reportRaha = await report(raha, 'Raha');
    assert.equal(reportRaha.roster.juna, undefined);
    assert.equal(reportRaha.completed['2024-01'], 1);
    await assert.rejects(report(tech, 'Raha'), /di luar hak akses/);
    await assert.rejects(report(sales, 'Kendari'), /di luar hak akses/);
    await assert.rejects(report(unselected, 'Kendari'), /Pilih peran kerja|di luar hak akses/);
    assert.equal((await db.query("select has_function_privilege('anon','public.sla_workspace_technician_performance(text)','execute') as allowed")).rows[0].allowed, false);
  } finally {
    await db.query("delete from garansi where id_garansi='GRS-TEAM-DASH'");
    await db.query('delete from tiket where id_tiket=any($1::text[])', [ticketIds]);
    await db.query('update users set cabang=$1,hak_akses_cabang=$2 where auth_id=$3', [profileRaha.cabang, profileRaha.hak_akses_cabang, ids.tech2]);
    await asUser(admin, '/rpc/sla_set_work_roles', 'select sla_set_work_roles($1,false)', ['juna']);
  }
});

test('Ticket progress synchronizes prospects and queues Sales notifications without granting technicians prospect access', async () => {
  const { db, ids, pending } = fixture;
  await db.exec(`
    update users set no_wa='081234550000' where username='juna';
    update users set cabang='Raha', hak_akses_cabang='Raha' where auth_id='${ids.tech2}';
    insert into tiket(id_tiket,cabang,teknisi,status,jenis_pekerjaan,waktu_lapor,klien_lokasi,no_wa_klien,sales)
      values ('TKT-SYNC-K','Kendari','Teknisi A','Menunggu','Servis',now()-interval '1 day','Klien Cocok','+62 (0) 81234550001','Sales Lain, Juna'),
        ('TKT-SYNC-R','Raha','Teknisi B','Menunggu','Servis',now()-interval '1 day','Klien Cocok','081234550001','Juna'),
        ('TKT-SYNC-AMB','Kendari','Teknisi A','Menunggu','Servis',now()-interval '1 day','Nama tidak cocok','081234550002','Juna');
    insert into prospek(id_prospek,cabang,sales_penanggung_jawab,status_prospek,nama_calon_customer,no_wa,tanggal_input) values
      ('PRP-SYNC-K',null,'JUNA','Tahap Penawaran','Klien Cocok','006281234550001',now()-interval '2 days'),
      ('PRP-SYNC-NAME','Kendari','Juna','Kunjungan Toko','Nama lain','081234550001',now()-interval '2 days'),
      ('PRP-SYNC-R','Raha','Juna','Tahap Penawaran','Klien Cocok','081234550001',now()-interval '2 days'),
      ('PRP-SYNC-NEXT','Kendari','Juna','Proses Servis','Klien Cocok','081234550001',now()),
      ('PRP-SYNC-OWNER','Kendari','Juna, Pemilik lain','Proses Servis','Klien Cocok','081234550001',now()-interval '2 days'),
      ('PRP-SYNC-TERMINAL','Kendari','Juna','Tanpa Keterangan','Klien Cocok','081234550001',now()-interval '2 days'),
      ('PRP-SYNC-AMB-1','Kendari','Juna','Tahap Penawaran','A','081234550002',now()-interval '2 days'),
      ('PRP-SYNC-AMB-2','Kendari','Juna','Tahap Penawaran','B','081234550002',now()-interval '2 days');
  `);
  const tech = await newSession(ids.tech);
  const techRaha = await newSession(ids.tech2);
  const sales = await newSession(juna);
  const status = async id => (await db.query('select status_prospek from prospek where id_prospek=$1', [id])).rows[0].status_prospek;
  const events = async id => (await db.query(`select event_key, phone, message, guard, cabang, sla_ops_guard_valid(guard,cabang) deliverable
    from sla_ops_outbox where kind='prospect_ticket_status' and guard->>'id'=$1 order by created_at`, [id])).rows;
  const change = (actor, id, next) => asUser(actor, '/tiket',
    'update tiket set status=$2,keterangan=$2 where id_tiket=$1 returning id_tiket,status,versi_workflow', [id, next]);

  assert.equal((await change(tech, 'TKT-SYNC-R', 'On Progress')).affectedRows, 0);
  assert.equal((await change(sales, 'TKT-SYNC-K', 'On Progress')).affectedRows, 0);
  assert.equal(await status('PRP-SYNC-K'), 'Tahap Penawaran');
  const progress = (await change(tech, 'TKT-SYNC-K', 'On Progress')).rows[0];
  assert.equal(progress.status, 'On Progress');
  assert.deepEqual(Object.keys(progress), ['id_tiket', 'status', 'versi_workflow']);
  assert.equal(await status('PRP-SYNC-K'), 'On Progress');
  assert.equal(await status('PRP-SYNC-R'), 'Tahap Penawaran');
  assert.equal(await status('PRP-SYNC-NAME'), 'Kunjungan Toko');
  assert.equal(await status('PRP-SYNC-NEXT'), 'Proses Servis');
  assert.equal(await status('PRP-SYNC-OWNER'), 'Proses Servis');
  assert.equal(await status('PRP-SYNC-TERMINAL'), 'Tanpa Keterangan');
  assert.equal((await events('TKT-SYNC-K')).length, 1);
  assert.equal((await events('TKT-SYNC-K'))[0].deliverable, true);

  const pendingParams = [ids.tech, 'TKT-SYNC-K', progress.versi_workflow, crypto.randomUUID(), JSON.stringify({ status: 'Pending' }), JSON.stringify(pending)];
  const savePending = () => asService("select sla_tiket_workflow($1,$2,'pending',$3,$4,$5,$6) as result", pendingParams);
  assert.equal((await savePending()).rows[0].result.data[0].status, 'Pending');
  assert.equal((await savePending()).rows[0].result.replayed, true);
  assert.equal(await status('PRP-SYNC-K'), 'Pending');
  assert.equal((await events('TKT-SYNC-K')).length, 2);

  await assert.rejects(db.transaction(async tx => {
    await tx.query("select set_config('request.jwt.claims',$1,true)", [JSON.stringify(tech.claims)]);
    await tx.exec('set local role authenticated');
    await tx.query('select sla_account_pre_request()');
    assert.equal((await tx.query("update tiket set status='Cancel' where id_tiket='TKT-SYNC-K'")).affectedRows, 1);
    throw new Error('Rollback ticket fixture');
  }), /Rollback ticket fixture/);
  assert.equal(await status('PRP-SYNC-K'), 'Pending');
  assert.equal((await events('TKT-SYNC-K')).length, 2);

  assert.equal((await change(tech, 'TKT-SYNC-K', 'Cancel')).affectedRows, 1);
  assert.equal((await change(tech, 'TKT-SYNC-K', 'Cancel')).affectedRows, 1);
  assert.equal(await status('PRP-SYNC-K'), 'Batal');
  const notifications = await events('TKT-SYNC-K');
  assert.equal(notifications.length, 3);
  assert.equal(new Set(notifications.map(event => event.event_key)).size, 3);
  assert(notifications.every(event => event.cabang === 'Kendari' && event.phone === '6281234550000'));
  assert.deepEqual(notifications.map(event => event.deliverable), [false, false, true]);
  assert.match(notifications[2].message, /berstatus \*Batal\*/);

  assert.equal((await change(techRaha, 'TKT-SYNC-R', 'On Progress')).affectedRows, 1);
  assert.equal(await status('PRP-SYNC-R'), 'On Progress');
  assert.equal((await events('TKT-SYNC-R'))[0].cabang, 'Raha');
  assert.equal(await status('PRP-SYNC-K'), 'Batal');
  assert.equal((await change(tech, 'TKT-SYNC-AMB', 'On Progress')).affectedRows, 1);
  assert.equal(await status('PRP-SYNC-AMB-1'), 'Tahap Penawaran');
  assert.equal(await status('PRP-SYNC-AMB-2'), 'Tahap Penawaran');
  assert.equal((await events('TKT-SYNC-AMB')).length, 0);

  assert.equal((await asUser(tech, '/prospek', 'select * from prospek')).rowCount, 0);
  assert.equal((await asUser(tech, '/prospek', "update prospek set status_prospek='Pending' where id_prospek='PRP-SYNC-R'")).affectedRows, 0);
  await assert.rejects(asUser(tech, '/sla_ops_outbox', 'select * from sla_ops_outbox'), /permission denied/);
  const privileges = await db.query(`select role, has_function_privilege(role,'sla_sales_private.follow_ticket_progress()','EXECUTE') as callable
    from unnest(array['anon','authenticated','service_role']) as role`);
  assert(privileges.rows.every(row => !row.callable));
});

function edgeProfile() {
  let handler;
  const env = { SUPABASE_URL: apiOrigin, SUPABASE_SERVICE_ROLE_KEY: 'fixture-service', SUPABASE_ANON_KEY: 'fixture-public' };
  const runtime = {
    Response, Request, URL, AbortSignal,
    Deno: { env: { get: key => env[key] }, serve: fn => { handler = fn; } },
    console: { error() {} },
    async fetch(url, init = {}) {
      const route = new URL(url).pathname;
      const token = init.headers?.Authorization?.replace(/^Bearer /, '');
      const session = sessionMap.get(token);
      if (route === '/auth/v1/user') {
        if (!session) return Response.json({}, { status: 401 });
        const user = (await fixture.db.query('select username_login from users where auth_id=$1',[session.claims.sub])).rows[0];
        return Response.json({ id: session.claims.sub, email: user.username_login+'@alfacom.local' });
      }
      if (route === '/rest/v1/rpc/sla_assert_account_session') {
        try { await asUser(session, '/rpc/sla_assert_account_session', 'select sla_assert_account_session()'); return Response.json(true); }
        catch { return Response.json(false, {status:401}); }
      }
      if (route === '/rest/v1/rpc/sla_work_role_context') {
        const args = JSON.parse(init.body || '{}');
        try { return Response.json(await context(session, args.p_role)); }
        catch (e) { return Response.json({ message: e.message }, { status: Number(e.code?.slice(2)) || 400 }); }
      }
      if (route === '/rest/v1/rpc/sla_profile_lock_active') return Response.json(true);
      if (route === '/rest/v1/users' && token === 'fixture-service') {
        const name = new URL(url).searchParams.get('username_login').slice(3);
        return Response.json((await fixture.db.query('select * from users where username_login=$1',[name])).rows);
      }
      if (route === '/rest/v1/rpc/sla_update_profile_work_roles' && token === 'fixture-service') {
        const args = JSON.parse(init.body);
        return Response.json((await asService('select * from sla_update_profile_work_roles($1,$2,$3,$4)',
          [args.p_actor,args.p_username,args.p_enabled,JSON.stringify(args.p_profile)])).rows);
      }
      if (route === '/rest/v1/sla_profile_audit' && token === 'fixture-service') return Response.json([]);
      throw new Error('Unexpected profile request: ' + route);
    }
  };
  vm.runInNewContext(fs.readFileSync(path.join(root,'supabase/functions/sla-profile/index.ts'),'utf8'), runtime);
  return handler;
}

test('Edit Profil adds Sales to a technician, preserves payroll and revokes both old sessions on removal', async () => {
  const {db,ids} = fixture;
  const admin = await newSession(ids.admin), before = await newSession(ids.tech), raha = await newSession(ids.raha);
  const profile = edgeProfile();
  const post = async (session,body) => (await profile(new Request(apiOrigin+'/functions/v1/sla-profile',{
    method:'POST',headers:{authorization:'Bearer '+session.token,origin:appOrigin},body:JSON.stringify(body)
  }))).json();
  const profil = {username:'tech',nama_asli:'Teknisi A',role:'teknisi',hak_akses_cabang:'Kendari',
    email:'tech@example.test',no_wa:'081234567890',target_sales_rp:35000000,gaji_pokok:2000000};
  const change = { action:'ubahProfil', profil, peranGanda:true };
  for (const session of [before,raha,await newSession(ids.manager)]) {
    assert.equal((await post(session,change)).status,'gagal');
  }
  for (const invalid of [{peranGanda:'false'},{profil:{...profil,role:'sales'}},{profil:{...profil,hak_akses_cabang:'Raha'}}]) {
    assert.equal((await post(admin,{...change,...invalid})).status,'gagal');
  }
  await assert.rejects(asUser(admin,null,"select * from sla_update_profile_work_roles($1,'tech',true,'{}')",[ids.admin]),/permission denied/);
  await assert.rejects(asUser(raha,null,"select sla_set_work_roles('tech2',true)"),/Admin Kendari|di luar hak akses/);
  await assert.rejects(asUser(admin,null,"select sla_set_work_roles('manager',true)"),/Teknisi atau Sales|di luar hak akses/);
  await assert.rejects(asUser(admin,null,"select sla_set_work_roles('admin',true)"),/di luar hak akses/);
  await db.exec("update users set account_sync_pending=true where username='tech'");
  await assert.rejects(asUser(admin,null,"select sla_set_work_roles('tech',true)"),/akun Teknisi atau Sales yang aktif/);
  await db.exec("update users set account_sync_pending=false where username='tech'");
  assert.equal((await context(before)).role,'teknisi');
  assert.equal((await post(admin,change)).peranGanda,true);
  await assert.rejects(context(before), /sesi sudah tidak aktif/);
  const read = async () => (await db.query("select username,role,gaji_pokok::int,target_sales_rp::int,email from users where auth_id=$1",[ids.tech])).rows;
  assert.deepEqual(await read(),[{username:'tech',role:'teknisi',gaji_pokok:2000000,target_sales_rp:35000000,email:profil.email}]);
  await db.exec("update users set role='teknisi' where username='tech'");
  await assert.rejects(db.exec("update users set role='admin' where username='tech'"),/Lepas peran Sales/);
  const sales = await newSession(ids.tech), tech = await newSession(ids.tech);
  const login = await post(sales,{action:'validateSession',workRoles:true});
  assert.equal(login.user.PerluPilihPeran,true);
  assert.equal(login.user.PeranUtama,'teknisi');
  await assert.rejects(context(sales,'admin'),/tidak tersedia/);
  assert.equal((await post(sales,{action:'selectWorkRole',role:'sales'})).user.Role,'sales');
  assert.equal((await context(tech,'teknisi')).role,'teknisi');
  assert.equal((await asUser(admin,null,"select * from sla_work_role_roster() where username='tech'")).rowCount,1);
  assert.ok((await asUser(sales,'/prospek','select * from prospek')).rowCount > 0);
  assert.equal((await asUser(tech,'/prospek','select * from prospek')).rowCount,0);
  assert.equal((await asUser(sales,'/tiket',"update tiket set keterangan='sales' where id_tiket='TKT-1'")).affectedRows,0);
  await db.query("insert into sla_account_private.kepala_teknisi values ('Kendari',$1)",[ids.tech]);
  for (const [session,allowed] of [[sales,false],[tech,true]]) {
    assert.equal((await asUser(session,null,'select sla_account_private.is_kepala_teknisi() ok')).rows[0].ok,allowed);
  }
  await assert.rejects(asUser(sales, '/tiket', `insert into tiket(id_tiket,cabang,status,teknisi)
    values('TKT-990','Kendari','Menunggu','Belum Ditugaskan')`), /row-level security/);
  const target = () => asUser(admin,null,'select sla_sales_private.save_target($1) item',[JSON.stringify({
    username:'tech',cabang:'Kendari',periode:'2026-12',omzet:50000000,konversi:10,followup_harian:3,bukti_wajib:true
  })]);
  assert.equal((await target()).rows[0].item.username,'tech');
  await db.exec("insert into tiket(id_tiket,cabang,status,jenis_pekerjaan) values('TKT-DUAL-CLAIM','Kendari','Menunggu','Servis')");
  await db.transaction(async tx => {
    await tx.exec(`set local role service_role; set local request.jwt.claim.role='service_role';
      set local request.headers='{"x-sla-claims-runtime":"supabase-edge"}'`);
    assert.equal((await tx.query("select sla_has_sales_role('tech') ok")).rows[0].ok,true);
    await tx.query("select sla_ajukan_klaim_sales('tech','TKT-DUAL-CLAIM','Kendari','Uji','data:image/png;base64,QQ==')");
    await tx.query("select sla_respon_klaim_sales('admin','TKT-DUAL-CLAIM','Kendari','Diterima','')");
  });
  assert.equal((await post(admin,{...change,peranGanda:false})).peranGanda,false);
  for (const s of [tech,sales]) await assert.rejects(context(s), /sesi sudah tidak aktif/);
  assert.equal((await context(await newSession(ids.tech))).role,'teknisi');
  assert.equal((await asService("select sla_has_sales_role('tech') ok")).rows[0].ok,false);
  await assert.rejects(target(),/Sales tidak aktif/);
  assert.equal((await read())[0].role,'teknisi');
});

test('Kepala Teknisi creates Kendari tickets directly without approval or sales privileges', async () => {
  const { db, ids } = fixture;
  assert.equal((await db.query(`select to_regprocedure('public.sla_pengajuan_tiket(uuid,text,text,uuid,jsonb)') fn`)).rows[0].fn, null);
  assert.equal((await db.query("select to_regprocedure('public.sla_pengajuan_tiket_banyak(uuid,text,uuid,jsonb)') fn")).rows[0].fn, null);
  assert.equal((await db.query("select has_table_privilege('service_role','sla_account_private.pengajuan_tiket_kelompok','INSERT') ok")).rows[0].ok, false);
  assert.deepEqual((await db.query(`select state from sla_ops_outbox where event_key like 'pengajuan-tiket:%:lama' order by event_key`))
    .rows.map(row => row.state), ['obsolete', 'pending']);
  await db.query("insert into sla_account_private.kepala_teknisi values ('Kendari',$1) on conflict do nothing", [ids.tech]);
  const head = await newSession(ids.tech);
  const save = (branch, status, latitude = null) => asUser(head, '/tiket', `
    insert into tiket(id_tiket,cabang,teknisi,status,jenis_pekerjaan,lokasi_pemasangan_latitude,lokasi_pemasangan_longitude)
    values('TKT-991',$1,'Belum Ditugaskan',$2,'Pemasangan',$3,$4) returning id_tiket,status,teknisi`,
    [branch, status, latitude, latitude === null ? null : 122.5]);
  await assert.rejects(save('Raha','Menunggu'), /row-level security/);
  await assert.rejects(save('Kendari','Selesai'), /row-level security/);
  assert.deepEqual((await save('Kendari','Menunggu',-4.01)).rows[0],
    {id_tiket:'TKT-991',status:'Menunggu',teknisi:'Belum Ditugaskan'});
  assert.equal((await asUser(head,'/tiket',"update tiket set jenis_pekerjaan='Ubah' where id_tiket='TKT-991'")).affectedRows,0);
  assert.equal((await asUser(head,'/tiket',"delete from tiket where id_tiket='TKT-991'")).affectedRows,0);
  await assert.rejects(asUser(head, '/penjualan', "insert into penjualan(id_penjualan,cabang) values('SLS-991','Kendari')"), /row-level security/);
  await db.exec("update users set no_wa='628000000001' where username='tech'");
  await asUser(head, '/tiket', `insert into tiket(id_tiket,cabang,teknisi,status,jenis_layanan,jenis_pekerjaan,no_wa_klien)
    values('TKT-992','Kendari','Teknisi A','Menunggu','perbaikan','Servis','628000000002') returning id_tiket`);
  assert.deepEqual((await db.query(`select kind,phone from sla_ops_outbox
    where message like '%TKT-992%' and state='pending' and actor='tech' order by phone`)).rows,
    [{kind:'kepala_teknisi_penugasan',phone:'628000000001'}, {kind:'client_notification',phone:'628000000002'}]);
  assert.deepEqual((await db.query('select nama_pengaju,status from sla_account_private.pengajuan_tiket')).rows,
    [{nama_pengaju:'Pengaju lama', status:'Menunggu'}]);
});

test('Kendari intake queues the same technician and client messages for Admin and Kepala Teknisi', async () => {
  const { db, ids } = fixture;
  await db.query("insert into sla_account_private.kepala_teknisi values ('Kendari',$1) on conflict do nothing", [ids.tech]);
  await db.exec(`
    update users set no_wa='08000000001' where username='tech';
    update users set no_wa='08000000009' where username='admin';
    update users set no_wa='08000000008',cabang='Raha',hak_akses_cabang='Raha' where username='tech2';
    insert into users(username,username_login,auth_id,role,nama_asli,cabang,hak_akses_cabang,no_wa)
      values('tech-qa','tech-qa',gen_random_uuid(),'teknisi','Teknisi QA','Kendari','Kendari','08000000003');`);
  const [admin,head,other,manager] = await Promise.all([ids.admin,ids.tech,ids.tech2,ids.manager].map(newSession));
  const templates = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(root,'ticket-admin-whatsapp.js'),'utf8'), templates);
  const save = (user, id, {technicians = 'Teknisi A, Teknisi QA, Teknisi A', client = '+62 800-0000-002',
    service = 'instalasi', work = 'Pasang jaringan', accessories = ['Tas', 'Kabel'],
    appointment = '2027-01-05T05:30:00Z', branch = 'Kendari', legacy = false} = {}) => {
    const table = legacy ? 'tiket' : 'sla_input_tiket_kendari';
    return asUser(user, '/'+table, `insert into ${table}(id_tiket,cabang,status,teknisi,no_wa_klien,
      klien_lokasi,jenis_layanan,jenis_pekerjaan,kelengkapan,merk_mesin,serial_number,jadwal_klien,
      sales,target_sla_jam,target_sla_respon_jam)
      values($1,$2,'Menunggu',$3,$4,'Kantor QA',$5,$6,$7,'Mesin  QA',$8,$9,'Sales Uji','24',1.50)
      returning to_jsonb(${table}.*) ticket`,[id,branch,technicians,client,service,work,accessories,'SN-'+id,appointment]);
  };
  const messages = async id => (await db.query(`select actor,phone,kind,message,guard from sla_ops_outbox
    where strpos(message,$1)>0 and state='pending' order by phone`,[id])).rows;
  const contact = {nama:'Teknisi A',nomor:'628000000001'};
  for (const [user,actor,start] of [[admin,'admin',5100],[head,'tech',5200]]) {
    for (const [i,inputs] of [{},{service:'perbaikan',work:'Mati total\n#Kelengkapan: Adaptor',accessories:null,appointment:null}].entries()) {
      const id = 'TKT-'+(start+i);
      const ticket = (await save(user,id,inputs)).rows[0].ticket;
      const queued = await messages(id);
      assert.deepEqual(queued.map(m=>[m.actor,m.phone,m.kind]), [
        [actor,'628000000001','kepala_teknisi_penugasan'], [actor,'628000000002','client_notification'],
        [actor,'628000000003','kepala_teknisi_penugasan']
      ]);
      // Compare with the former Admin text, including the separate accessories field.
      if (ticket.kelengkapan) ticket.jenis_pekerjaan += '\n#Kelengkapan: '+ticket.kelengkapan.join(', ');
      assert.equal(queued[0].message, templates.pesanWAPenugasanTiket_(ticket));
      assert.equal(queued[2].message, queued[0].message);
      assert.equal(queued[1].message, templates.pesanWAPendaftaranTiket_(ticket,contact));
      assert.deepEqual(queued[1].guard, {table:'tiket',id,expected:{no_wa_klien:ticket.no_wa_klien}});
      assert.doesNotMatch(queued[1].message,/Sales Uji|Target respons|Janji klien|Kantor QA/);
      assert.doesNotMatch(queued[0].message,/wa\.me|\?track=/);
    }
    const unassigned = 'TKT-'+(start+2);
    await save(user,unassigned,{technicians:'Belum Ditugaskan'});
    assert.deepEqual((await messages(unassigned)).map(m=>m.phone), ['628000000002']);
    const internal = 'TKT-'+(start+3);
    await save(user,internal,{technicians:'Teknisi A, Teknisi B, Admin',client:'-'});
    assert.deepEqual((await messages(internal)).map(m=>m.phone), ['628000000001']);
  }
  await save(admin,'TKT-5300',{legacy:true});
  assert.deepEqual(await messages('TKT-5300'),[]); // existing Admin tabs still relay
  await assert.rejects(save(head,'TKT-5301',{branch:'Raha'}), /row-level security|check option/);
  await assert.rejects(save(other,'TKT-5302'), /row-level security|check option/);
  await assert.rejects(save(manager,'TKT-5303'), /row-level security|check option/);
  await assert.rejects(asUser(admin,'/sla_input_tiket_kendari', "delete from sla_input_tiket_kendari where id_tiket='TKT-5100'"), /permission denied/);
  await save(head,'TKT-5304',{work:'Uji '.repeat(1800)});
  const long = await messages('TKT-5304');
  assert.equal(long.length,3);
  assert.ok(long.every(m=>Array.from(m.message).length===6000));
  assert.match(long[1].message,/\?track=TKT-5304[\s\S]*https:\/\/wa.me\/628000000001$/);
  assert.match(long[0].message,/Target pengerjaan[\s\S]*https:\/\/aplikasisla.vercel.app\/$/);

  const request = crypto.randomUUID();
  for (let i=0; i<2; i++) {
    await asService(`select sla_account_private.kepala_notif_penugasan(t,'Teknisi A',$1,'tech')
      from tiket t where id_tiket='TKT-5100'`,[request]);
  }
  const replacements = (await messages('TKT-5100')).filter(m=>m.message.includes('TUGAS PENGGANTI'));
  assert.deepEqual(replacements.map(m=>m.phone),['628000000003']);
});

test('Mobile Edit Profil checks, saves and removes the second role through the profile service', {skip: process.env.SLA_BROWSER_TESTS !== '1'}, async () => {
  const { chromium } = require('playwright');
  const browser = await chromium.launch({channel:'chrome',headless:true});
  const profile = edgeProfile(), admin = await newSession(fixture.ids.admin);
  const calls = [], errors = [];
  try {
    const page = await browser.newPage({viewport:{width:390,height:900},serviceWorkers:'block'});
    page.setDefaultTimeout(8000);
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',async route=>{
      const req=route.request(), url=new URL(req.url()), file=url.pathname.slice(1);
      const headers={'Access-Control-Allow-Origin':appOrigin,'Access-Control-Allow-Methods':'POST,OPTIONS',
        'Access-Control-Allow-Headers':'apikey,authorization,content-type'};
      if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
      if(url.origin===appOrigin){
        if(!file)return route.fulfill({path:path.join(root,'index.html')});
        if(/^(?:fonts\/)?[\w.-]+\.(js|css|json|webp|png|ttf)$/.test(file)&&fs.existsSync(path.join(root,file)))
          return route.fulfill({path:path.join(root,file)});
      }
      if(file==='functions/v1/sla-profile'){
        const body=req.postDataJSON();
        calls.push(body);
        const response=await profile(new Request(req.url(),{method:'POST',headers:{authorization:req.headers().authorization,origin:appOrigin},body:req.postData()}));
        return route.fulfill({json:await response.json(),headers,status:response.status});
      }
      if(file==='rest/v1/rpc/sla_assert_account_session')return route.fulfill({json:true,headers});
      return route.fulfill({body:'',headers,contentType:'application/javascript'});
    });
    await page.exposeFunction('loadProfiles',async()=>{
      const rows=await asUser(admin,'/rpc/sla_work_role_roster',`
        select u.*, r.username is not null as dual from users u left join sla_work_role_roster() r using(username)
        where u.username in ('admin','tech','juna','logistik')`);
      return rows.rows.map(u=>({Username:u.username,Role:u.role,'Nama Asli':u.nama_asli,Email:u.email||'fixture@example.test',
        'No WA':u.no_wa||'081234567890','Target Sales (Rp)':u.target_sales_rp,'Gaji Pokok':u.gaji_pokok,
        Hak_Akses_Cabang:u.hak_akses_cabang,PeranGanda:u.dual,'Akun Aktif':u.account_active}));
    });
    await page.goto(appOrigin,{waitUntil:'load'});
    await page.evaluate(async token=>{
      penggunaAktif={Username:'admin',Role:'admin',Hak_Akses_Cabang:'Kendari',SessionToken:token};
      cabangAktif='Kendari'; currentTabId='user';
      pastikanTokenSupabaseAktif_=async()=>token;
      muatGajiManajemen_=async()=>{};
      ambilSemuaData=async()=>{globalUsers=await window.loadProfiles();renderTabelUser();renderDynamicInputs();};
      showToast=(message,type)=>{window.notice={message,type};};
      document.getElementById('login-wrapper').style.display='none';
      document.getElementById('app-wrapper').style.display='block';
      document.querySelectorAll('.tab-page').forEach(el=>el.style.display='none');
      document.getElementById('page-user').style.display='block';
      batalEditUser();
      await ambilSemuaData();
    },admin.token);
    const second=page.locator('#new-dual-role'),primary=page.locator('#new-role');
    const edit=async name=>page.locator('#tabel-user-body tr').filter({has:page.getByText(name,{exact:true}).first()}).getByRole('button',{name:'Edit',exact:true}).click();
    const save=async()=>{
      await page.locator('#btn-tambah-user').click();
      await page.waitForFunction(()=>!document.getElementById('btn-tambah-user').disabled);
      assert.equal((await page.evaluate(()=>window.notice)).type,'success');
    };
    assert.equal(await second.isVisible(),false);
    await edit('logistik');
    assert.equal(await second.isVisible(),false);
    await edit('juna');
    assert.ok(await page.getByLabel('Rangkap sebagai Teknisi').isVisible());
    await second.check();
    await page.locator('#btn-batal-edit-user').click();
    assert.equal(await second.isVisible(),false);
    assert.equal(await primary.isDisabled(),false);
    await edit('tech');
    assert.ok(await page.getByLabel('Rangkap sebagai Sales').isVisible());
    assert.equal(await primary.inputValue(),'teknisi');
    assert.equal(await second.isChecked(),false);
    assert.equal(await page.locator('#new-target-sales').isVisible(),false);
    await second.check();
    assert.equal(await primary.isDisabled(),true);
    await page.locator('#new-target-sales').fill('40000000');
    const area=await page.locator('#peran-tambahan-user').boundingBox();
    assert.ok(area.x>=0&&area.x+area.width<=390);
    if (process.env.SLA_ROLE_SCREENSHOT) await page.locator('#role-wrapper').screenshot({path:process.env.SLA_ROLE_SCREENSHOT});
    await save();
    assert.equal(calls[0].profil.role,'teknisi');
    assert.equal(calls[0].peranGanda,true);
    assert.equal(calls[0].profil.target_sales_rp,40000000);
    assert.match(await page.locator('#tabel-user-body').innerText(),/Teknisi \/ Sales/);
    for (const id of ['sales-group','prospek-sales-group','teknisi-group'])
      assert.equal(await page.locator('#'+id+' input[value="Teknisi A"]').count(),1);
    await edit('tech');
    assert.ok(await second.isChecked());
    await second.uncheck();
    await save();
    assert.equal(calls[1].peranGanda,false);
    assert.equal(await page.locator('#sales-group input[value="Teknisi A"]').count(),0);
    assert.equal(await page.locator('#teknisi-group input[value="Teknisi A"]').count(),1);
    await edit('juna');
    await second.check();
    await save();
    assert.equal(calls[2].profil.role,'sales');
    assert.equal(calls[2].peranGanda,true);
    assert.match(await page.locator('#tabel-user-body').innerText(),/Sales \/ Teknisi/);
    await edit('juna');
    assert.ok(await second.isChecked());
    await second.uncheck();
    assert.ok(await page.locator('#new-target-sales').isVisible());
    await save();
    assert.equal(calls[3].peranGanda,false);
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
});

test('Local browser signs in as Juna Sales, logs out, then signs in as Juna Teknisi', {skip: process.env.SLA_BROWSER_TESTS !== '1'}, async () => {
  const admin = await newSession(fixture.ids.admin);
  await asUser(admin,'/rpc/sla_set_work_roles','select sla_set_work_roles($1,true)',['juna']);
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  const profile = edgeProfile();
  const cors = {'Access-Control-Allow-Origin':appOrigin,'Access-Control-Allow-Methods':'GET,POST,PATCH,OPTIONS',
    'Access-Control-Allow-Headers':'authorization,apikey,content-type,prefer'};
  let lastSession;
  const selected = [], errors = [];

  try {
    const page = await browser.newPage({ viewport:{width:390,height:900}, serviceWorkers:'block' });
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(12000);
    await page.route('**/*', async requestRoute => {
      const request = requestRoute.request();
      const url = new URL(request.url());
      const endpoint = url.pathname;
      const method = request.method();
      const token = request.headers().authorization?.replace(/^Bearer /, '');
      const session = sessionMap.get(token);
      const json = (value, status = 200) => requestRoute.fulfill({ json:value, status, headers:cors });

      if (method === 'OPTIONS') return requestRoute.fulfill({ status:204, headers:cors });
      if (url.origin === appOrigin) {
        if (endpoint === '/') return requestRoute.fulfill({ path:path.join(release || root,'index.html') });
        const file = endpoint.slice(1);
        if (/^(?:fonts\/)?[\w.-]+\.(js|css|json|png|ttf)$/.test(file) && fs.existsSync(path.join(root,file))) {
          const staged = release && path.join(release,file);
          return requestRoute.fulfill({ path:staged && fs.existsSync(staged) ? staged : path.join(root,file) });
        }
      }
      if (endpoint === '/auth/v1/token' && url.searchParams.get('grant_type') === 'password') {
        const login = request.postDataJSON();
        assert.deepEqual(login,{email:'juna@alfacom.local',password:'juna-fixture-only'});
        lastSession = await newSession(juna);
        return json({ access_token:lastSession.token, refresh_token:'fixture-refresh',
          expires_at:lastSession.claims.exp, user:{id:juna,email:login.email} });
      }
      if (endpoint === '/auth/v1/logout' && session) {
        await fixture.db.query('delete from auth.sessions where id=$1',[session.id]);
        return requestRoute.fulfill({ status:204, headers:cors });
      }
      if (endpoint === '/functions/v1/sla-profile') {
        const body = request.postDataJSON();
        const response = await profile(new Request(apiOrigin+endpoint, {
          method:'POST', headers:{authorization:'Bearer '+token, origin:appOrigin}, body:JSON.stringify(body)
        }));
        const result = await response.json();
        if (body.action === 'selectWorkRole' && result.status === 'sukses') selected.push(result.user.Role);
        return json(result,response.status);
      }
      if (endpoint === '/rest/v1/rpc/sla_assert_account_session' && session) {
        try {
          await asUser(session,'/rpc/sla_assert_account_session','select sla_assert_account_session()');
          return json(true);
        } catch { return json({},401); }
      }
      if (['/rest/v1/rpc/sla_workspace_completed_ticket_totals', '/rest/v1/rpc/sla_workspace_technician_performance'].includes(endpoint) && session) {
        try {
          const { p_cabang } = request.postDataJSON();
          const name = endpoint.split('/').at(-1);
          const result = await asUser(session, '/rpc/' + name, `select ${name}($1) as report`, [p_cabang]);
          return json(result.rows[0].report);
        } catch (error) { return json({ message: error.message }, 403); }
      }
      const projections = {
        '/rest/v1/sla_tiket_workspace':'select * from tiket where cabang = $1 order by id_tiket',
        '/rest/v1/users':'select username,nama_asli,role,hak_akses_cabang,cabang,no_wa,account_active from users',
        '/rest/v1/penjualan':'select * from penjualan',
        '/rest/v1/sla_prospek_workspace':'select * from sla_prospek_workspace',
        '/rest/v1/garansi':'select * from garansi',
        '/rest/v1/rpc/sla_work_role_roster':'select * from sla_work_role_roster()'
      };
      if (session && projections[endpoint]) {
        try {
          const args = endpoint === '/rest/v1/sla_tiket_workspace'
            ? [url.searchParams.get('cabang') === 'eq.Raha' ? 'Raha' : 'Kendari'] : [];
          return json((await asUser(session,endpoint.slice('/rest/v1'.length),projections[endpoint],args)).rows);
        } catch (e) { return json({message:e.message},403); }
      }
      if (endpoint.startsWith('/rest/')) return json([]);
      if (endpoint.startsWith('/functions/')) return json({status:'sukses',rows:[],data:[]});
      return requestRoute.fulfill({ status:200, body:'', contentType:url.hostname==='fonts.googleapis.com'?'text/css':'application/javascript', headers:cors });
    });

    async function login(role) {
      await page.locator('#login-form').waitFor({state:'visible'});
      await page.locator('#username').fill('juna');
      await page.locator('#password').fill('juna-fixture-only');
      await page.locator('#login-form button[type="submit"]').click();
      await page.getByRole('heading',{name:'Pilih peran kerja'}).waitFor();
      assert.equal(await page.locator('#app-wrapper').isVisible(),false);
      assert.equal(await page.locator('#login-form').isVisible(),false);
      assert(await page.evaluate(()=>document.activeElement.id==='login-role-title'));
      await page.getByRole('button',{name:'Masuk sebagai '+role}).click();
      await page.locator('[data-lobby-menu="sla-kendari"]').click();
      await page.getByRole('heading',{name:'Dasbor SLA',exact:true}).waitFor();
      assert.match(await page.locator('#nama-login').innerText(),new RegExp('Juna.*'+role,'i'));
    }

    await page.goto(appOrigin,{waitUntil:'load'});
    await login('Sales');
    const salesSession = lastSession;
    assert(await page.locator('#nav-penjualan').isVisible());
    assert(await page.locator('#nav-prospek').isVisible());
    assert.equal(await page.locator('#nav-input').isVisible(),false);
    await page.locator('#nav-tiket').click();
    assert.equal(await page.getByRole('button',{name:'Update Status',exact:true}).count(),0);
    await page.getByRole('button',{name:'Kembali ke Lobi',exact:true}).click();
    await page.getByRole('button',{name:'SLA Raha',exact:true}).click();
    assert.match(await page.locator('#cabang-aktif-badge').innerText(),/Raha/);
    await page.locator('#nav-tiket').click();
    await page.getByRole('heading',{name:/TKT-R-JUNA/}).waitFor();
    assert(await page.locator('#nav-penjualan').isVisible());
    assert(await page.locator('#nav-prospek').isVisible());
    assert.equal(await page.getByRole('button',{name:'Update Status',exact:true}).count(),0);

    await page.getByRole('button',{name:'Keluar',exact:true}).click();
    await login('Teknisi');
    assert.notEqual(lastSession.id,salesSession.id);
    await assert.rejects(context(salesSession),/sesi sudah tidak aktif/);
    assert.equal(await page.locator('#nav-penjualan').isVisible(),false);
    assert.equal(await page.locator('#nav-prospek').isVisible(),false);
    assert.equal(await page.locator('#nav-input').isVisible(),false);
    await page.reload({waitUntil:'load'});
    assert.equal(await page.getByRole('button',{name:'SLA Raha',exact:true}).isEnabled(),false);
    await page.locator('[data-lobby-menu="sla-kendari"]').click();
    if (fs.readFileSync(path.join(release || root, 'index.html'), 'utf8').includes('sla_workspace_technician_performance')) {
      await page.getByRole('heading',{name:'Jumlah Tiket Selesai per Teknisi',exact:true}).waitFor();
      assert.equal(await page.locator('#dash-tek-content .dashboard-results--admin').count(),0);
    } else {
      await page.getByRole('heading',{name:'Performa Saya',exact:true}).waitFor();
    }
    assert.match(await page.locator('#nama-login').innerText(),/Juna.*Teknisi/i);
    assert.equal(await page.getByRole('heading',{name:'Pilih peran kerja'}).isVisible(),false);
    await page.locator('#nav-tiket').click();
    assert(await page.getByRole('button',{name:'Update Status',exact:true}).first().isVisible());
    assert.equal(await page.locator('#ticket-container [data-ticket-id="TKT-1"]').count(),0);
    assert.deepEqual(selected,['sales','teknisi']);
    assert.deepEqual(errors,[]);
  } finally {
    await browser.close();
  }
});

test('Mobile Kepala Teknisi opens only Input Tiket and saves directly after an admin used Penjualan Langsung',
  {skip: process.env.SLA_BROWSER_TESTS !== '1'}, async () => {
  const { chromium } = require('playwright');
  const browser = await chromium.launch({channel:'chrome', headless:true});
  const errors = [], requests = [];
  try {
    const page = await browser.newPage({viewport:{width:390,height:900}, serviceWorkers:'block'});
    page.setDefaultTimeout(6000);
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      const file = url.pathname.slice(1) || 'index.html';
      if (url.origin === appOrigin && /^(?:fonts\/)?[\w.-]+\.(html|js|css|json|webp|png|ttf|woff2)$/.test(file)) {
        return route.fulfill({path:path.join(release || root, file)});
      }
      if (url.pathname.startsWith('/functions/')) requests.push(url.pathname);
      return route.abort();
    });
    await page.goto(appOrigin);
    await page.evaluate(() => {
      cabangAktif = 'Kendari';
      penggunaAktif = {Role:'admin', Username:'admin', Hak_Akses_Cabang:'Kendari', 'Nama Asli':'Admin'};
      window.writes = [];
      window.relay = [];
      kirimNotifWAInternal = kirimNotifWAEksternal = async (...args) => {
        window.relay.push(args);
        return {terkirim:1,gagal:0};
      };
      window.head = true;
      callSupabase = async (endpoint, method, data) => {
        if (endpoint === 'rpc/sla_kepala_teknisi_context') return window.head;
        if (endpoint.startsWith('rpc/')) return [];
        if (method === 'POST') {
          window.writes.push({endpoint, data});
          return [data];
        }
        return endpoint.startsWith('sla_tiket_workspace?') ? window.writes.map(w => w.data) : [];
      };
      mulaiRealtimeSLA_ = async () => {};
      bukaAplikasiSLA();
    });
    const saveTicket = async () => {
      await page.locator('#input-sla-respon').fill('1');
      await page.locator('#input-sla').fill('24');
      await page.locator('#input-klien').fill('Klien uji Kendari');
      await page.locator('#input-wa-klien').fill('628000000002');
      await page.locator('.input-jenis-layanan-tiket').selectOption('instalasi');
      await page.locator('.input-pekerjaan-multi').fill('Pasang jaringan');
      await page.locator('.input-koordinat-pemasangan').fill('-4.01, 122.5');
      await page.locator('#btn-submit-edit').click();
      await page.locator('#page-tiket').waitFor();
    };
    await page.locator('#nav-input').click();
    await saveTicket();
    assert.deepEqual(await page.evaluate(() => window.writes.map(w => w.endpoint)), ['sla_input_tiket_kendari']);
    await page.evaluate(() => { window.writes = []; });
    await page.locator('#nav-input').click();
    await page.locator('#btn-input-sls').click();
    assert(await page.locator('#form-sls').isVisible());
    assert.equal(await page.locator('#pengajuan-tiket, #pt-form, #pt-detail').count(), 0);

    await page.evaluate(() => {
      penggunaAktif = {Role:'teknisi', Username:'tech', 'Nama Asli':'Teknisi A',
        Hak_Akses_Cabang:'Kendari'};
      bukaAplikasiSLA();
    });
    assert.equal(await page.locator('#nav-input').isVisible(),false);
    assert(await page.evaluate(() => ambilSemuaData(true)));
    assert.match(await page.locator('#nama-login').innerText(), /KEPALA TEKNISI/);
    await page.getByRole('button',{name:'Input Tiket',exact:true}).click();
    assert(await page.locator('#form-sla').isVisible());
    assert.equal(await page.locator('#btn-input-sls').isVisible(),false);
    assert.equal(await page.locator('#nav-penjualan').isVisible(),false);
    await page.evaluate(async () => {
      switchInputTab('sls');
      await submitData(new Event('submit'), 'sls');
    });
    assert.equal(await page.locator('#form-sls').isVisible(),false);
    await saveTicket();
    const writes = await page.evaluate(() => window.writes);
    assert.deepEqual(writes.map(w => w.endpoint), ['sla_input_tiket_kendari']);
    assert.deepEqual(await page.evaluate(() => window.relay), []);
    const ticket = writes[0].data;
    assert.deepEqual([ticket.cabang,ticket.status,ticket.jenis_pekerjaan,ticket.lokasi_pemasangan_latitude],
      ['Kendari','Menunggu','Pasang jaringan',-4.01]);
    await page.locator('#nav-input').click();
    await page.evaluate(() => { window.head = false; return ambilSemuaData(true); });
    assert.equal(await page.locator('#nav-input').isVisible(),false);
    assert(await page.locator('#page-tiket').isVisible());
    assert.deepEqual(requests, []);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
