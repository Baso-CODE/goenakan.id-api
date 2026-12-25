import {
  v2 as cloudinary,
  UploadApiErrorResponse,
  UploadApiResponse,
} from "cloudinary";
import sharp from "sharp";
import { Readable } from "stream";
import { env } from "../../config";
import { container } from "tsyringe";
import { PrismaService } from "../prisma/prisma.service";
import type { DirectUploadParams } from "../upload/direct-upload-policy";

export class CloudinaryService {
  constructor() {
    const { CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET, CLOUDINARY_CLOUD_NAME } =
      env();
    cloudinary.config({
      api_key: CLOUDINARY_API_KEY,
      api_secret: CLOUDINARY_API_SECRET,
      cloud_name: CLOUDINARY_CLOUD_NAME,
    });
  }

  private bufferToStream = (buffer: Buffer): Readable => {
    const readable = new Readable();
    readable._read = () => {};
    readable.push(buffer);
    readable.push(null);
    return readable;
  };

  public extractPublicIdFromUrl = (url: string): string => {
    // Menangani kasus jika frontend mengirim URL kosong
    if (!url) return "";

    const urlParts = url.split("/");
    const publicIdWithExtension = urlParts[urlParts.length - 1];
    const publicId = publicIdWithExtension.split(".")[0];

    // Cloudinary biasanya membutuhkan nama folder juga dalam public_id untuk menghapus file
    // Namun untuk sekarang, kita kembalikan nama file-nya saja sesuai logikamu sebelumnya.
    return publicId;
  };
  public upload = async (
    file: Express.Multer.File,
    options: Record<string, any> = {},
  ): Promise<UploadApiResponse> => {
    let bufferToUpload = file.buffer;

    const originalName = file.originalname || "";
    const isHeic =
      file.mimetype === "image/heic" ||
      file.mimetype === "image/heif" ||
      /\.(heic|heif)$/i.test(originalName);

    const isImage =
      file.mimetype.startsWith("image/") ||
      isHeic ||
      /\.(jpg|jpeg|png|webp|gif|svg|avif)$/i.test(originalName);
    const shouldOptimize = options.optimize !== false;

    //  SOLUSI UTAMA: Periksa apakah file yang di-upload berformat PDF atau SVG
    const isPdf = file.mimetype === "application/pdf";
    const isSvg =
      file.mimetype === "image/svg+xml" || /\.svg$/i.test(originalName);

    if (isPdf) {
      // Paksa resource_type menjadi "raw" agar Cloudinary menyimpannya
      // sebagai dokumen utuh dan menghasilkan URL /raw/upload/
      options.resource_type = "raw";
    }

    if (isHeic) {
      // Format HEIC/HEIF tidak didukung oleh sharp standar tanpa libde265.
      // Kirim buffer asli ke Cloudinary dan biarkan Cloudinary mengonversi ke webp.
      options.format = "webp";
    } else if (isImage && !isSvg && shouldOptimize) {
      try {
        const maxWidth = options.maxWidth || 1600;
        const maxHeight = options.maxHeight || 1600;
        const quality = options.quality || 80;

        bufferToUpload = await sharp(file.buffer)
          .rotate()
          .resize({
            width: maxWidth,
            height: maxHeight,
            fit: "inside",
            withoutEnlargement: true,
          })
          .webp({
            quality,
            effort: 4,
          })
          .toBuffer();

        options.format = "webp";
      } catch (error) {
        console.warn(
          "⚠️ Sharp image compression failed. Falling back to direct Cloudinary upload:",
          error,
        );
        bufferToUpload = file.buffer;
        options.format = "webp";
      }
    }

    return new Promise((resolve, reject) => {
      const readableStream = this.bufferToStream(bufferToUpload);

      const isVideoFile = file.mimetype.startsWith("video/");

      if (isVideoFile) {
        options.resource_type = "video"; // Paksa ubah auto menjadi video
        options.chunk_size = 6000000; // Pecah video menjadi potongan 6MB per request
      }

      const uploadOptions = {
        ...options,
        access_mode: "public",
        overwrite: false, // ML7: shared URLs must not be overwritten.
      };

      const uploadStream = cloudinary.uploader.upload_stream(
        uploadOptions,
        (error?: UploadApiErrorResponse, result?: UploadApiResponse) => {
          if (error) return reject(error);
          if (!result)
            return reject(new Error("Upload failed: result undefined"));
          resolve(result);
        },
      );

      readableStream.pipe(uploadStream);
    });
  };

  // ML3: A registered media asset (active OR archived) may be shared by many modules.
  // Fail closed if the database is unavailable; never destroy a registered asset.
  private isLibraryAsset = async (publicId: string): Promise<boolean> => {
    if (!publicId) return false;
    const prisma = container.resolve(PrismaService);
    const asset = await prisma.mediaAsset.findFirst({
      where: {
        OR: [
          { publicId },
          ...(!publicId.includes("/") ? [{ publicId: { endsWith: `/${publicId}` } }] : []),
        ],
      },
      select: { id: true },
    });
    return Boolean(asset);
  };

  public remove = async (secureUrl: string): Promise<any> => {
    try {
      const publicId = this.extractPublicIdFromUrl(secureUrl);
      if (await this.isLibraryAsset(publicId)) {
        return { result: "protected", protected: true };
      }
      return { result: "protected", protected: true }; // ML7: retain even unregistered legacy images.
    } catch (error) {
      throw error;
    }
  };

  public delete = async (publicId: string): Promise<any> => {
    try {
      if (await this.isLibraryAsset(publicId)) {
        return { result: "protected", protected: true };
      }
      return { result: "protected", protected: true }; // ML7: retain even unregistered legacy images.
    } catch (error) {
      throw error;
    }
  };

  // Signs only server-generated, purpose-scoped parameters. Do not accept arbitrary
  // parameters from the browser. The API secret never leaves this method.
  public generateDirectUploadSignature = (params: DirectUploadParams, resourceType: "image" | "video") => {
    const config = env();
    const signature = cloudinary.utils.api_sign_request(params, config.CLOUDINARY_API_SECRET);
    return {
      signature,
      params,
      resourceType,
      cloudName: config.CLOUDINARY_CLOUD_NAME,
      apiKey: config.CLOUDINARY_API_KEY,
    };
  };

  // =================================================================
  // Fungsi untuk membuat Signature (Dibuat Fleksibel)
  // =================================================================
  public generateSignature = (folderName: string = "general") => {
    const timestamp = Math.round(new Date().getTime() / 1000);

    const signature = cloudinary.utils.api_sign_request(
      {
        timestamp: timestamp,
        folder: folderName,
      },
      env().CLOUDINARY_API_SECRET,
    );
    return {
      timestamp,
      signature,
      cloudName: env().CLOUDINARY_CLOUD_NAME,
      apiKey: env().CLOUDINARY_API_KEY,
      folder: folderName,
    };
  };
}
