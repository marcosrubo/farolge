'use strict';

const {fail}=require('../finance-ofx.js');
const {movementKey}=require('./finance-import.cjs');
const monthPattern=/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/;
const cursorKey='financas.relatorio.pagina';
const pageSize=100;

function makeFinanceReportStore(config,fetcher,{seal,unseal}){
  return {
    async financeReport(email,month,origin,cursor){
      const params={p_email:email,p_month:month?month+'-01':null,p_origin:origin};
      if(cursor){
        let decoded;
        try{decoded=unseal(cursor,config.key,cursorKey);}catch{throw fail('finance_report_invalid');}
        if(decoded.email!==email||decoded.month!==month||decoded.origin!==origin)
          throw fail('finance_report_invalid');
        Object.assign(params,{
          p_group:decoded.group,p_after_day:decoded.day,p_after_source:decoded.source,p_after_key:decoded.key
        });
      }
      const response=await fetcher(config.storage+'/rest/v1/rpc/farol_relatorio_financas',{
        method:'POST',headers:{apikey:config.serviceKey,Authorization:'Bearer '+config.serviceKey,'Content-Type':'application/json'},
        body:JSON.stringify(params),signal:AbortSignal.timeout(12000)
      });
      const result=await response.json().catch(()=>null);
      if(!response.ok){
        if(['42P01','42883','PGRST202'].includes(result?.code))throw fail('finance_report_setup_required',503);
        throw fail('finance_report_unavailable',503);
      }
      if(result?.error)throw fail(result.error,409);
      if(!Array.isArray(result?.rows))throw fail('finance_report_unavailable',503);

      const extra=result.rows[pageSize];
      const rows=result.rows.slice(0,pageSize);
      const last=rows.at(-1);
      const next=extra?seal({
        email,month:result.month,origin,group:result.group,day:last.dia,source:last.fonte,key:last.chave
      },config.key,cursorKey):null;
      return {
        month:result.month,months:result.months,next,nextDay:extra?.dia||null,
        rows:rows.map(row=>{
          const {value,memo}=unseal(row.conteudo,config.key,movementKey(result.group,row.fonte,row.chave));
          return {
            day:row.dia,origin:row.origem,bill:row.fatura,kind:row.natureza,
            paidCard:row.cartao_pago,partial:row.parcial,value,memo
          };
        })
      };
    }
  };
}

async function handleFinanceReport({body,store,email}){
  if(body.expectedEmail!==email)throw fail('account_changed',409);
  const {month=null,origin=null,cursor=null}=body;
  if((month!==null&&(typeof month!=='string'||!monthPattern.test(month)))
    ||(origin!==null&&!['cc','ELO','VISA'].includes(origin))
    ||(cursor!==null&&(!month||typeof cursor!=='string'||cursor.length>2048||!/^[\w-]+$/.test(cursor))))
    throw fail('finance_report_invalid');
  return store.financeReport(email,month,origin,cursor);
}

module.exports={makeFinanceReportStore,handleFinanceReport};
