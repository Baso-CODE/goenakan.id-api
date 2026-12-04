import { Transform } from "class-transformer";
import {
  Equals,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

export class SubscribeNewsletterDTO {
  @Transform(({ value }) =>
    typeof value === "string" ? value.trim().toLowerCase() : value,
  )
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @Equals(true, {
    message: "Marketing consent is required.",
  })
  consent!: boolean;

  @IsOptional()
  @IsString()
  @IsIn(["id", "en"])
  locale?: "id" | "en";
}
