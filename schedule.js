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
  // Transcrição da tabela da escola. As duas primeiras jornadas são as da imagem.
  const haRows=[
    [1,0,0],[2,0,1],[3,1,4],[4,1,5],[5,2,7],[6,2,8],[7,2,9],[8,2,10],
    [9,3,12],[10,3,13],[11,4,15],[12,4,16],[13,4,17],[14,4,18],[15,5,20],
    [16,5,21],[17,5,22],[18,6,24],[19,6,25],[20,6,26],[21,7,28],[22,7,29],
    [23,7,30],[24,8,32],[25,8,33],[26,8,34],[27,9,36],[28,9,37],[29,10,39],[30,10,40]
  ];
  function workload(assigned,free,reserved,shift){
    const ha=haRows.find(row=>row[0]===assigned)?.[1];
    const known=ha!==undefined;
    const required=known?assigned+ha:null;
    const marked=free+reserved;
    const missing=Math.max(0,assigned-free);
    const difference=known?marked-required:null;
    const tone=difference<0?'he-short':difference>0?'he-spare':'he-neutral';
    const field=(title,value,style='')=>`<div class="${style}"><dt>${title}</dt><dd>${value??'—'}</dd></div>`;
    const reference=haRows.map(([lessons,hours,day])=>
      `<tr${assigned===lessons?' aria-current="true"':''}><td>${lessons}</td><td>${hours}</td><td>${day}</td></tr>`).join('');
    return `<div class="he-hours">
      <section aria-label="Carga semanal" aria-live="polite">
        <strong>Carga semanal · ${shift}</strong>
        <dl>${field('Aulas atribuídas',assigned)}${field('Horas-atividade',ha)}
          ${field('Total',required,'he-sum')}
          ${field('Horários disponíveis',free)}
          ${field('Horários fixos com HA',reserved)}
          ${field('Total (disponível + HA)',marked,'he-sum')}</dl>
        <div class="he-balance ${missing?'he-short':'he-neutral'}">${missing===1?'Falta 1 horário':'Faltam '+missing+' horários'} para aulas em sala</div>
        <div class="he-balance ${tone}">Diferença dos TOTAIS: ${difference>0?'+'+difference:difference??'—'}</div>
        ${known?'':'<p>Carga fora da tabela de HA (1 a 30 aulas).</p>'}
      </section>
      <button type="button" data-action="ha" aria-haspopup="dialog">Tabela de HA</button>
      <dialog aria-labelledby="he-ha-title">
        <div class="he-line"><h2 id="he-ha-title">Tabela de HA</h2>${button('close-ha','Fechar')}</div>
        <div class="he-scroll"><table><thead><tr><th>Regência</th><th>H. Ativ.</th><th>Jornada</th></tr></thead>
          <tbody>${reference}</tbody></table></div>
        <small>Para 1 e 2 aulas, a jornada da tabela difere da soma. O quadro usa regência + HA.</small>
      </dialog>
    </div>`;
  }
  let controller,canLeave;
  function unmount(){controller?.abort();controller=canLeave=null;}
  function mount(root){
    unmount();
    controller=new AbortController();
    const {signal}=controller;
    let db,tab='professores',edit=null,copy=null,scenario=null,group=null,busy=false,shift=null;
    const find=(key,id)=>db[key].find(r=>r.id===id);
    const name=(key,id)=>esc(find(key,id)?.nome);
    const actions=r=>r.disciplinaPendente?'<span class="he-pending">A distribuir</span>':`<div class="he-actions">${button('edit','Editar',r.id)}${button('delete','Excluir',r.id)}</div>`;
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
    const days=['Segunda','Terça','Quarta','Quinta','Sexta'];
    const marks={D:'Disponível',X:'Não disponível',H:'Hora atividade'};
    let view='',teacher=null,paint='D',draft=null,reportTeacher=0;
    function heading(){
      if(tab!=='cenarios')return `<h2>${tabs[tab]}</h2>`;
      return `<div class="he-actions he-tools"><h2>Cenários</h2>
        ${button('view','Aulas do Professor','report',view==='report')}
        ${button('view','Disponibilidades','week',view==='week')}
        ${button('view','Gerar Horários','generate',view==='generate')}
        ${view?button('view','Voltar aos vínculos'):''}</div>`;
    }
    function distribution(rows){
      const pending=rows.filter(r=>find('professores',r.professor)?.disciplinaPendente);
      const empty=rows.filter(r=>!r.professor);
      return `<strong>${total(rows)-total(pending)-total(empty)} aulas com professor · ${total(pending)} a distribuir pelo NRE · ${total(empty)} sem vínculo</strong>`;
    }
    function report(rows,current){
      const entries=rows.map(r=>{
        const teacher=find('professores',r.professor);
        return {
          professor:r.professor,nome:teacher?.nome||'Sem vínculo',aulas:r.aulas,
          order:!teacher?1:teacher.disciplinaPendente?2:0,
          disciplina:find('disciplinas',r.disciplina).nome,turma:find('turmas',r.turma).nome
        };
      });
      const cmp=(a,b)=>a.localeCompare(b,'pt-BR',{numeric:true,sensitivity:'base'});
      entries.sort((a,b)=>a.order-b.order||cmp(a.nome,b.nome)||cmp(a.turma,b.turma)||cmp(a.disciplina,b.disciplina));
      const staff=db.professores.filter(p=>entries.some(e=>e.professor===p.id));
      const options=[{id:0,nome:'Todas as aulas'},{id:-1,nome:'A distribuir pelo NRE (x_)'},
        {id:-2,nome:'Sem vínculo'},...staff];
      if(!options.some(p=>p.id===reportTeacher))reportTeacher=0;
      const shown=entries.filter(r=>reportTeacher===-1?r.order===2:reportTeacher===-2?r.order===1:
        !reportTeacher||r.professor===reportTeacher);
      return `<p>${distribution(rows)}</p>`+select('reportTeacher','Professor ou situação',options,reportTeacher)+
        `<h3>${total(shown)} aulas semanais · ${shown.length} ${shown.length===1?'registro':'registros'}</h3>`+
        table(['Professor','Qtde de aulas','Disciplina','Turma','Período'],
          shown.map(r=>[r.order===2?`<span class="he-pending">${esc(r.nome)}</span>`:esc(r.nome),
            r.aulas,esc(r.disciplina),esc(r.turma),name('turnos',current.turno)]),
          'Nenhuma aula para esta seleção.');
    }
    function week(rows,current){
      if(!db.disponibilidades)return '<p>Execute a atualização de disponibilidades no Supabase e clique em Atualizar.</p>';
      const staff=db.professores.filter(p=>rows.some(r=>r.professor===p.id));
      if(!staff.length)return '<p>Atribua uma disciplina a um professor neste cenário para marcar a disponibilidade.</p>';
      if(!staff.some(p=>p.id===teacher))teacher=staff[0].id;
      const hours=db.horarios.filter(h=>h.turno===current.turno);
      if(!hours.length)return '<p>Turno sem horários cadastrados.</p>';
      const saved=db.disponibilidades.filter(x=>x.cenario===scenario&&x.professor===teacher);
      const headers=days.map((day,i)=>`<button type="button" data-action="day" data-id="${i+1}"
        aria-label="${day}, marcar todas as aulas como ${marks[paint]}"
        title="Marcar todas as aulas como ${marks[paint]}">${day}</button>`);
      const counts={D:0,H:0,X:0};
      const slots=hours.map(h=>[h.aula+'ª · '+esc(h.inicio.slice(0,5))+' às '+esc(h.fim.slice(0,5)),
        ...days.map((day,i)=>{
          const key=h.aula+'-'+(i+1);
          const state=draft?.[key]||saved.find(x=>x.aula===h.aula&&x.dia===i+1)?.estado||'D';
          counts[state]++;
          return `<button type="button" data-action="slot" data-id="${key}" data-state="${state}"
            aria-label="${day}, ${h.aula}ª aula, ${marks[state]}" title="${marks[state]}">${state}</button>`;
        })]);
      const selected=rows.filter(r=>r.professor===teacher);
      return `<div class="he-line he-week-head">${select('teacher','Professor',staff,teacher)}
        ${workload(total(selected),counts.D,counts.H,name('turnos',current.turno))}</div>
        <div class="he-actions he-paint" role="group" aria-label="Assinalar">
        <strong>Assinalar</strong>${Object.entries(marks).map(([code,label])=>
          `<button type="button" data-action="paint" data-id="${code}" aria-pressed="${paint===code}">${code} · ${label}</button>`).join('')}</div>
        <p>Escolha D, X ou H. Clique no nome do dia para marcar todas as aulas ou em um horário para ajustá-lo.</p>
        <div class="he-week">${table(['Aula',...headers],slots,'')}</div>
        <div class="he-actions he-save">${button('saveWeek','Salvar disponibilidades','',true)}
        ${draft?button('discard','Desfazer alterações')+'<span role="status">Alterações não salvas</span>':''}</div>`;
    }
    function saveWeek(){
      const turno=find('cenarios',scenario).turno;
      const saved=db.disponibilidades.filter(x=>x.cenario===scenario&&x.professor===teacher);
      const semana=db.horarios.filter(h=>h.turno===turno).flatMap(({aula})=>days.map((_,i)=>{
        const dia=i+1;
        const estado=draft?.[aula+'-'+dia]||saved.find(x=>x.aula===aula&&x.dia===dia)?.estado||'D';
        return {dia,aula,estado};
      }));
      return request({op:'disponibilidade',cenario:scenario,professor:teacher,semana});
    }
    function resetWeek(){
      if(draft&&!confirm('Descartar as alterações de disponibilidade ainda não salvas?'))return false;
      draft=null;
      paint='D';
      return true;
    }
    let history=null,preview=null,selection='g0',suffix='',issues=[];
    function timetable(){
      const {titulo,grade}=preview;
      const {turmas,professores,horarios,espanhol}=grade;
      const options=turmas.map((g,i)=>({id:'g'+i,nome:'Turma '+g.nome}));
      professores.forEach((p,i)=>{if(p.count)options.push({id:'p'+i,nome:'Professor · '+p.nome});});
      const isTeacher=selection.startsWith('p'),idx=Number(selection.slice(1));
      function cell(slot){
        const group=isTeacher?turmas.find(g=>g.slots[slot]?.t===idx):turmas[idx];
        const lesson=group?.slots[slot];
        if(!lesson){
          const block=isTeacher&&professores[idx].blocked[slot];
          return block?esc(marks[block]):'—';
        }
        const p=professores[lesson.t];
        return `<strong title="${esc(lesson.nome)}">${esc(lesson.sigla)}</strong>
          <small title="${esc(p.nome)}">${isTeacher?'Turma '+esc(group.nome):esc(p.apelido)}</small>`;
      }
      const rows=horarios.map((h,i)=>[`${h.aula}ª aula<small>${esc(h.inicio.slice(0,5))} – ${esc(h.fim.slice(0,5))}</small>`,
        ...days.map((_,d)=>cell(d*horarios.length+i))]);
      return `<div class="he-preview">
        <div class="he-line"><h3>${esc(titulo)}</h3>${button('backHistory','Voltar ao histórico')}</div>
        <div class="he-line">${select('scheduleFilter','Visualizar',options,selection)}
          <strong>${esc(grade.turno)} · ${turmas.length} turmas · ${professores.reduce((n,p)=>n+p.count,0)} aulas regulares</strong></div>
        ${table(['Aula',...days],rows,'')}
        ${espanhol.length?`<details><summary>Espanhol · ${total(espanhol)} aulas fora da grade regular</summary>
          ${table(['Turma','Disciplina','Professor','Aulas semanais'],espanhol.map(r=>[esc(r.turma),esc(r.disciplina),esc(r.professor),r.aulas]),'')}</details>`:''}</div>`;
    }
    function generations(){
      if(preview)return timetable();
      return `<h3>Novo horário</h3>
        <form>${input('nome','Nome do horário',suffix)}<button class="he-active">Processar HORÁRIO</button></form>
        <p>O sistema acrescenta o cenário, a data e a hora de Brasília antes do nome. As aulas de Espanhol (LESP) ficam em uma lista separada.</p>
        ${issues.length?`<div role="alert" class="he-error"><strong>Horário não gerado</strong><ul>${issues.map(item=>`<li>${esc(item)}</li>`).join('')}</ul></div>`:''}
        <h3>Horários gerados</h3>
        ${history===null?'<p>Consulte o histórico com o botão Atualizar.</p>':
          table(['Nome do horário','Ações'],history.map(r=>[esc(r.titulo),button('openSchedule','Abrir',r.id)]),'Nenhum horário gerado para este cenário.')}`;
    }
    function loadHistory(){
      history=preview=null;
      suffix='';
      issues=[];
      render();
      return request({op:'historico',cenario:scenario});
    }
    function scenarios(){
      const current=find('cenarios',scenario)||db.cenarios[0];
      scenario=current?.id;
      const base=copy||edit;
      const creation=form(input('nome','Nome do cenário',copy?'Cópia de '+copy.nome:edit?.nome)+
        (base?`<strong>${name('turnos',base.turno)}</strong>`:turn())+input('inicio','Válido a partir de',edit?.inicio,'date'),
        copy?'Salvar cópia':edit?'Salvar alterações':'Criar cenário');
      if(base||!current)return creation+'<p>'+ (copy?'A cópia terá as mesmas aulas, disponibilidades e professores do cenário selecionado.':edit?'Os vínculos serão mantidos.':'O novo cenário usa a grade atual das turmas do turno escolhido.')+'</p>';
      const options=db.cenarios.map(r=>({id:r.id,nome:date(r.inicio)+' · '+find('turnos',r.turno).nome+' · '+r.nome}));
      const rows=db.vinculos.filter(r=>r.cenario===scenario);
      if(view)return `<div class="he-scenario">${select('scenario','Cenário',options,scenario)}</div>`+
        (view==='generate'?generations():view==='report'?report(rows,current):week(rows,current));
      const filters=groups(current.turno,rows);
      const list=rows.filter(r=>r.turma===group);
      const staff=db.professores.map(r=>({id:r.id,disciplinaPendente:r.disciplinaPendente,nome:r.disciplinaPendente?r.nome+' · A distribuir':r.nome===r.apelido?r.nome:r.nome+' ('+r.apelido+')'}));
      return `<details><summary>+ Novo cenário</summary>${creation}</details>
        <div class="he-actions">${select('scenario','Cenário',options,scenario)}
        ${button('copy','Copiar cenário',scenario)}${actions(current)}</div>
        <div class="he-line">${distribution(rows)}
        ${button('sync','Atualizar pela grade')}</div>${filters}
        <h3>Turma ${name('turmas',group)} · ${total(list)} aulas semanais</h3>
        <p>${staff.length?'Use x_ para marcar aulas a distribuir pelo NRE. A seleção é salva automaticamente.':'Cadastre professores para atribuir as aulas.'}</p>`+
        table(['Disciplina','Aulas por semana','Professor'],list.map(r=>[name('disciplinas',r.disciplina),r.aulas,
          `<div data-link="${r.id}">${select('professor','Professor de '+name('disciplinas',r.disciplina),staff.filter(p=>!p.disciplinaPendente||p.disciplinaPendente===r.disciplina||p.id===r.professor),r.professor,'Sem vínculo')}</div>`]),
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
        ${db?`<section class="he-panel">${heading()}${content()}</section>`:''}`;
    }
    async function request(data={op:'listar'}){
      if(busy)return;
      busy=true;
      root.inert=true;
      const loading=data.op==='listar';
      const status=root.querySelector('[role=status]');
      const generation=['gerar','historico','abrir'].includes(data.op);
      status.textContent=data.op==='gerar'?'Processando horário…':generation?'Carregando histórico…':loading?'Carregando cadastros…':'Salvando…';
      try{
        const res=await fetch('/api/google/schedule',{method:'POST',signal,credentials:'same-origin',cache:'no-store',
          headers:{'Content-Type':'application/json','X-Farol-Request':'1'},
          body:JSON.stringify({...data,type:'personal',versao:db?.parametros.versao})});
        if(signal.aborted)return;
        if([401,403].includes(res.status)){
          db=edit=copy=draft=history=preview=null;
          return render('Acesso indisponível. Confira sua conexão e a permissão do módulo.',true);
        }
        const result=await res.json();
        if(signal.aborted)return;
        if(generation&&res.ok){
          if(result.issues){
            issues=result.issues;
            return render();
          }
          if(!Array.isArray(result.lista))throw new Error();
          history=result.lista;
          preview=result.atual;
          selection='g0';
          issues=[];
          suffix='';
          return render(data.op==='gerar'?'Horário gerado e salvo.':'');
        }
        if(!res.ok||!result.parametros){
          if(!errors[result.error])throw new Error();
          if(data.op==='vincular')return render(errors[result.error],true);
          status.className='he-error';
          status.textContent=generation&&result.error==='setup_required'?
            'Execute database/schedule-history.sql no Supabase do Farol GE.':errors[result.error];
          return;
        }
        if(data.op==='disponibilidade')draft=null;
        db=result;
        edit=copy=null;
        if(db.cenario)scenario=db.cenario;
        if(loading&&tab==='cenarios'&&view==='generate'&&db.cenarios.length){
          scenario=(find('cenarios',scenario)||db.cenarios[0]).id;
          busy=false;
          return await loadHistory();
        }
        render(loading?'':data.origem?'Cenário copiado.':data.op==='excluir'?'Registro excluído.':'Alterações salvas.');
      }catch{
        if(!signal.aborted)render(loading||generation&&data.op!=='gerar'?'Não foi possível carregar. Tente atualizar.':'Não foi possível confirmar a gravação. Atualize para conferir.',true);
      }finally{busy=false;root.inert=false;}
    }
    root.addEventListener('click',event=>{
      const b=event.target.closest('[data-action]');
      if(!b||busy)return;
      const {action,id}=b.dataset;
      if(action==='ha'){
        const dialog=root.querySelector('.he-hours dialog');
        dialog.showModal();
        dialog.querySelector('[aria-current="true"]')?.scrollIntoView({block:'center'});
        return;
      }
      if(action==='close-ha')return root.querySelector('.he-hours dialog').close();
      if(action==='openSchedule')return request({op:'abrir',id:+id,cenario:scenario});
      if(action==='backHistory'){preview=null;return render();}
      if(action==='saveWeek')return saveWeek();
      if(action==='paint'||action==='slot'||action==='day'){
        const scroll=root.querySelector('.he-week .he-scroll').scrollLeft;
        if(action==='paint')paint=id;
        else if(action==='day'){
          const turno=find('cenarios',scenario).turno;
          draft={...draft};
          for(const h of db.horarios)if(h.turno===turno)draft[h.aula+'-'+id]=paint;
        }else draft={...draft,[id]:paint};
        render();
        root.querySelector('.he-week .he-scroll').scrollLeft=scroll;
        root.querySelector(`[data-action="${action}"][data-id="${id}"]`)?.focus({preventScroll:true});
        return;
      }
      if(action==='discard'){draft=null;return render();}
      if(!resetWeek())return;
      if(action==='reload')return request();
      if(!db)return;
      if(action==='delete'){
        if(confirm(tab==='cenarios'?'Excluir este cenário, seus vínculos, disponibilidades e todos os horários gerados?':'Excluir este registro?'))request({op:'excluir',tabela:tab,id:+id});
        return;
      }
      if(action==='sync'){
        if(confirm('Aplicar a grade atual a este cenário? Aulas removidas da grade perderão os vínculos. As demais manterão seus professores.'))request({op:'sincronizar',cenario:scenario});
        return;
      }
      edit=copy=null;
      if(action==='tab'){tab=id;view='';}
      if(action==='view'){
        view=id;reportTeacher=0;
        if(view==='generate'&&db.cenarios.length)return loadHistory();
      }
      if(action==='group')group=+id;
      if(action==='edit')edit=find(tab,+id);
      if(action==='copy')copy=find(tab,+id);
      render();
      if(edit||copy)root.querySelector('form input')?.focus();
    },{signal});
    root.addEventListener('change',event=>{
      const el=event.target;
      if(el.name==='scheduleFilter'){selection=el.value;return render();}
      if(el.name==='professor')return request({op:'vincular',id:+el.closest('[data-link]').dataset.link,cenario:scenario,professor:+el.value||null});
      if(['scenario','teacher'].includes(el.name)&&!resetWeek())return render();
      if(el.name==='teacher')teacher=+el.value;
      else if(el.name==='reportTeacher')reportTeacher=+el.value;
      else if(el.name==='scenario'){
        scenario=+el.value;reportTeacher=0;
        if(view==='generate')return loadHistory();
      }
      else if(el.name==='shift')shift=+el.value;
      else return;
      edit=copy=null;
      render();
    },{signal});
    root.addEventListener('submit',event=>{
      event.preventDefault();
      const data=Object.fromEntries(new FormData(event.target));
      if(tab==='cenarios'&&view==='generate'&&db.cenarios.length){
        suffix=data.nome.trim();
        return request({op:'gerar',cenario:scenario,nome:suffix});
      }
      if(tab==='cenarios'&&!db.cenarios.length)view='';
      for(const key of ['turno','disciplina','aulas','maximo'])if(key in data)data[key]=Number(data[key]);
      if(tab==='grades'){data.turma=group;if(edit)data.disciplina=edit.disciplina;}
      if(tab==='cenarios'&&(copy||edit))data.turno=(copy||edit).turno;
      request({...data,op:tab,id:edit?.id,origem:copy?.id});
    },{signal});
    canLeave=resetWeek;
    window.addEventListener?.('beforeunload',event=>{
      if(draft){event.preventDefault();event.returnValue='';}
    },{signal});
    render();
    request();
  }
  return {mount,unmount,canLeave:()=>canLeave?.()??true};
})();
