'use strict';

(() => {
  const reminderFilter='Lembretes';
  const filters=['Todos','Atrasado/Agendado','Recorrente',reminderFilter,'Realizado','Arquivado'];
  const schedules={
    semanal:{label:'Semanal',field:'Dia da semana',values:['Segunda-feira','Terça-feira','Quarta-feira','Quinta-feira','Sexta-feira','Sábado','Domingo']},
    mensal:{label:'Mensal',field:'Dia do mês',values:Array.from({length:31},(_,index)=>'Dia '+(index+1))},
    anual:{label:'Anual',field:'Mês',values:['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro']}
  };
  const pageSize=50;
  const datesPageSize=20;
  const displayDate=value=>value.split('-').reverse().join('/');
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
    agenda_member_group:'Este e-mail já tem compromissos ou participa de outro grupo compartilhado.',
    agenda_conflict:'O compromisso foi alterado. Feche a janela e abra o compromisso novamente.',
    agenda_setup_required:'As tabelas da Agenda Pessoal ainda precisam ser preparadas no Supabase.',
    agenda_optional_time_setup_required:'O banco ainda exige horário. A administração do FAROL precisa aplicar o SQL atualizado da Agenda Pessoal.',
    not_configured:'A conexão Google ainda precisa ser configurada.',
    temporary_active:'Encerre a Conexão temporária e conecte sua conta Google na Pessoal.'
  };
  let view=null,knownEmail;

  function connectionChanged(email,force=false){
    if(!force&&knownEmail===email&&(!view?.email||view.email===email))return;
    knownEmail=email;
    view?.reset(email);
  }

  function unmount(){
    view?.cancel();
    view?.removeSharingShortcut();
    view=null;
  }

  function mount(root,openConnection,sharingShortcut){
    let generation=0,controller=new AbortController(),email=null,offset=0,listVersion=0,editItem=null,createId=null;
    let groupMembers=[];
    let editReminder=false;
    let datesItem=null,datesVersion=0,datesOffset=0,datesSaving=false;
    const pendingChanges=new Map();
    const mobile=window.matchMedia?.('(max-width:600px), (max-width:950px) and (hover:none) and (pointer:coarse)').matches;
    const initialFilter=mobile?'Atrasado/Agendado':'Todos';
    root.innerHTML=`
      <div class="agenda-heading">
        <h1 id="agenda-title">Agenda Pessoal</h1>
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
          ${filters.map(status=>`<label><input type="radio" name="agenda-filter" value="${status}" ${status===initialFilter?'checked':''}><span>${status}</span></label>`).join('')}
        </div>
        <ul class="agenda-list" aria-label="Compromissos"></ul>
        <p id="agenda-empty" hidden>Nenhum compromisso neste filtro.</p>
        <div class="button-row agenda-pages" hidden>
          <button class="button" type="button" data-agenda-previous>Página anterior</button>
          <span id="agenda-page"></span>
          <button class="button" type="button" data-agenda-next>Próxima página</button>
        </div>
      </div>
      <dialog id="agenda-sharing" aria-labelledby="agenda-sharing-title">
        <h2 id="agenda-sharing-title">Compartilhamento</h2>
        <p>Todos os membros podem ver e editar os compromissos. Confira o endereço antes de adicionar.</p>
        <ul id="agenda-members" aria-label="E-mails do grupo"></ul>
        <form id="agenda-member-form">
          <div class="agenda-fields">
            <label class="field">Início do e-mail
              <input class="form-control" name="local" required maxlength="64" autocapitalize="off" spellcheck="false" pattern="[A-Za-z0-9_.+\\-]+">
            </label>
            <label class="field">Domínio
              <select class="form-control" name="domain" required>
                <option value="" selected disabled>Selecione</option>
                <option>@escola.pr.gov.br</option>
                <option>@gmail.com</option>
              </select>
            </label>
          </div>
          <button class="button primary" type="submit" disabled>Adicionar e-mail</button>
        </form>
        <p id="agenda-member-feedback" role="status"></p>
        <form method="dialog"><button class="button">Fechar</button></form>
      </dialog>
      <dialog id="agenda-edit" aria-labelledby="agenda-edit-title">
        <h2 id="agenda-edit-title" tabindex="-1" autofocus></h2>
        <form id="agenda-edit-form">
          <label class="field">Responsável
            <select class="form-control" name="owner"></select>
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
          <label class="field">Descrição <textarea class="form-control" name="description" rows="4" maxlength="4000" required></textarea></label>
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
    const pages=find('.agenda-pages'),previous=find('[data-agenda-previous]'),next=find('[data-agenda-next]');
    const sharing=find('#agenda-sharing'),memberForm=find('#agenda-member-form'),memberFeedback=find('#agenda-member-feedback');
    const members=find('#agenda-members'),addMember=find('#agenda-member-form button');
    const edit=find('#agenda-edit'),editForm=find('#agenda-edit-form'),editFeedback=find('#agenda-edit-feedback');
    const editTitle=find('#agenda-edit-title');
    const save=find('#agenda-edit-form button[type="submit"]');
    const convert=find('[data-agenda-convert]');
    const closeSharing=find('#agenda-sharing form[method="dialog"] button');
    const closeEdit=find('[data-agenda-cancel]');
    const datesDialog=find('#agenda-dates'),datesList=find('#agenda-dates-list'),datesFeedback=find('#agenda-dates-feedback');
    const datesPrevious=find('#agenda-dates-previous'),datesNext=find('#agenda-dates-next'),datesClose=find('#agenda-dates-close');
    const {date,time,recurring,recurrence,recurrenceValue,recurrenceStart,status:editStatus,owner:editOwner}=editForm.elements;
    const completeOption=editStatus.querySelector('option[value="Realizado"]');
    const errorMessage=error=>messages[error.message]||'Não foi possível concluir a operação. Tente novamente.';

    async function api(operation,fields={}){
      const version=generation;
      const response=await fetch('/api/google/personal-agenda',{
        method:'POST',credentials:'same-origin',cache:'no-store',signal:controller.signal,
        headers:{'Content-Type':'application/json','X-Farol-Request':'1'},
        body:JSON.stringify({operation,expectedEmail:email,...fields})
      });
      const result=await response.json();
      if(version!==generation)throw new DOMException('Consulta cancelada','AbortError');
      if(!response.ok){
        if(['login_required','account_changed','temporary_active'].includes(result.error)){
          reset(null);
          if(result.error==='temporary_active'){
            access.hidden=true;
            feedback.textContent=messages.temporary_active;
          }else if(result.error==='account_changed'){
            load(0);
          }
          throw new DOMException('Conexão alterada','AbortError');
        }
        throw new Error(result.error||'agenda_unavailable');
      }
      return result;
    }

    function cancel(){
      generation++;
      controller.abort();
      pendingChanges.clear();
      if(sharing.open)sharing.close();
      if(edit.open)edit.close();
      if(datesDialog.open)datesDialog.close();
    }

    function reset(activeEmail){
      cancel();
      controller=new AbortController();
      email=null;
      offset=0;
      updateGroupMembers([]);
      list.replaceChildren();
      members.replaceChildren();
      editForm.reset();
      memberForm.reset();
      find(`input[name="agenda-filter"][value="${initialFilter}"]`).checked=true;
      newEntry.textContent='Novo compromisso';
      sharingShortcut.hidden=newEntry.hidden=content.hidden=ownerFilter.hidden=true;
      access.hidden=activeEmail!==null;
      feedback.textContent=activeEmail===null?'Conecte sua conta Google na Pessoal para acessar a agenda.':'';
      if(activeEmail)load(0);
    }

    function renderEntries(entries,hasMore,filter){
      list.replaceChildren();
      for(const entry of entries){
        const row=document.createElement('li');
        row.className='agenda-entry';
        row.dataset.status=entry.status;
        const header=document.createElement('div');
        header.className='agenda-entry-header';
        const schedule=schedules[entry.recurrence];
        if(!entry.reminder){
          const when=document.createElement('strong');
          const dateLabel=schedule
            ?schedule.label+' · '+schedule.values[entry.recurrenceValue-1]
            :displayDate(entry.date);
          when.textContent=entry.time?dateLabel+' · '+entry.time:dateLabel;
          header.append(when);
        }
        const description=document.createElement('p');
        description.textContent=entry.description;
        const summary=document.createElement('div');
        summary.className='agenda-entry-summary';
        summary.append(description);
        if(schedule){
          const details=document.createElement('small');
          details.className='agenda-entry-owner';
          const dates=[];
          if(entry.recurrenceStart){
            dates.push(`Datas que já passaram: ${entry.elapsedDates}`);
            if(entry.nextScheduled)dates.push(`Próxima prevista: ${displayDate(entry.nextScheduled)}`);
            if(entry.nextPending&&entry.nextPending!==entry.nextScheduled)dates.push(`Pendente desde: ${displayDate(entry.nextPending)}`);
          }else dates.push('Informe a data inicial em Editar.');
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
        if(!schedule)buttons.push(entryButton('Realizado',()=>changeEntry(entry,buttons,'update-status','Realizado')));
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
          label.textContent=displayDate(item.date)+' · '+(item.done?'Realizado':'Pendente')+
            (item.previousSchedule?' · Calendário anterior':'');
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

    async function load(targetOffset=offset,notice=''){
      const version=++listVersion;
      const filter=currentFilter();
      const owner=ownerFilter.value;
      feedback.textContent='Carregando compromissos…';
      previous.disabled=next.disabled=true;
      try{
        const result=await api('list-with-reminders',{filter,offset:targetOffset,owner});
        if(version!==listVersion)return;
        if(email&&email!==result.email){
          reset(result.email);
          return;
        }
        if(targetOffset&&result.entries.length===0){
          load(Math.max(0,targetOffset-pageSize),notice);
          return;
        }
        email=result.email;
        knownEmail=email;
        updateGroupMembers(result.members);
        offset=targetOffset;
        access.hidden=true;
        sharingShortcut.hidden=newEntry.hidden=content.hidden=ownerFilter.hidden=false;
        renderEntries(result.entries,result.hasMore,filter);
        feedback.textContent=notice;
      }catch(error){
        if(error.name==='AbortError'||version!==listVersion)return;
        feedback.textContent=errorMessage(error);
      }
    }

    async function changeEntry(entry,buttons,operation,status){
      if(pendingChanges.has(entry.id)||entry.status===status)return;
      const deleting=operation==='delete';
      if(deleting&&(entry.status!=='Arquivado'||!window.confirm('Excluir definitivamente este compromisso?')))return;
      const session=generation;
      pendingChanges.set(entry.id,buttons);
      for(const button of buttons)button.disabled=true;
      feedback.textContent=deleting?'Excluindo compromisso…':'Alterando status…';
      let notice='';
      try {
        await api(operation,{id:entry.id,revision:entry.revision,status});
        notice=deleting?'Compromisso excluído.':status==='Realizado'?'Compromisso marcado como realizado.':'Compromisso arquivado.';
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

    function renderMembers(addresses){
      updateGroupMembers(addresses);
      members.replaceChildren();
      for(const address of addresses){
        const item=document.createElement('li');
        item.textContent=address+(address===email?' (você)':'');
        members.append(item);
      }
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
      editItem=item;
      editReminder=item?item.reminder===true:currentFilter()===reminderFilter;
      const kind=editReminder?'lembrete':'compromisso';
      createId=item?null:crypto.randomUUID();
      editForm.reset();
      const owner=item?(item.joint?groupOwner:item.owner||''):ownerFilter.value;
      fillOwners(editOwner,owner);
      editOwner.required=!item||Boolean(owner);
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

    async function openSharing(){
      const session=generation;
      memberForm.reset();
      members.replaceChildren();
      addMember.disabled=true;
      memberFeedback.textContent='Carregando o grupo…';
      sharing.showModal();
      try {
        const result=await api('members');
        renderMembers(result.members);
        memberFeedback.textContent='';
      }catch(error){
        if(error.name!=='AbortError')memberFeedback.textContent=errorMessage(error);
      }finally{
        if(session===generation)addMember.disabled=false;
      }
    }
    find('[data-agenda-connect]').addEventListener('click',openConnection);
    newEntry.addEventListener('click',()=>openEdit(null));
    recurring.addEventListener('change',()=>{
      showRecurrence(recurrenceValue.value);
      if(recurring.checked)recurrence.focus();
    });
    recurrence.addEventListener('change',()=>updateRecurrenceValue());
    sharingShortcut.addEventListener('click',openSharing);
    closeEdit.addEventListener('click',()=>edit.close());
    datesClose.addEventListener('click',()=>datesDialog.close());
    datesPrevious.addEventListener('click',()=>loadDates(datesOffset-datesPageSize));
    datesNext.addEventListener('click',()=>loadDates(datesOffset+datesPageSize));
    datesDialog.addEventListener('cancel',event=>{if(datesSaving)event.preventDefault();});
    sharing.addEventListener('cancel',event=>{if(closeSharing.disabled)event.preventDefault();});
    edit.addEventListener('cancel',event=>{if(closeEdit.disabled)event.preventDefault();});

    memberForm.addEventListener('submit',async event=>{
      event.preventDefault();
      if(addMember.disabled)return;
      const session=generation;
      addMember.disabled=closeSharing.disabled=true;
      memberFeedback.textContent='Salvando…';
      try{
        const member=memberForm.elements.local.value+memberForm.elements.domain.value;
        renderMembers((await api('add-member',{member})).members);
        memberForm.reset();
        memberFeedback.textContent='Relação do grupo atualizada.';
      }catch(error){
        if(error.name!=='AbortError')memberFeedback.textContent=errorMessage(error);
      }finally{
        closeSharing.disabled=false;
        if(session===generation)addMember.disabled=false;
      }
    });

    async function saveEntry(converting=false){
      if(save.disabled)return;
      const session=generation;
      const changedStart=Boolean(editItem?.recurrence)&&recurrenceStart.value!==(editItem.recurrenceStart||'');
      const sameFrequency=editItem?.recurrence===recurrence.value&&editItem?.recurrenceValue===Number(recurrenceValue.value);
      save.disabled=convert.disabled=closeEdit.disabled=true;
      editFeedback.textContent='Salvando…';
      try{
        const fields=Object.fromEntries(new FormData(editForm));
        delete fields.recurring;
        if(!fields.owner)delete fields.owner;
        if(recurring.checked)fields.recurrenceValue=Number(fields.recurrenceValue);
        const operation=converting?'convert-reminder':(editItem?'edit':'create')+(editReminder?'-reminder':'');
        const data=converting?{description:fields.description,owner:fields.owner}:fields;
        await api(operation,{...data,id:editItem?.id||createId,revision:editItem?.revision});
        edit.close();
        const notice=converting?'Compromisso transformado em lembrete.'
          :changedStart?`Data inicial alterada para ${displayDate(fields.recurrenceStart)}. Vencimentos recalculados.`:'';
        load(editItem?offset:0,notice);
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
      newEntry.textContent=currentFilter()===reminderFilter?'Novo lembrete':'Novo compromisso';
      list.replaceChildren();
      pages.hidden=find('#agenda-empty').hidden=true;
      offset=0;
      load();
    }
    find('.agenda-filters').addEventListener('change',applyFilters);
    ownerFilter.addEventListener('change',applyFilters);
    previous.addEventListener('click',()=>load(offset-pageSize));
    next.addEventListener('click',()=>load(offset+pageSize));
    view={cancel,reset,removeSharingShortcut(){
      sharingShortcut.removeEventListener('click',openSharing);
      sharingShortcut.hidden=true;
    },get email(){return email;}};
    load(0);
  }

  window.FarolAgenda={mount,unmount,connectionChanged};
})();
