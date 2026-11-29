import { Request, Response } from "express";
import { autoInjectable } from "tsyringe";
import { CrmAttributionRuleService } from "./crmAttributionRule.service";

@autoInjectable()
export class CrmAttributionRuleController {
  constructor(private readonly service: CrmAttributionRuleService) {}

  getRules = async (_req: Request, res: Response): Promise<void> => {
    try {
      const data = await this.service.getRules();
      res.status(200).json({ success: true, data });
    } catch (error: any) {
      res.status(error.statusCode || 500).json({
        success: false,
        message: error.message || "Gagal mengambil master aturan sumber & badge",
      });
    }
  };

  createRule = async (req: Request, res: Response): Promise<void> => {
    try {
      const data = await this.service.createRule(req.body);
      res.status(201).json({
        success: true,
        message: `Aturan "${data.badgeLabel}" berhasil ditambahkan`,
        data,
      });
    } catch (error: any) {
      res.status(error.statusCode || 500).json({
        success: false,
        message: error.message || "Gagal menambahkan aturan badge",
      });
    }
  };

  updateRule = async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      const data = await this.service.updateRule(id, req.body);
      res.status(200).json({
        success: true,
        message: `Aturan "${data.badgeLabel}" berhasil diperbarui`,
        data,
      });
    } catch (error: any) {
      res.status(error.statusCode || 500).json({
        success: false,
        message: error.message || "Gagal memperbarui aturan badge",
      });
    }
  };

  deleteRule = async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      const result = await this.service.deleteRule(id);
      res.status(200).json({ success: true, ...result });
    } catch (error: any) {
      res.status(error.statusCode || 500).json({
        success: false,
        message: error.message || "Gagal menghapus aturan badge",
      });
    }
  };

  reapplyRules = async (_req: Request, res: Response): Promise<void> => {
    try {
      const data = await this.service.reapplyRulesToExistingLeads();
      res.status(200).json({
        success: true,
        message: `Berhasil menerapkan ulang aturan badge ke ${data.updated} dari ${data.scanned} leads`,
        data,
      });
    } catch (error: any) {
      res.status(error.statusCode || 500).json({
        success: false,
        message: error.message || "Gagal menerapkan ulang aturan badge",
      });
    }
  };
}
