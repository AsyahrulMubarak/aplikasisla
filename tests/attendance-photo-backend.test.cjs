const { attendanceFixture: fixture } = require('../maintenance/legacy/source.cjs');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict'),{test}=require('node:test');
const sourcePath=path.resolve(__dirname,'../maintenance/legacy/attendance.gs');
const source=fs.readFileSync(sourcePath,'utf8');
function harness(role='admin',name='Test'){
 const requests=[];const rows=[{id_absen:'a',nama_pegawai:'Test',waktu_absen:'2026-09-17T08:00:00+08:00',tipe_absen:'Masuk',bukti_foto:'https://example.test/in',lokasi_maps:'https://www.google.com/maps?q=-3.97,122.51'},{id_absen:'b',nama_pegawai:'Test',waktu_absen:'2026-09-17T12:00:00+08:00',tipe_absen:'Keluar',bukti_foto:'https://example.test/out',lokasi_maps:'-'},{id_absen:'c',nama_pegawai:'Other',waktu_absen:'2026-09-17T08:00:00+08:00',tipe_absen:'Masuk',bukti_foto:'https://example.test/other',lokasi_maps:'https://www.google.com/maps?q=-4,123'}];
 class FixedDate extends Date{constructor(...args){super(...(args.length?args:['2026-09-17T12:30:00+08:00']));}}
 const c=vm.createContext({fixture,Date:FixedDate,console,PropertiesService:{getScriptProperties:()=>({getProperty:()=> 'test-only'})},ContentService:{MimeType:{JSON:'json'},createTextOutput:text=>({setMimeType:()=>JSON.parse(text)})},Utilities:{formatDate(d,tz,format){const iso=new Date(new Date(d).getTime()+8*3600000).toISOString();return format==='HH:mm'?iso.slice(11,16):format==='dd MMM yyyy'?'17 Sep 2026':iso.slice(0,10);}}});
 vm.runInContext(source,c);c.verifikasiSessionToken_=()=>({username:'test',nama_asli:name,role,hak_akses_cabang:'Kendari',gaji_pokok:1500000});c.callSupabase_=(url)=>{requests.push(url);if(url.includes('/pengajuan_cuti?'))return [];if(url.includes('/absensi?')){assert.ok(url.includes('bukti_foto'));return url.includes('nama_pegawai=eq.')?rows.filter(r=>r.nama_pegawai===name):rows;}throw Error('unexpected request');};
 return {requests,run:action=>c.doPost({postData:{contents:JSON.stringify({action,periode:'2026-09',apiKey:fixture.apiKey,user:{}})}})};
}
test('Payroll receives photo and location columns without shifting existing columns',()=>{const h=harness();const r=h.run('getAbsen');assert.equal(r.status,'sukses');assert.deepEqual(Array.from(r.data[0]),['Waktu Absen','Nama Pegawai','Tipe Absen','Keterangan','Status Disiplin','Kembali Bekerja','Bukti Foto','Lokasi Maps']);assert.equal(r.data[1][6],'https://example.test/in');assert.equal(r.data[1][7],'https://www.google.com/maps?q=-3.97,122.51');assert.ok(h.requests.some(url=>url.includes('lokasi_maps')));});
test('Review groups all photos by employee; Kendari sales read only their own slip',()=>{const manager=harness().run('getTinjauanAbsen');assert.equal(manager.status,'sukses');assert.equal(manager.data.length,2);const testUser=manager.data.find(r=>r.nama==='Test');assert.deepEqual(Array.from(testUser.foto,r=>r.url),['https://example.test/in','https://example.test/out']);const h=harness('sales');const ownReview=h.run('getTinjauanAbsen');assert.equal(ownReview.status,'sukses');assert.equal(ownReview.data.length,1);assert.equal(ownReview.data[0].nama,'Test');const slip=h.run('getAbsen');assert.equal(slip.status,'sukses');assert.equal(slip.data.length,3);assert.ok(h.requests.some(url=>url.includes('/absensi?')&&url.includes('nama_pegawai=eq.Test')));assert.ok(slip.data.slice(1).every(row=>!String(row).includes('https://www.google.com/maps?q=-4,123')));});

test('Legacy attendance photo uploads use the private bucket and return a short-lived signed URL for selected rows',()=>{
 const actor='11111111-1111-4111-8111-111111111111';
 const image='22222222-2222-4222-8222-222222222222';
 const object='attendance/'+actor+'/'+image+'.png';
 const storage='/storage/v1/object/';
 const bucket='sla-attendance-private';
 const calls=[];
 const c=vm.createContext({fixture,
  PropertiesService:{getScriptProperties:()=>({getProperty:()=> 'sb_secret_fixture-only'})},
  Utilities:{getUuid:()=>image,base64Decode:()=>[1,2,3]},
  UrlFetchApp:{fetch(url,options){
   calls.push(new URL(url).pathname);
   assert.equal(options.headers.Authorization,undefined);
   if(options.method==='delete'){
    assert.deepEqual(JSON.parse(options.payload),{prefixes:[object]});
    return {getResponseCode:()=>200};
   }
   if(url.includes('/object/sign/')){
    assert.deepEqual(JSON.parse(options.payload),{expiresIn:3600,paths:[object]});
    return {getResponseCode:()=>200,getContentText:()=>JSON.stringify([{path:object,signedURL:'/object/sign/'+bucket+'/'+object+'?token=fixture'}])};
   }
   assert.equal(options.headers['x-upsert'],'false');
   return {getResponseCode:()=>200};
  }}
 });
 vm.runInContext(source,c);
 const input='data:image/png;base64,AQID';
 assert.throws(()=>c.unggahFotoBuktiAbsensi_(input,'other',actor),/Identitas foto bukti/);
 assert.throws(()=>c.unggahFotoBuktiAbsensi_('data:text/html;base64,AQID','attendance',actor),/Format foto/);
 assert.equal(calls.length,0);
 const reference=c.unggahFotoBuktiAbsensi_(input,'attendance',actor);
 assert.equal(reference,'storage:'+object);
 const resolved=c.tautanFotoBuktiAbsensi_([{bukti_foto:reference},{bukti_foto:'storage:../unrelated'}]);
 assert.equal(new URL(resolved[0].bukti_foto).pathname,storage+'sign/'+bucket+'/'+object);
 assert.equal(resolved[1].bukti_foto,'');
 assert.deepEqual(calls,[storage+bucket+'/'+object,storage+'sign/'+bucket]);
 c.bersihkanFotoBuktiDitolak_(reference,new Error('request timed out'));
 c.bersihkanFotoBuktiDitolak_(reference,{databaseHttpStatus:503});
 assert.equal(calls.length,2);
 c.bersihkanFotoBuktiDitolak_(reference,{databaseHttpStatus:409});
 assert.equal(calls[2],storage+bucket);
});

test('Legacy attendance checks the verified login, active account session and matching Auth ID',()=>{
 const actor='11111111-1111-4111-8111-111111111111';
 const selected={auth_id:actor,username_login:'test',username:'Test',role:'teknisi',account_active:true};
 const req={Username:'Test',SessionToken:'header.payload.signature',Role:'admin'};
 const response=(status,data)=>({getResponseCode:()=>status,getContentText:()=>JSON.stringify(data)});
 let profile=selected,sessionActive=false,profileReads=0,authReads=0;
 const c=vm.createContext({fixture,
  PropertiesService:{getScriptProperties:()=>({getProperty:()=> 'fixture-only'})},
  UrlFetchApp:{fetch(url,options){
   assert.equal(options.headers.Authorization,'Bearer header.payload.signature');
   if(url.endsWith('/auth/v1/user')){
    authReads++;
    return response(200,{id:actor,email:'test@alfacom.local'});
   }
   assert.ok(url.endsWith('/rpc/sla_assert_account_session'));
   return response(sessionActive?200:401,sessionActive);
  }}
 });
 vm.runInContext(source,c);
 c.callSupabase_=url=>{
  profileReads++;
  assert.ok(url.includes('/users?auth_id=eq.'+actor));
  return [profile];
 };
 assert.equal(c.verifikasiSessionToken_({...req,SessionToken:'old.signature'}),null);
 assert.equal(authReads,0);
 assert.equal(c.verifikasiSessionToken_(req),null);
 assert.equal(profileReads,0);
 sessionActive=true;
 assert.equal(c.verifikasiSessionToken_(req).role,'teknisi');
 profile={...selected,auth_id:'22222222-2222-4222-8222-222222222222'};
 assert.equal(c.verifikasiSessionToken_(req),null);
 profile={...selected,account_active:false};
 assert.equal(c.verifikasiSessionToken_(req),null);
});
