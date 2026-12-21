'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {generate,titleFor}=require('../server/timetable.cjs');
const {scheduleStore,command}=require('../server/schedule.cjs');
const {seal,unseal}=require('../server/google.cjs');

function fixture(){
  return {
    parametros:{maximo:1,versao:1},cenarios:[{id:1,turno:1,nome:'Teste 1 M',inicio:'2027-01-01'}],
    turnos:[{id:1,nome:'Manhã'}],horarios:[{turno:1,aula:1,inicio:'07:20',fim:'08:10'}],
    turmas:[{id:1,nome:'8A',turno:1},{id:2,nome:'8B',turno:1}],
    professores:[{id:1,nome:'x_MAT',apelido:'x_MAT'},{id:2,nome:'x_BIO',apelido:'x_BIO'}],
    disciplinas:[{id:1,nome:'Matemática',abreviado:'MAT'},{id:2,nome:'Biologia',abreviado:'BIO'},{id:3,nome:'Espanhol',abreviado:'LESP'}],
    vinculos:[[1,1,1,3],[2,1,1,1],[1,2,2,1],[2,2,2,3],[1,3,null,4]].map(([turma,disciplina,professor,aulas],id)=>({id,cenario:1,turma,disciplina,professor,aulas})),
    disponibilidades:[{cenario:1,professor:1,dia:2,aula:1,estado:'H'},{cenario:1,professor:2,dia:5,aula:1,estado:'X'}]
  };
}
test('nome usa o dia e a hora de Brasília, inclusive na virada do ano',()=>{
 assert.equal(titleFor('Teste 1 M','Opção A',new Date('2027-01-01T01:02:03Z')),'Teste 1 M 2026_12_31 às 22:02:03 Opção A');
 assert.throws(()=>command({op:'gerar',nome:' ',cenario:1,versao:1}),/invalid_schedule/);
});
test('gerador mantém as cargas, exclui LESP e evita sobreposições, H e X',()=>{
 const {grade}=generate(fixture(),1);
 assert.equal(grade.espanhol[0].aulas,4);
 const taken=new Set();
 grade.turmas.forEach((g,i)=>{
   assert.equal(g.slots.filter(Boolean).length,4);
   assert.equal(g.slots.filter(slot=>slot?.t===i).length,3);
   g.slots.forEach((slot,j)=>{
     if(!slot)return;
     assert.equal(grade.professores[slot.t].blocked[j],null);
     assert.ok(!taken.has(slot.t+'-'+j));
     taken.add(slot.t+'-'+j);
   });
 });
});
test('recusa falta de vínculos, excesso por professor, por turma e por dia',()=>{
 const db=fixture();
 db.vinculos[0].professor=null;
 assert.match(generate(db,1).issues.join(),/sem professor/);
 db.vinculos[0].professor=1;
 db.vinculos[0].aulas=6;
 const {issues}=generate(db,1);
 assert.match(issues.join(),/para 5 horários/);
 assert.match(issues.join(),/limite diário/);
 assert.match(issues.join(),/apenas 4 horários D/);
});
test('salva somente grade calculada no servidor e reabre cópia cifrada',async()=>{
 const db=fixture(),key=Buffer.alloc(32,3);
 db.professores=db.professores.map(p=>({id:p.id,teste_disciplina:p.id}));
 let record;
 const store=scheduleStore(async(route,method,query,{p})=>{
   if(route==='rpc/he_cadastro')return structuredClone(db);
   assert.equal(route,'rpc/he_historico');
   if(p.op==='gerar')record=p;
   return {lista:[{id:1,titulo:record.titulo}],registro:p.op==='abrir'?record:null};
 },key,seal,unseal);
 const input={op:'gerar',cenario:1,versao:1,nome:'Opção especial',grade:'injetada'};
 assert.deepEqual(await store({...input,versao:0}),{error:'conflict'});
 assert.equal(record,undefined);
 const first=await store(input);
 assert.ok(!JSON.stringify(record).includes('Opção especial'));
 assert.ok(!JSON.stringify(record).includes('x_MAT'));
 assert.equal(first.atual.grade.turmas.length,2);
 db.turmas[0].nome='Outra';
 assert.deepEqual(await store({op:'abrir',cenario:1,id:1}),first);
});

test('tela lista o cenário, processa, alterna professor, volta ao histórico e abre novamente',async()=>{
 const db=fixture(),window={},events={},requests=[];
 const root={querySelector:()=>({}),addEventListener:(name,fn)=>events[name]=fn};
 const click=(action,id)=>events.click({target:{closest:()=>({dataset:{action,id}})}});
 let stored;
 const fetch=async(url,opts)=>{
   const body=JSON.parse(opts.body);
   requests.push(body);
   if(body.op==='listar')return {ok:true,json:async()=>db};
   if(body.op==='gerar')stored={titulo:'Teste 1 M 2027_01_01 às 12:01:10 <A>',grade:generate(db,1).grade};
   return {ok:true,json:async()=>({lista:stored?[{id:5,titulo:stored.titulo}]:[],atual:stored})};
 };
 require('node:vm').runInNewContext(require('node:fs').readFileSync('schedule.js','utf8'),
   {window,fetch,AbortController,FormData:class{constructor(fields){return Object.entries(fields);}}});
 window.FarolSchedule.mount(root);
 await new Promise(resolve=>setImmediate(resolve));
 click('tab','cenarios');
 assert.match(root.innerHTML,/Disponibilidades.*Gerar Horários/s);
 await click('view','generate');
 assert.match(root.innerHTML,/Processar HORÁRIO.*Nenhum horário gerado/s);
 await events.submit({preventDefault(){},target:{nome:' <A> '}});
 assert.equal(requests.at(-1).nome,'<A>');
 assert.equal(requests.at(-1).cenario,1);
 assert.match(root.innerHTML,/&lt;A&gt;.*8 aulas regulares.*4 aulas fora/s);
 events.change({target:{name:'scheduleFilter',value:'p0'}});
 assert.match(root.innerHTML,/Hora atividade/);
 click('backHistory');
 assert.match(root.innerHTML,/Horários gerados.*&lt;A&gt;.*Abrir/s);
 await click('openSchedule','5');
 assert.equal(requests.at(-1).id,5);
 assert.match(root.innerHTML,/Voltar ao histórico/);
 window.FarolSchedule.unmount();
});
