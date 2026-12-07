import { Type } from "class-transformer";
import {
  IsDateString,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Min,
} from "class-validator";

export class CreatePortfolioDTO {
  @IsOptional()
  @IsString()
  imageMediaAssetId?: string;

  @IsNotEmpty({ message: "Judul portofolio (ID) wajib diisi" })
  @IsString()
  title_id!: string;

  @IsOptional()
  @IsString()
  title_en?: string;

  @IsNotEmpty({ message: "Nama klien wajib diisi" })
  @IsString()
  clientName!: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  description_en?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({}, { message: "Jumlah order harus berupa angka" })
  @Min(0, { message: "Jumlah order tidak boleh minus" })
  orderQuantity?: number;

  @IsOptional()
  @IsDateString({}, { message: "Format tanggal project tidak valid" })
  projectDate?: string;

  @IsOptional()
  @IsString()
  eventCategoryId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({}, { message: "Display order harus berupa angka" })
  @Min(0)
  displayOrder?: number;

  @IsOptional()
  @IsString()
  isActive?: string;
}
