import {
  CrmActivityType,
  CrmAttributionMatchType,
  CrmChannelGroup,
} from "@prisma/client";
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

export class CreateCrmAttributionRuleDTO {
  @IsString()
  @IsNotEmpty({ message: "Nama aturan wajib diisi" })
  @MaxLength(120)
  name!: string;

  @IsString()
  @IsNotEmpty({ message: "Label badge kustom wajib diisi" })
  @MaxLength(80)
  badgeLabel!: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  badgeColor?: string;

  @IsEnum(CrmAttributionMatchType)
  matchType!: CrmAttributionMatchType;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  matchParam?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  matchValue?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  secondaryParam?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  secondaryValue?: string | null;

  @IsOptional()
  @IsEnum(CrmActivityType)
  activity?: CrmActivityType;

  @IsEnum(CrmChannelGroup)
  channelGroup!: CrmChannelGroup;

  @IsString()
  @IsNotEmpty({ message: "Platform dashboard target wajib dipilih" })
  @MaxLength(80)
  platform!: string;

  @IsOptional()
  @IsInt()
  priority?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
