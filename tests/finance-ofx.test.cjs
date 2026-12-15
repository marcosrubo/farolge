'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {parseFinanceOfx,normalizeFinanceImport}=require('../finance-ofx.js');
const {handleFinanceImport}=require('../server/finance-import.cjs');

function fixture({card=false,day='20261113',id='001',memo='Pagto cartão crédito - ELO NANQUIM',amount='-95.40'}={}){
  const account=card?'CCACCTFROM':'BANKACCTFROM';
  const statement=card?'CCSTMTRS':'STMTRS';
  return Buffer.from(`OFXHEADER:100\r\nDATA:OFXSGML\r\nVERSION:102\r\nCHARSET:1252\r\n\r\n<OFX><FID>1
<${statement}><CURDEF>BRL<${account}><ACCTID>\r\n0000\r\n</${account}>
<BANKTRANLIST><DTSTART>20261101<DTEND>20261130
<STMTTRN><DTPOSTED>${day}<TRNAMT>${amount}<TRNTYPE>OTHER<FITID>${id}<MEMO>${memo}</STMTTRN>
</BANKTRANLIST><LEDGERBAL><BALAMT>-95.40</LEDGERBAL></${statement}></OFX>`,'latin1');
}

test('OFX de conta corrente preserva data, descrição e centavos e identifica débito de fatura',async()=>{
  const name='2026_11_cc.ofx';
  const data=await parseFinanceOfx(name,fixture({day:'20261113120000[-3:BRT]'}));
  assert.match(data.source,/^[a-f0-9]{64}$/);
  assert.match(data.rows[0].fitid,/^[a-f0-9]{64}$/);
  const parsed=normalizeFinanceImport(name,data.source,data.billed,data.rows);
  assert.equal(parsed.period,'2026-11-01');
  assert.equal(parsed.billed,null);
  assert.deepEqual(parsed.rows,[{
    fitid:data.rows[0].fitid,day:'2026-11-13',value:-9540,memo:'Pagto cartão crédito - ELO NANQUIM',
    bankType:'OTHER',cardPayment:'ELO',settlement:false
  }]);
});

test('OFX de cartão mantém o mês da fatura separado do movimento e reconhece a liquidação',async()=>{
  const name='2026_12_ELO.ofx';
  const data=await parseFinanceOfx(name,fixture({card:true,memo:'PGTO DEBITO CONTA 123',amount:'95.40'}));
  const parsed=normalizeFinanceImport(name,data.source,data.billed,data.rows);
  assert.equal(parsed.period,'2026-12-01');
  assert.equal(parsed.billed,-9540);
  assert.equal(parsed.rows[0].day,'2026-11-13');
  assert.equal(parsed.rows[0].settlement,true);
});

test('rejeita um mês errado da conta corrente e um arquivo truncado antes de preparar lotes',async()=>{
  await assert.rejects(parseFinanceOfx('2026_12_cc.ofx',fixture()),{message:'finance_ofx_period'});
  await assert.rejects(parseFinanceOfx('2026_11_cc.ofx',fixture().subarray(0,-6)),{message:'finance_invalid_ofx'});
  const email='teste@gmail.com';
  const name='2026_11_cc.ofx';
  const data=await parseFinanceOfx(name,fixture());
  const body={operation:'finance-import-prepare',expectedEmail:email,name,...data};
  const store={prepareFinanceImport:(verified,file)=>({verified,period:file.period})};
  await assert.rejects(handleFinanceImport({body,store,email:'outra@gmail.com'}),{message:'account_changed'});
  const original={operation:body.operation,expectedEmail:email,name,content:fixture().toString('base64')};
  await assert.rejects(handleFinanceImport({body:original,store,email}),{message:'finance_invalid_ofx'});
  const invalidRows=[{...data.rows[0],day:'2026-12-01'}];
  await assert.rejects(handleFinanceImport({body:{...body,rows:invalidRows},store,email}),{message:'finance_ofx_period'});
  assert.deepEqual(await handleFinanceImport({body,store,email}),{verified:email,period:'2026-11-01'});
});
