'use strict';
const {generate,titleFor}=require('./timetable.cjs');
const operations={
  historico:['cenario'], abrir:['cenario','id'], gerar:['cenario','nome'],
  listar:[], professores:['nome','apelido'], disciplinas:['nome','abreviado'],
  turmas:['nome','turno'], grades:['turma','disciplina','aulas'],
  cenarios:['nome','inicio','turno'], vincular:['id','cenario','professor'],
  disponibilidade:['cenario','professor'], sincronizar:['cenario'], parametros:['maximo'], excluir:['id','tabela']
};
const editable=['professores','disciplinas','turmas','grades','cenarios'];
function command(body){
  const {op}=body;
  const fail=()=>{throw Object.assign(new Error('invalid_schedule'),{status:400});};
  if(typeof op!=='string'||!Object.hasOwn(operations,op))fail();
  const row={op}, fields=[...operations[op]];
  if(!['listar','historico','abrir'].includes(op))fields.push('versao');
  if(editable.includes(op)&&body.id!=null)fields.push('id');
  if(op==='cenarios'&&body.origem!=null){
    if(body.id!=null)fail();
    fields.push('origem');
  }
  for(const field of fields){
    const value=body[field];
    if(['nome','apelido','abreviado','inicio','tabela'].includes(field)){
      if(typeof value!=='string'||!value.trim()||value.length>120)fail();
      if(field==='tabela'&&!editable.includes(value))fail();
      if(field==='inicio'&&!/^\d{4}-\d\d-\d\d$/.test(value))fail();
      row[field]=value.trim();
    }else{
      if(!(field==='professor'&&value===null)&&(!Number.isInteger(value)||value<(field==='versao'?0:1)||value>2147483647))fail();
      row[field]=value;
    }
  }
  if(op==='disponibilidade'){
    if(!row.professor||!Array.isArray(body.semana)||!body.semana.length||body.semana.length>500)fail();
    const seen=new Set();
    row.semana=body.semana.map(slot=>{
      const {dia,aula,estado}=slot||{};
      if(!Number.isInteger(dia)||dia<1||dia>5||!Number.isInteger(aula)||aula<1||aula>2147483647
        ||!['D','X','H'].includes(estado)||seen.has(dia+':'+aula))fail();
      seen.add(dia+':'+aula);
      return {dia,aula,estado};
    });
  }
  return row;
}
function scheduleStore(call,key,seal,unseal){
  async function history(p,db){
    const context='he_historico.'+p.cenario;
    let current=null;
    if(p.op==='gerar'){
      if(p.versao!==db.parametros.versao)return {error:'conflict'};
      const built=generate(db,p.cenario);
      if(!built.grade)return built;
      const scenario=db.cenarios.find(c=>c.id===p.cenario);
      const title=titleFor(scenario.nome,p.nome);
      current={titulo:title,grade:built.grade};
      p={op:p.op,cenario:p.cenario,versao:p.versao,
        titulo:seal(title,key,context+'.titulo'),grade:seal(built.grade,key,context+'.grade')};
    }
    const result=await call('rpc/he_historico','POST','',{p},'return=representation');
    if(result.error)return result;
    const lista=result.lista.map(h=>({id:h.id,titulo:unseal(h.titulo,key,context+'.titulo')}));
    if(result.registro)current={titulo:unseal(result.registro.titulo,key,context+'.titulo'),
      grade:unseal(result.registro.grade,key,context+'.grade')};
    return {lista,atual:current};
  }
  return async body=>{
    const p=command(body);
    if(p.op==='historico'||p.op==='abrir')return history(p);
    if(p.op==='professores'){
      p.dados=seal({nome:p.nome,apelido:p.apelido},key,'he_professores');
      delete p.nome;
      delete p.apelido;
    }
    const data=await call('rpc/he_cadastro','POST','',{p:p.op==='gerar'?{op:'listar'}:p},'return=representation');
    if(data.error)return data;
    data.professores=data.professores.map(({id,dados,teste_disciplina,numero_marcador})=>{
      if(teste_disciplina){
        const sigla=data.disciplinas.find(d=>d.id===teste_disciplina).abreviado;
        const base=numero_marcador&&sigla.toUpperCase()==='LPOR'?'LPORT':sigla;
        const nome='x_'+base+(numero_marcador===2?'2':'');
        return {id,nome,apelido:nome,disciplinaPendente:teste_disciplina};
      }
      return {id,...unseal(dados,key,'he_professores')};
    })
      .sort((a,b)=>Number(Boolean(a.disciplinaPendente))-Number(Boolean(b.disciplinaPendente))
        ||a.nome.localeCompare(b.nome,'pt-BR',{numeric:true}));
    return p.op==='gerar'?history(p,data):data;
  };
}
module.exports={scheduleStore,command};
