'use strict';
window.FarolSchedule=(()=>{
  const tabs={professores:'Professores',disciplinas:'Disciplinas',turmas:'Turmas',grades:'Grades',cenarios:'Cenários',horarios:'Turnos e horários',parametros:'Parâmetros'};
  const errors={
    conflict:'Os dados mudaram. Atualize antes de continuar.',
    duplicado:'Já existe um cadastro com esse nome, abreviação ou combinação de turma e disciplina.',
    referencia:'Esse cadastro tem vínculos. Confira as grades e os cenários antes de alterar ou excluir.',
    setup_required:'Prepare o Supabase com os arquivos module-access.sql e schedule.sql.',
    invalid_schedule:'Confira os campos obrigatórios e os números informados.',
    invalido:'Confira os dados informados.'
  };
  const esc=v=>String(v??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
  const date=v=>v.split('-').reverse().join('/');
  const total=rows=>rows.reduce((sum,r)=>sum+r.aulas,0);
  const button=(action,label,id='',active=false)=>`<button type="button" data-action="${action}" data-id="${id}" class="${active?'he-active':''}">${label}</button>`;
  const table=(heads,rows,empty)=>rows.length?`<div class="he-scroll"><table><thead><tr>${heads.map(h=>`<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>`<tr>${row.map(value=>`<td>${value}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`:`<p class="he-empty">${empty}</p>`;
  const input=(name,label,value='',type='text')=>`<label>${label}<input name="${name}" type="${type}" required ${type==='number'?'min="1" step="1"':'maxlength="120"'} value="${esc(value)}"></label>`;
  const select=(name,label,rows,value,blank='')=>`<label>${label}<select name="${name}" ${name==='professor'?'':'required'}>${blank?`<option value="">${blank}</option>`:''}${rows.map(r=>`<option value="${r.id}" ${r.id===value?'selected':''}>${esc(r.nome)}</option>`).join('')}</select></label>`;
  let controller;
  function unmount(){controller?.abort();controller=null;}
  function mount(root){
    unmount();
    controller=new AbortController();
    const {signal}=controller;
    let db,tab='professores',edit=null,copy=null,scenario=null,group=null,busy=false,shift=null;
    const find=(key,id)=>db[key].find(r=>r.id===id);
    const name=(key,id)=>esc(find(key,id)?.nome);
    const actions=r=>`<div class="he-actions">${button('edit','Editar',r.id)}${button('delete','Excluir',r.id)}</div>`;
    const form=(content,label='Salvar')=>`<form>${content}<button class="he-active">${label}</button>${edit||copy?button('cancel','Cancelar'):''}</form>`;
    const turn=value=>select('turno','Turno',db.turnos,value);
    function catalog(){
      const row=edit||{};
      const extra=tab==='professores'?'apelido':tab==='disciplinas'?'abreviado':'turno';
      const title={apelido:'Apelido',abreviado:'Abreviação',turno:'Turno'}[extra];
      return form(input('nome',tab==='turmas'?'Turma':'Nome',row.nome)+(extra==='turno'?turn(row.turno):input(extra,title,row[extra])),edit?'Salvar alterações':'Incluir')+
        table([tab==='turmas'?'Turma':'Nome',title,'Ações'],db[tab].map(r=>[esc(r.nome),extra==='turno'?name('turnos',r.turno):esc(r[extra]),actions(r)]),'Nenhum registro. Use o formulário acima para começar.');
    }
    function groups(turno,rows){
      const available=db.turmas.filter(r=>r.turno===turno);
      if(!available.some(r=>r.id===group))group=available[0]?.id;
      return `<div class="he-actions he-groups">${available.map(r=>{
        const sum=total(rows.filter(a=>a.turma===r.id));
        return button('group',esc(r.nome)+` <small>${sum}h/a</small>`,r.id,r.id===group);
      }).join('')}</div>`;
    }
    function grades(){
      if(!db.turmas.length||!db.disciplinas.length)return '<p>Cadastre turmas e disciplinas para montar a grade.</p>';
      if(!find('turnos',shift))shift=db.turnos[0].id;
      const filters=select('shift','Turno',db.turnos,shift)+groups(shift,db.grades);
      if(!group)return filters+'<p>Este turno ainda não tem turmas.</p>';
      const rows=db.grades.filter(r=>r.turma===group);
      const choices=db.disciplinas.filter(d=>!rows.some(r=>r.disciplina===d.id));
      const subject=edit?`<strong>${name('disciplinas',edit.disciplina)}</strong>`:select('disciplina','Disciplina',choices,null,'Selecione');
      return filters+`<h3>Turma ${name('turmas',group)} · ${total(rows)} aulas semanais</h3>`+
        (choices.length||edit?form(subject+input('aulas','Aulas por semana',edit?.aulas,'number'),edit?'Salvar alterações':'Adicionar à grade'):'')+
        table(['Disciplina','Aulas por semana','Ações'],rows.map(r=>[name('disciplinas',r.disciplina),r.aulas,actions(r)]),'Adicione a primeira disciplina desta turma.');
    }
    function scenarios(){
      const current=find('cenarios',scenario)||db.cenarios[0];
      scenario=current?.id;
      const base=copy||edit;
      const creation=form(input('nome','Nome do cenário',copy?'Cópia de '+copy.nome:edit?.nome)+
        (base?`<strong>${name('turnos',base.turno)}</strong>`:turn())+input('inicio','Válido a partir de',edit?.inicio,'date'),
        copy?'Salvar cópia':edit?'Salvar alterações':'Criar cenário');
      if(base||!current)return creation+'<p>'+ (copy?'A cópia terá as mesmas aulas e professores do cenário selecionado.':edit?'Os vínculos serão mantidos.':'O novo cenário usa a grade atual das turmas do turno escolhido.')+'</p>';
      const options=db.cenarios.map(r=>({id:r.id,nome:date(r.inicio)+' · '+find('turnos',r.turno).nome+' · '+r.nome}));
      const rows=db.vinculos.filter(r=>r.cenario===scenario);
      const filters=groups(current.turno,rows);
      const pending=rows.filter(r=>!r.professor).length;
      const list=rows.filter(r=>r.turma===group);
      const staff=db.professores.map(r=>({id:r.id,nome:r.nome+' ('+r.apelido+')'}));
      return `<details><summary>+ Novo cenário</summary>${creation}</details>
        <div class="he-actions">${select('scenario','Cenário',options,scenario)}
        ${button('copy','Copiar cenário',scenario)}${actions(current)}</div>
        <div class="he-line"><strong>${rows.length-pending} de ${rows.length} vínculos preenchidos no turno</strong>
        ${button('sync','Atualizar pela grade')}</div>${filters}
        <h3>Turma ${name('turmas',group)} · ${total(list)} aulas semanais</h3>
        <p>${staff.length?'A seleção de professor é salva automaticamente.':'Cadastre professores para atribuir as aulas.'}</p>`+
        table(['Disciplina','Aulas por semana','Professor'],list.map(r=>[name('disciplinas',r.disciplina),r.aulas,
          `<div data-link="${r.id}">${select('professor','Professor de '+name('disciplinas',r.disciplina),staff,r.professor,'Sem vínculo')}</div>`]),
          'Nenhuma aula neste cenário para a turma. Confira a grade e use “Atualizar pela grade”.');
    }
    function content(){
      switch(tab){
        case 'grades':return grades();
        case 'cenarios':return scenarios();
        case 'parametros':return form(input('maximo','Máximo de aulas do mesmo professor na mesma turma por dia',db.parametros.maximo,'number'))+'<p>Este limite será usado na geração do horário.</p>';
        case 'horarios':return '<div class="he-turns">'+db.turnos.map(r=>`<div><h3>${esc(r.nome)}</h3>`+
          table(['Aula','Início','Fim'],db.horarios.filter(h=>h.turno===r.id).map(h=>[h.aula+'ª',h.inicio.slice(0,5),h.fim.slice(0,5)]),'Sem horários.')+'</div>').join('')+'</div>';
        default:return catalog();
      }
    }
    function render(message='',error=false){
      root.innerHTML=`<div class="he-line"><h1>HORÁRIO escolar</h1>${button('reload','Atualizar')}</div>
        <div class="he-actions he-tabs">${Object.entries(tabs).map(([key,label])=>button('tab',label,key,key===tab)).join('')}</div>
        <div role="status" class="${error?'he-error':''}">${esc(message)}</div>
        ${db?`<section class="he-panel"><h2>${tabs[tab]}</h2>${content()}</section>`:''}`;
    }
    async function request(data={op:'listar'}){
      if(busy)return;
      busy=true;
      root.inert=true;
      const loading=data.op==='listar';
      const status=root.querySelector('[role=status]');
      status.textContent=loading?'Carregando cadastros…':'Salvando…';
      try{
        const res=await fetch('/api/google/schedule',{method:'POST',signal,credentials:'same-origin',cache:'no-store',
          headers:{'Content-Type':'application/json','X-Farol-Request':'1'},
          body:JSON.stringify({...data,type:'personal',versao:db?.parametros.versao})});
        if(signal.aborted)return;
        if([401,403].includes(res.status)){
          db=edit=copy=null;
          return render('Acesso indisponível. Confira sua conexão e a permissão do módulo.',true);
        }
        const result=await res.json();
        if(signal.aborted)return;
        if(!res.ok||!result.parametros){
          if(!errors[result.error])throw new Error();
          if(data.op==='vincular')return render(errors[result.error],true);
          status.className='he-error';
          status.textContent=errors[result.error];
          return;
        }
        db=result;
        edit=copy=null;
        if(db.cenario)scenario=db.cenario;
        render(loading?'':data.origem?'Cenário copiado.':data.op==='excluir'?'Registro excluído.':'Alterações salvas.');
      }catch{
        if(!signal.aborted)render(loading?'Não foi possível carregar. Tente atualizar.':'Não foi possível confirmar a gravação. Atualize para conferir.',true);
      }finally{busy=false;root.inert=false;}
    }
    root.addEventListener('click',event=>{
      const b=event.target.closest('[data-action]');
      if(!b||busy)return;
      const {action,id}=b.dataset;
      if(action==='reload')return request();
      if(!db)return;
      if(action==='delete'){
        if(confirm(tab==='cenarios'?'Excluir este cenário e todos os seus vínculos?':'Excluir este registro?'))request({op:'excluir',tabela:tab,id:+id});
        return;
      }
      if(action==='sync'){
        if(confirm('Aplicar a grade atual a este cenário? Aulas removidas da grade perderão os vínculos. As demais manterão seus professores.'))request({op:'sincronizar',cenario:scenario});
        return;
      }
      edit=copy=null;
      if(action==='tab')tab=id;
      if(action==='group')group=+id;
      if(action==='edit')edit=find(tab,+id);
      if(action==='copy')copy=find(tab,+id);
      render();
      if(edit||copy)root.querySelector('form input')?.focus();
    },{signal});
    root.addEventListener('change',event=>{
      const el=event.target;
      if(el.name==='professor')return request({op:'vincular',id:+el.closest('[data-link]').dataset.link,cenario:scenario,professor:+el.value||null});
      if(el.name==='scenario')scenario=+el.value;
      else if(el.name==='shift')shift=+el.value;
      else return;
      edit=copy=null;
      render();
    },{signal});
    root.addEventListener('submit',event=>{
      event.preventDefault();
      const data=Object.fromEntries(new FormData(event.target));
      for(const key of ['turno','disciplina','aulas','maximo'])if(key in data)data[key]=Number(data[key]);
      if(tab==='grades'){data.turma=group;if(edit)data.disciplina=edit.disciplina;}
      if(tab==='cenarios'&&(copy||edit))data.turno=(copy||edit).turno;
      request({...data,op:tab,id:edit?.id,origem:copy?.id});
    },{signal});
    render();
    request();
  }
  return {mount,unmount};
})();
