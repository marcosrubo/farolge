'use strict';
const operations={
  listar:[], professores:['nome','apelido'], disciplinas:['nome','abreviado'],
  turmas:['nome','turno'], grades:['turma','disciplina','aulas'],
  cenarios:['nome','inicio','turno'], vincular:['id','cenario','professor'],
  sincronizar:['cenario'], parametros:['maximo'], excluir:['id','tabela']
};
const editable=['professores','disciplinas','turmas','grades','cenarios'];
function command(body){
  const {op}=body;
  const fail=()=>{throw Object.assign(new Error('invalid_schedule'),{status:400});};
  if(typeof op!=='string'||!Object.hasOwn(operations,op))fail();
  const row={op}, fields=[...operations[op]];
  if(op!=='listar')fields.push('versao');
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
  return row;
}
function scheduleStore(call,key,seal,unseal){
  return async body=>{
    const p=command(body);
    if(p.op==='professores'){
      p.dados=seal({nome:p.nome,apelido:p.apelido},key,'he_professores');
      delete p.nome;
      delete p.apelido;
    }
    const data=await call('rpc/he_cadastro','POST','',{p},'return=representation');
    if(data.error)return data;
    data.professores=data.professores.map(({id,dados})=>({id,...unseal(dados,key,'he_professores')}))
      .sort((a,b)=>a.nome.localeCompare(b.nome,'pt-BR'));
    return data;
  };
}
module.exports={scheduleStore,command};
