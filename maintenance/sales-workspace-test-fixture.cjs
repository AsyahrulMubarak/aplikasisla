const fs=require('node:fs'),path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const actors={admin:'11111111-1111-4111-8111-111111111111',sales:'22222222-2222-4222-8222-222222222222',other:'33333333-3333-4333-8333-333333333333',raha:'44444444-4444-4444-8444-444444444444'};
async function createSalesTestDatabase(){
 const db=new PGlite();await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
 create schema auth;create schema storage;create schema sla_account_private;
 create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
 create function auth.role() returns text language sql as $$select current_setting('request.jwt.claim.role',true)$$;
 create table public.users(username text primary key,auth_id uuid,role text,nama_asli text,hak_akses_cabang text,cabang text,account_active boolean default true,target_sales_rp numeric default 10);
 create function sla_account_private.allowed() returns boolean language sql security definer as $$select exists(select 1 from public.users where auth_id=auth.uid() and account_active)$$;
 create table public.prospek(id_prospek text primary key,cabang text,nama_calon_customer text,no_wa text,status_prospek text,sales_penanggung_jawab text,waktu_follow_up_terakhir timestamptz,riwayat_follow_up text,bukti_chat text,tanggal_input timestamptz default now(),kebutuhan text default 'SSD 512 GB',estimasi_rp numeric default 1500000);
 create table public.tiket(id_tiket text primary key,cabang text,status text,no_wa_klien text,sales text,klien_lokasi text,waktu_lapor timestamptz default now());
 create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
 create table storage.objects(bucket_id text,name text,unique(bucket_id,name));alter table storage.objects enable row level security;
 grant usage on schema auth,storage to authenticated;grant select on public.users,public.tiket to authenticated;grant select,update on public.prospek to authenticated;grant select,insert on storage.objects to authenticated;
 insert into users(username,auth_id,role,nama_asli,hak_akses_cabang,cabang) values('admin','${actors.admin}','admin','Admin','Kendari','Kendari'),('sales','${actors.sales}','sales','Sales A','Kendari','Kendari'),('other','${actors.other}','sales','Sales B','Kendari','Kendari'),('raha','${actors.raha}','admin_raha','Admin Raha','Raha','Raha');
 insert into prospek(id_prospek,cabang,nama_calon_customer,no_wa,status_prospek,sales_penanggung_jawab,bukti_chat) values('P-1','Kendari','Budi','081234567890','Tahap Penawaran','Sales A','ORIGINAL'),('P-2','Kendari','Maya','081234567891','Tahap Penawaran','Sales B','OTHER'),('P-R','Raha','Raha','081234567892','Tahap Penawaran','Raha Sales','RAHA');`);
 await db.exec(fs.readFileSync(path.join(__dirname,'../supabase/migrations/20261022034741_sales_targets_followups.sql'),'utf8'));
 const actor=async(id,role='authenticated')=>{await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claim.role',$2,false)",[id,role]);await db.exec('set role '+role);};
 return {db,actor,actors};
}
module.exports={createSalesTestDatabase,actors};
