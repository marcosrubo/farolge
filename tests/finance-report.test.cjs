'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {makeFinanceReportStore,handleFinanceReport}=require('../server/finance-report.cjs');
const {movementKey}=require('../server/finance-import.cjs');
const {seal,unseal}=require('../server/google.cjs');

test('relatório verifica a conexão esperada e recusa filtros inválidos',async()=>{
  const email='teste@gmail.com';
  const store={financeReport:(owner,month,origin,cursor)=>({owner,month,origin,cursor})};
  const body={expectedEmail:email,month:'2026-11',origin:'VISA'};
  await assert.rejects(handleFinanceReport({body,store,email:'outra@gmail.com'}),{message:'account_changed'});
  await assert.rejects(handleFinanceReport({body:{...body,month:'2026-13'},store,email}),{message:'finance_report_invalid'});
  await assert.rejects(handleFinanceReport({body:{...body,origin:'geral'},store,email}),{message:'finance_report_invalid'});
  assert.deepEqual(await handleFinanceReport({body,store,email}),{owner:email,month:'2026-11',origin:'VISA',cursor:null});
});

test('relatório decifra somente a página e vincula o cursor à pessoa, ao grupo e aos filtros',async()=>{
  const group='11111111-1111-1111-1111-111111111111';
  const email='teste@gmail.com',key=Buffer.alloc(32,9),calls=[];
  const rows=Array.from({length:101},(_,i)=>({
    dia:'2026-11-14',fonte:'fonte-teste',chave:String(i),natureza:'movimento',
    origem:'VISA',fatura:'2026-12',parcial:false,cartao_pago:null,
    conteudo:i===100?'conteúdo fora da página':seal({memo:'Compra fictícia',value:-1500},key,movementKey(group,'fonte-teste',String(i)))
  }));
  const store=makeFinanceReportStore({storage:'https://farol.invalid',serviceKey:'ficticia',key},async(url,options)=>{
    assert.match(url,/\/rpc\/farol_relatorio_financas$/);
    calls.push(JSON.parse(options.body));
    return {ok:true,json:async()=>({group,month:'2026-11',months:['2026-11'],rows:calls.length===1?rows:[]})};
  },{seal,unseal});
  const first=await store.financeReport(email,null,null,null);
  assert.equal(first.rows.length,100);
  assert.equal(first.nextDay,'2026-11-14');
  assert.deepEqual(first.rows[0],{
    day:'2026-11-14',origin:'VISA',bill:'2026-12',kind:'movimento',paidCard:null,
    partial:false,value:-1500,memo:'Compra fictícia'
  });
  await assert.rejects(store.financeReport('outra@gmail.com','2026-11',null,first.next),{message:'finance_report_invalid'});
  await assert.rejects(store.financeReport(email,'2026-11','VISA',first.next),{message:'finance_report_invalid'});
  const last=await store.financeReport(email,'2026-11',null,first.next);
  assert.equal(last.next,null);
  assert.deepEqual(calls[1],{
    p_email:email,p_month:'2026-11-01',p_origin:null,p_group:group,
    p_after_day:'2026-11-14',p_after_source:'fonte-teste',p_after_key:'99'
  });
});
