/** Path aliases from tsconfig.json. Settings that are not supported leave an import without candidates. */
import { isBuiltin } from 'node:module';
import { posix } from 'node:path';

/** `base` is the directory that `targets` start from; the first target with a local file wins. */
export type AliasCandidates={base:string;targets:string[]};
type Settings={baseUrl?:string;aliases?:{paths:Record<string,unknown>;patterns:string[];dir:string}};
type Read=(path:string)=>Promise<string|null>;
const relative=/^\.\.?(?:\/|$)/;
const isMap=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);

// Strings are matched first, since a "@/*" holds what would start a comment. An open string or comment runs to the end.
function parseConfig(text:string):unknown {
  const bare=text.replace(/"(?:[^"\\]|\\.)*"?|\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)/g,m=>m[0]==='"'?m:' ');
  return JSON.parse(bare.replace(/"(?:[^"\\]|\\.)*"?|,(?=\s*[}\]])/g,m=>m===','?'':m));
}

export function tsconfigAliases(files:Set<string>,read:Read){
  const loaded=new Map<string,Promise<Settings|null>>();
  function load(path:string,seen:string[]=[]):Promise<Settings|null>|null {
    if(seen.includes(path))return null;
    let settings=loaded.get(path);
    if(!settings)loaded.set(path,settings=settingsOf(path,[...seen,path]));
    return settings;
  }
  async function settingsOf(path:string,seen:string[]):Promise<Settings|null>{
    const text=await read(path);if(text===null)return null;
    let config:unknown;try{config=parseConfig(text);}catch(_){return null;}
    if(!isMap(config))return null;
    const dir=posix.dirname(path),settings:Settings={};
    for(const parent of [config.extends??[]].flat()){
      if(typeof parent!=='string')return null;
      // A package is outside the project.
      if(!relative.test(parent))continue;
      const file=posix.join(dir,parent),found=[file,file+'.json'].find(v=>files.has(v));
      const inherited=found?await load(found,seen):null;
      if(!inherited)return null;
      Object.assign(settings,inherited);
    }
    const options=config.compilerOptions??{};if(!isMap(options))return null;
    if('baseUrl' in options){
      if(typeof options.baseUrl!=='string'||options.baseUrl.startsWith('/'))return null;
      settings.baseUrl=posix.join(dir,options.baseUrl);
    }
    if('paths' in options){
      const paths=options.paths;if(!isMap(paths))return null;
      // As in TypeScript, the pattern with the longest text before its "*" wins.
      const patterns=Object.keys(paths).filter(p=>p.split('*').length===2).sort((a,b)=>b.indexOf('*')-a.indexOf('*'));
      settings.aliases={paths,patterns,dir};
    }
    return settings;
  }
  function nearest(from:string):Promise<Settings|null>|null {
    for(let dir=posix.dirname(from);;dir=posix.dirname(dir)){
      const path=posix.join(dir,'tsconfig.json');
      if(files.has(path))return load(path);
      if(dir==='.')return null;
    }
  }
  return async(from:string,raw:string):Promise<AliasCandidates|null>=>{
    if(relative.test(raw)||isBuiltin(raw))return null;
    const settings=await nearest(from);if(!settings)return null;
    const {baseUrl,aliases}=settings;
    if(aliases){
      const {paths,patterns,dir}=aliases;
      const name=Object.hasOwn(paths,raw)?raw:patterns.find(p=>{
        const star=p.indexOf('*');return raw.length>=p.length-1&&raw.startsWith(p.slice(0,star))&&raw.endsWith(p.slice(star+1));
      });
      if(name!==undefined){
        const targets=paths[name],star=name.indexOf('*');
        // A target that cannot be read could be the one that wins.
        if(!Array.isArray(targets)||!targets.every(t=>typeof t==='string'&&!t.includes('${')))return null;
        const middle=star<0?'':raw.slice(star,raw.length-(name.length-star-1));
        return {base:baseUrl??dir,targets:targets.map((t:string)=>t.replace('*',()=>middle))};
      }
    }
    return baseUrl===undefined?null:{base:baseUrl,targets:[raw]};
  };
}
