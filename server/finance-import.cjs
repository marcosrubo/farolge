'use strict';

const {createHmac}=require('node:crypto');
const {normalizeFinanceImport,fail}=require('../finance-ofx.js');
const operations=['finance-import-prepare','finance-import-save','finance-import-status'];
const batchSize=25;
const tokenPurpose='financas.carga.lote';
const movementKey=(group,source,id)=>`financas.movimento.${group}.${source}.${id}`;

function makeFinanceImportStore(config,fetcher,{seal,unseal}){
  const digest=(purpose,...fields)=>createHmac('sha256',config.key)
    .update(JSON.stringify([purpose,...fields])).digest('hex');

  async function rpc(params){
    const response=await fetcher(config.storage+'/rest/v1/rpc/farol_carga_extratos',{
      method:'POST',headers:{apikey:config.serviceKey,Authorization:'Bearer '+config.serviceKey,'Content-Type':'application/json'},
      body:JSON.stringify(params),signal:AbortSignal.timeout(12000)
    });
    const result=await response.json().catch(()=>null);
    if(!response.ok){
      if(['42P01','42883','PGRST202'].includes(result?.code))throw fail('finance_import_setup_required',503);
      throw fail('finance_import_unavailable',503);
    }
    if(result?.error)throw fail(result.error,409);
    if(!result)throw fail('finance_import_unavailable',503);
    return result;
  }

  return {
    async prepareFinanceImport(email,file){
      const {group}=await rpc({p_email:email});
      const source=digest('financas.fonte',group,file.source);
      const statement={
        source,period:file.period,type:file.type,
        name:file.period.slice(0,7).replace('-','_')+'_'+file.type+'.ofx',
        signature:digest('financas.extrato',group,source,file.period,file.billed,file.rows),
        total:file.rows.length,
        billKey:file.billed<0?digest('financas.valor',group,file.billed):null
      };
      const expires=Date.now()+15*60*1000;
      const batches=[];
      for(let offset=0;offset<Math.max(1,file.rows.length);offset+=batchSize){
        const rows=file.rows.slice(offset,offset+batchSize).map(row=>{
          // Nas amostras de cartão o banco reutiliza FITIDs em faturas distintas.
          const id=digest('financas.fitid',group,source,file.type==='cc'?null:file.period,row.fitid);
          return {
            id,day:row.day,cardPayment:row.cardPayment,
            kind:row.cardPayment?'pagamento_cc':row.settlement?'pagamento_cartao':'movimento',
            debitKey:row.cardPayment?digest('financas.valor',group,row.value):null,
            payload:seal({value:row.value,memo:row.memo,type:row.bankType},config.key,
              movementKey(group,source,id))
          };
        });
        batches.push({
          token:seal({email,group,statement,offset,rows,expires},config.key,tokenPurpose),
          rows:file.rows.slice(offset,offset+batchSize).map(row=>({
            date:row.day,memo:row.memo,value:row.value,payment:Boolean(row.cardPayment||row.settlement)
          }))
        });
      }
      return {batches};
    },
    async saveFinanceImport(email,token){
      let data;
      try{data=unseal(token,config.key,tokenPurpose);}catch{throw fail('finance_invalid_batch');}
      if(data.email!==email||data.expires<=Date.now())throw fail('finance_invalid_batch',409);
      return rpc({p_email:email,p_group:data.group,p_statement:data.statement,p_offset:data.offset,p_rows:data.rows});
    },
    financeImportStatus:email=>rpc({p_email:email,p_status:true})
  };
}

async function handleFinanceImport({body,store,email}){
  if(body.expectedEmail!==email)throw fail('account_changed',409);
  if(body.operation==='finance-import-status')return store.financeImportStatus(email);
  if(body.operation==='finance-import-save'){
    if(typeof body.token!=='string'||body.token.length>100000||!/^[\w-]+$/.test(body.token))throw fail('finance_invalid_batch');
    return store.saveFinanceImport(email,body.token);
  }
  const {name,source,billed,rows}=body;
  if(Object.keys(body).length!==6||['name','source','billed','rows'].some(key=>!Object.hasOwn(body,key)))
    throw fail('finance_invalid_ofx');
  return store.prepareFinanceImport(email,normalizeFinanceImport(name,source,billed,rows));
}

module.exports={financeImportOperations:operations,makeFinanceImportStore,handleFinanceImport,movementKey};
