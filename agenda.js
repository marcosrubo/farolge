'use strict';

(() => {
  const filters=['Todos','Atrasado','Agendado','Realizado','Arquivado'];
  const pageSize=50;
  const messages={
    invalid_agenda:'Confira a data, a hora e a descrição do compromisso.',
    invalid_agenda_email:'Informe um endereço válido em um dos domínios da lista.',
    agenda_member_group:'Este e-mail já tem compromissos ou participa de outro grupo compartilhado.',
    agenda_conflict:'O compromisso foi alterado. Feche a janela, atualize a lista e tente novamente.',
    agenda_setup_required:'As tabelas da Agenda Pessoal ainda precisam ser preparadas no Supabase.',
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
    view=null;
  }

  function mount(root,openConnection){
    let generation=0,controller=new AbortController(),email=null,offset=0,listVersion=0,editItem=null,createId=null;
    root.innerHTML=`
      <h1>Agenda Pessoal</h1>
      <div id="agenda-access" hidden>
        <button class="button primary" type="button" data-agenda-connect>Conectar conta Pessoal</button>
      </div>
      <div id="agenda-toolbar" class="button-row" hidden>
        <button class="button primary" type="button" data-agenda-sharing aria-haspopup="dialog">Compartilhamento</button>
        <button class="button" type="button" data-agenda-new aria-haspopup="dialog">Novo compromisso</button>
      </div>
      <p id="agenda-feedback" role="status"></p>
      <button class="button" type="button" data-agenda-refresh hidden>Atualizar lista</button>
      <div id="agenda-content" hidden>
        <fieldset class="agenda-filters">
          <legend>Filtrar por status</legend>
          ${filters.map((status,index)=>`<label><input type="radio" name="agenda-filter" value="${status}" ${index===0?'checked':''}> ${status}</label>`).join('')}
        </fieldset>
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
        <h2 id="agenda-edit-title"></h2>
        <form id="agenda-edit-form">
          <div class="agenda-fields">
            <label class="field">Data <input class="form-control" type="date" name="date" min="0001-01-01" max="9999-12-31" required></label>
            <label class="field">Hora de Brasília <input class="form-control" type="time" name="time" required></label>
          </div>
          <label class="field">Descrição <textarea class="form-control" name="description" rows="4" maxlength="4000" required></textarea></label>
          <label class="field" id="agenda-status-field">Status
            <select class="form-control" name="status">
              <option value="automatic">Automático conforme data e hora</option>
              <option>Realizado</option>
              <option>Arquivado</option>
            </select>
          </label>
          <p id="agenda-edit-feedback" role="status"></p>
          <button class="button primary" type="submit">Salvar compromisso</button>
        </form>
        <form method="dialog"><button class="button">Cancelar</button></form>
      </dialog>`;

    const find=selector=>root.querySelector(selector);
    const access=find('#agenda-access'),toolbar=find('#agenda-toolbar'),content=find('#agenda-content');
    const feedback=find('#agenda-feedback'),refresh=find('[data-agenda-refresh]'),list=find('.agenda-list');
    const pages=find('.agenda-pages'),previous=find('[data-agenda-previous]'),next=find('[data-agenda-next]');
    const sharing=find('#agenda-sharing'),memberForm=find('#agenda-member-form'),memberFeedback=find('#agenda-member-feedback');
    const members=find('#agenda-members'),addMember=find('#agenda-member-form button');
    const edit=find('#agenda-edit'),editForm=find('#agenda-edit-form'),editFeedback=find('#agenda-edit-feedback');
    const save=find('#agenda-edit-form button');
    const closeSharing=find('#agenda-sharing form[method="dialog"] button');
    const closeEdit=find('#agenda-edit form[method="dialog"] button');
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
      if(sharing.open)sharing.close();
      if(edit.open)edit.close();
    }

    function reset(activeEmail){
      cancel();
      controller=new AbortController();
      email=null;
      offset=0;
      list.replaceChildren();
      members.replaceChildren();
      editForm.reset();
      memberForm.reset();
      find('input[name="agenda-filter"]').checked=true;
      toolbar.hidden=content.hidden=refresh.hidden=true;
      access.hidden=activeEmail!==null;
      feedback.textContent=activeEmail===null?'Conecte sua conta Google na Pessoal para acessar a agenda.':'';
      if(activeEmail)load(0);
    }

    function renderEntries(entries,hasMore){
      list.replaceChildren();
      for(const entry of entries){
        const row=document.createElement('li');
        row.className='agenda-entry';
        row.dataset.status=entry.status;
        const when=document.createElement('strong');
        when.textContent=entry.date.split('-').reverse().join('/')+' · '+entry.time;
        const description=document.createElement('p');
        description.textContent=entry.description;
        const status=document.createElement('span');
        status.textContent=entry.status;
        const change=document.createElement('button');
        change.type='button';
        change.className='button';
        change.textContent='Editar';
        change.setAttribute('aria-haspopup','dialog');
        change.addEventListener('click',()=>openEdit(entry));
        row.append(when,description,status,change);
        list.append(row);
      }
      find('#agenda-empty').hidden=entries.length>0;
      pages.hidden=!offset&&!hasMore;
      previous.disabled=offset===0;
      next.disabled=!hasMore;
      find('#agenda-page').textContent='Página '+(offset/pageSize+1);
    }

    async function load(targetOffset=offset){
      const version=++listVersion,session=generation;
      const filter=find('input[name="agenda-filter"]:checked').value;
      feedback.textContent='Carregando compromissos…';
      refresh.disabled=previous.disabled=next.disabled=true;
      try{
        const result=await api('list',{filter,offset:targetOffset});
        if(version!==listVersion)return;
        if(email&&email!==result.email){
          reset(result.email);
          return;
        }
        if(targetOffset&&result.entries.length===0){
          load(Math.max(0,targetOffset-pageSize));
          return;
        }
        email=result.email;
        knownEmail=email;
        offset=targetOffset;
        access.hidden=true;
        content.hidden=toolbar.hidden=refresh.hidden=false;
        renderEntries(result.entries,result.hasMore);
        feedback.textContent='';
      }catch(error){
        if(error.name==='AbortError'||version!==listVersion)return;
        feedback.textContent=errorMessage(error);
        refresh.hidden=false;
      }finally{
        if(version===listVersion&&session===generation)refresh.disabled=false;
      }
    }

    function renderMembers(addresses){
      members.replaceChildren();
      for(const address of addresses){
        const item=document.createElement('li');
        item.textContent=address+(address===email?' (você)':'');
        members.append(item);
      }
    }

    function openEdit(item){
      editItem=item;
      createId=item?null:crypto.randomUUID();
      editForm.reset();
      editFeedback.textContent='';
      find('#agenda-edit-title').textContent=item?'Editar compromisso':'Novo compromisso';
      find('#agenda-status-field').hidden=!item;
      if(item){
        for(const key of ['date','time','description'])editForm.elements[key].value=item[key];
        if(['Realizado','Arquivado'].includes(item.status))editForm.elements.status.value=item.status;
      }
      save.disabled=false;
      edit.showModal();
    }

    find('[data-agenda-connect]').addEventListener('click',openConnection);
    find('[data-agenda-new]').addEventListener('click',()=>openEdit(null));
    find('[data-agenda-sharing]').addEventListener('click',async()=>{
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
    });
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

    editForm.addEventListener('submit',async event=>{
      event.preventDefault();
      if(save.disabled)return;
      const session=generation;
      save.disabled=closeEdit.disabled=true;
      editFeedback.textContent='Salvando…';
      try{
        const fields=Object.fromEntries(new FormData(editForm));
        await api(editItem?'edit':'create',{...fields,id:editItem?.id||createId,revision:editItem?.revision});
        edit.close();
        load(editItem?offset:0);
      }catch(error){
        if(error.name!=='AbortError')editFeedback.textContent=errorMessage(error);
      }finally{
        closeEdit.disabled=false;
        if(session===generation)save.disabled=false;
      }
    });

    find('.agenda-filters').addEventListener('change',()=>{
      list.replaceChildren();
      pages.hidden=find('#agenda-empty').hidden=true;
      offset=0;
      load();
    });
    refresh.addEventListener('click',()=>load());
    previous.addEventListener('click',()=>load(offset-pageSize));
    next.addEventListener('click',()=>load(offset+pageSize));
    view={cancel,reset,get email(){return email;}};
    load(0);
  }

  window.FarolAgenda={mount,unmount,connectionChanged};
})();
