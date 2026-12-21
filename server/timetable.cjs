'use strict';

function titleFor(scenario,suffix,now=new Date()){
  const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',
    day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(now);
  const {year,month,day,hour,minute,second}=Object.fromEntries(parts.map(x=>[x.type,x.value]));
  return `${scenario} ${year}_${month}_${day} às ${hour}:${minute}:${second} ${suffix}`;
}

// Cada linha é uma turma. Só permutamos aulas dentro da linha, preservando a carga.
// Uma troca de custo zero permite sair de empates sem perder a solução parcial.
function solve(groups,teachers,periods,maximum){
  const size=periods*5,deadline=Date.now()+4000;
  const day=i=>Math.floor(i/periods);
  const rand=n=>Math.floor(Math.random()*n);
  const occupied=teachers.map(()=>new Int32Array(size));
  const boards=groups.map(group=>({
    slots:group.lessons.concat(Array(size-group.lessons.length).fill(null)),
    daily:teachers.map(()=>new Int32Array(5))
  }));
  function adjust(board,slot,delta){
    const lesson=board.slots[slot];
    if(!lesson)return;
    occupied[lesson.t][slot]+=delta;
    board.daily[lesson.t][day(slot)]+=delta;
  }
  function cost(board,lesson,i){
    if(!lesson)return 0;
    const t=lesson.t;
    return (teachers[t].blocked[i]?4:0)+occupied[t][i]*2+
      (board.daily[t][day(i)]>=maximum?2:0);
  }
  const conflicts=[];
  for(let trial=0;trial<32&&Date.now()<deadline;trial++){
    occupied.forEach(row=>row.fill(0));
    boards.forEach(board=>{
      board.daily.forEach(row=>row.fill(0));
      const a=board.slots;
      for(let i=size-1;i>0;i--){
        const j=rand(i+1);
        [a[i],a[j]]=[a[j],a[i]];
      }
      for(let i=0;i<size;i++)adjust(board,i,1);
    });
    for(let step=0;step<3500;step++){
      if(step%64===0&&Date.now()>=deadline)return null;
      conflicts.length=0;
      for(let b=0;b<boards.length;b++){
        const board=boards[b];
        for(let i=0;i<size;i++){
          const lesson=board.slots[i];
          if(!lesson)continue;
          const t=lesson.t;
          if(teachers[t].blocked[i]||occupied[t][i]>1||board.daily[t][day(i)]>maximum)
            conflicts.push(b*size+i);
        }
      }
      if(!conflicts.length)return boards.map(b=>b.slots);
      const target=conflicts[rand(conflicts.length)],i=target%size;
      const board=boards[Math.floor(target/size)],a=board.slots;
      adjust(board,i,-1);
      let best=Infinity,pick=i,ties=0;
      const explore=Math.random()<0.04;
      for(let j=0;j<size;j++){
        if(a[i].t===a[j]?.t)continue;
        adjust(board,j,-1);
        const delta=explore?0:cost(board,a[i],j)+cost(board,a[j],i)-cost(board,a[i],i)-cost(board,a[j],j);
        adjust(board,j,1);
        if(delta<best){pick=j;best=delta;ties=1;}
        else if(delta===best&&rand(++ties)===0)pick=j;
      }
      adjust(board,pick,-1);
      [a[i],a[pick]]=[a[pick],a[i]];
      adjust(board,i,1);
      adjust(board,pick,1);
    }
  }
  return null;
}

function generate(db,scenario){
  const c=db.cenarios.find(x=>x.id===scenario);
  if(!c)return {error:'conflict'};
  if(!db.disponibilidades)return {error:'setup_required'};
  const hours=db.horarios.filter(h=>h.turno===c.turno).sort((a,b)=>a.aula-b.aula);
  const periods=hours.length,size=5*periods,max=db.parametros.maximo;
  const rows=db.vinculos.filter(v=>v.cenario===scenario);
  const groups=[],teachers=[],extra=[],issues=[];
  if(!periods||periods>100)return {issues:['Confira os horários cadastrados para o turno.']};
  const used=new Set(rows.map(r=>r.professor));
  for(const p of db.professores.filter(p=>used.has(p.id))){
    const blocked=Array(size).fill(null);
    for(const slot of db.disponibilidades){
      if(slot.cenario!==scenario||slot.professor!==p.id)continue;
      const index=hours.findIndex(h=>h.aula===slot.aula);
      if(index>=0&&slot.estado!=='D')blocked[(slot.dia-1)*periods+index]=slot.estado;
    }
    teachers.push({id:p.id,nome:p.nome,apelido:p.apelido,blocked,count:0});
  }
  for(const group of db.turmas.filter(g=>g.turno===c.turno)){
    const lessons=[],loads=new Map();
    let count=0;
    for(const row of rows.filter(r=>r.turma===group.id)){
      const subject=db.disciplinas.find(d=>d.id===row.disciplina);
      const t=teachers.findIndex(p=>p.id===row.professor);
      if(subject.abreviado.trim().toUpperCase()==='LESP'){
        extra.push({turma:group.nome,disciplina:subject.nome,professor:teachers[t]?.nome||'Sem vínculo',aulas:row.aulas});
        continue;
      }
      count+=row.aulas;
      if(t<0){issues.push(`${group.nome} · ${subject.nome} sem professor. Confira os vínculos.`);continue;}
      teachers[t].count+=row.aulas;
      loads.set(t,(loads.get(t)||0)+row.aulas);
      if(count<=size)for(let n=0;n<row.aulas;n++)lessons.push({t,sigla:subject.abreviado,nome:subject.nome});
    }
    if(!count)issues.push(`Turma ${group.nome} sem aulas regulares. Confira a grade do cenário.`);
    if(count>size)issues.push(`Turma ${group.nome} com ${count} aulas para ${size} horários.`);
    for(const [t,n] of loads){
      let capacity=0;
      for(let d=0;d<5;d++)capacity+=Math.min(max,teachers[t].blocked.slice(d*periods,(d+1)*periods).filter(x=>!x).length);
      if(n>capacity)issues.push(`${teachers[t].nome} em ${group.nome} tem ${n} aulas e comporta ${capacity} com as disponibilidades e o limite diário.`);
    }
    groups.push({nome:group.nome,lessons});
  }
  if(!groups.length)issues.push('Nenhuma turma neste turno.');
  for(const teacher of teachers){
    const free=teacher.blocked.filter(x=>!x).length;
    if(teacher.count>free)issues.push(`${teacher.nome} tem ${teacher.count} aulas e apenas ${free} horários D.`);
  }
  if(issues.length)return {issues};
  const boards=solve(groups,teachers,periods,max);
  if(!boards)return {issues:['A busca terminou sem encontrar uma grade completa. Tente novamente ou reveja as disponibilidades e o limite diário.']};
  return {grade:{turno:db.turnos.find(s=>s.id===c.turno).nome,horarios:hours,professores:teachers,espanhol:extra,
    turmas:groups.map((g,i)=>({nome:g.nome,slots:boards[i]}))}};
}
module.exports={generate,titleFor};
