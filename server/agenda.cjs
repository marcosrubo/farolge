'use strict';

const statuses=['Todos','Atrasado/Agendado','Atrasado','Agendado','Recorrente','Lembretes','Realizado','Arquivado'];
const manualStatuses=['Realizado','Arquivado'];
const recurrenceLimits={semanal:7,mensal:31,anual:12};
const emailPattern=/^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*@(escola\.pr\.gov\.br|gmail\.com)$/;
const uuidPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const fail=(message,status)=>Object.assign(new Error(message),{status});

function ownerParams(owner){
  if(owner===undefined)return {};
  if(owner==='group'||(typeof owner==='string'&&owner.length<=254&&emailPattern.test(owner)))return {p_owner:owner};
  throw fail('invalid_agenda_owner',400);
}

function agendaAccountAllowed(email,hostedDomain){
  return emailPattern.test(email)
    &&(email.endsWith('@gmail.com')||typeof hostedDomain==='string'&&Boolean(hostedDomain.trim()));
}

function makeAgendaStore(config,fetcher,{seal,unseal}){
  return {
    async personalAgenda(params,description){
      const key=id=>'agenda.'+id;
      if(description!==undefined)params.p_description=seal(description,config.key,key(params.p_id));
      const response=await fetcher(config.storage+'/rest/v1/rpc/farol_personal_agenda',{
        method:'POST',headers:{apikey:config.serviceKey,Authorization:'Bearer '+config.serviceKey,'Content-Type':'application/json'},
        body:JSON.stringify(params),signal:AbortSignal.timeout(10000)
      });
      const result=await response.json().catch(()=>null);
      if(!response.ok){
        if(['42P01','42883','PGRST202'].includes(result?.code))throw fail('agenda_setup_required',503);
        if(['create','edit'].includes(params.p_operation)&&params.p_time===null&&!params.p_recurrence){
          const message=result?.message;
          if(typeof message==='string'&&((result.code==='23514'&&message.includes('"agenda_recorrencia_valida"'))
            ||(result.code==='23502'&&message.includes('"Hora"'))))throw fail('agenda_optional_time_setup_required',503);
        }
        throw fail('agenda_unavailable',503);
      }
      if(result?.error==='invalid_agenda'&&['list-with-reminders','create-reminder','edit-reminder'].includes(params.p_operation))
        throw fail('agenda_setup_required',503);
      if(result?.error)throw fail(result.error,409);
      if(result?.entries){
        result.entries=result.entries.map(item=>({...item,description:unseal(item.description,config.key,key(item.id))}));
      }
      return result;
    }
  };
}

async function handleAgenda({body,store,email}){
  const {operation,expectedEmail}=body;
  const params={p_email:email,p_operation:operation};
  const listing=operation==='list'||operation==='list-with-reminders';
  if(!listing&&expectedEmail!==email)throw fail('account_changed',409);
  if(listing){
    const {filter='Todos',offset=0}=body;
    if(!statuses.includes(filter)||!Number.isSafeInteger(offset)||offset<0||offset>2147483597)
      throw fail('invalid_agenda',400);
    return {...await store.personalAgenda({...params,p_filter:filter,p_offset:offset,...ownerParams(body.owner)}),email};
  }
  if(operation==='members')return store.personalAgenda(params);
  if(operation==='add-member'){
    const member=typeof body.member==='string'?body.member.trim().toLowerCase():'';
    if(member.length>254||!emailPattern.test(member)||member.split('@')[0].length>64)
      throw fail('invalid_agenda_email',400);
    return store.personalAgenda({...params,p_member:member});
  }
  const reminder=operation==='create-reminder'||operation==='edit-reminder';
  const creating=operation==='create'||operation==='create-reminder';
  if(!reminder&&!['create','edit','update-status','delete'].includes(operation))throw fail('invalid_agenda',400);
  const {id,date,time,status='automatic',revision,recurrence=null,recurrenceValue=null}=body;
  if(typeof id!=='string'||!uuidPattern.test(id)
    ||(!creating&&(!Number.isInteger(revision)||revision<1||revision>2147483647)))throw fail('invalid_agenda',400);
  if(operation==='delete')return store.personalAgenda({...params,p_id:id,p_revision:revision});
  if(operation==='update-status'){
    if(!manualStatuses.includes(status))throw fail('invalid_agenda',400);
    return store.personalAgenda({...params,p_id:id,p_status:status,p_revision:revision});
  }
  const description=typeof body.description==='string'?body.description.trim():'';
  const validDescription=Boolean(description)&&description.length<=4000&&!description.includes('\0');
  if(reminder){
    if(!validDescription||date!=null||time!=null||recurrence!==null||recurrenceValue!==null||body.status!==undefined)
      throw fail('invalid_agenda_reminder',400);
    return store.personalAgenda({...params,p_id:id,p_revision:revision,...ownerParams(body.owner)},description);
  }
  const validTime=time==null||time===''||(typeof time==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(time));
  const recurring=recurrence!==null;
  if(!validDescription
    ||(status!=='automatic'&&(operation==='create'||!manualStatuses.includes(status))))throw fail('invalid_agenda',400);
  if(recurring){
    if(typeof recurrence!=='string'||!Object.hasOwn(recurrenceLimits,recurrence)||!Number.isInteger(recurrenceValue)
      ||recurrenceValue<1||recurrenceValue>recurrenceLimits[recurrence]||date!=null||status==='Realizado'
      ||!validTime)throw fail('invalid_agenda_recurrence',400);
  }else{
    const dateTime=typeof date==='string'?new Date(date+'T00:00:00Z'):null;
    if(!dateTime||!/^\d{4}-\d{2}-\d{2}$/.test(date)||date<'0001-01-01'||!Number.isFinite(dateTime.getTime())
      ||dateTime.toISOString().slice(0,10)!==date||!validTime||recurrenceValue!==null)throw fail('invalid_agenda',400);
  }
  const schedule=recurring?{p_recurrence:recurrence,p_recurrence_value:recurrenceValue}:{p_date:date};
  return store.personalAgenda({...params,...schedule,p_id:id,p_time:time||null,p_status:status,p_revision:revision,
    ...ownerParams(body.owner)},description);
}

module.exports={agendaAccountAllowed,makeAgendaStore,handleAgenda};
