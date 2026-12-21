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

test('apenas a disciplina de teste produz nome e apelido sintéticos',async()=>{
 const store=scheduleStore(async()=>({
   disciplinas:[{id:3,abreviado:'BIO'}],
   professores:[{id:1,dados:'cifrado'},{id:2,teste_disciplina:3,dados:'x_BIO'}]
 }),null,null,dados=>{assert.equal(dados,'cifrado');return {nome:'Pessoa',apelido:'P'};});
 assert.deepEqual((await store({op:'listar'})).professores,[
   {id:1,nome:'Pessoa',apelido:'P'},{id:2,nome:'x_BIO',apelido:'x_BIO',teste:true}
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
 window.FarolSchedule.unmount();
});
