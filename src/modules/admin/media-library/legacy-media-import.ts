import "reflect-metadata";
import "dotenv/config";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { v2 as cloudinary } from "cloudinary";
import { container } from "tsyringe";
import { Prisma } from "@prisma/client";
import { CloudinaryService } from "../../cloudinary/cloudinary.service";
import { PrismaService } from "../../prisma/prisma.service";
import { htmlImageSources, parseLegacyImage, positiveInt, FORMATS } from "./legacy-import-policy";

type Field = { url: string; id?: string; alt?: string; html?: boolean };
type Source = { model: string; where?: object; fields: Field[] };
// Deliberate allowlist; never enumerate the entire Cloudinary account.
const SOURCES: Source[] = [
  {model:"product",where:{isActive:true},fields:[{url:"description",html:true},{url:"description_en",html:true}]},
  {model:"productVariant",where:{product:{isActive:true}},fields:[{url:"description",html:true}]},
  {model:"bestPriceGuarantee",where:{isActive:true},fields:[{url:"contentId",html:true},{url:"contentEn",html:true}]},
  {model:"policy",where:{isActive:true},fields:[{url:"contentId",html:true},{url:"contentEn",html:true}]},
  {model:"faq",where:{isActive:true},fields:[{url:"answerId",html:true}]},
  {model:"productImage",where:{product:{isActive:true}},fields:[{url:"url",id:"publicId",alt:"altText"}]},
  {model:"productVariantImage",where:{variant:{product:{isActive:true}}},fields:[{url:"url",id:"publicId",alt:"altText"}]},
  {model:"productCategory",where:{isActive:true},fields:[{url:"image",id:"imageId"}]},
  {model:"productSEO",where:{product:{isActive:true}},fields:[{url:"ogImage"}]},
  {model:"article",where:{published:true},fields:[{url:"coverImage",id:"coverImageId",alt:"coverImageAlt"},{url:"coverImageMobile",id:"coverImageMobileId",alt:"coverImageAlt"},{url:"content_id",html:true},{url:"content_en",html:true}]},
  {model:"articleSEO",where:{article:{published:true}},fields:[{url:"ogImage"}]},
  {model:"heroSlide",where:{isActive:true},fields:[{url:"imageUrl",id:"imagePublicId",alt:"altTextId"},{url:"imageMobileUrl",id:"imageMobilePublicId",alt:"altTextId"},{url:"imageTabletUrl",id:"imageTabletPublicId",alt:"altTextId"}]},
  {model:"popupBanner",where:{isActive:true},fields:[{url:"desktopImageUrl",id:"desktopImagePublicId",alt:"altText"},{url:"mobileImageUrl",id:"mobileImagePublicId",alt:"altText"}]},
  {model:"heroBannerProduct",where:{isActive:true},fields:[{url:"imageUrl",id:"imagePublicId"}]},
  {model:"clientLogo",where:{isActive:true},fields:[{url:"imageUrl",id:"imagePublicId",alt:"altText"}]},
  {model:"brandClient",where:{isActive:true},fields:[{url:"logo",id:"logoId"}]},
  {model:"portfolio",where:{isActive:true},fields:[{url:"image",id:"imageId"}]},
  {model:"eventCategory",where:{isActive:true},fields:[{url:"image",id:"imageId"}]},
  // SuccessStory has no publish flag. Inspect each candidate before approving.
  {model:"successStory",fields:[{url:"heroImageUrl",id:"heroImagePublicId"},{url:"media1Url",id:"media1PublicId"},{url:"media2Url",id:"media2PublicId"},{url:"sideContentHtmlId",html:true},{url:"sideContentHtmlEn",html:true},{url:"mainContentHtmlId",html:true},{url:"mainContentHtmlEn",html:true}]},
];
type Ref = { model: string; rowId: string; field: string };
type Candidate = { publicId: string; url: string; altText: string | null; refs: Ref[]; conflict: boolean };
type Metadata = { assetId: string; url: string; publicId: string; format: string; bytes: number; width: number; height: number; originalName: string; altText: string | null };
type Result = { publicId: string; url: string; refs: Ref[]; status: "ready" | "existing" | "skipped" | "error"; reason?: string; metadata?: Metadata; approved: boolean };
type Plan = { version: 1; target: string; createdAt: string; offset: number; limit: number; totalCandidates: number; nextOffset: number | null; audit: unknown; results: Result[] };
type Delegate = { findMany(args: object): Promise<Record<string, unknown>[]> };
const count: Record<string, number> = {};
const bump = (key: string) => { count[key] = (count[key] ?? 0) + 1; };
const PAGE = 200;
let prisma: PrismaService;

function targetFingerprint(cloudName: string) {
  const db = new URL(process.env.DATABASE_URL ?? "");
  // Never persist credentials or complete DATABASE_URL in the report.
  return createHash("sha256").update(JSON.stringify([db.protocol, db.hostname, db.port, db.pathname, cloudName])).digest("hex");
}

async function collect(cloudName: string) {
  const candidates = new Map<string, Candidate>();
  const client = prisma as unknown as Record<string, Delegate>;
  for (const source of SOURCES) {
    const select: Record<string, boolean> = { id: true };
    for (const field of source.fields) { select[field.url] = true; if (field.id) select[field.id] = true; if (field.alt) select[field.alt] = true; }
    let cursor: string | number | undefined;
    for (;;) {
      const rows = await client[source.model].findMany({where: source.where ?? {}, select, orderBy:{id:"asc"},take:PAGE,...(cursor !== undefined ? {cursor:{id:cursor},skip:1}: {})});
      for (const row of rows) {
        if (typeof row.id !== "string" && typeof row.id !== "number") throw new Error(`Unexpected ID type for ${source.model}`);
        bump(`${source.model}:rows`);
        for (const field of source.fields) {
          const raw = row[field.url];
          if (typeof raw !== "string" || !raw.trim()) continue;
          const urls = field.html ? htmlImageSources(raw) : [raw.trim()];
          for (const url of urls) {
            const parsed = parseLegacyImage(url, cloudName);
            if (!parsed) { bump(`${source.model}.${field.url}:unsupported_url`); continue; }
            const declared = field.id ? row[field.id] : null;
            const conflict = typeof declared === "string" && !!declared && declared !== parsed.publicId;
            const alt = field.alt ? row[field.alt] : null;
            const altText = typeof alt === "string" ? alt.trim().slice(0,255) || null : null;
            const ref = {model:source.model,rowId:String(row.id),field:field.url};
            const old = candidates.get(parsed.publicId);
            if (old) {
              old.refs.push(ref);
              old.conflict ||= conflict || old.url !== parsed.url;
              // Alt text is contextual. Do not choose one arbitrarily when sources differ.
              if (old.altText !== altText) old.altText = null;
            } else candidates.set(parsed.publicId,{publicId:parsed.publicId,url:parsed.url,altText,refs:[ref],conflict});
            bump(`${source.model}.${field.url}:candidate_reference`);
          }
        }
      }
      if (rows.length < PAGE) break;
      cursor = rows[rows.length-1].id as string | number;
    }
  }
  return [...candidates.values()].sort((a,b)=> a.publicId < b.publicId ? -1 : a.publicId > b.publicId ? 1 : 0);
}

async function inspect(c: Candidate, cloudName: string): Promise<Result> {
  const base = {publicId:c.publicId,url:c.url,refs:c.refs,approved:false};
  if (c.conflict) return {...base,status:"skipped",reason:"Conflicting declared public ID or URL versions; review manually"};
  const existing = await prisma.mediaAsset.findUnique({where:{publicId:c.publicId}});
  if (existing) return {...base,status:existing.publicId===c.publicId && existing.url===c.url ? "existing" : "skipped",reason:"Already registered or identity collision; no changes"};
  try {
    const info = await cloudinary.api.resource(c.publicId,{resource_type:"image",type:"upload"});
    const parsed = typeof info.secure_url === "string" ? parseLegacyImage(info.secure_url,cloudName) : null;
    if (!parsed || parsed.url !== c.url || info.public_id !== c.publicId || info.resource_type !== "image" || info.type !== "upload" || !info.asset_id || (info.access_mode && info.access_mode !== "public") || (info.access_control != null && (!Array.isArray(info.access_control) || info.access_control.length > 0))) return {...base,status:"skipped",reason:"Cloudinary identity/version/access policy mismatch"};
    if (!FORMATS.has(info.format) || parsed.format!==info.format || !positiveInt(info.bytes) || !positiveInt(info.width) || !positiveInt(info.height)) return {...base,status:"skipped",reason:"Unsupported or incomplete metadata"};
    const response = await fetch(c.url,{method:"HEAD",redirect:"error",signal:AbortSignal.timeout(10000)});
    if (!response.ok || !response.headers.get("content-type")?.toLowerCase().startsWith("image/")) return {...base,status:"skipped",reason:`Public image URL check failed (${response.status})`};
    const originalName = `${c.publicId.split("/").pop()}.${info.format}`.slice(0,255);
    return {...base,status:"ready",metadata:{assetId:info.asset_id,url:c.url,publicId:c.publicId,format:info.format,bytes:info.bytes,width:info.width,height:info.height,originalName,altText:c.altText}};
  } catch (err) {
    const error = err as {http_code?:number;error?:{http_code?:number};name?:string};
    // Never print provider response bodies or credentials. Quota/auth failures stop the batch.
    const status = error.http_code ?? error.error?.http_code;
    if (status===401 || status===403 || status===420 || status===429) throw new Error(`Cloudinary access/quota failure (${status}); stop and retry later`);
    return {...base,status:status===404 ? "skipped" : "error",reason:status ? `Cloudinary HTTP ${status}` : "Metadata or public URL verification failed"};
  }
}
function intArg(raw: string, min: number,max: number) { if (!/^\d+$/.test(raw)) throw new Error("Invalid numeric argument"); const n=Number(raw); if(!Number.isSafeInteger(n)||n<min||n>max) throw new Error("Invalid numeric argument"); return n; }

async function main() {
  const args = process.argv.slice(2);
  const mode = args.shift();
  const filename = args.shift();
  if (!filename || !["--dry-run","--apply"].includes(mode ?? "")) throw new Error("Usage: --dry-run report.json [offset] [limit] OR --apply report.json [--approve-reviewed-batch]");
  if (mode === "--dry-run" && args.length>2 || mode === "--apply" && (args.length>1 || args.length===1 && args[0]!=="--approve-reviewed-batch")) throw new Error("Unexpected arguments");
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  if (!cloudName) throw new Error("CLOUDINARY_CLOUD_NAME is required");
  // Reuse the existing Cloudinary configuration; no upload/delete is called by importer.
  new CloudinaryService();
  prisma = container.resolve(PrismaService);
  const target = targetFingerprint(cloudName);
  const candidates = await collect(cloudName);
  if (mode === "--dry-run") {
    const offset = intArg(args[0] ?? "0",0,Number.MAX_SAFE_INTEGER);
    const limit = intArg(args[1] ?? "50",1,100);
    const results: Result[] = [];
    for (const c of candidates.slice(offset,offset+limit)) results.push(await inspect(c,cloudName));
    const nextOffset = offset+limit<candidates.length ? offset+limit : null;
    const plan: Plan = {version:1,target,createdAt:new Date().toISOString(),offset,limit,totalCandidates:candidates.length,nextOffset,audit:count,results};
    writeFileSync(filename,JSON.stringify(plan,null,2)+"\n",{flag:"wx",mode:0o600});
    console.log(JSON.stringify({report:filename,totalCandidates:candidates.length,nextOffset,ready:results.filter(r=>r.status==="ready").length,existing:results.filter(r=>r.status==="existing").length,skipped:results.filter(r=>r.status==="skipped").length,errors:results.filter(r=>r.status==="error").length,dbWrites:0},null,2));
    return;
  }
  const plan = JSON.parse(readFileSync(filename,"utf8")) as Plan;
  if(plan.version!==1 || plan.target!==target || !Array.isArray(plan.results) || plan.results.length>100) throw new Error("Invalid report or different database/Cloudinary target");
  const bulk = args[0]==="--approve-reviewed-batch";
  const approved = plan.results.filter(r=>r.status==="ready" && (bulk || r.approved===true));
  const byId = new Map(candidates.map(c=>[c.publicId,c]));
  let inserted=0,existing=0,skipped=0;
  for (const r of approved) {
    const current = byId.get(r.publicId);
    if (!current || current.conflict || current.url!==r.url || !r.metadata) { skipped++; continue; }
    const verified=await inspect(current,cloudName);
    if(verified.status==="existing") {existing++;continue;}
    const m=verified.metadata;
    if(verified.status!=="ready" || !m || JSON.stringify(m)!==JSON.stringify(r.metadata)) {skipped++;continue;}
    try {
      await prisma.mediaAsset.create({data:{publicId:m.publicId,url:m.url,originalName:m.originalName,format:m.format,bytes:m.bytes,width:m.width,height:m.height,altText:m.altText,sha256:null,uploadedById:null,origin:"LEGACY_IMPORT"}});
      inserted++;
    } catch(err) {
      if(err instanceof Prisma.PrismaClientKnownRequestError && err.code==="P2002") {
        const winner=await prisma.mediaAsset.findUnique({where:{publicId:m.publicId}});
        if(winner?.publicId===m.publicId && winner.url===m.url){existing++;continue;}
      }
      throw err;
    }
  }
  console.log(JSON.stringify({approved:approved.length,inserted,existing,skipped},null,2));
  if (skipped) process.exitCode=2;
}
main().catch((error:unknown)=>{console.error("[ML3] Import stopped:", error instanceof Error && /^(Usage:|Unexpected arguments|CLOUDINARY_CLOUD_NAME is required|Invalid numeric argument|Invalid report or different|Cloudinary access\/quota failure|Unexpected ID type)/.test(error.message) ? error.message : "Database, report or unexpected error; inspect locally with secrets redacted");process.exitCode=1;}).finally(async()=>{if(prisma)await prisma.$disconnect();});
