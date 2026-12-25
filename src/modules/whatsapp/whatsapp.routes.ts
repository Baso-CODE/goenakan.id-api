import { Router } from "express";
import { container, injectable } from "tsyringe";
import { requireLegacyWhatsAppToken } from "../../middleware/security-baseline";
import { WhatsappController } from "./whatsapp.controller";

@injectable()
export class WhatsappRouter {
  private router = Router();
  private whatsappController = container.resolve(WhatsappController);

  constructor() {
    this.router.use(requireLegacyWhatsAppToken);
    this.router.post("/send", (req, res) =>
      this.whatsappController.sendMessage(req, res),
    );
    this.router.get("/status", (req, res, next) =>
      this.whatsappController.getStatus(req, res).catch(next),
    );
  }

  getRouter() {
    return this.router;
  }
}
