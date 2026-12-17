import { Module } from '@nestjs/common';
import { CommunicationsController } from './communications.controller';
import { CommunicationsService } from './communications.service';
import { MailTransport } from './mail-transport';
import { DomainOperationsModule } from '../operations/domain-operations.module';
@Module({ imports: [DomainOperationsModule], controllers: [CommunicationsController], providers: [CommunicationsService, MailTransport], exports: [CommunicationsService] })
export class CommunicationsModule {}
