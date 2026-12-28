export function getPortfolioApiBase(hostname:string,proxyApi=false):string{
  return proxyApi||['localhost','127.0.0.1','::1','[::1]'].includes(hostname)?'/api/portfolio':'https://api.tdsp.online/api/portfolio';
}

export function portfolioUsesProxy():boolean{
  return (globalThis as typeof globalThis & {TDSPRuntime?:{isLocalPreview?:boolean}}).TDSPRuntime?.isLocalPreview===true;
}
