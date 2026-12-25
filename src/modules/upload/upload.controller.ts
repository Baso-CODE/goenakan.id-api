import { NextFunction, Request, Response } from "express";
import { injectable } from "tsyringe";
import { ApiError } from "../../utils/api-error";
import type { AuthenticatedRequest } from "../../middleware/AuthenticatedUser";
import { prepareDirectUpload } from "./direct-upload-policy";
import { CloudinaryService } from "../cloudinary/cloudinary.service";

@injectable()
export class UploadController {
  constructor(private readonly cloudinaryService: CloudinaryService) {}

  public getDirectUploadSignature = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    res.setHeader("Cache-Control", "private, no-store");
    try {
      const { params, resourceType } = prepareDirectUpload(
        req.body,
        (req as AuthenticatedRequest).user,
      );
      const data = this.cloudinaryService.generateDirectUploadSignature(params, resourceType);
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  public getSignature = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      // 1. Ambil nama folder dari query URL (?folder=namanya)
      // Jika kosong, kita pakai "general"
      const folder = req.query.folder;
      if (folder !== "success-stories") throw new ApiError("Upload folder not allowed", 400);

      // 2. Panggil service dengan parameter folder
      const signatureData = this.cloudinaryService.generateSignature(folder);

      // 3. Kirim respon sukses ke Frontend
      res.status(200).json({
        success: true,
        data: signatureData,
      });
    } catch (error) {
      next(error);
    }
  };
}
