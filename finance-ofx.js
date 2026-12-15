'use strict';

(() => {
  const maxBytes=512*1024;
  const maxRows=2500;
  const namePattern=/^((?!0000)\d{4})_(0[1-9]|1[0-2])_(cc|elo|visa)\.ofx$/i;
  const hashPattern=/^[a-f0-9]{64}$/;
  const fail=(code,status=400)=>Object.assign(new Error(code),{status});
  const invalid=()=>fail('finance_invalid_ofx');

  function statementInfo(name){
    const match=typeof name==='string'&&name.match(namePattern);
    if(!match)throw fail('finance_invalid_filename');
    const [,year,month,origin]=match;
    return {type:origin.toLowerCase()==='cc'?'cc':origin.toUpperCase(),period:year+'-'+month+'-01'};
  }

  function field(text,tag){
    return (text.match(new RegExp('<'+tag+'>\\s*([^<\\r\\n]*)','i'))?.[1]||'').trim();
  }

  function oneBlock(text,tag){
    const blocks=[...text.matchAll(new RegExp('<'+tag+'>([\\s\\S]*?)</'+tag+'>','gi'))];
    if(blocks.length!==1)throw invalid();
    return blocks[0][1];
  }

  function date(value){
    if(!/^\d{8}(?:\d{6}(?:\.\d+)?(?:\[[^\]\r\n]+\])?)?$/.test(value)||value.startsWith('0000'))throw invalid();
    const day=value.slice(0,4)+'-'+value.slice(4,6)+'-'+value.slice(6,8);
    if(!validDay(day))throw invalid();
    return day;
  }

  function validDay(day){
    if(typeof day!=='string'||!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(day))return false;
    const parsed=new Date(day+'T00:00:00Z');
    return Number.isFinite(+parsed)&&parsed.toISOString().slice(0,10)===day;
  }

  function cents(value){
    if(!/^-?\d{1,10}(?:\.\d{1,2})?$/.test(value))throw invalid();
    const [units,fraction='']=value.replace(/^-/,'').split('.');
    return (Number(units)*100+Number(fraction.padEnd(2,'0')))*(value.startsWith('-')?-1:1);
  }

  const words=text=>text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase()
    .replace(/[^A-Z0-9]+/g,' ').trim();

  async function parseFinanceOfx(name,bytes){
    const {type,period}=statementInfo(name);
    if(!bytes.length||bytes.length>maxBytes)throw fail('finance_ofx_size',413);
    const document=new TextDecoder('windows-1252').decode(bytes);
    const header=document.split(/<OFX>/i,1)[0];
    if(!/^\s*OFXHEADER:100\s/im.test(header)||!/^DATA:OFXSGML\s/im.test(header)
      ||!/^CHARSET:1252\s/im.test(header))throw invalid();
    if(!/^\s*<\/OFX>\s*$/i.test(document.slice(document.toUpperCase().lastIndexOf('</OFX>'))))throw invalid();
    if([...document.matchAll(/<STATUS>([\s\S]*?)<\/STATUS>/gi)].some(([,status])=>field(status,'CODE')!=='0'))throw invalid();
    const statement=oneBlock(document,type==='cc'?'STMTRS':'CCSTMTRS');
    if(field(statement,'CURDEF')!=='BRL')throw invalid();
    const account=oneBlock(statement,type==='cc'?'BANKACCTFROM':'CCACCTFROM');
    const accountId=field(account,'ACCTID'),bankId=field(account,'BANKID'),branch=field(account,'BRANCHID');
    const institution=field(document,'FID')||bankId||field(document,'ORG');
    if(!accountId||!institution||[accountId,bankId,branch,institution].some(value=>value.length>255))throw invalid();
    const list=oneBlock(statement,'BANKTRANLIST');
    const start=date(field(list,'DTSTART')),end=date(field(list,'DTEND'));
    if(start>end)throw invalid();
    const entries=[...list.matchAll(/<STMTTRN>([\s\S]*?)<\/STMTTRN>/gi)];
    if(entries.length!==(list.match(/<STMTTRN>/gi)||[]).length
      ||entries.length!==(list.match(/<\/STMTTRN>/gi)||[]).length||entries.length>maxRows)throw invalid();
    const ids=new Set();
    const rows=entries.map(([,entry])=>{
      const fitid=field(entry,'FITID'),day=date(field(entry,'DTPOSTED'));
      const value=cents(field(entry,'TRNAMT')),memo=field(entry,'MEMO')||field(entry,'NAME');
      const bankType=field(entry,'TRNTYPE');
      if(!fitid||fitid.length>255||ids.has(fitid)||!memo||memo.length>500||!bankType||bankType.length>32)throw invalid();
      if(day<start||day>end||(type==='cc'&&day.slice(0,7)!==period.slice(0,7)))throw fail('finance_ofx_period');
      ids.add(fitid);
      return {fitid,day,value,memo,bankType};
    });
    const ledger=type==='cc'?null:oneBlock(statement,'LEDGERBAL');
    const billed=ledger===null?null:cents(field(ledger,'BALAMT'));
    const encoder=new TextEncoder();
    const digest=async value=>{
      const hash=await crypto.subtle.digest('SHA-256',encoder.encode(JSON.stringify(value)));
      return Array.from(new Uint8Array(hash),byte=>byte.toString(16).padStart(2,'0')).join('');
    };
    const source=await digest([institution,bankId,branch,accountId,type]);
    return {
      source,billed,
      rows:await Promise.all(rows.map(async({fitid,...row})=>({...row,fitid:await digest([source,fitid])})))
    };
  }

  const validAmount=value=>Number.isSafeInteger(value)&&Math.abs(value)<=999999999999;
  const validHash=value=>typeof value==='string'&&hashPattern.test(value);

  function normalizeFinanceImport(name,source,billed,rows){
    const {type,period}=statementInfo(name);
    if(!validHash(source)||!Array.isArray(rows)||rows.length>maxRows
      ||(type==='cc'?billed!==null:!validAmount(billed)))throw invalid();
    const ids=new Set();
    const normalizedRows=rows.map(row=>{
      if(!row||typeof row!=='object'||Object.keys(row).length!==5)throw invalid();
      const {fitid,day,value,memo,bankType}=row;
      if(!validHash(fitid)||ids.has(fitid)||!validDay(day)||!validAmount(value)
        ||typeof memo!=='string'||!memo.trim()||memo.length>500||/[\x00-\x1F\x7F]/.test(memo)
        ||typeof bankType!=='string'||!/^[A-Z_]{1,32}$/i.test(bankType))throw invalid();
      if(type==='cc'&&day.slice(0,7)!==period.slice(0,7))throw fail('finance_ofx_period');
      const normalized=words(memo);
      const cardPayment=type==='cc'&&value<0
        ?normalized.match(/^(?:PAGTO|PAGAMENTO) CARTAO CREDITO (ELO|VISA)\b/)?.[1]||null:null;
      const settlement=type!=='cc'&&value>0&&/^PGTO DEBITO CONTA\b/.test(normalized);
      ids.add(fitid);
      return {fitid,day,value,memo,bankType,cardPayment,settlement};
    });
    return {type,period,source,billed,rows:normalizedRows};
  }

  const api={parseFinanceOfx,normalizeFinanceImport,maxBytes,fail};
  if(typeof module==='object'&&module.exports)module.exports=api;
  else window.FarolFinanceOfx=api;
})();
