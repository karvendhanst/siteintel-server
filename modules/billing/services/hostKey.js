export const trialHostKey = (host,code) => code+':'+host.toLowerCase().replace(/^www\./,'').replace(/\.$/,'');
