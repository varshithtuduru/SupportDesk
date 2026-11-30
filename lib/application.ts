/** Composes account authentication, ticket rules, staff tools, and optional AI. */
import { createLocalAuth } from "./local-auth.ts";
import { createHandler } from "./server-core.ts";
import { handleFeatures, runEscalations } from "./desk-features.ts";
import { createAiDraft, getAiConfiguration, AiDraftError } from "./ai-drafts.ts";
import type { LocalDatabase, FileBucket } from "./local-storage.ts";

export function createApplication(db:LocalDatabase,bucket:FileBucket,configuration:Record<string,string|undefined>={}) {
  const auth=createLocalAuth(db.sqlite);
  const draftLimits=new Map<string,{count:number;until:number;busy:boolean}>();
  const api=createHandler({
    env:{DB:db as unknown as D1Database,BUCKET:bucket as unknown as R2Bucket},
    getAccess:request=>auth.getAccess(request),
    features:handleFeatures,
    aiConfig:getAiConfiguration(configuration),
    aiDraft:async(ticket,c)=>{
      const now=Date.now(); const key=`${c.workspaceId}:${c.actor.id}`;
      for(const [id,item] of draftLimits) if(item.until<=now && !item.busy)draftLimits.delete(id);
      const limit=draftLimits.get(key)??{count:0,until:now+60_000,busy:false};
      if(limit.busy||limit.count>=5) throw Object.assign(new Error("Please wait before generating another AI draft."),{status:429});
      limit.count++;limit.busy=true;draftLimits.set(key,limit);
      try {
        const rows=await c.db.prepare("SELECT id,title,category,body,published FROM knowledge_articles WHERE workspace_id=? AND published=1").bind(c.workspaceId).all<{id:string;title:string;category:string;body:string;published:number}>();
        return await createAiDraft({ticket,articles:rows.results.map(article=>({...article,published:!!article.published})),env:configuration});
      } catch(error) {
        if(error instanceof AiDraftError)throw error;
        throw Object.assign(new Error("The AI service could not prepare a draft. Your request has not changed."),{status:502});
      } finally {limit.busy=false;}
    },
  });
  return {
    async handle(request:Request):Promise<Response> {
      const url=new URL(request.url);
      if(url.pathname==="/api/health"&&request.method==="GET") return Response.json({ok:true,version:"1.0.0"},{headers:{"Cache-Control":"no-store"}});
      try { return await auth.handle(request) ?? await api(request); }
      catch { return Response.json({error:"The server could not complete that request. Please try again."},{status:500,headers:{"Cache-Control":"no-store"}}); }
    },
    async runMaintenance() {return runEscalations(db as unknown as D1Database,"campus-local-v1");},
  };
}
