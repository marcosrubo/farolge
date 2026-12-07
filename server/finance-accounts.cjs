'use strict';

const types=['entrada','saida','totalizador'];
const operations=['finance-accounts','finance-create','finance-edit'];
const isUuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
const positiveInteger=value=>Number.isInteger(value)&&value>0&&value<=2147483647;
const fail=(message,status)=>Object.assign(new Error(message),{status});

function makeFinanceAccountsStore(config,fetcher,{seal,unseal}){
  const key=(group,id)=>`financas.conta.${group}.${id}`;
  return {
    async financeAccounts(params,name){
      const payload={...params};
      if(name!==undefined)payload.p_name=seal(name,config.key,key(params.p_group,params.p_id));
      const response=await fetcher(config.storage+'/rest/v1/rpc/farol_contas_financas',{
        method:'POST',headers:{apikey:config.serviceKey,Authorization:'Bearer '+config.serviceKey,'Content-Type':'application/json'},
        body:JSON.stringify(payload),signal:AbortSignal.timeout(10000)
      });
      const result=await response.json().catch(()=>null);
      if(!response.ok){
        if(['42P01','42883','PGRST202'].includes(result?.code))throw fail('finance_setup_required',503);
        throw fail('finance_unavailable',503);
      }
      if(result?.error)throw fail(result.error,409);
      return {
        group:result.group,
        accounts:result.accounts.map(account=>({
          ...account,name:unseal(account.name,config.key,key(result.group,account.id))
        }))
      };
    }
  };
}

async function handleFinanceAccounts({body,store,email}){
  const {operation,expectedEmail}=body;
  if(expectedEmail!==email)throw fail('account_changed',409);
  const params={p_email:email,p_operation:operation};
  if(operation==='finance-accounts')return store.financeAccounts(params);

  const {id,group,parentId=null,type,order,revision}=body;
  const name=typeof body.name==='string'?body.name.trim():'';
  if(!isUuid(id)||!isUuid(group)||(parentId!==null&&!isUuid(parentId))
    ||!types.includes(type)||!positiveInteger(order)||!name||name.length>160||/[\x00-\x1f\x7f]/.test(name)
    ||(operation==='finance-edit'&&!positiveInteger(revision)))throw fail('invalid_finance_account',400);
  if(!parentId&&type!=='totalizador')throw fail('finance_root_type',400);
  if(parentId===id)throw fail('finance_account_cycle',409);

  const result=await store.financeAccounts({
    ...params,p_group:group,p_id:id,p_parent:parentId,p_type:type,p_order:order,p_revision:revision
  },name);
  if(operation==='finance-create'){
    const saved=result.accounts.find(account=>account.id===id);
    if(!saved||saved.name!==name||saved.parentId!==parentId||saved.type!==type||saved.order!==order)
      throw fail('finance_account_conflict',409);
  }
  return result;
}

module.exports={financeAccountOperations:operations,makeFinanceAccountsStore,handleFinanceAccounts};
