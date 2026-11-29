import { Router } from "express";
import { autoInjectable } from "tsyringe";
import { NextAuthMiddleware } from "../../../../middleware/nextAuth.middleware";
import { validateBody } from "../../../../middleware/validation.middleware";
import { CrmLeadController } from "./crmLead.controller";
import { LinkCustomerDTO } from "./dto/linkCustomer.dto";
import { UpdateLeadNameDTO } from "./dto/updateLeadName.dto";

@autoInjectable()
export class CrmLeadRouter {
  private readonly router: Router = Router();

  constructor(
    private readonly crmLeadController: CrmLeadController,
    private readonly nextAuthMiddleware: NextAuthMiddleware,
  ) {
    this.initializeRoutes();
  }

  private initializeRoutes = (): void => {
    // ==========================================
    // PUBLIC WEBHOOK FOR WHATSAPP INCOMING EVENTS
    // POST /crm/leads/webhook
    // ==========================================
    this.router.post("/webhook", this.crmLeadController.handleWebhook);
    this.router.post("/webhook/waha", this.crmLeadController.handleWebhook);

    // Autentikasi Admin via NextAuth
    this.router.use(this.nextAuthMiddleware.verifyNextAuthToken);

    this.router.get("/", this.crmLeadController.getLeads);
    this.router.get("/pipeline", this.crmLeadController.getPipelineBoard);
    this.router.post("/auto-link-clients", this.crmLeadController.autoLinkClients);
    this.router.get("/cs-users", this.crmLeadController.getCsUsers);
    this.router.post("/auto-classify", this.crmLeadController.autoClassifyAllLeads);
    this.router.post("/auto-stage-keywords", this.crmLeadController.autoStageByKeywords);
    this.router.post("/sync-marketing-attribution", this.crmLeadController.syncMarketingAttribution);
    this.router.get("/marketing-options", this.crmLeadController.getMarketingOptions);
    this.router.post("/scan-history", this.crmLeadController.scanHistory);
    this.router.post("/sync-from-wa", this.crmLeadController.syncFromWa);
    this.router.post("/batch-sync", this.crmLeadController.batchSync);
    this.router.get("/customers/search", this.crmLeadController.searchCustomers);
    this.router.get("/:id", this.crmLeadController.getLeadById);
    this.router.get("/:id/cycles", this.crmLeadController.getLeadCycles);
    this.router.patch("/:id/marketing-details", this.crmLeadController.updateMarketingDetails);
    this.router.post("/:id/sync-pipeline", this.crmLeadController.syncLeadPipeline);
    this.router.patch("/:id/name", validateBody(UpdateLeadNameDTO), this.crmLeadController.updateName);
    this.router.post("/:id/link-customer", validateBody(LinkCustomerDTO), this.crmLeadController.linkCustomer);
    this.router.post("/:id/unlink-customer", this.crmLeadController.unlinkCustomer);
    this.router.post("/:id/attach-code", this.crmLeadController.attachCode);
    this.router.post("/:id/claim", this.crmLeadController.claimLead);
    this.router.post("/:id/takeover", this.crmLeadController.takeoverLead);
    this.router.post("/verify-supervisor-pin", this.crmLeadController.verifySupervisorPin);
    this.router.post("/:id/assign", this.crmLeadController.assignLead);
    this.router.patch("/:id/status", this.crmLeadController.updateStatus);
    this.router.patch("/:id/labels", this.crmLeadController.updateLabels);
    this.router.get("/:id/notes", this.crmLeadController.getNotes);
    this.router.post("/:id/notes", this.crmLeadController.addNote);
    this.router.delete("/:id/notes/:noteId", this.crmLeadController.deleteNote);
  };

  public getRouter = (): Router => {
    return this.router;
  };
}
