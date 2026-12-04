import { injectable } from "tsyringe";
import { analyticsEnabled, createTrackingToken, trackingHash } from "./analytics";
import { PrismaService } from "../prisma/prisma.service";
import { activeStatuses, pendingStatuses, STALE_MS, classifySmtpFailure, isEnabled } from "./delivery-policy";
import { mailConfig, makeTransport, renderCampaign, unsubscribeToken } from "./campaign-mail";
@injectable()
export class NewsletterDeliveryWorker {
  constructor(private readonly prisma:PrismaService){}
  async runOnce(){
    if(!isEnabled())return;
    const config=mailConfig(); // Fail closed: don't claim recipients with incomplete config.
    const now=new Date();
    // A crash after SMTP acceptance is ambiguous. Never automatically retry stale sends.
    await this.prisma.newsletterCampaignRecipient.updateMany({where:{status:"SENDING",claimedAt:{lt:new Date(now.getTime()-STALE_MS)}},data:{status:"UNKNOWN",lastError:"STALE_SEND_REQUIRES_REVIEW"}});
    await this.prisma.newsletterCampaignRecipient.updateMany({where:{status:{in:pendingStatuses},campaign:{status:"CANCELLED"}},data:{status:"SKIPPED",lastError:"CAMPAIGN_CANCELLED"}});
    await this.prisma.newsletterCampaign.updateMany({where:{status:"SCHEDULED",scheduledAt:{lte:now}},data:{status:"SENDING",startedAt:now}});
    const candidate=await this.prisma.newsletterCampaignRecipient.findFirst({where:{status:{in:pendingStatuses},nextAttemptAt:{lte:now},campaign:{status:"SENDING"}},orderBy:[{nextAttemptAt:"asc"},{id:"asc"}],select:{id:true,status:true,attemptCount:true}});
    if(candidate){
      const claim=await this.prisma.newsletterCampaignRecipient.updateMany({where:{id:candidate.id,status:candidate.status,attemptCount:candidate.attemptCount,campaign:{status:"SENDING"}},data:{status:"SENDING",claimedAt:now,attemptCount:{increment:1}}});
      if(claim.count===1)await this.sendClaimed(candidate.id,config);
    }
    await this.finalize();
  }
  private async sendClaimed(id:string,config:ReturnType<typeof mailConfig>){
    const row=await this.prisma.newsletterCampaignRecipient.findUniqueOrThrow({where:{id},include:{campaign:true}});
    if(row.status!=="SENDING")return;
    const finish=async(status:string,lastError:string|null,nextAttemptAt=new Date(),smtpMessageId?:string)=>{
      // Compare the claim timestamp as well as status. A stale worker cannot overwrite a newer terminal result.
      await this.prisma.newsletterCampaignRecipient.updateMany({where:{id,status:"SENDING",claimedAt:row.claimedAt,attemptCount:row.attemptCount},data:{status,lastError,nextAttemptAt,...(status==="ACCEPTED"?{acceptedAt:new Date(),smtpMessageId:smtpMessageId?.slice(0,255)??null}: {})}});
    };
    const subscriber=await this.prisma.newsletterSubscriber.findUnique({where:{id:row.subscriberId},select:{id:true,email:true,locale:true,status:true,subscribedAt:true,unsubscribeTokenHash:true}});
    if(!subscriber||subscriber.status!=="SUBSCRIBED"||subscriber.locale!==row.campaign.locale||subscriber.subscribedAt?.getTime()!==row.subscriptionAt.getTime()) {await finish("SKIPPED","SUBSCRIPTION_CHANGED");return;}
    let token:string|null;
    try{token=unsubscribeToken(subscriber);}catch{token=null;}
    if(!token){await finish("FAILED","UNSUBSCRIBE_TOKEN_UNAVAILABLE");return;}
    const allow=(process.env.NEWSLETTER_CAMPAIGN_RECIPIENT_ALLOWLIST??"").split(",").map(s=>s.trim().toLowerCase()).filter(Boolean);
    if(!allow.length||!allow.includes(subscriber.email.toLowerCase())){await finish("SKIPPED","PILOT_ALLOWLIST");return;}
    const trackingToken=analyticsEnabled()?createTrackingToken():undefined;
    let mail:ReturnType<typeof renderCampaign>;
    try{mail=renderCampaign(row.campaign,config,token,trackingToken);}catch{await finish("FAILED","INVALID_CAMPAIGN_CONTENT");return;}
    const trackingClaim=await this.prisma.newsletterCampaignRecipient.updateMany({where:{id,status:"SENDING",claimedAt:row.claimedAt,attemptCount:row.attemptCount},data:{trackingTokenHash:trackingToken?trackingHash(trackingToken):null,firstOpenedAt:null,firstClickedAt:null,oneClickUnsubscribedAt:null}});
    if(trackingClaim.count!==1)return;
    // Final suppression + cancellation check immediately before SMTP. The external send cannot be atomic with DB.
    const [campaign,current,claim]=await Promise.all([
      this.prisma.newsletterCampaign.findUnique({where:{id:row.campaignId},select:{status:true}}),
      this.prisma.newsletterSubscriber.findUnique({where:{id:subscriber.id},select:{status:true,locale:true,subscribedAt:true,unsubscribeTokenHash:true,email:true}}),
      this.prisma.newsletterCampaignRecipient.findUnique({where:{id},select:{status:true,claimedAt:true}}),
    ]);
    if(claim?.status!=="SENDING"||claim.claimedAt?.getTime()!==row.claimedAt?.getTime())return;
    if(!isEnabled()||campaign?.status!=="SENDING"||current?.status!=="SUBSCRIBED"||current.locale!==subscriber.locale||current.email!==subscriber.email||current.subscribedAt?.getTime()!==row.subscriptionAt.getTime()||current.unsubscribeTokenHash!==subscriber.unsubscribeTokenHash){await finish("SKIPPED","SUBSCRIPTION_OR_CAMPAIGN_CHANGED");return;}
    let smtpMessageId:string|undefined;
    try{
      const result=await makeTransport(config).sendMail({from:{name:"Goenakan Indonesia",address:config.from},to:subscriber.email,messageId:`<newsletter-${row.id}@${config.from.split("@")[1]}>`,...mail});
      if(!result.accepted?.length||result.rejected?.length){await finish("UNKNOWN","SMTP_RESULT_UNCERTAIN");return;}
      smtpMessageId=typeof result.messageId==="string"?result.messageId:undefined;
    }catch(error){const failure=classifySmtpFailure(error,row.attemptCount);await finish(failure.status,failure.reason,failure.nextAttemptAt);return;}
    // Database failure here leaves SENDING, which becomes UNKNOWN; no blind retry.
    await finish("ACCEPTED",null,new Date(),smtpMessageId);
  }
  private async finalize(){
    const campaigns=await this.prisma.newsletterCampaign.findMany({where:{status:"SENDING",recipients:{none:{status:{in:activeStatuses}}}},select:{id:true},take:100});
    for(const campaign of campaigns){
      const errors=await this.prisma.newsletterCampaignRecipient.count({where:{campaignId:campaign.id,status:{in:["FAILED","UNKNOWN"]}}});
      await this.prisma.newsletterCampaign.updateMany({where:{id:campaign.id,status:"SENDING",recipients:{none:{status:{in:activeStatuses}}}},data:{status:errors?"COMPLETED_WITH_ERRORS":"COMPLETED",finishedAt:new Date()}});
    }
  }
}
