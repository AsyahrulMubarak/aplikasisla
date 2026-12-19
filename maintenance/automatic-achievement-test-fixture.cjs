const fs=require('node:fs');
const {performanceFixture}=require('./performance-credit-test-fixture.cjs');
const migration=fs.readFileSync(__dirname+'/../supabase/migrations/20261023055018_automatic_achievement_admin_revision.sql','utf8');
async function automaticFixture(){
 const f=await performanceFixture();
 await f.db.exec('alter table users add column account_active boolean not null default true;alter table tiket add column konteks_pekerjaan jsonb');
 await f.db.exec(migration);
 const complete=async(id='TKT-1')=>f.db.query("update tiket set status='Selesai',waktu_selesai='2026-10-23T10:00:00+08:00',deskripsi_pekerjaan_ba='Diagnosis dan uji fungsi lengkap',nama_customer='PIC',tanda_tangan=repeat('x',100) where id_tiket=$1",[id]);
 const grade=async(value='B',actor='admin',id='TKT-1')=>f.act('proposeGrade',{grade:value,reason:'Diagnosis dan lingkup pekerjaan telah diperiksa'},actor,id);
 return {...f,complete,grade};
}
module.exports={automaticFixture,migration};
