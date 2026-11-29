import {
  CrmActivityType,
  CrmAttributionMatchType,
  CrmChannelGroup,
} from "@prisma/client";
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

export class UpdateCrmAttributionRuleDTO {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  badgeLabel?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  badgeColor?: string;

  @IsOptional()
  @IsEnum(CrmAttributionMatchType)
  matchType?: CrmAttributionMatchType;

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

  @IsOptional()
  @IsEnum(CrmChannelGroup)
  channelGroup?: CrmChannelGroup;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  platform?: string;

  @IsOptional()
  @IsInt()
  priority?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
