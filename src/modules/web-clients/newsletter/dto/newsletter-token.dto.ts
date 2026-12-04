import { IsString, Matches } from "class-validator";

export class NewsletterTokenDTO {
  @IsString()
  @Matches(/^[a-f0-9]{64}$/, {
    message: "Invalid newsletter token.",
  })
  token!: string;
}
