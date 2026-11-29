import { Router } from "express";
import { autoInjectable } from "tsyringe";
import { NextAuthMiddleware } from "../../../../middleware/nextAuth.middleware";
import { validateBody } from "../../../../middleware/validation.middleware";
import { CrmAttributionRuleController } from "./crmAttributionRule.controller";
import { CreateCrmAttributionRuleDTO } from "./dto/createCrmAttributionRule.dto";
import { UpdateCrmAttributionRuleDTO } from "./dto/updateCrmAttributionRule.dto";

@autoInjectable()
export class CrmAttributionRuleRouter {
  private readonly router: Router = Router();

  constructor(
    private readonly controller: CrmAttributionRuleController,
    private readonly nextAuthMiddleware: NextAuthMiddleware,
  ) {
    this.initializeRoutes();
  }

  private initializeRoutes = (): void => {
    this.router.use(this.nextAuthMiddleware.verifyNextAuthToken);

    this.router.get("/", this.controller.getRules);
    this.router.post("/", validateBody(CreateCrmAttributionRuleDTO), this.controller.createRule);
    this.router.post("/reapply", this.controller.reapplyRules);
    this.router.put("/:id", validateBody(UpdateCrmAttributionRuleDTO), this.controller.updateRule);
    this.router.patch("/:id", validateBody(UpdateCrmAttributionRuleDTO), this.controller.updateRule);
    this.router.delete("/:id", this.controller.deleteRule);
  };

  public getRouter = (): Router => {
    return this.router;
  };
}
