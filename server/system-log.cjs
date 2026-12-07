'use strict';

const {publicIP,describeDevice,approximateLocation}=require('./request-network.cjs');

async function writeSystemLog(config,fetcher,headers,{movement,accounts=[]}={}){
  const ip=publicIP(headers);
  const location=ip?approximateLocation(headers):null;
  const observation=[...accounts,describeDevice(headers['user-agent']),location&&'Local aproximado: '+location]
    .filter(Boolean).join(' · ');
  const response=await fetcher(config.storage+'/rest/v1/LogDoSistema',{
    method:'POST',
    headers:{apikey:config.serviceKey,Authorization:'Bearer '+config.serviceKey,
      'Content-Type':'application/json',Prefer:'return=minimal'},
    body:JSON.stringify({IP:ip,Observacao:observation||null,...(movement?{movimento:movement}:{})}),
    signal:AbortSignal.timeout(5000)
  });
  return response.ok;
}

module.exports={writeSystemLog};
