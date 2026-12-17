import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsNotEmpty, IsOptional, IsString, IsUUID, Length } from 'class-validator';
import { PaginationQueryDto } from '../../common/pagination/pagination-query.dto';

export class ListCertificatesDto extends PaginationQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  userId?: string;

  @ApiPropertyOptional({ enum: ['issued', 'revoked'] })
  @IsOptional()
  @IsIn(['issued', 'revoked'])
  status?: string;
}

export class IssueCertificateDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  userId!: string;
}

export class RevokeCertificateDto {
  @ApiProperty({ description: 'Required revocation reason (spec 50)', maxLength: 512 })
  @IsString()
  @IsNotEmpty()
  @Length(1, 512)
  reason!: string;
}
