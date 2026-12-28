import {portfolioUsesProxy} from './api-origin.ts';

export function assetImageCandidates(id:string,metadata:unknown[]=[]):string[]{
  const urls=metadata.map(assetImageUrl).filter((url):url is string=>url!==null);
  for(const url of [...urls]){
    const prefix='https://gateway.pinata.cloud/ipfs/';
    if(url.startsWith(prefix)){
      const path=url.slice(prefix.length);
      urls.push(`https://dweb.link/ipfs/${path}`,`https://ipfs.io/ipfs/${path}`);
    }
  }
  if(id==='lovelace')urls.push('/cardano_logo_ico.webp');
  else if(/^[a-f0-9]{56}(?:[a-f0-9]{2}){0,32}$/.test(id))urls.push(`https://asset-logos.minswap.org/${id}`);
  return [...new Set(urls)];
}

export function assetImageUrl(value:unknown):string|null{
  const text=Array.isArray(value)&&value.every(part=>typeof part==='string')?value.join(''):typeof value==='string'?value:'';
  const source=text.trim();
  if(!source)return null;
  if(source.length<=524310&&/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(source))return source;
  if(/^\/api\/portfolio\/images\/[a-f0-9]{64}\.(png|jpg|gif|webp)$/.test(source))return portfolioUsesProxy()?source:`https://api.tdsp.online${source}`;
  if(source.startsWith('ipfs://')){
    const path=source.slice(7).replace(/^ipfs\//,'');
    if(!/^[a-zA-Z0-9]+(?:\/[a-zA-Z0-9._~-]+)*$/.test(path)||path.split('/').some(part=>part==='.'||part==='..'))return null;
    return `https://gateway.pinata.cloud/ipfs/${path}`;
  }
  try{const url=new URL(source);if(['ipfs.io','dweb.link'].includes(url.hostname)&&url.pathname.startsWith('/ipfs/'))url.hostname='gateway.pinata.cloud';return url.protocol==='https:'&&!url.username&&!url.password?url.href:null;}catch{return null;}
}
