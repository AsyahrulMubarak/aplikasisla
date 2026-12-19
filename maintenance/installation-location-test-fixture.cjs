const fs=require('node:fs'),crypto=require('node:crypto'),{workflowFixture}=require('./ticket-workflow-test-fixture.cjs');
const sql=fs.readFileSync(__dirname+'/installation-location.sql','utf8');
async function locationFixture(){
 const f=await workflowFixture(),{db}=f;
 await db.exec(fs.readFileSync(__dirname+'/serial-number.sql','utf8'));
 await db.exec("insert into garansi(id_garansi,referensi_tiket_nota,tanggal_mulai,tanggal_habis,item_garansi,riwayat_klaim_item,cabang) values('GRS-LOKASI','TKT-1',now(),now()+interval '7 days','[{\"id\":\"jasa\",\"nama\":\"Garansi pekerjaan\",\"status\":\"Aktif\"}]','[]','Kendari')");
 const warrantyBefore=(await db.query('select * from garansi order by id_garansi')).rows;
 await db.exec("create view sla_tiket_workspace with(security_invoker=true) as select id_tiket,status,length(coalesce(tanda_tangan,''))>50 as has_tanda_tangan,serial_number,pemeriksaan_serial from tiket");
 const before=(await db.query('select jsonb_agg(to_jsonb(t) order by id_tiket) data from tiket t')).rows[0].data;
 await db.exec(sql);
 const after=(await db.query("select jsonb_agg(to_jsonb(t)-'lokasi_pemasangan_latitude'-'lokasi_pemasangan_longitude'-'verifikasi_lokasi_mulai' order by id_tiket) data from tiket t")).rows[0].data;
 const location=(meters=0)=>({latitude:meters/6371000*180/Math.PI,longitude:0,accuracy:5,capturedAt:new Date().toISOString()});
 const prepare=async(id='TKT-1')=>db.query("update tiket set status='Menunggu',lokasi_pemasangan_latitude=0,lokasi_pemasangan_longitude=0,verifikasi_lokasi_mulai=null where id_tiket=$1",[id]);
 const start=async({id='TKT-1',actor='tech',gps=location(),patch={status:'On Progress'},revision,requestId=crypto.randomUUID()}={})=>(await db.query('select sla_mulai_tiket_di_lokasi($1,$2,$3,$4,$5,$6) result',[f.ids[actor],id,revision??(await f.row(id)).versi_workflow,requestId,JSON.stringify(patch),JSON.stringify(gps)])).rows[0].result;
 const asUser=async(actor,query,values=[])=>{await db.exec("set role authenticated;set request.jwt.claim.role='authenticated'");await db.query("select set_config('request.jwt.claim.sub',$1,false)",[f.ids[actor]]);try{return await db.query(query,values);}finally{await db.exec("reset role;set request.jwt.claim.role='service_role'");}};
 return {...f,before,after,warrantyBefore,location,prepare,start,asUser};
}
module.exports={locationFixture,sql};
