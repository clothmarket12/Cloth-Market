import { IsOptional, IsString } from 'class-validator';

// SYS-API-013: GET /returns whitelists status/page/page_size so pagination is
// contract-enforced (the controller keeps its explicit INVALID_STATUS check for
// the status value so that error code is preserved).
export class ReturnsListQueryDto {
  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @IsString()
  page?: string;

  @IsOptional()
  @IsString()
  page_size?: string;
}
