'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const {command,scheduleStore}=require('../server/schedule.cjs');

test('semana valida dia, professor, marcação e unicidade das células',()=>{
 const item={op:'disponibilidade',cenario:1,professor:2,versao:0};
 const slot={dia:1,aula:1,estado:'D'};
 for(const semana of [[],[slot,slot],[{...slot,dia:6}],[{...slot,estado:'A'}],[{...slot,aula:0}]]){
   assert.throws(()=>command({...item,semana}),/invalid_schedule/);
 }
 assert.throws(()=>command({...item,professor:null,semana:[slot]}),/invalid_schedule/);
 assert.deepEqual(command({...item,semana:[slot]}),{...item,semana:[slot]});
});

test('marcadores por disciplina aparecem depois de professores com nomes iniciados em Z',async()=>{
 const store=scheduleStore(async()=>({
   disciplinas:[{id:3,abreviado:'BIO'}],
   professores:[{id:1,dados:'cifrado'},{id:2,teste_disciplina:3,dados:'x_BIO'}]
 }),null,null,dados=>{assert.equal(dados,'cifrado');return {nome:'Zélia',apelido:'P'};});
 assert.deepEqual((await store({op:'listar'})).professores,[
   {id:1,nome:'Zélia',apelido:'P'},{id:2,nome:'x_BIO',apelido:'x_BIO',disciplinaPendente:3}
 ]);
});

test('aulas ordenadas e semana D/X/H por professor e turno',async()=>{
 const data={
   professores:[{id:1,nome:'Zélia'},{id:2,nome:'Ana'}],disciplinas:[{id:1,nome:'Arte'},{id:2,nome:'Biologia'}],
   turmas:[{id:1,turno:1,nome:'8A'},{id:2,turno:2,nome:'6B'},{id:3,turno:1,nome:'9B'}],
   turnos:[{id:1,nome:'Manhã'},{id:2,nome:'Tarde'}],parametros:{versao:1},
   horarios:[1,2].flatMap(turno=>Array.from({length:6},(_,i)=>({turno,aula:i+1,inicio:turno===1?'07:20':'13:15',fim:turno===1?'08:10':'14:05'}))),
   cenarios:[1,2].map(id=>({id,nome:'Teste '+id,inicio:'2027-01-01',turno:id})),
   vinculos:[[1,1,1,1],[1,3,1,2],[1,1,2,2],[1,1,1,2],[2,2,2,2]].map(([cenario,turma,disciplina,professor],id)=>({id,cenario,turma,disciplina,professor,aulas:2})),
   disponibilidades:[{cenario:2,professor:2,dia:4,aula:5,estado:'H'}]
 };
 const listeners={},window={},calls=[],after=()=>new Promise(resolve=>setImmediate(resolve));
 const root={querySelector:()=>({scrollLeft:0,focus(){}}),addEventListener:(event,fn)=>listeners[event]=fn};
 const click=(action,id)=>listeners.click({target:{closest:()=>({dataset:{action,id}})}});
 vm.runInNewContext(fs.readFileSync('schedule.js','utf8'),{window,AbortController,
  fetch:async(url,opts)=>{calls.push(JSON.parse(opts.body));return {ok:true,json:async()=>data};}
 });
 window.FarolSchedule.mount(root);
 await after();
 click('tab','cenarios');
 click('view','report');
 assert.match(root.innerHTML,/8 aulas semanais/);
 assert.match(root.innerHTML,/<td>Ana<.*Arte.*8A.*Biologia.*8A.*Arte.*9B.*Zélia/s);
 click('view','week');
 assert.equal(root.innerHTML.match(/data-state="D"/g).length,30);
 assert.equal(root.innerHTML.match(/data-action="day"/g).length,5);
 assert.match(root.innerHTML,/07:20/);
 assert.doesNotMatch(root.innerHTML,/13:15/);
 click('paint','X');click('slot','1-1');click('slot','1-2');
 click('paint','H');click('slot','2-1');
 click('paint','D');click('slot','1-2');
 await click('saveWeek');
 assert.equal(calls[1].professor,1);
 assert.equal(calls[1].cenario,1);
 assert.equal(calls[1].semana.length,30);
 assert.deepEqual(calls[1].semana.filter(x=>x.estado!=='D'),[{dia:1,aula:1,estado:'X'},{dia:1,aula:2,estado:'H'}]);
 listeners.change({target:{name:'scenario',value:'2'}});
 assert.doesNotMatch(root.innerHTML,/07:20/);
 assert.match(root.innerHTML,/13:15/);
 assert.match(root.innerHTML,/data-id="5-4" data-state="H"/);
 click('paint','X');click('day','1');click('day','4');
 assert.equal(root.innerHTML.match(/data-state="X"/g).length,12);
 click('paint','H');click('day','5');
 click('paint','D');click('day','4');click('slot','2-1');
 assert.equal(calls.length,2);
 await click('saveWeek');
 assert.equal(calls[2].cenario,2);
 assert.equal(calls[2].professor,2);
 assert.equal(calls[2].semana.length,30);
 for(const {dia,aula,estado} of calls[2].semana){
   assert.equal(estado,dia===5?'H':dia===1&&aula!==2?'X':'D');
 }
 window.FarolSchedule.unmount();
});

test('pendências do NRE ficam no final, excluem aulas sem vínculo e somem ao atribuir',async()=>{
 const data={
   professores:[{id:1,nome:'Zélia',apelido:'Z'},{id:2,nome:'x_BIO',apelido:'x_BIO',disciplinaPendente:3}],
   disciplinas:[{id:3,nome:'Biologia'},{id:4,nome:'Arte'}],
   turmas:[{id:1,turno:1,nome:'8A'},{id:2,turno:1,nome:'9A'}],
   turnos:[{id:1,nome:'Manhã'}],parametros:{versao:1},
   cenarios:[{id:1,nome:'Distribuição',inicio:'2027-01-01',turno:1}],
   vinculos:[
     {id:1,cenario:1,turma:1,disciplina:3,professor:2,aulas:3},
     {id:2,cenario:1,turma:2,disciplina:3,professor:1,aulas:2},
     {id:3,cenario:1,turma:1,disciplina:4,professor:null,aulas:4}
   ]
 };
 const listeners={},window={};
 const root={querySelector:()=>({}),addEventListener:(event,fn)=>listeners[event]=fn};
 const click=(action,id)=>listeners.click({target:{closest:()=>({dataset:{action,id}})}});
 vm.runInNewContext(fs.readFileSync('schedule.js','utf8'),{window,AbortController,
  fetch:async()=>({ok:true,json:async()=>data})
 });
 window.FarolSchedule.mount(root);
 await new Promise(resolve=>setImmediate(resolve));
 click('tab','cenarios');
 assert.match(root.innerHTML,/2 aulas com professor · 3 a distribuir pelo NRE · 4 sem vínculo/);
 assert.equal(root.innerHTML.match(/x_BIO · A distribuir/g).length,1);
 click('view','report');
 assert.match(root.innerHTML,/<tbody>.*Zélia.*Sem vínculo.*x_BIO/s);
 listeners.change({target:{name:'reportTeacher',value:'-1'}});
 assert.match(root.innerHTML,/3 aulas semanais · 1 registro/);
 assert.doesNotMatch(root.innerHTML.split('<tbody>')[1],/Zélia|Sem vínculo|Arte/);
 data.vinculos[0].professor=1;
 await click('reload');
 assert.match(root.innerHTML,/5 aulas com professor · 0 a distribuir pelo NRE · 4 sem vínculo/);
 assert.match(root.innerHTML,/Nenhuma aula para esta seleção/);
 window.FarolSchedule.unmount();
});

test('dois marcadores por disciplina mantêm nomes distintos e a mesma sigla curricular',async()=>{
 const store=scheduleStore(async()=>({
   disciplinas:[{id:1,abreviado:'LPOR'},{id:2,abreviado:'MAT'},{id:3,abreviado:'LESP'}],
   professores:[1,2,3].flatMap(id=>[1,2].map(numero=>({
     id:id*10+numero,teste_disciplina:id,numero_marcador:numero
   })))
 }));
 const {professores}=await store({op:'listar'});
 assert.deepEqual(professores.map(p=>p.nome),['x_LESP','x_LESP2','x_LPORT','x_LPORT2','x_MAT','x_MAT2']);
 assert.ok(professores.every(p=>p.nome===p.apelido&&p.disciplinaPendente===Math.floor(p.id/10)));
});

test('quadro de HA acompanha os horários e a tabela abre sem perder o rascunho',async()=>{
 const data={
   professores:[{id:1,nome:'Ana'}],turmas:[{id:1,nome:'6A',turno:1}],disciplinas:[{id:1,nome:'Arte'}],
   turnos:[{id:1,nome:'Tarde'}],parametros:{versao:1},disponibilidades:[],
   horarios:Array.from({length:6},(_,i)=>({turno:1,aula:i+1,inicio:'13:15',fim:'14:05'})),
   cenarios:[{id:1,nome:'Teste',inicio:'2027-01-01',turno:1}],
   vinculos:[{id:1,cenario:1,turma:1,disciplina:1,professor:1,aulas:18}]
 };
 const listeners={},window={},dialog={showModal(){this.open=true;},close(){this.open=false;},querySelector(){return null;}};
 const root={querySelector:q=>q==='.he-hours dialog'?dialog:{scrollLeft:0,focus(){}},addEventListener:(event,fn)=>listeners[event]=fn};
 const click=(action,id)=>listeners.click({target:{closest:()=>({dataset:{action,id}})}});
 const check=(label,n)=>assert.ok(root.innerHTML.includes(`<dt>${label}</dt><dd>${n}</dd>`),label+' '+n);
 vm.runInNewContext(fs.readFileSync('schedule.js','utf8'),{window,AbortController,
  fetch:async()=>({ok:true,json:async()=>data})
 });
 window.FarolSchedule.mount(root);
 await new Promise(resolve=>setImmediate(resolve));
 click('tab','cenarios');click('view','week');
 check('Aulas atribuídas',18);check('Horas-atividade',6);check('Total',24);
 const balance=(free,fixed,missing,difference)=>{
   check('Horários disponíveis',free);
   check('Horários fixos com HA',fixed);
   check('Total (disponível + HA)',free+fixed);
   const message=missing===1?'Falta 1 horário':'Faltam '+missing+' horários';
   assert.ok(root.innerHTML.includes(`${message} para aulas em sala`));
   const tone=difference<0?'he-short':difference>0?'he-spare':'he-neutral';
   assert.ok(root.innerHTML.includes(`class="he-balance ${tone}">Diferença dos TOTAIS: ${difference>0?'+'+difference:difference}</div>`));
 };
 balance(30,0,0,6);
 assert.match(root.innerHTML,/<tr aria-current="true"><td>18<\/td><td>6<\/td><td>24<\/td>/);
 click('paint','X');click('day','2');balance(24,0,0,0);
 click('paint','H');click('day','3');balance(18,6,0,0);
 click('slot','1-1');balance(17,7,1,0);
 click('ha');assert.equal(dialog.open,true);
 click('close-ha');assert.equal(dialog.open,false);
 click('paint','D');click('slot','1-1');balance(18,6,0,0);
 click('paint','X');click('day','3');balance(18,0,0,-6);
 click('day','4');balance(12,0,6,-12);
 click('discard');balance(30,0,0,6);
 click('paint','H');click('day','1');click('day','2');click('day','3');
 balance(12,18,6,6);
 click('discard');
 for(const [aulas,ha,total] of [[1,0,1],[2,0,2],[5,2,7],[23,7,30],[30,10,40],[31,'—','—']]){
   data.vinculos[0].aulas=aulas;
   await click('reload');
   check('Horas-atividade',ha);check('Total',total);
 }
 window.FarolSchedule.unmount();
});
