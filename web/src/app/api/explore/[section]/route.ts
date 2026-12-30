import { readBoundedJSON } from "@/lib/http/read-bounded-json";
import { briefs, jobs } from "@/features/experience/sources";
import { unstable_cache } from "next/cache";

// Only fixed public endpoints are fetched. Never forward the learner's cookies,
// location, preferences or query string. Cache the small normalized result.
async function read(url:string) {
  const result=await fetch(url,{cache:"no-store",redirect:"error",signal:AbortSignal.timeout(6500),
    headers:{Accept:"application/json","User-Agent":"ReasonAI/1.0 (+https://www.reasonai.tech)"}});
  if(!result.ok) throw new Error("Publisher unavailable");
  return readBoundedJSON(result,5*1024*1024);
}
const getNews=unstable_cache(async()=>{
  const [dev,hn]=await Promise.all([
    read("https://dev.to/api/articles?top=3&per_page=50").catch(()=>null),
    read("https://hn.algolia.com/api/v1/search_by_date?tags=story&numericFilters=points%3E25&hitsPerPage=90").catch(()=>null),
  ]);
  const items=briefs(dev,hn,Date.now());
  if(!items.length)throw new Error("No recent stories");
  return items;
},["public-engineering-v1"],{revalidate:900});
const getJobs=unstable_cache(async()=>jobs(
  await read("https://remotive.com/api/remote-jobs?category=software-dev&limit=60"),Date.now()
),["remotive-software-v1"],{revalidate:28800});
export async function GET(_request:Request,{params}:{params:Promise<{section:string}>}){
  const {section}=await params;
  if(section!=="jobs" && section!=="news")return new Response(null,{status:404});
  try{
    const items=section==="jobs"?await getJobs():await getNews();
    return Response.json({items},{headers:{"Cache-Control":"public, s-maxage=600, stale-while-revalidate=300"}});
  }catch{
    return Response.json({items:[]},{status:503,headers:{"Cache-Control":"public, s-maxage=60"}});
  }
}
