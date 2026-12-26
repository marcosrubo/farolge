'use strict';

(() => {
  const reminderFilter='Lembretes';
  const combinedFilter='Atrasado/Agendado + Recorrente';
  const filters=['Atrasado/Agendado',combinedFilter,'Recorrente',reminderFilter,'Realizado','Arquivado','Todos'];
  const schedules={
    semanal:{label:'Semanal',field:'Dia da semana',values:['Segunda-feira','Terça-feira','Quarta-feira','Quinta-feira','Sexta-feira','Sábado','Domingo']},
    mensal:{label:'Mensal',field:'Dia do mês',values:Array.from({length:31},(_,index)=>'Dia '+(index+1))},
    anual:{label:'Anual',field:'Mês',values:['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro']}
  };
  const pageSize=50;
  const datesPageSize=20;
  const displayDate=value=>value.split('-').reverse().join('/');
  const agendaToday=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo'});
  const completionFormat=new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Sao_Paulo',dateStyle:'short',timeStyle:'short'});
  const searchable=value=>value.normalize('NFD').replace(/\p{M}/gu,'').toLocaleLowerCase('pt-BR');
  const weekday=new Intl.DateTimeFormat('pt-BR',{weekday:'long',timeZone:'UTC'});
  function addDays(value,days){
    const date=new Date(value+'T00:00:00Z');
    date.setUTCDate(date.getUTCDate()+days);
    const result=date.toISOString();
    if(result.startsWith('-')||result.startsWith('0000'))return '0001-01-01';
    if(result.startsWith('+'))return '9999-12-31';
    return result.slice(0,10);
  }
  const groupOwner='group',groupLabel='Todos do grupo',unknownOwner='Responsável não informado';
  const messages={
    invalid_agenda:'Confira a data, a hora e a descrição do compromisso.',
    invalid_agenda_recurrence:'Confira a frequência e o dia ou mês do compromisso recorrente.',
    invalid_agenda_recurrence_start:'Informe uma data inicial válida para o recorrente.',
    invalid_agenda_occurrence:'Essa data não está disponível para dar baixa.',
    agenda_recurrence_locked:'A frequência e o dia ou mês ficam fixos enquanto houver datas realizadas.',
    agenda_recurrence_start_setup_required:'O Supabase ainda bloqueia a alteração da data inicial. A administração do FAROL precisa aplicar o SQL atualizado da Agenda Pessoal.',
    invalid_agenda_reminder:'Confira a descrição do lembrete.',
    invalid_agenda_email:'Informe um endereço válido em um dos domínios da lista.',
    invalid_agenda_owner:'Escolha um responsável do grupo.',
    agenda_owner_outside_group:'O responsável selecionado precisa fazer parte deste grupo.',
    agenda_member_group:'Este e-mail já tem compromissos, dados de Finanças ou participa de outro grupo compartilhado.',
    agenda_conflict:'O compromisso foi alterado. Feche a janela e abra o compromisso novamente.',
    agenda_not_owner:'Este compromisso/tarefa pertence ao seu grupo mas, como você não é o proprietário dele, NÃO PODE ALTERÁ-LO!',
    agenda_owner_required_for_delete:'Salve uma alteração para assumir este registro antes de excluí-lo.',
    agenda_setup_required:'As tabelas da Agenda Pessoal ainda precisam ser preparadas no Supabase.',
    agenda_optional_time_setup_required:'O banco ainda exige horário. A administração do FAROL precisa aplicar o SQL atualizado da Agenda Pessoal.',
    not_configured:'A conexão Google ainda precisa ser configurada.',
    temporary_active:'Encerre a Conexão temporária e conecte sua conta Google na Pessoal.',
    invalid_finance_account:'Confira o nome da conta, o tipo e a ordem.',
    finance_root_type:'Uma conta sem conta mãe deve ser totalizadora.',
    finance_invalid_parent:'Escolha uma conta mãe totalizadora do grupo.',
    finance_account_cycle:'Escolha uma conta mãe fora deste ramo.',
    finance_account_has_children:'Uma conta com contas filhas deve ser totalizadora.',
    finance_account_conflict:'Esta conta já foi gravada ou mudou. Feche e reabra a Parametrização para ver os dados atuais.',
    finance_group_changed:'O grupo mudou. Feche e reabra a Parametrização.',
    finance_setup_required:'A administração do FAROL precisa aplicar o SQL do cadastro de contas.'
  };
  let view=null,knownEmail;
  const errorMessage=error=>messages[error.message]||'Não foi possível concluir a operação. Tente novamente.';
  const connectionErrors=['login_required','account_changed','temporary_active'];
  const cancelled=()=>new DOMException('Consulta cancelada','AbortError');

  async function requestAgenda(operation,email,signal,fields={}){
    const response=await fetch('/api/google/personal-agenda',{
      method:'POST',credentials:'same-origin',cache:'no-store',signal,
      headers:{'Content-Type':'application/json','X-Farol-Request':'1'},
      body:JSON.stringify({operation,expectedEmail:email,...fields})
    });
    const result=await response.json();
    if(signal.aborted)throw cancelled();
    if(!response.ok)throw new Error(result.error||'agenda_unavailable');
    return result;
  }

  function mountSharing(shortcut,api,getEmail,onMembers=()=>{}){
    const dialog=document.querySelector('#agenda-sharing'),form=document.querySelector('#agenda-member-form');
    const members=document.querySelector('#agenda-members'),feedback=document.querySelector('#agenda-member-feedback');
    const add=form.querySelector('button'),close=dialog.querySelector('form[method="dialog"] button');
    const listeners=new AbortController();
    let version=0;

    function reset(){
      version++;
      if(dialog.open)dialog.close();
      form.reset();
      members.replaceChildren();
      close.disabled=false;
      add.disabled=true;
    }

    function renderMembers(addresses){
      onMembers(addresses);
      members.replaceChildren();
      for(const address of addresses){
        const item=document.createElement('li');
        item.textContent=address+(address===getEmail()?' (você)':'');
        members.append(item);
      }
    }

    shortcut.addEventListener('click',async()=>{
      reset();
      const request=version;
      feedback.textContent='Carregando o grupo…';
      dialog.showModal();
      try{
        const result=await api('members');
        if(request!==version||!dialog.open)return;
        renderMembers(result.members);
        feedback.textContent='';
      }catch(error){
        if(request===version&&error.name!=='AbortError')feedback.textContent=errorMessage(error);
      }finally{
        if(request===version)add.disabled=false;
      }
    },{signal:listeners.signal});

    form.addEventListener('submit',async event=>{
      event.preventDefault();
      if(add.disabled)return;
      const request=version;
      add.disabled=close.disabled=true;
      feedback.textContent='Salvando…';
      try{
        const member=form.elements.local.value+form.elements.domain.value;
        const result=await api('add-member',{member});
        if(request!==version)return;
        renderMembers(result.members);
        form.reset();
        feedback.textContent='Relação do grupo atualizada.';
      }catch(error){
        if(request===version&&error.name!=='AbortError')feedback.textContent=errorMessage(error);
      }finally{
        if(request===version)add.disabled=close.disabled=false;
      }
    },{signal:listeners.signal});
    dialog.addEventListener('cancel',event=>{if(close.disabled)event.preventDefault();},{signal:listeners.signal});
    return {reset,unmount(){listeners.abort();shortcut.hidden=true;}};
  }

  function connectionChanged(email,force=false){
    if(!force&&knownEmail===email&&(!view?.email||view.email===email))return;
    knownEmail=email;
    view?.reset(email);
  }

  function unmount(){
    view?.cancel();
    view?.unmountSharing();
    view=null;
  }

  function mount(root,openConnection,sharingShortcut){
    let generation=0,controller=new AbortController(),email=null,offset=0,listVersion=0,editItem=null,createId=null;
    let groupMembers=[];
    let editReminder=false;
    let dictation=null,searchVersion=0;
    let datesItem=null,datesVersion=0,datesOffset=0,datesSaving=false;
    let dailyCenter='',dailyVersion=0;
    const pendingChanges=new Map();
    const initialFilter=combinedFilter;
    root.innerHTML=`
      <div class="agenda-heading">
        <h1 id="agenda-title">Agenda Pessoal</h1>
        <button class="button agenda-calendar-button" type="button" aria-label="Visão diária" title="Visão diária"
          aria-controls="agenda-daily" aria-pressed="false" hidden>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
            <rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18m-13 5h2m4 0h2"/>
          </svg>
        </button>
        <button class="button agenda-search-button" type="button" aria-label="Localizar compromisso" title="Localizar compromisso"
          aria-controls="agenda-search-panel" aria-expanded="false" hidden>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
            <circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 5 5"/>
          </svg>
        </button>
        <button class="button" type="button" data-agenda-new aria-haspopup="dialog" hidden>Novo compromisso</button>
      </div>
      <select id="agenda-owner-filter" class="form-control" aria-label="Filtrar por responsável" hidden>
        <option value="${groupOwner}">${groupLabel}</option>
      </select>
      <div id="agenda-access" hidden>
        <button class="button primary" type="button" data-agenda-connect>Conectar conta Pessoal</button>
      </div>
      <p id="agenda-feedback" role="status"></p>
      <div id="agenda-content" hidden>
        <div class="agenda-filters" role="group" aria-label="Filtros dos compromissos">
          ${filters.map(status=>`<label><input type="radio" name="agenda-filter" value="${status}"
            ${status===initialFilter?'checked':''} ${status===combinedFilter?`aria-label="${status}"`:''}>
            <span>${status===combinedFilter?'+':status}</span></label>`).join('')}
        </div>
        <div id="agenda-search-panel" hidden>
          <form class="agenda-search">
            <button class="button" type="button" data-agenda-close-search aria-label="Fechar busca" title="Fechar busca">×</button>
            <input class="form-control" type="search" maxlength="200" name="query" aria-label="Buscar pela descrição" placeholder="Buscar pela descrição" required>
            <button class="button" type="submit">Localizar</button>
          </form>
          <p id="agenda-search-feedback" role="status"></p>
        </div>
        <ul class="agenda-list" aria-label="Compromissos"></ul>
        <p id="agenda-empty" hidden>Nenhum compromisso neste filtro.</p>
        <div class="button-row agenda-pages" hidden>
          <button class="button" type="button" data-agenda-previous>Página anterior</button>
          <span id="agenda-page"></span>
          <button class="button" type="button" data-agenda-next>Próxima página</button>
        </div>
      </div>
      <section id="agenda-daily" aria-label="Visão diária" hidden>
        <div class="agenda-calendar-controls">
          <button type="button" class="button" data-calendar-previous>Período anterior</button>
          <button type="button" class="button" data-calendar-today>Hoje</button>
          <button type="button" class="button" data-calendar-next>Próximo período</button>
        </div>
        <p id="agenda-calendar-feedback" role="status"></p>
        <div class="agenda-calendar-days" role="region" aria-label="Dias do calendário" tabindex="0"></div>
      </section>
      <dialog id="agenda-edit" aria-labelledby="agenda-edit-title">
        <h2 id="agenda-edit-title" tabindex="-1" autofocus></h2>
        <form id="agenda-edit-form">
          <label class="field">Responsável
            <select class="form-control" name="owner"></select>
          </label>
          <label class="agenda-shared-editing">
            <input type="checkbox" name="sharedEditing"> Todos podem editar
          </label>
          <div id="agenda-scheduling-fields">
            <div class="agenda-datetime agenda-date-time-fields">
              <label class="field" id="agenda-date-field">Data: <input class="form-control" type="date" name="date" min="0001-01-01" max="9999-12-31" required></label>
              <label class="field">Hora: <input class="form-control" type="time" name="time"></label>
            </div>
            <label class="agenda-recurrence-toggle" id="agenda-recurrence-toggle">
              <input type="checkbox" name="recurring" aria-controls="agenda-recurrence-fields"> Recorrente
            </label>
            <fieldset id="agenda-recurrence-fields" class="agenda-datetime" hidden disabled>
              <legend>Recorrência</legend>
              <label class="field">Frequência
                <select class="form-control" name="recurrence" required>
                  <option value="">Selecione</option>
                  ${Object.entries(schedules).map(([key,item])=>`<option value="${key}">${item.label}</option>`).join('')}
                </select>
              </label>
              <label class="field" id="agenda-recurrence-value-field" hidden>
                <span id="agenda-recurrence-value-label"></span>
                <select class="form-control" name="recurrenceValue" required disabled></select>
              </label>
              <label class="field agenda-recurrence-start">Data inicial
                <input class="form-control" type="date" name="recurrenceStart" min="0001-01-01" max="9999-12-31" required>
              </label>
            </fieldset>
          </div>
          <div class="agenda-description-heading">
            <label for="agenda-description">Descrição</label>
            <button class="button" type="button" data-agenda-dictate aria-label="Falar" title="Falar" aria-describedby="agenda-voice-status">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
                <rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2m-7 9v3m-3 0h6"/>
              </svg>
            </button>
          </div>
          <textarea class="form-control" id="agenda-description" name="description" rows="4" maxlength="4000" required></textarea>
          <p id="agenda-voice-status" role="status"></p>
          <label class="field" id="agenda-status-field">Status
            <select class="form-control" name="status">
              <option value="automatic">Atrasado/Agendado conforme data e hora</option>
              <option value="Realizado">Realizado</option>
              <option>Arquivado</option>
            </select>
          </label>
          <p id="agenda-edit-feedback" role="status"></p>
          <div class="button-row">
            <button class="button primary" type="submit">Salvar compromisso</button>
            <button class="button" type="button" data-agenda-convert hidden>Transformar em lembrete</button>
            <button class="button" type="button" data-agenda-cancel>Cancelar</button>
          </div>
        </form>
      </dialog>
      <dialog id="agenda-dates" aria-labelledby="agenda-dates-title">
        <h2 id="agenda-dates-title">Datas do recorrente</h2>
        <p id="agenda-dates-description"></p>
        <p id="agenda-dates-feedback" role="status"></p>
        <ul id="agenda-dates-list"></ul>
        <div class="button-row">
          <button class="button" type="button" id="agenda-dates-previous" hidden>Datas anteriores</button>
          <button class="button" type="button" id="agenda-dates-next" hidden>Mais datas</button>
          <button class="button" type="button" id="agenda-dates-close">Fechar</button>
        </div>
      </dialog>`;

    const find=selector=>root.querySelector(selector);
    const currentFilter=()=>find('input[name="agenda-filter"]:checked').value;
    const ownerFilter=find('#agenda-owner-filter');
    const access=find('#agenda-access'),newEntry=find('[data-agenda-new]'),content=find('#agenda-content');
    const feedback=find('#agenda-feedback'),list=find('.agenda-list');
    const searchForm=find('.agenda-search'),searchInput=searchForm.elements.query;
    const searchSubmit=searchForm.querySelector('button[type="submit"]');
    const searchButton=find('.agenda-search-button'),searchPanel=find('#agenda-search-panel'),searchFeedback=find('#agenda-search-feedback');
    const dailyButton=find('.agenda-calendar-button'),daily=find('#agenda-daily');
    const dailyDays=find('.agenda-calendar-days'),dailyFeedback=find('#agenda-calendar-feedback');
    const dailyPrevious=find('[data-calendar-previous]'),dailyNext=find('[data-calendar-next]');
    const pages=find('.agenda-pages'),previous=find('[data-agenda-previous]'),next=find('[data-agenda-next]');
    const edit=find('#agenda-edit'),editForm=find('#agenda-edit-form'),editFeedback=find('#agenda-edit-feedback');
    const editTitle=find('#agenda-edit-title');
    const save=find('#agenda-edit-form button[type="submit"]');
    const convert=find('[data-agenda-convert]');
    const closeEdit=find('[data-agenda-cancel]');
    const datesDialog=find('#agenda-dates'),datesList=find('#agenda-dates-list'),datesFeedback=find('#agenda-dates-feedback');
    const datesPrevious=find('#agenda-dates-previous'),datesNext=find('#agenda-dates-next'),datesClose=find('#agenda-dates-close');
    const {date,time,recurring,recurrence,recurrenceValue,recurrenceStart,status:editStatus,owner:editOwner,sharedEditing}=editForm.elements;
    const completeOption=editStatus.querySelector('option[value="Realizado"]');
    const sharing=mountSharing(sharingShortcut,api,()=>email,updateGroupMembers);

    async function api(operation,fields={}){
      const signal=controller.signal;
      try{
        return await requestAgenda(operation,email,signal,fields);
      }catch(error){
        if(signal.aborted)throw cancelled();
        if(connectionErrors.includes(error.message)){
          reset(null);
          if(error.message==='temporary_active'){
            access.hidden=true;
            feedback.textContent=messages.temporary_active;
          }else if(error.message==='account_changed'){
            load(0);
          }
          throw cancelled();
        }
        throw error;
      }
    }

    function cancel(){
      generation++;
      listVersion++;
      dailyVersion++;
      controller.abort();
      pendingChanges.clear();
      sharing.reset();
      stopDictation();
      if(edit.open)edit.close();
      if(datesDialog.open)datesDialog.close();
    }

    function reset(activeEmail){
      cancel();
      controller=new AbortController();
      email=null;
      offset=0;
      closeSearch();
      updateGroupMembers([]);
      list.replaceChildren();
      daily.hidden=true;
      dailyDays.replaceChildren();
      dailyFeedback.textContent='';
      dailyButton.setAttribute('aria-pressed','false');
      editForm.reset();
      find(`input[name="agenda-filter"][value="${initialFilter}"]`).checked=true;
      newEntry.textContent='Novo compromisso';
      sharingShortcut.hidden=dailyButton.hidden=searchButton.hidden=newEntry.hidden=content.hidden=ownerFilter.hidden=true;
      access.hidden=activeEmail!==null;
      feedback.textContent=activeEmail===null?'Conecte sua conta Google na Pessoal para acessar a agenda.':'';
      if(activeEmail)load(0);
    }

    function renderDaily({entries,from,until,today},center,scrollPosition){
      const byDay=new Map();
      for(const entry of entries){
        if(!byDay.has(entry.date))byDay.set(entry.date,[]);
        byDay.get(entry.date).push(entry);
      }
      const days=document.createDocumentFragment();
      let reference;
      for(let value=from;;value=addDays(value,1)){
        const column=document.createElement('section'),heading=document.createElement('h2');
        column.className='agenda-calendar-day';
        heading.textContent=(value===today?'Hoje · ':'')+displayDate(value);
        const dayName=document.createElement('p');
        dayName.className='agenda-calendar-weekday';
        dayName.textContent=weekday.format(new Date(value+'T00:00:00Z'));
        column.append(heading,dayName);
        if(value===today)column.dataset.today='true';
        if(value===center)reference=column;
        const items=document.createElement('ul');
        items.className='agenda-calendar-items';
        for(const entry of byDay.get(value)||[]){
          const item=document.createElement('li');
          item.dataset.status=entry.status;
          const status=document.createElement('span');
          status.className='agenda-calendar-status';
          status.textContent=entry.status+'. ';
          item.append(status);
          if(entry.time){
            const time=document.createElement('time');
            time.dateTime=time.textContent=entry.time;
            item.append(time);
          }
          const description=document.createElement('span');
          description.textContent=entry.description;
          item.append(description);
          items.append(item);
        }
        if(items.childElementCount)column.append(items);
        else{
          const empty=document.createElement('p');
          empty.className='agenda-calendar-empty';
          empty.textContent='Sem compromissos';
          column.append(empty);
        }
        days.append(column);
        if(value===until)break;
      }
      dailyDays.replaceChildren(days);
      dailyDays.scrollLeft=scrollPosition??(reference.offsetLeft-(dailyDays.clientWidth-reference.offsetWidth)/2);
    }

    async function loadDaily(center,scrollPosition){
      const version=++dailyVersion;
      dailyCenter=center;
      dailyFeedback.textContent='Carregando calendário…';
      dailyDays.setAttribute('aria-busy','true');
      dailyPrevious.disabled=center==='0001-01-01';
      dailyNext.disabled=center==='9999-12-31';
      if(scrollPosition===undefined)dailyDays.replaceChildren();
      try{
        const result=await api('calendar',{date:center,owner:ownerFilter.value});
        if(version!==dailyVersion||daily.hidden)return;
        renderDaily(result,center,scrollPosition);
        dailyFeedback.textContent='';
      }catch(error){
        if(version===dailyVersion&&error.name!=='AbortError')dailyFeedback.textContent=errorMessage(error);
      }finally{
        if(version===dailyVersion)dailyDays.removeAttribute('aria-busy');
      }
    }

    function renderEntries(entries,hasMore,filter){
      list.replaceChildren();
      for(const entry of entries){
        const row=document.createElement('li');
        row.className='agenda-entry';
        row.dataset.status=entry.status;
        if(entry.beforeNow)row.dataset.beforeNow='true';
        const header=document.createElement('div');
        header.className='agenda-entry-header';
        const schedule=schedules[entry.recurrence];
        if(!entry.reminder){
          const when=document.createElement('strong');
          const displayedDate=entry.occurrenceDate||(schedule?(entry.nextPending||entry.nextScheduled):entry.date);
          const dateLabel=displayedDate?displayDate(displayedDate)
            :schedule.label+' · '+schedule.values[entry.recurrenceValue-1];
          when.textContent=entry.time?dateLabel+' · '+entry.time:dateLabel;
          header.append(when);
        }
        const description=document.createElement('p');
        description.textContent=entry.description;
        const summary=document.createElement('div');
        summary.className='agenda-entry-summary';
        summary.append(description);
        if(filter==='Realizado'&&entry.completedAt){
          const completion=document.createElement('small');
          completion.className='agenda-entry-owner';
          completion.textContent='Realizado em '+completionFormat.format(new Date(entry.completedAt));
          summary.append(completion);
        }
        if(schedule){
          const details=document.createElement('small');
          details.className='agenda-entry-owner';
          const dates=[];
          if(entry.occurrenceDate){
            dates.push('Recorrente · '+schedule.label);
          }else if(entry.recurrenceStart){
            dates.push(`Datas que já passaram: ${entry.elapsedDates}`);
            if(entry.nextScheduled)dates.push(`Próxima prevista: ${displayDate(entry.nextScheduled)}`);
            if(entry.nextPending&&entry.nextPending!==entry.nextScheduled)dates.push(`Pendente desde: ${displayDate(entry.nextPending)}`);
          }else if(entry.canMaintain)dates.push('Informe a data inicial em Editar.');
          details.textContent=dates.join(' · ');
          summary.append(details);
        }
        if(filter==='Todos'){
          const status=document.createElement('small');
          status.className='agenda-entry-status';
          status.textContent=entry.status;
          summary.append(status);
        }
        if(!entry.joint&&!entry.owner){
          const owner=document.createElement('small');
          owner.className='agenda-entry-owner';
          owner.textContent=unknownOwner;
          summary.append(owner);
        }
        const actions=document.createElement('div');
        actions.className='agenda-entry-actions';
        const change=entryButton('Editar',()=>openEdit(entry));
        const archived=entry.status==='Arquivado';
        const lastAction=archived
          ?entryButton('EXCLUIR',()=>changeEntry(entry,buttons,'delete'))
          :entryButton('Arquivar',()=>changeEntry(entry,buttons,'update-status','Arquivado'));
        if(archived)lastAction.classList.add('agenda-delete');
        const buttons=[change];
        if(entry.recurrenceStart||entry.hasRecurrenceHistory)buttons.push(entryButton('Datas',()=>openDates(entry)));
        if(entry.status==='Realizado'){
          buttons.push(entryButton('NÃO realizado',()=>changeEntry(entry,buttons,'update-status','Pendente')));
        }else if(!schedule){
          buttons.push(entryButton('Realizado',()=>changeEntry(entry,buttons,'update-status','Realizado')));
        }
        buttons.push(lastAction);
        change.setAttribute('aria-haspopup','dialog');
        if(pendingChanges.has(entry.id)){
          pendingChanges.set(entry.id,buttons);
          for(const button of buttons)button.disabled=true;
        }
        actions.append(...buttons);
        header.append(actions);
        row.append(header,summary);
        list.append(row);
      }
      const empty=find('#agenda-empty');
      empty.textContent=filter===reminderFilter?'Nenhum lembrete neste filtro.':'Nenhum compromisso neste filtro.';
      empty.hidden=entries.length>0;
      pages.hidden=!offset&&!hasMore;
      previous.disabled=offset===0;
      next.disabled=!hasMore;
      find('#agenda-page').textContent='Página '+(offset/pageSize+1);
    }

    function entryButton(label,onClick){
      const button=document.createElement('button');
      button.type='button';
      button.className='button';
      button.textContent=label;
      button.addEventListener('click',onClick);
      return button;
    }

    function allowMaintenance(canMaintain){
      if(canMaintain===true)return true;
      window.alert(messages.agenda_not_owner);
      return false;
    }

    function openDates(entry){
      datesItem=entry;
      datesOffset=0;
      datesSaving=false;
      datesList.replaceChildren();
      find('#agenda-dates-description').textContent=entry.description;
      datesDialog.showModal();
      loadDates(0);
    }

    async function loadDates(targetOffset=datesOffset){
      const version=++datesVersion,id=datesItem.id;
      datesFeedback.textContent='Carregando datas…';
      datesPrevious.disabled=datesNext.disabled=true;
      try{
        const result=await api('recurrence-dates',{id,offset:targetOffset});
        if(version!==datesVersion||!datesDialog.open)return;
        datesOffset=targetOffset;
        datesPrevious.hidden=!datesOffset;
        datesNext.hidden=!result.hasMore;
        datesList.replaceChildren();
        for(const item of result.dates){
          const row=document.createElement('li'),label=document.createElement('span');
          label.textContent=displayDate(item.date);
          if(item.done){
            const check=document.createElement('span');
            check.className='agenda-date-check';
            check.setAttribute('aria-hidden','true');
            check.textContent=' ✓';
            label.append(check);
          }
          label.append(' · '+(item.done?'REALIZADO':'Pendente')+(item.previousSchedule?' · Calendário anterior':''));
          if(item.late)label.className='agenda-date-late';
          row.append(label);
          if(!result.archived&&!result.readOnly)row.append(entryButton(item.done?'Marcar como pendente':'Marcar como realizado',
            ()=>setDateStatus(item,result.revision)));
          datesList.append(row);
        }
        datesFeedback.textContent=result.dates.length?'':'Nenhuma data prevista nesta página.';
      }catch(error){
        if(error.name!=='AbortError'&&version===datesVersion&&datesDialog.open)datesFeedback.textContent=errorMessage(error);
      }finally{
        if(version===datesVersion)datesPrevious.disabled=datesNext.disabled=false;
      }
    }

    async function setDateStatus(item,revision){
      if(datesSaving)return;
      datesSaving=true;
      const version=datesVersion;
      const buttons=[...datesList.querySelectorAll('button'),datesPrevious,datesNext,datesClose];
      for(const button of buttons)button.disabled=true;
      datesFeedback.textContent='Salvando…';
      try{
        await api('recurrence-status',{id:datesItem.id,date:item.date,done:!item.done,revision});
        if(version!==datesVersion||!datesDialog.open)return;
        await loadDates();
        load();
      }catch(error){
        if(error.name!=='AbortError'&&version===datesVersion&&datesDialog.open)datesFeedback.textContent=errorMessage(error);
      }finally{
        datesSaving=false;
        for(const button of buttons)button.disabled=false;
      }
    }

    function clearSearchResult(){
      searchVersion++;
      searchFeedback.textContent='';
      list.querySelector('[data-found]')?.removeAttribute('data-found');
    }

    function closeSearch(){
      clearSearchResult();
      searchForm.reset();
      searchPanel.hidden=true;
      searchButton.setAttribute('aria-expanded','false');
    }

    async function locateEntry(){
      if(searchSubmit.disabled)return;
      clearSearchResult();
      const query=searchable(searchInput.value.trim());
      if(!query)return;
      const words=query.split(/\s+/),filter=currentFilter(),owner=ownerFilter.value;
      const version=searchVersion,listingVersion=listVersion;
      const current=()=>version===searchVersion&&listingVersion===listVersion;
      searchFeedback.textContent='Localizando…';
      try{
        let sourceOffset=0,result;
        do{
          result=await api('list-with-reminders',{filter,offset:sourceOffset,owner});
          if(!current())return;
          if(email!==result.email){
            reset(result.email);
            return;
          }
          const index=result.entries.findIndex(entry=>{
            const description=searchable(entry.description);
            return words.every(word=>description.includes(word));
          });
          if(index>=0){
            showPage(result,sourceOffset,filter);
            const match=list.children[index];
            match.dataset.found='true';
            match.tabIndex=-1;
            match.focus({preventScroll:true});
            match.scrollIntoView({block:'start'});
            searchFeedback.textContent='Compromisso localizado.';
            return;
          }
          sourceOffset+=pageSize;
        }while(result.hasMore);
        searchFeedback.textContent='Nenhum compromisso encontrado nesta lista.';
      }catch(error){
        if(error.name!=='AbortError'&&current())searchFeedback.textContent=errorMessage(error);
      }
    }

    function showPage(result,targetOffset,filter){
      email=result.email;
      knownEmail=email;
      updateGroupMembers(result.members);
      offset=targetOffset;
      access.hidden=true;
      sharingShortcut.hidden=dailyButton.hidden=searchButton.hidden=newEntry.hidden=ownerFilter.hidden=false;
      content.hidden=!daily.hidden;
      renderEntries(result.entries,result.hasMore,filter);
    }

    async function load(targetOffset=offset,notice='',jumpToRealized=false){
      const version=++listVersion;
      const filter=currentFilter();
      const owner=ownerFilter.value;
      clearSearchResult();
      feedback.textContent='Carregando compromissos…';
      searchSubmit.disabled=true;
      previous.disabled=next.disabled=true;
      try{
        const result=await api('list-with-reminders',{filter,offset:targetOffset,owner});
        if(version!==listVersion)return;
        if(email&&email!==result.email){
          reset(result.email);
          return;
        }
        if(jumpToRealized&&!targetOffset&&result.realizedOffset>0){
          load(result.realizedOffset,notice,true);
          return;
        }
        if(targetOffset&&result.entries.length===0){
          load(Math.max(0,targetOffset-pageSize),notice);
          return;
        }
        showPage(result,targetOffset,filter);
        if(jumpToRealized)[...list.querySelectorAll('[data-before-now]')].at(-1)?.scrollIntoView({block:'start'});
        feedback.textContent=notice;
      }catch(error){
        if(error.name==='AbortError'||version!==listVersion)return;
        feedback.textContent=errorMessage(error);
      }finally{
        if(version===listVersion)searchSubmit.disabled=false;
      }
    }

    async function changeEntry(entry,buttons,operation,status){
      if(pendingChanges.has(entry.id)||entry.status===status)return;
      const deleting=operation==='delete';
      if(deleting&&!allowMaintenance(entry.canMaintain))return;
      const reopening=status==='Pendente';
      if(deleting&&entry.needsOwner){
        window.alert(messages.agenda_owner_required_for_delete);
        return;
      }
      if(deleting&&(entry.status!=='Arquivado'||!window.confirm('Excluir definitivamente este compromisso?')))return;
      const session=generation;
      pendingChanges.set(entry.id,buttons);
      for(const button of buttons)button.disabled=true;
      feedback.textContent=deleting?'Excluindo compromisso…':'Alterando status…';
      let notice='';
      try {
        const target={id:entry.id,revision:entry.revision};
        if(reopening&&entry.occurrenceDate){
          await api('recurrence-status',{...target,date:entry.occurrenceDate,done:false});
        }else{
          await api(operation,{...target,status});
        }
        notice=reopening?'Compromisso voltou a ficar pendente.'
          :deleting?'Compromisso excluído.'
          :status==='Realizado'?'Compromisso marcado como realizado.':'Compromisso arquivado.';
      }catch(error){
        if(error.name==='AbortError')return;
        if(error.message==='agenda_conflict')notice='O compromisso já mudou. Confira o status atual.';
        else feedback.textContent=errorMessage(error);
      }finally{
        if(session===generation){
          for(const button of pendingChanges.get(entry.id))button.disabled=false;
          pendingChanges.delete(entry.id);
        }
      }
      if(notice&&session===generation)load(offset,notice);
    }

    function fillOwners(select,value){
      select.replaceChildren(new Option(groupLabel,groupOwner),...groupMembers.map(address=>new Option(address,address)));
      if(value==='')select.add(new Option(unknownOwner,''));
      select.value=value;
    }

    function updateGroupMembers(addresses){
      groupMembers=addresses;
      fillOwners(ownerFilter,groupMembers.includes(ownerFilter.value)?ownerFilter.value:groupOwner);
    }

    function updateRecurrenceValue(value=''){
      const schedule=schedules[recurrence.value];
      find('#agenda-recurrence-value-field').hidden=!schedule;
      recurrenceValue.disabled=!schedule;
      if(!schedule)return;
      find('#agenda-recurrence-value-label').textContent=schedule.field;
      recurrenceValue.replaceChildren(new Option('Selecione',''),...schedule.values.map((label,index)=>new Option(label,index+1)));
      recurrenceValue.value=value;
    }

    function showRecurrence(value=''){
      const enabled=recurring.checked;
      const fields=find('#agenda-recurrence-fields');
      fields.hidden=fields.disabled=!enabled;
      find('#agenda-date-field').hidden=enabled;
      date.disabled=enabled||editReminder;
      completeOption.hidden=completeOption.disabled=enabled;
      editStatus.options[0].textContent=enabled?'Recorrente':'Atrasado/Agendado conforme data e hora';
      if(enabled&&editStatus.value==='Realizado')editStatus.value='automatic';
      updateRecurrenceValue(value);
    }

    function openEdit(item){
      if(item&&!allowMaintenance(item.canMaintain))return;
      editItem=item;
      editReminder=item?item.reminder===true:daily.hidden&&currentFilter()===reminderFilter;
      const kind=editReminder?'lembrete':'compromisso';
      createId=item?null:crypto.randomUUID();
      editForm.reset();
      stopDictation();
      const dictateButton=find('[data-agenda-dictate]');
      dictation=window.FarolDictation?.setup(dictateButton,find('#agenda-voice-status'),
        editForm.elements.description,{fieldLabel:'Descrição',iconOnly:true});
      if(!dictation)dictateButton.disabled=true;
      const defaultOwner=editReminder?ownerFilter.value:email;
      const owner=item?(item.joint?groupOwner:item.owner||''):defaultOwner;
      fillOwners(editOwner,owner);
      editOwner.required=!item||Boolean(owner);
      sharedEditing.checked=item?.sharedEditing===true;
      editFeedback.textContent='';
      editTitle.textContent=(item?'Editar ':'Novo ')+kind;
      save.textContent='Salvar '+kind;
      convert.hidden=!item||editReminder;
      find('#agenda-scheduling-fields').hidden=time.disabled=editReminder;
      find('#agenda-status-field').hidden=!item||editReminder;
      editStatus.disabled=editReminder;
      find('#agenda-recurrence-toggle').hidden=Boolean(item&&!item.recurrence);
      recurring.disabled=Boolean(item)||editReminder;
      recurring.checked=Boolean(item?.recurrence);
      recurrence.value=item?.recurrence||'';
      recurrenceStart.value=item?.recurrenceStart||'';
      if(item){
        for(const key of ['date','time','description'])editForm.elements[key].value=item[key]??'';
        if(['Realizado','Arquivado'].includes(item.status))editStatus.value=item.status;
      }
      showRecurrence(item?.recurrenceValue??'');
      save.disabled=convert.disabled=false;
      edit.showModal();
      editTitle.focus({preventScroll:true});
    }

    function stopDictation(){
      dictation?.dispose();
      dictation=null;
    }

    find('[data-agenda-connect]').addEventListener('click',openConnection);
    newEntry.addEventListener('click',()=>openEdit(null));
    dailyButton.addEventListener('click',()=>{
      const opening=daily.hidden;
      daily.hidden=!opening;
      content.hidden=opening;
      dailyButton.setAttribute('aria-pressed',String(opening));
      newEntry.textContent=!opening&&currentFilter()===reminderFilter?'Novo lembrete':'Novo compromisso';
      if(opening){
        closeSearch();
        loadDaily(agendaToday.format(new Date()));
      }
      else dailyVersion++;
    });
    searchButton.addEventListener('click',()=>{
      if(!searchPanel.hidden){
        closeSearch();
        return;
      }
      if(!daily.hidden)dailyButton.click();
      searchPanel.hidden=false;
      searchButton.setAttribute('aria-expanded','true');
      searchInput.focus();
    });
    find('[data-agenda-close-search]').addEventListener('click',()=>{
      closeSearch();
      searchButton.focus();
    });
    find('[data-calendar-today]').addEventListener('click',()=>loadDaily(agendaToday.format(new Date())));
    dailyPrevious.addEventListener('click',()=>loadDaily(addDays(dailyCenter,-29)));
    dailyNext.addEventListener('click',()=>loadDaily(addDays(dailyCenter,29)));
    recurring.addEventListener('change',()=>{
      showRecurrence(recurrenceValue.value);
      if(recurring.checked)recurrence.focus();
    });
    recurrence.addEventListener('change',()=>updateRecurrenceValue());
    closeEdit.addEventListener('click',()=>edit.close());
    edit.addEventListener('close',()=>{if(!edit.open)stopDictation();});
    datesClose.addEventListener('click',()=>datesDialog.close());
    datesPrevious.addEventListener('click',()=>loadDates(datesOffset-datesPageSize));
    datesNext.addEventListener('click',()=>loadDates(datesOffset+datesPageSize));
    datesDialog.addEventListener('cancel',event=>{if(datesSaving)event.preventDefault();});
    edit.addEventListener('cancel',event=>{if(closeEdit.disabled)event.preventDefault();});

    async function saveEntry(converting=false){
      if(save.disabled)return;
      if(dictation?.active){
        editFeedback.textContent='Encerre o ditado e revise a descrição antes de salvar.';
        return;
      }
      const session=generation;
      const changedStart=Boolean(editItem?.recurrence)&&recurrenceStart.value!==(editItem.recurrenceStart||'');
      const sameFrequency=editItem?.recurrence===recurrence.value&&editItem?.recurrenceValue===Number(recurrenceValue.value);
      save.disabled=convert.disabled=closeEdit.disabled=true;
      editFeedback.textContent='Salvando…';
      try{
        const fields=Object.fromEntries(new FormData(editForm));
        delete fields.recurring;
        fields.sharedEditing=sharedEditing.checked;
        if(!fields.owner)delete fields.owner;
        if(recurring.checked)fields.recurrenceValue=Number(fields.recurrenceValue);
        const operation=converting?'convert-reminder':(editItem?'edit':'create')+(editReminder?'-reminder':'');
        const data=converting?{description:fields.description,owner:fields.owner,sharedEditing:fields.sharedEditing}:fields;
        await api(operation,{...data,id:editItem?.id||createId,revision:editItem?.revision});
        edit.close();
        const notice=converting?'Compromisso transformado em lembrete.'
          :changedStart?`Data inicial alterada para ${displayDate(fields.recurrenceStart)}. Vencimentos recalculados.`:'';
        load(editItem?offset:0,notice);
        if(!daily.hidden)loadDaily(dailyCenter,dailyDays.scrollLeft);
      }catch(error){
        if(error.name!=='AbortError'){
          editFeedback.textContent=changedStart&&sameFrequency&&error.message==='agenda_recurrence_locked'
            ?messages.agenda_recurrence_start_setup_required:errorMessage(error);
        }
        if(error.message==='agenda_conflict')load();
      }finally{
        closeEdit.disabled=false;
        if(session===generation)save.disabled=convert.disabled=false;
      }
    }

    editForm.addEventListener('submit',event=>{
      event.preventDefault();
      saveEntry();
    });
    convert.addEventListener('click',()=>{
      if(!convert.hidden&&editOwner.reportValidity()&&editForm.elements.description.reportValidity())saveEntry(true);
    });

    function applyFilters(){
      newEntry.textContent=daily.hidden&&currentFilter()===reminderFilter?'Novo lembrete':'Novo compromisso';
      list.replaceChildren();
      pages.hidden=find('#agenda-empty').hidden=true;
      offset=0;
      load(0,'',currentFilter()==='Realizado');
      if(!daily.hidden)loadDaily(dailyCenter);
    }
    find('.agenda-filters').addEventListener('change',applyFilters);
    searchForm.addEventListener('submit',event=>{
      event.preventDefault();
      locateEntry();
    });
    searchInput.addEventListener('input',clearSearchResult);
    ownerFilter.addEventListener('change',applyFilters);
    previous.addEventListener('click',()=>load(offset-pageSize));
    next.addEventListener('click',()=>load(offset+pageSize));
    view={cancel,reset,unmountSharing:sharing.unmount,get email(){return email;}};
    load(0);
  }

  function mountFinanceAccounts(dialog,shortcut,api){
    const form=dialog.querySelector('form');
    const fieldsBox=form.querySelector('fieldset');
    const {parentId,accountName,type,order}=form.elements;
    const close=dialog.querySelector('[data-finance-close]');
    const save=form.querySelector('button[type="submit"]');
    const cancelEdit=form.querySelector('[data-finance-cancel-edit]');
    const prompt=form.querySelector('legend');
    const status=dialog.querySelector('[role="status"]');
    const list=dialog.querySelector('.finance-accounts');
    const empty=dialog.querySelector('[data-finance-empty]');
    const labels={entrada:'Entrada',saida:'Saída',totalizador:'Totalizador'};
    let group,ordered=[],editing=null,createId,request=0;

    function updateType(){
      const hasChildren=editing&&ordered.some(account=>account.parentId===editing.id);
      type.disabled=!parentId.value||Boolean(hasChildren);
      if(type.disabled)type.value='totalizador';
    }

    function edit(account=null){
      editing=account;
      createId=account?null:crypto.randomUUID();
      form.reset();
      parentId.replaceChildren(new Option('Sem conta mãe', ''));
      let descendantDepth=Infinity;
      for(const candidate of ordered){
        if(candidate.id===account?.id){
          descendantDepth=candidate.depth;
          continue;
        }
        if(candidate.depth>descendantDepth)continue;
        descendantDepth=Infinity;
        if(candidate.type==='totalizador'){
          const indent='— '.repeat(Math.min(candidate.depth,6));
          parentId.add(new Option(indent+candidate.name,candidate.id));
        }
      }
      parentId.value=account?.parentId||'';
      accountName.value=account?.name||'';
      type.value=account?.type||'totalizador';
      order.value=account?.order??1;
      prompt.textContent=account?'Alterar conta':'Nova conta';
      cancelEdit.hidden=!account;
      updateType();
    }

    function render(result){
      group=result.group;
      const children=new Map();
      for(const account of result.accounts){
        if(!children.has(account.parentId))children.set(account.parentId,[]);
        children.get(account.parentId).push(account);
      }
      const pending=[...(children.get(null)||[])].reverse().map(account=>({...account,depth:0}));
      ordered=[];
      while(pending.length){
        const account=pending.pop();
        ordered.push(account);
        const branch=children.get(account.id)||[];
        for(let index=branch.length-1;index>=0;index--){
          pending.push({...branch[index],depth:account.depth+1,parentName:account.name});
        }
      }
      const rows=document.createDocumentFragment();
      for(const account of ordered){
        const row=document.createElement('li');
        row.style.setProperty('--finance-indent',Math.min(account.depth,5));
        const details=document.createElement('div');
        const title=document.createElement('strong');
        title.textContent=account.name;
        const summary=document.createElement('small');
        summary.textContent=[account.parentName,labels[account.type],'Ordem '+account.order].filter(Boolean).join(' · ');
        details.append(title,summary);
        const change=document.createElement('button');
        change.className='button';
        change.type='button';
        change.textContent='Alterar';
        change.setAttribute('aria-label','Alterar conta '+account.name);
        change.addEventListener('click',()=>{
          edit(account);
          status.textContent='';
          accountName.focus();
        });
        row.append(details,change);
        rows.append(row);
      }
      list.replaceChildren(rows);
      empty.hidden=ordered.length>0;
      edit();
      form.hidden=false;
    }

    async function run(operation,fields={}){
      const current=++request;
      close.disabled=save.disabled=true;
      fieldsBox.disabled=list.inert=true;
      status.textContent=operation==='finance-accounts'?'Carregando contas…':'Salvando conta…';
      try{
        const result=await api(operation,fields);
        if(current!==request)return;
        render(result);
        status.textContent=operation==='finance-accounts'?'':'Conta salva.';
      }catch(error){
        if(current===request&&error.name!=='AbortError')status.textContent=errorMessage(error);
      }finally{
        if(current===request){
          close.disabled=save.disabled=false;
          fieldsBox.disabled=list.inert=false;
        }
      }
    }

    shortcut.addEventListener('click',()=>{
      form.hidden=empty.hidden=true;
      list.replaceChildren();
      dialog.showModal();
      run('finance-accounts');
    });
    close.addEventListener('click',()=>dialog.close());
    dialog.addEventListener('cancel',event=>{if(close.disabled)event.preventDefault();});
    parentId.addEventListener('change',updateType);
    cancelEdit.addEventListener('click',()=>{edit();accountName.focus();});
    form.addEventListener('submit',event=>{
      event.preventDefault();
      if(save.disabled)return;
      run(editing?'finance-edit':'finance-create',{
        group,id:editing?.id||createId,parentId:parentId.value||null,name:accountName.value,
        type:type.value,order:order.valueAsNumber,revision:editing?.revision
      });
    });

    return {
      reset(){
        request++;
        if(dialog.open)dialog.close();
        list.replaceChildren();
        form.reset();
        parentId.replaceChildren();
        ordered=[];
        editing=group=createId=null;
        status.textContent='';
      }
    };
  }

  function mountFinance(root,openConnection,sharingShortcut){
    const options=['Real X Orç.','Orçamento','Realizado'];
    let controller=new AbortController(),email=null;
    root.innerHTML=`
      <div class="agenda-heading finance-heading">
        <h1 id="agenda-title">Finanças</h1>
        <button id="finance-setup" class="button" type="button" aria-haspopup="dialog" hidden>Parametrização</button>
        <button id="finance-import" class="button" type="button" aria-haspopup="dialog" hidden>Carga</button>
      </div>
      <p id="finance-feedback" role="status"></p>
      <button id="finance-connect" class="button primary" type="button" hidden>Conectar conta Pessoal</button>
      <div id="finance-content" hidden>
        <div class="agenda-filters" role="group" aria-label="Opções de finanças">
          ${options.map((option,index)=>`<label><input type="radio" name="finance-view" value="${option}" ${index===0?'checked':''}><span>${option}</span></label>`).join('')}
        </div>
        <section id="finance-placeholder" aria-labelledby="finance-view-title">
          <h2 id="finance-view-title">${options[0]}</h2>
          <p>Em desenvolvimento.</p>
        </section>
        <section id="finance-report" aria-labelledby="finance-report-title" hidden></section>
      </div>
      <dialog id="finance-accounts-dialog" aria-labelledby="finance-accounts-title">
        <div class="dialog-heading">
          <h2 id="finance-accounts-title">Cadastro de Contas</h2>
          <button class="button" type="button" data-finance-close autofocus>Fechar</button>
        </div>
        <p role="status"></p>
        <form hidden>
          <fieldset>
            <legend>Nova conta</legend>
            <label class="field">Conta mãe
              <select class="form-control" name="parentId"></select>
            </label>
            <label class="field">Conta
              <input class="form-control" name="accountName" type="text" maxlength="160" required>
            </label>
            <div class="finance-fields">
              <label class="field">Tipo
                <select class="form-control" name="type">
                  <option value="totalizador">Totalizador</option>
                  <option value="entrada">Entrada</option>
                  <option value="saida">Saída</option>
                </select>
              </label>
              <label class="field">Ordem
                <input class="form-control" type="number" name="order" min="1" max="2147483647" step="1" value="1" required>
              </label>
            </div>
            <div class="button-row">
              <button class="button primary" type="submit">Salvar conta</button>
              <button class="button" type="button" data-finance-cancel-edit hidden>Cancelar alteração</button>
            </div>
          </fieldset>
        </form>
        <p data-finance-empty hidden>Nenhuma conta cadastrada neste grupo.</p>
        <ul class="finance-accounts" aria-label="Contas do grupo"></ul>
      </dialog>`;
    const feedback=root.querySelector('#finance-feedback'),content=root.querySelector('#finance-content');
    const connect=root.querySelector('#finance-connect');
    const setup=root.querySelector('#finance-setup');
    const importButton=root.querySelector('#finance-import');
    const optionsGroup=content.querySelector('.agenda-filters');
    const initialOption=optionsGroup.querySelector('input');
    const title=content.querySelector('#finance-view-title');
    const placeholder=content.querySelector('#finance-placeholder');
    const sharing=mountSharing(sharingShortcut,api,()=>email);
    const accounts=mountFinanceAccounts(root.querySelector('#finance-accounts-dialog'),setup,api);
    const importer=window.FarolFinanceImport?.mount(root,importButton,api);
    const report=window.FarolFinanceReport?.mount(root.querySelector('#finance-report'),api);

    function cancel(){
      controller.abort();
      sharing.reset();
      accounts.reset();
      importer?.reset();
      report?.reset();
    }

    function reset(activeEmail){
      cancel();
      controller=new AbortController();
      email=null;
      initialOption.checked=true;
      title.textContent=initialOption.value;
      placeholder.hidden=false;
      sharingShortcut.hidden=content.hidden=setup.hidden=importButton.hidden=true;
      connect.hidden=activeEmail!==null;
      feedback.textContent=activeEmail===null?'Conecte sua conta Google na Pessoal para acessar as Finanças.':'';
      if(activeEmail)load();
    }

    async function api(operation,fields={}){
      const signal=controller.signal;
      try{
        return await requestAgenda(operation,email,signal,fields);
      }catch(error){
        if(signal.aborted)throw cancelled();
        if(connectionErrors.includes(error.message)){
          reset(null);
          if(error.message==='temporary_active'){
            connect.hidden=true;
            feedback.textContent=messages.temporary_active;
          }else if(error.message==='account_changed')load();
          throw cancelled();
        }
        throw error;
      }
    }

    async function load(){
      feedback.textContent='Carregando o grupo…';
      try{
        const result=await api('group');
        knownEmail=email=result.email;
        connect.hidden=true;
        sharingShortcut.hidden=content.hidden=setup.hidden=false;
        importButton.hidden=!importer;
        feedback.textContent='';
      }catch(error){
        if(error.name!=='AbortError')feedback.textContent=errorMessage(error);
      }
    }

    connect.addEventListener('click',openConnection);
    optionsGroup.addEventListener('change',event=>{
      title.textContent=event.target.value;
      const showReport=report&&event.target.value==='Realizado';
      placeholder.hidden=Boolean(showReport);
      if(showReport)report.show();
      else report?.reset();
    });
    view={cancel,reset,unmountSharing:sharing.unmount,get email(){return email;}};
    load();
  }

  window.FarolAgenda={mount,mountFinance,unmount,connectionChanged};
})();
