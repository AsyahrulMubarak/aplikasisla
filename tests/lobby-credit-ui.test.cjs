const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(process.env.SLA_LOBBY_CREDIT_SOURCE||__dirname+'/../lobby-credit.js','utf8');
class Node{constructor(tag='div'){this.tag=tag;this.children=[];this.style={};this.attrs={};this.hidden=false;this.textContent='';this.isConnected=true;}append(...children){this.children.push(...children);}replaceChildren(...children){this.children=children;}setAttribute(k,v){this.attrs[k]=v;}getAttribute(k){return this.attrs[k];}addEventListener(){}}
function harness(fetcher=async()=>Response.json({status:'sukses',period:'2026-11',rows:[]}),clock=Date,timers={setTimeout(){},clearTimeout(){}}){
 const fields=new Map(),get=id=>{if(!fields.has(id))fields.set(id,new Node());return fields.get(id);};get('main-lobby-wrapper').attrs['aria-hidden']='true';
 const c=vm.createContext({console,Intl,Date:clock,Number,String,Math,Error,JSON,AbortController,...timers,requestAnimationFrame:fn=>fn(),MutationObserver:class{observe(){}},
  penggunaAktif:{Username:'juna',Role:'sales',Hak_Akses_Cabang:'Kendari'},SUPABASE_URL:'https://db.test',SUPABASE_ANON_KEY:'public',pastikanTokenSupabaseAktif_:async()=>'test.jwt.token',fetch:fetcher,
  window:{addEventListener(){},open(){}},document:{hidden:false,getElementById:get,createElement:tag=>new Node(tag),addEventListener(){}}});
 vm.runInContext(source,c);return {c,get,api:c.window.SLACreditLobby};
}
const row={username:'juna',name:'Juna <script>',role:'sales',branch:'Kendari',programStart:'2026-11',programFinished:false,attendance:{late:1,leave:0,absent:0,lateLimit:3,absentLimit:2,eligible:true,potentialCredit:1},achievement:{achieved:125,target:500,percent:200/3,unit:'rupiah',official:true,potentialCredit:0,complete:true,sales:{revenue:125,revenueTarget:500,conversion:60,conversionTarget:60,countedFollowups:156,requiredFollowups:208,progress:{omzet:25,konversi:100,tindakLanjut:75}}}};
const walk=n=>[n,...n.children.filter(c=>c instanceof Node).flatMap(walk)];
test('October attendance explicitly starts November even with an older eligible payload',()=>{
 const h=harness();h.api.render({period:'2026-10',rows:[{...row,programStart:'2026-10',achievement:{...row.achievement,official:false}}]});
 const nodes=walk(h.get('lobby-credit-list')),attendance=nodes.find(n=>n.className==='credit-attendance');
 assert.ok(walk(attendance).some(n=>n.textContent==='Kredit kehadiran mulai November 2026'));
 assert.ok(!walk(attendance).some(n=>/potensi 1 kredit/.test(n.textContent)));
 assert.ok(walk(attendance).some(n=>n.textContent==='1 / 3'));assert.match(h.get('lobby-credit-status').textContent,/tidak menghasilkan kredit/);
});
test('attendance uses criterion cards, achievement starts at zero and displays actual earned progress safely',()=>{
 const h=harness();h.api.render({period:'2026-11',rows:[row]});const nodes=walk(h.get('lobby-credit-list'));
 assert.equal(nodes.filter(n=>n.attrs.role==='progressbar').length,1,'no attendance bar');
 assert.equal(nodes.find(n=>n.className==='credit-fill').style.width,(200/3)+'%');
 assert.ok(nodes.some(n=>n.textContent==='Rata-rata 3 target · masing-masing maks. 100%'));
 const criteria=nodes.filter(n=>n.className==='credit-sales-target');assert.equal(criteria.length,3);
 assert.deepEqual(criteria.map(n=>n.children[0].textContent),['Omzet','Konversi','Tindak lanjut']);
 assert.deepEqual(criteria.map(n=>n.children[1].textContent),['25%','100%','75%']);
 assert.ok(nodes.some(n=>n.textContent==='1 / 3'));assert.ok(nodes.some(n=>n.textContent==='0 / 2'));assert.ok(nodes.some(n=>n.textContent==='Juna <script>'));
 h.api.render({period:'2026-11',rows:[{...row,achievement:{...row.achievement,achieved:0,percent:0}}]});assert.equal(walk(h.get('lobby-credit-list')).find(n=>n.className==='credit-fill').style.width,'0%');
});

test('technician progress uses composite score and retains separate raw grade target',()=>{
 const h=harness();h.api.render({period:'2026-11',rows:[{...row,role:'teknisi',achievement:{...row.achievement,achieved:5,target:20,score:62.5,percent:62.5,unit:'skor',sales:null,contributions:{P:13.75},policy:{weights:{P:.55,K:.20,R:.1,T:.05,G:.05,U:.05}}}}]});
 const nodes=walk(h.get('lobby-credit-list'));assert.equal(nodes.find(n=>n.className==='credit-fill').style.width,'62.5%');
 assert.ok(nodes.some(n=>n.textContent==='62,5 / 100'));assert.ok(nodes.some(n=>n.textContent==='Total poin grade: 5 / 20 poin'));assert.equal(nodes.filter(n=>n.className==='credit-sales-target').length,0);
 assert.ok(nodes.some(n=>n.className==='credit-grade-total'&&n.textContent==='5'));
 assert.ok(nodes.some(n=>n.textContent==='Target 20 poin · sumbangan grade 13,75 / 55'));assert.ok(nodes.some(n=>n.textContent==='Grade 55% · Respons 10% · Pengerjaan 20% · Ketuntasan 5% · Garansi 5% · Stabilitas 5%'));
});
test('logout and account changes clear private cards and discard a late prior response',async()=>{
 let resolve,started;const ready=new Promise(r=>started=r);const h=harness(()=>{started();return new Promise(r=>resolve=r);});h.get('main-lobby-wrapper').attrs['aria-hidden']='false';h.get('main-lobby-wrapper').style.display='flex';
 const pending=h.api.refresh();await ready;
 h.c.penggunaAktif={Username:'ardan',Role:'sales',Hak_Akses_Cabang:'Raha'};h.api.clear();
 resolve(Response.json({status:'sukses',period:'2026-11',rows:[row]}));await pending;
 assert.equal(h.get('lobby-credit-list').children.length,0);assert.equal(h.get('lobby-credit-panel').hidden,true);
});

test('the visible lobby refreshes every five minutes, with no background requests and immediate manual refresh',async()=>{
 let now=8017,nextId=0;
 const clock=class extends Date{static now(){return now;}};
 const scheduled=new Map(),requests=[];
 const timers={
  setTimeout(fn,delay){const id=++nextId;scheduled.set(id,{fn,due:now+delay});return id;},
  clearTimeout(id){scheduled.delete(id);}
 };
 async function advance(ms){
  now+=ms;
  for(const [id,timer] of [...scheduled]){
   if(timer.due<=now){scheduled.delete(id);await timer.fn();}
  }
 }
 const h=harness(async()=>{requests.push(now);return Response.json({status:'sukses',period:'2026-11',rows:[]});},clock,timers);
 h.get('main-lobby-wrapper').attrs['aria-hidden']='false';
 await h.api.refresh();
 await advance(299999);
 await h.api.refresh();
 assert.deepEqual(requests,[8017]);
 await advance(1);
 await advance(300000);
 assert.deepEqual(requests,[8017,308017,608017]);
 await advance(1000);
 await h.api.refresh(true);
 assert.equal(requests.at(-1),609017);
 h.c.document.hidden=true;
 await advance(300000);
 assert.equal(requests.length,4);
 h.c.document.hidden=false;
 await h.api.refresh();
 assert.equal(requests.at(-1),909017);
 h.api.clear();
 await advance(300000);
 assert.equal(requests.length,5);
});
