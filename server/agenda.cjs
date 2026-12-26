'use strict';

const statuses=['Todos','Atrasado/Agendado','Atrasado/Agendado + Recorrente','Atrasado','Agendado','Recorrente','Lembretes','Realizado','Arquivado'];
const manualStatuses=['Realizado','Arquivado'];
const recurrenceLimits={semanal:7,mensal:31,anual:12};
const emailPattern=/^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*@(escola\.pr\.gov\.br|gmail\.com)$/;
const uuidPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const fail=(message,status)=>Object.assign(new Error(message),{status});

function validDate(value){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||value<'0001-01-01')return false;
  const date=new Date(value+'T00:00:00Z');
  return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value;
}

const validOffset=value=>Number.isSafeInteger(value)&&value>=0&&value<=2147483000;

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
        if(params.p_operation==='add-member'&&result?.code==='P0001'&&result.message==='agenda_member_group')
          throw fail('agenda_member_group',409);
        if(['42P01','42883','PGRST202'].includes(result?.code))throw fail('agenda_setup_required',503);
        if(['create','edit'].includes(params.p_operation)&&params.p_time===null&&!params.p_recurrence){
          const message=result?.message;
          if(typeof message==='string'&&((result.code==='23514'&&message.includes('"agenda_recorrencia_valida"'))
            ||(result.code==='23502'&&message.includes('"Hora"'))))throw fail('agenda_optional_time_setup_required',503);
        }
        throw fail('agenda_unavailable',503);
      }
      if(result?.error==='invalid_agenda'&&['calendar','list-with-reminders','create-reminder','edit-reminder','convert-reminder','recurrence-dates','recurrence-status'].includes(params.p_operation))
        throw fail('agenda_setup_required',503);
      if(result?.error==='agenda_not_owner')throw fail('agenda_not_owner',403);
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
  if(operation==='group')return {...await store.personalAgenda({...params,p_operation:'members'}),email};
  const listing=operation==='list'||operation==='list-with-reminders';
  if(!listing&&expectedEmail!==email)throw fail('account_changed',409);
  if(operation==='calendar'){
    if(!validDate(body.date))throw fail('invalid_agenda',400);
    return store.personalAgenda({...params,p_date:body.date,...ownerParams(body.owner)});
  }
  if(listing){
    const {filter='Todos',offset=0}=body;
    if(!statuses.includes(filter)||!validOffset(offset))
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
  const reminder=['create-reminder','edit-reminder','convert-reminder'].includes(operation);
  const creating=operation==='create'||operation==='create-reminder';
  if(operation==='recurrence-dates'||operation==='recurrence-status'){
    const {id,offset=0,date,done,revision}=body;
    if(typeof id!=='string'||!uuidPattern.test(id))throw fail('invalid_agenda_occurrence',400);
    if(operation==='recurrence-dates'){
      if(!validOffset(offset))throw fail('invalid_agenda_occurrence',400);
      return store.personalAgenda({...params,p_id:id,p_offset:offset});
    }
    if(!validDate(date)||typeof done!=='boolean'||!Number.isInteger(revision)||revision<1||revision>2147483647)
      throw fail('invalid_agenda_occurrence',400);
    return store.personalAgenda({...params,p_id:id,p_date:date,p_done:done,p_revision:revision});
  }
  if(!reminder&&!['create','edit','update-status','delete'].includes(operation))throw fail('invalid_agenda',400);
  const {id,date,time,status='automatic',revision,recurrence=null,recurrenceValue=null,recurrenceStart}=body;
  if(typeof id!=='string'||!uuidPattern.test(id)
    ||(!creating&&(!Number.isInteger(revision)||revision<1||revision>2147483647)))throw fail('invalid_agenda',400);
  if(operation==='delete')return store.personalAgenda({...params,p_id:id,p_revision:revision});
  if(operation==='update-status'){
    if(!manualStatuses.includes(status)&&status!=='Pendente')throw fail('invalid_agenda',400);
    return store.personalAgenda({...params,p_id:id,p_status:status,p_revision:revision});
  }
  const {sharedEditing}=body;
  if(sharedEditing!==undefined&&typeof sharedEditing!=='boolean')throw fail('invalid_agenda',400);
  const editableFields={...ownerParams(body.owner),...(sharedEditing===undefined?{}:{p_shared_editing:sharedEditing})};
  const description=typeof body.description==='string'?body.description.trim():'';
  const validDescription=Boolean(description)&&description.length<=4000&&!description.includes('\0');
  if(reminder){
    if(!validDescription||date!=null||time!=null||recurrence!==null||recurrenceValue!==null||recurrenceStart!==undefined||body.status!==undefined)
      throw fail('invalid_agenda_reminder',400);
    return store.personalAgenda({...params,p_id:id,p_revision:revision,...editableFields},description);
  }
  const validTime=time==null||time===''||(typeof time==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(time));
  const recurring=recurrence!==null;
  if(!validDescription
    ||(status!=='automatic'&&(operation==='create'||!manualStatuses.includes(status))))throw fail('invalid_agenda',400);
  if(recurring){
    if(typeof recurrence!=='string'||!Object.hasOwn(recurrenceLimits,recurrence)||!Number.isInteger(recurrenceValue)
      ||recurrenceValue<1||recurrenceValue>recurrenceLimits[recurrence]||date!=null||status==='Realizado'
      ||!validTime)throw fail('invalid_agenda_recurrence',400);
    if((creating||recurrenceStart!==undefined)&&!validDate(recurrenceStart))throw fail('invalid_agenda_recurrence_start',400);
  }else{
    if(!validDate(date)||!validTime||recurrenceValue!==null||recurrenceStart!==undefined)throw fail('invalid_agenda',400);
  }
  const schedule=recurring?{p_recurrence:recurrence,p_recurrence_value:recurrenceValue,
    ...(recurrenceStart===undefined?{}:{p_recurrence_start:recurrenceStart})}:{p_date:date};
  return store.personalAgenda({...params,...schedule,p_id:id,p_time:time||null,p_status:status,p_revision:revision,
    ...editableFields},description);
}

module.exports={agendaAccountAllowed,makeAgendaStore,handleAgenda};
