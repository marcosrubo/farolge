'use strict';

(() => {
  const {maxBytes,parseFinanceOfx}=window.FarolFinanceOfx;
  const money=new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'});
  const displayDate=value=>value.split('-').reverse().join('/');
  const messages={
    finance_invalid_filename:'Use o nome AAAA_MM_cc.ofx, AAAA_MM_ELO.ofx ou AAAA_MM_VISA.ofx.',
    finance_ofx_size:'Escolha um OFX de até 512 KB.',
    finance_invalid_ofx:'O arquivo não pôde ser validado como OFX 1.0.2 em reais.',
    finance_ofx_period:'As datas dos movimentos estão fora do período válido para o extrato.',
    finance_import_setup_required:'Aplique o SQL finance-import.sql no Supabase do FAROL GE.',
    finance_statement_conflict:'Já existe uma carga com conteúdo diferente para essa conta ou cartão e mês.',
    finance_transaction_conflict:'Uma movimentação com o mesmo identificador já aparece em outro extrato.',
    finance_group_changed:'O grupo mudou. Reabra Finanças para continuar.',
    finance_invalid_batch:'A carga perdeu a validade ou a sequência. Selecione o mesmo arquivo e tente novamente.'
  };

  function mount(root,shortcut,api){
    root.insertAdjacentHTML('beforeend',`
      <dialog id="finance-import-dialog" aria-labelledby="finance-import-title">
        <div class="dialog-heading">
          <h2 id="finance-import-title">Carga de extratos</h2>
          <button class="button" type="button" data-import-close autofocus>Fechar</button>
        </div>
        <div class="button-row">
          <label class="button">Selecionar pasta<input type="file" webkitdirectory multiple data-import-folder></label>
          <label class="button">Selecionar arquivos<input type="file" accept=".ofx" multiple data-import-files></label>
        </div>
        <p>Os arquivos OFX ficam no seu dispositivo. Ao carregar, o FAROL envia somente os dados extraídos para registrar as movimentações do grupo.</p>
        <fieldset data-import-selection hidden>
          <legend>Arquivos disponíveis</legend>
          <label><input type="checkbox" data-import-all> Todos os arquivos</label>
          <div data-import-list></div>
        </fieldset>
        <div class="button-row">
          <button class="button primary" type="button" data-import-start disabled>Carregar</button>
          <button class="button" type="button" data-import-stop hidden>Cancelar carga</button>
        </div>
        <p role="status"></p>
        <ol data-import-log aria-label="Movimentações processadas"></ol>
        <ul data-import-bills aria-label="Confirmação de débitos das faturas"></ul>
      </dialog>
      <dialog id="finance-import-complete" aria-labelledby="finance-import-complete-title">
        <h2 id="finance-import-complete-title">Carga CONCLUÍDA!</h2>
        <div data-import-result></div>
        <button class="button primary" type="button" autofocus>OK</button>
      </dialog>`);
    const dialog=root.querySelector('#finance-import-dialog');
    const completion=root.querySelector('#finance-import-complete');
    const completionDetails=completion.querySelector('[data-import-result]');
    const find=selector=>dialog.querySelector(selector);
    const folder=find('[data-import-folder]'),picker=find('[data-import-files]');
    const selection=find('[data-import-selection]'),list=find('[data-import-list]'),all=find('[data-import-all]');
    const start=find('[data-import-start]'),stop=find('[data-import-stop]'),close=find('[data-import-close]');
    const status=find('[role="status"]'),log=find('[data-import-log]'),bills=find('[data-import-bills]');
    let files=[],running=false,stopped=false,generation=0;

    function addLine(parent,text){
      const item=document.createElement('li');
      item.textContent=text;
      parent.append(item);
    }

    function updateSelection(){
      const selected=files.filter(item=>item.input.checked).length;
      all.checked=selected>0&&selected===files.length;
      all.indeterminate=selected>0&&selected!==files.length;
      start.disabled=running||selected===0;
    }

    function select(input){
      const available=[...input.files].filter(file=>/\.ofx$/i.test(file.name)
        &&(input!==folder||file.webkitRelativePath.split('/').length===2));
      available.sort((a,b)=>b.name.localeCompare(a.name,'pt-BR'));
      files=available.map(file=>{
        const label=document.createElement('label'),checkbox=document.createElement('input');
        checkbox.type='checkbox';
        label.append(checkbox,document.createTextNode(file.name));
        return {file,input:checkbox,label};
      });
      list.replaceChildren(...files.map(item=>item.label));
      selection.hidden=!files.length;
      input.value='';
      status.textContent=files.length?'':'Nenhum arquivo OFX encontrado na seleção.';
      updateSelection();
    }

    function setRunning(value){
      running=value;
      folder.disabled=picker.disabled=selection.disabled=close.disabled=value;
      stop.hidden=!value;
      stop.disabled=false;
      updateSelection();
    }

    function reset(){
      generation++;
      if(completion.open)completion.close();
      files=[];
      folder.value=picker.value='';
      list.replaceChildren();
      log.replaceChildren();
      bills.replaceChildren();
      dialog.append(bills);
      selection.hidden=true;
      status.textContent='';
      setRunning(false);
      if(dialog.open)dialog.close();
    }

    shortcut.addEventListener('click',()=>dialog.showModal());
    close.addEventListener('click',()=>dialog.close());
    dialog.addEventListener('cancel',event=>{if(running)event.preventDefault();});
    completion.querySelector('button').addEventListener('click',reset);
    completion.addEventListener('cancel',event=>{
      event.preventDefault();
      reset();
    });
    if(!('webkitdirectory' in folder))folder.parentElement.hidden=true;
    folder.addEventListener('change',()=>select(folder));
    picker.addEventListener('change',()=>select(picker));
    list.addEventListener('change',updateSelection);
    all.addEventListener('change',()=>{
      for(const item of files)item.input.checked=all.checked;
      updateSelection();
    });
    stop.addEventListener('click',()=>{
      stopped=true;
      stop.disabled=true;
      status.textContent='Cancelando. Aguardando o processamento em andamento…';
    });

    start.addEventListener('click',async()=>{
      const chosen=files.filter(item=>item.input.checked).map(item=>item.file);
      const generationAtStart=++generation;
      const active=()=>generationAtStart===generation;
      stopped=false;
      setRunning(true);
      log.replaceChildren();
      bills.replaceChildren();
      let imported=0,replayed=0,failed=0,uncertain=false;
      const names=new Set();
      let writing=false;
      try{
        for(const file of chosen){
          if(!active()||stopped)break;
          status.textContent='Validando '+file.name+'…';
          try{
            if(file.size>maxBytes)throw new Error('finance_ofx_size');
            const bytes=new Uint8Array(await file.arrayBuffer());
            if(!active()||stopped)break;
            const data=await parseFinanceOfx(file.name,bytes);
            if(!active()||stopped)break;
            const {batches}=await api('finance-import-prepare',{name:file.name,...data});
            if(!active()||stopped)break;
            names.add(file.name.toLowerCase());
            let processed=0;
            const total=batches.reduce((count,batch)=>count+batch.rows.length,0);
            for(const batch of batches){
              if(!active()||stopped)break;
              status.textContent=file.name+' · '+processed+' de '+total+' movimentações processadas';
              writing=true;
              const result=await api('finance-import-save',{token:batch.token});
              writing=false;
              if(!active())return;
              for(const row of batch.rows){
                addLine(log,[file.name,displayDate(row.date),row.memo,money.format(row.value/100),
                  row.payment?'Pagamento de fatura':null,result.replayed?'Já carregada':'Gravada'].filter(Boolean).join(' · '));
              }
              log.scrollTop=log.scrollHeight;
              processed+=batch.rows.length;
              if(result.replayed)replayed+=batch.rows.length;
              else imported+=batch.rows.length;
            }
            if(total===0&&!stopped)addLine(log,file.name+' · Nenhuma movimentação');
          }catch(error){
            if(!active()||error.name==='AbortError')return;
            failed++;
            const message=messages[error.message];
            uncertain=writing&&!message;
            addLine(log,file.name+' · '+(message||(uncertain
              ?'Não foi possível confirmar o último lote. Reenvie o mesmo arquivo para conferir.'
              :'Não foi possível processar o arquivo.')));
            if(uncertain||error.message==='finance_import_setup_required'||error.message==='finance_group_changed')break;
            writing=false;
          }
        }
        if(!active())return;
        status.textContent=(stopped?'Carga cancelada. ':failed?'Carga encerrada. ':'Carga concluída. ')
          +imported+' gravadas, '+replayed+' já carregadas, '+failed+' arquivos com erro.'
          +(stopped?' Os lotes confirmados foram mantidos.':'');
        if(!names.size||stopped||uncertain)return;
        stop.hidden=true;
        try{
          const {faturas}=await api('finance-import-status');
          if(!active()||stopped)return;
          for(const bill of faturas){
            const bankName=bill.competencia.slice(0,7).replace('-','_')+'_cc.ofx';
            if(!bill.completa||(!names.has(bill.arquivo.toLowerCase())&&!names.has(bankName)))continue;
            addLine(bills,bill.arquivo+' · Vencimento previsto '+displayDate(bill.vencimento_previsto)+' · '
              +(bill.data_debito?'Débito confirmado em '+displayDate(bill.data_debito):'Débito pendente de confirmação na conta corrente'));
          }
        }catch(error){
          if(active()&&error.name!=='AbortError')addLine(bills,'Não foi possível conferir os débitos das faturas agora.');
        }
        if(active()&&!failed){
          completionDetails.append(bills);
          completion.showModal();
        }
      }finally{
        if(active())setRunning(false);
      }
    });
    return {reset};
  }

  window.FarolFinanceImport={mount};
})();
