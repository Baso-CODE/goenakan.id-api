import { IsOptional, IsString } from "class-validator";

export class LinkCustomerDTO {
  @IsOptional()
  @IsString()
  customerProfileId?: string;

  @IsOptional()
  @IsString()
  clientId?: string;
}
