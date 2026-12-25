import { Request, Response } from "express";
import { inject, injectable } from "tsyringe";
import { validLegacyMessage } from "../../middleware/security-baseline";
import { WhatsappService } from "./whatsapp.service";

@injectable()
export class WhatsappController {
  constructor(
    @inject(WhatsappService)
    private whatsappService: WhatsappService,
  ) {}

  async sendMessage(req: Request, res: Response) {
    try {
      const { phoneNumber, message } = req.body ?? {};

      if (!validLegacyMessage(phoneNumber, message)) {
        return res.status(400).json({
          success: false,
          message: "Valid phone number and message (1–4096 characters) required",
        });
      }

      const result = await this.whatsappService.sendMessage(
        phoneNumber,
        message,
      );

      return res.json({
        success: result,
        message: result ? "Message sent" : "Failed to send",
      });
    } catch (error) {
      console.error("Legacy WhatsApp send failed");
      return res.status(500).json({ success: false, message: "Failed to send" });
    }
  }

  async getStatus(req: Request, res: Response) {
    const status = await this.whatsappService.getStatus();
    return res.json({ status });
  }
}
