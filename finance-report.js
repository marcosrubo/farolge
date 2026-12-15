'use strict';

(() => {
  const origins={cc:'Conta corrente',ELO:'Cartão ELO',VISA:'Cartão VISA'};
  const financeMoney=new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'});
  const money=cents=>financeMoney.format(cents/100);
  const displayDate=date=>date.split('-').reverse().join('/');
  const messages={
    finance_report_setup_required:'Aplique o SQL finance-report.sql no Supabase do FAROL GE.',
    finance_group_changed:'O grupo mudou. Reabra Finanças para consultar os movimentos.',
    finance_report_invalid:'Selecione o mês e consulte o relatório novamente.'
  };

  function mount(root,api){
    root.innerHTML=`
      <h2 id="finance-report-title">Movimentação diária</h2>
      <form class="finance-report-filters">
        <label class="field">Mês
          <select class="form-control" name="month"></select>
        </label>
        <label class="field">Origem
          <select class="form-control" name="origin">
            <option value="">Todas</option>
            <option value="cc">Conta corrente</option>
            <option value="ELO">Cartão ELO</option>
            <option value="VISA">Cartão VISA</option>
          </select>
        </label>
        <button class="button" type="submit">Consultar</button>
      </form>
      <p role="status"></p>
      <p data-report-note hidden>Os pagamentos de fatura aparecem na lista e ficam fora dos totais do dia.</p>
      <div data-report-days></div>
      <button class="button" type="button" data-report-more hidden>Carregar mais movimentações</button>`;
    const form=root.querySelector('form');
    const {month,origin}=form.elements;
    const consult=form.querySelector('button');
    const status=root.querySelector('[role="status"]');
    const note=root.querySelector('[data-report-note]');
    const container=root.querySelector('[data-report-days]');
    const more=root.querySelector('[data-report-more]');
    const days=new Map();
    let generation=0,loading=false,next=null,filters=null;

    function clearRows(){
      days.clear();
      container.replaceChildren();
      note.hidden=more.hidden=true;
      next=null;
    }

    function addMovement(row){
      let day=days.get(row.day);
      if(!day){
        const block=document.createElement('section');
        block.className='finance-report-day';
        const heading=document.createElement('h3');
        heading.textContent=displayDate(row.day);
        const summary=document.createElement('p');
        summary.className='finance-report-summary';
        const lines=document.createElement('ul');
        lines.className='finance-report-list';
        block.append(heading,summary,lines);
        container.append(block);
        day={summary,lines,credits:0,debits:0};
        days.set(row.day,day);
      }
      const item=document.createElement('li');
      const description=document.createElement('div');
      const title=document.createElement('strong');
      title.textContent=row.memo;
      const meta=document.createElement('small');
      meta.textContent=[
        origins[row.origin],
        row.bill&&'Fatura '+displayDate(row.bill),
        row.kind!=='movimento'&&('Pagamento de fatura'+(row.paidCard?' '+row.paidCard:'')),
        row.partial&&'Extrato parcialmente carregado'
      ].filter(Boolean).join(' · ');
      description.append(title,meta);
      const amount=document.createElement('span');
      amount.className=row.value<0?'finance-report-debit':'finance-report-credit';
      amount.textContent=money(row.value);
      item.append(description,amount);
      day.lines.append(item);
      if(row.kind==='movimento'){
        if(row.value<0)day.debits-=row.value;
        else day.credits+=row.value;
      }
    }

    function render(result){
      if(result.months){
        month.replaceChildren(...result.months.map(value=>new Option(displayDate(value),value)));
      }
      if(result.month){
        month.value=result.month;
        filters.month=result.month;
      }
      for(const row of result.rows)addMovement(row);
      for(const [date,day] of days){
        const label=date===result.nextDay?'Subtotal exibido':'Total do dia';
        day.summary.textContent=label+' · Créditos '+money(day.credits)+' · Débitos '+money(day.debits)
          +' · Líquido '+money(day.credits-day.debits);
      }
      next=result.next;
      more.hidden=!next;
      note.hidden=!days.size;
      status.textContent=days.size?'':'Nenhuma movimentação para este mês e origem.';
    }

    async function load(append=false){
      if(loading)return;
      const current=++generation;
      if(!append){
        filters={month:month.value||null,origin:origin.value||null};
        clearRows();
      }
      loading=true;
      month.disabled=origin.disabled=consult.disabled=more.disabled=true;
      status.textContent='Consultando movimentações…';
      try{
        const result=await api('finance-report',{...filters,cursor:append?next:null});
        if(current===generation)render(result);
      }catch(error){
        if(current===generation&&error.name!=='AbortError'){
          if(error.message==='finance_group_changed'){
            clearRows();
            month.replaceChildren();
          }
          status.textContent=messages[error.message]||'Não foi possível consultar as movimentações. Tente novamente.';
        }
      }finally{
        if(current===generation){
          loading=false;
          month.disabled=origin.disabled=consult.disabled=more.disabled=false;
        }
      }
    }

    function reset(){
      generation++;
      loading=false;
      root.hidden=true;
      month.replaceChildren();
      origin.value='';
      month.disabled=origin.disabled=consult.disabled=more.disabled=false;
      status.textContent='';
      clearRows();
    }

    form.addEventListener('submit',event=>{event.preventDefault();load();});
    more.addEventListener('click',()=>load(true));
    return {
      show(){
        root.hidden=false;
        load();
      },
      reset
    };
  }

  window.FarolFinanceReport={mount};
})();
