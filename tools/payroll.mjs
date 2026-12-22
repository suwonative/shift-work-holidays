// Public sources only. Amounts in won, insurance rates in basis points.
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,unlinkSync} from 'node:fs';
import assert from 'node:assert/strict';
const data=JSON.parse(readFileSync('payroll.json','utf8'));
const today=new Date(Date.now()+9*3600000).toISOString().slice(0,10).replaceAll('-','');
const month=Number(today.slice(0,6));
function get(url,binary=false){
  return execFileSync('curl',['-fsSL','--proto','=https','--max-time','45','--retry','2',new URL(url).href],
    {encoding:binary?null:'utf8',maxBuffer:16000000});
}
function match(text,pattern){
  const m=text.match(pattern);
  assert(m,'Source layout changed: '+pattern);
  return m.slice(1);
}
function plain(html){return html.replace(/<[^>]*>/g,' ').replaceAll('&nbsp;',' ').replace(/\s+/g,' ')}
function law(name){
  const root='https://www.law.go.kr/LSW/';
  const page=get('https://www.law.go.kr/법령/'+name);
  const [seq]=match(page,/id="lsiSeq" value="(\d+)"/);
  const [id]=match(page,/id="lsId" name="lsId" value="(\d+)"/);
  const [date]=match(page,/name="efYd" value="(\d{8})"/);
  assert(date<=today);
  const doc=get(root+'lsInfoR.do?lsiSeq='+seq+'&lsId='+id+'&viewCls=lsInfoR&urlMode=lsInfoP&chrClsCd=010202&efYd='+date+'&ancYd=&ancNo=&nwJoYnInfo=N&efGubun=Y&vSct=*');
  return {doc,text:plain(doc),from:+date.slice(0,6)};
}
function change(list,from,values){
  const last=list.at(-1);
  if(JSON.stringify(last.slice(1))===JSON.stringify(values))return;
  assert(from>last[0] && from<=month && from>=202701,'Check effective date');
  list.push([from,...values]);
}
function pension(){
  const nps='https://www.nps.or.kr/pnsinfo/ntpsklg/';
  const table=plain(get(nps+'getOHAF0016M0.do?menuId=MN24001108'));
  const limits=plain(get(nps+'getOHAF0097M0.do'));
  const [y,lo,hi]=match(limits,/(\d{4})년 7월 기준 기준소득월액은 최저 (\d+)만\s*원에서 최고 (\d+)만\s*원/).map(Number);
  assert(y*100+7<=month && y>=2026 && lo>=20 && lo<100 && hi>400 && hi<2000);
  const rows=[...table.matchAll(/(20\d\d)\s+([\d.]+)%\s+([\d.]+)%\s+([\d.]+)%/g)];
  assert(rows.length>=8);
  const rates=new Map();
  for(const [,year,total,worker,boss] of rows){
    assert(+worker===+boss && +total===2*worker && +worker>=4 && +worker<=10);
    rates.set(+year,Math.round(worker*100));
  }
  for(const [year,rate] of rates){
    if(year<=2026)continue;
    const date=year*100+1;
    const prev=data.pension.filter(r=>r[0]<date).at(-1);
    const existing=data.pension.find(r=>r[0]===date);
    if(existing)assert.equal(existing[3],rate);
    else data.pension.push([date,prev[1],prev[2],rate]);
  }
  const july=y*100+7;
  if(!data.pension.some(r=>r[0]===july)){
    const prior=data.pension.filter(r=>r[0]<july).at(-1);
    data.pension.push([july,lo*10000,hi*10000,prior[3]]);
  }
  data.pension.sort((a,b)=>a[0]-b[0]);
  for(const row of data.pension)if(row[0]>=july){
    row[1]=lo*10000; row[2]=hi*10000;
  }
}
function health(){
  const h=law('국민건강보험법시행령'), c=law('노인장기요양보험법시행령');
  const rate=+match(h.text.replaceAll(' ',''),/직장가입자의보험료율및같은조제3항에따른지역가입자의보험료율은각각1만분의(\d+)/)[0];
  const care=+match(c.text.replaceAll(' ',''),/장기요양보험료율은100만분의([\d,]+)/)[0].replaceAll(',','');
  const ratio=Math.round(care*100/rate);
  assert(rate>=500 && rate<=1200 && ratio>=800 && ratio<=2500);
  const [,min,max,oldRate,oldRatio]=data.health.at(-1);
  const dates=[rate!==oldRate?h.from:0,ratio!==oldRatio?c.from:0].filter(Boolean);
  if(dates.length)assert(dates.every(d=>d===dates[0] && d%100===1),'Review health change date');
  change(data.health,dates[0],[min,max,rate,ratio]);
}
function employment(){
  const e=law('고용보험및산업재해보상보험의보험료징수등에관한법률시행령');
  const rate=+match(e.text,/제12조\(고용보험료율\).{0,1800}?실업급여의 보험료율:\s*1천분의 (\d+)/)[0]*5;
  assert(rate>=50 && rate<=200);
  change(data.employment,e.from,[rate]);
}
function tax(){
  const t=law('소득세법시행령');
  const [file]=match(t.doc,/\[별표 2\]\s*근로소득\s*간이세액표.{0,1000}?flSeq=(\d+)[^>]+>\s*<img alt="PDF파일 다운로드"/);
  const pdf=get('https://www.law.go.kr/LSW/flDownload.do?flSeq='+file,true);
  assert.equal(pdf.subarray(0,5).toString(),'%PDF-');
  const path='tax-'+file+'.pdf';
  writeFileSync(path,pdf,{flag:'wx'});
  let txt;
  try{txt=execFileSync('pdftotext',['-raw',path,'-'],{encoding:'utf8',timeout:30000}).replaceAll(',','')}
  finally{unlinkSync(path)}
  const amounts=[...txt.matchAll(/:\s*(\d{4,6})/g)].map(m=>+m[1]);
  assert(amounts.length>=3 && amounts[1]===amounts[2]);
  const more=+match(txt,/:\s*\d{4,6}\s*\+\s*2[\s\S]{0,85}?(\d{5,6})/)[0];
  const rows=[];
  console.log('Child credits',amounts.slice(0,3),more);
  const baseline=data.tax.at(-1)[4];
  for(const line of txt.split(/\r?\n/)){
    const nums=line.trim().replace(/[-−–]/g,' - ').trim().split(/\s+/).map(n=>n==='-'?0:+n);
    const index=rows.length;
    if(index>=baseline.length || nums[0]!==baseline[index][0])continue;
    if(nums[0]!==10000){
      if(nums.length!==13)console.log('Unexpected row',line.slice(0,140));
      assert.equal(nums.length,13);
      assert.equal(nums.splice(1,1)[0],baseline[index+1][0]);
    }
    assert(nums.length===12 && nums.every(v=>Number.isInteger(v)&&v>=0&&v<=nums[0]*500));
    rows.push(nums);
  }
  console.log('Validated rows',rows.length,rows.at(-1)?.[0]);
  assert(rows.length===647 && rows.at(-1)[1]>0);
  for(const n of ['31034600','13394600','7394600','6610600','1397000','25000'])assert(txt.slice(-1200).includes(n),'High income formula changed');
  const dates=[...t.text.matchAll(/별표 2의 개정규정은 (\d{4})년 (\d+)월 1일 이후 원천징수하는 경우/g)];
  const last=dates.at(-1);
  assert(last);
  change(data.tax,last[1]*100+Number(last[2]),[amounts[0],amounts[1],more,rows]);
}
for(const update of [pension,health,employment,tax]){
  const old=structuredClone(data[update.name]);
  try{update();console.log('Verified '+update.name)}
  catch(error){data[update.name]=old;console.error(update.name+': '+error.message);process.exitCode=1}
}
if(!process.exitCode)writeFileSync('payroll.json',JSON.stringify(data)+'\n');
