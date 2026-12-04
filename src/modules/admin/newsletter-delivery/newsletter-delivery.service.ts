import { injectable } from "tsyringe";
import { engagementReport, overviewReport } from "./report";
import { PrismaService } from "../../prisma/prisma.service";
import { ApiError } from "../../../utils/api-error";
import { audienceLimit, eligibleWhere, pendingStatuses, requireEnabled } from "../../newsletter-delivery/delivery-policy";
import { mailConfig, makeTransport, renderCampaign, unsubscribeToken } from "../../newsletter-delivery/campaign-mail";

@injectable()
export class NewsletterDeliveryService {
  constructor(private readonly prisma: PrismaService) {}
  async summary(id: string) {
    const campaign = await this.prisma.newsletterCampaign.findUnique({where:{id},select:{id:true,status:true,version:true,scheduledAt:true,startedAt:true,finishedAt:true,cancelledAt:true}});
    if (!campaign) throw new ApiError("Campaign not found.",404);
    const grouped = await this.prisma.newsletterCampaignRecipient.groupBy({by:["status"],where:{campaignId:id},_count:{_all:true}});
    const counts: Record<string,number> = {PENDING:0,RETRY:0,SENDING:0,ACCEPTED:0,FAILED:0,SKIPPED:0,UNKNOWN:0};
    for (const row of grouped) counts[row.status] = row._count._all;
    return {...campaign,counts,total:Object.values(counts).reduce((a,b)=>a+b,0),analytics:await engagementReport(this.prisma,{campaignId:id})};
  }
  async analyticsOverview(from:unknown,to:unknown,locale:unknown) {
    if(typeof from!=="string"||typeof to!=="string"||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(from)||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(to)) throw new ApiError("Invalid reporting range.",400);
    const start=new Date(from), end=new Date(to);
    if(!Number.isFinite(start.getTime())||!Number.isFinite(end.getTime())||start.toISOString()!==from||end.toISOString()!==to||end<=start||end.getTime()-start.getTime()>90*86400000) throw new ApiError("Reporting range must be 1–90 days.",400);
    if(locale!==undefined&&locale!=="id"&&locale!=="en") throw new ApiError("Invalid reporting locale.",400);
    const result=await overviewReport(this.prisma,{from:start,to:end,locale:locale as "id"|"en"|undefined});
    if(!result)throw new ApiError("Too many campaigns. Select a shorter range.",400);
    return result;
  }
  async queue(id:string,version:number,scheduledAt:Date,actorId:string) {
    requireEnabled();
    const limit = audienceLimit();
    try { mailConfig(); } catch { throw new ApiError("Campaign SMTP configuration is incomplete.",503); }
    return this.prisma.$transaction(async tx => {
      // Lock the DRAFT version first; any validation failure rolls back the claim.
      const claimed=await tx.newsletterCampaign.updateMany({where:{id,version,status:"DRAFT"},data:{status:"SCHEDULED",scheduledAt,version:{increment:1},updatedById:actorId}});
      if(claimed.count!==1) throw new ApiError("Campaign changed or is no longer a draft. Refresh the page.",409);
      const campaign=await tx.newsletterCampaign.findUniqueOrThrow({where:{id}});
      if(campaign.locale!=="id"&&campaign.locale!=="en") throw new ApiError("Invalid campaign language.",400);
      const candidates=await tx.newsletterSubscriber.findMany({where:eligibleWhere(campaign.locale),select:{id:true,email:true,subscribedAt:true,unsubscribeTokenHash:true},take:limit+1,orderBy:{id:"asc"}});
      if(candidates.length>limit) throw new ApiError(`Audience exceeds pilot limit (${limit}). No email queued.`,409);
      if(!candidates.length) throw new ApiError("No eligible subscribers.",409);
      const allow=(process.env.NEWSLETTER_CAMPAIGN_RECIPIENT_ALLOWLIST??"").split(",").map(s=>s.trim().toLowerCase()).filter(Boolean);
      if(!allow.length) throw new ApiError("Pilot recipient allowlist is required.",503);
      if(candidates.some(s=>!allow.includes(s.email.toLowerCase()))) throw new ApiError("Audience contains addresses outside the pilot allowlist.",409);
      // Validate that every unsubscribe token is reproducible with the current secret.
      // Do not silently send to an incomplete audience.
      try { if(candidates.some(s=>!unsubscribeToken(s))) throw new Error(); } catch { throw new ApiError("Subscriber unsubscribe configuration requires review.",409); }
      await tx.newsletterCampaignRecipient.createMany({data:candidates.map(s=>({campaignId:id,subscriberId:s.id,subscriptionAt:s.subscribedAt!,nextAttemptAt:scheduledAt}))});
      return {id,status:"SCHEDULED",scheduledAt,total:candidates.length};
    });
  }
  async cancel(id:string,actorId:string) {
    return this.prisma.$transaction(async tx=>{
      const result=await tx.newsletterCampaign.updateMany({where:{id,status:{in:["SCHEDULED","SENDING"]}},data:{status:"CANCELLED",cancelledAt:new Date(),version:{increment:1},updatedById:actorId}});
      if(result.count!==1) throw new ApiError("Campaign is no longer cancellable. Refresh the page.",409);
      await tx.newsletterCampaignRecipient.updateMany({where:{campaignId:id,status:{in:pendingStatuses}},data:{status:"SKIPPED",lastError:"CAMPAIGN_CANCELLED"}});
      return {id,status:"CANCELLED"};
    });
  }
  async testEmail(id:string,version:number,email:string) {
    const allowed=(process.env.NEWSLETTER_CAMPAIGN_TEST_ALLOWLIST??"").split(",").map(s=>s.trim().toLowerCase()).filter(Boolean);
    const target=email.trim().toLowerCase();
    if(!allowed.includes(target)) throw new ApiError("Your account email is not in the test allowlist.",403);
    const campaign=await this.prisma.newsletterCampaign.findFirst({where:{id,version,status:"DRAFT"}});
    if(!campaign) throw new ApiError("Save or refresh the campaign draft first.",409);
    try {
      const config=mailConfig();
      const result=await makeTransport(config).sendMail({from:{name:"Goenakan Indonesia",address:config.from},to:target,...renderCampaign(campaign,config)});
      if(!result.accepted?.length || result.rejected?.length) throw new Error();
    } catch { throw new ApiError("Test email was not confirmed by SMTP. Check the mail provider before retrying.",502); }
    return {accepted:true};
  }
}
