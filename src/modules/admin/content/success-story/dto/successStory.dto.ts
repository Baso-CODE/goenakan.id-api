import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsNotEmpty, IsOptional, IsString, MaxLength, ValidateIf } from "class-validator";
import { MAX_STORY_CLIENTS } from "../success-story-clients";

export class CreateSuccessStoryDTO {
  @IsOptional()
  @IsString()
  heroMediaAssetId?: string;
  @IsOptional()
  @IsString()
  media1AssetId?: string;
  @IsOptional()
  @IsString()
  media2AssetId?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @IsNotEmpty()
  @MaxLength(191)
  clientId?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_STORY_CLIENTS)
  @ArrayUnique()
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(191, { each: true })
  clientIds?: string[];

  @IsNotEmpty()
  @IsString()
  titleId!: string;

  @IsOptional()
  @IsString()
  heroImageUrl?: string;

  @IsOptional()
  @IsString()
  media1Url?: string;

  @IsOptional()
  @IsString()
  media2Url?: string;

  @IsNotEmpty()
  @IsString()
  sideContentHtmlId!: string;

  @IsOptional()
  @IsString()
  mainContentHtmlId?: string;
}

export class UpdateSuccessStoryDTO {
  @IsOptional()
  @IsString()
  heroMediaAssetId?: string;
  @IsOptional()
  @IsString()
  media1AssetId?: string;
  @IsOptional()
  @IsString()
  media2AssetId?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @IsNotEmpty()
  @MaxLength(191)
  clientId?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_STORY_CLIENTS)
  @ArrayUnique()
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(191, { each: true })
  clientIds?: string[];

  @IsOptional()
  @IsString()
  titleId?: string;

  @IsOptional()
  @IsString()
  heroImageUrl?: string;

  @IsOptional()
  @IsString()
  media1Url?: string;

  @IsOptional()
  @IsString()
  media2Url?: string;

  @IsOptional()
  @IsString()
  sideContentHtmlId?: string;

  @IsOptional()
  @IsString()
  mainContentHtmlId?: string;
}
