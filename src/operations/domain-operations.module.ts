import { Global, Module } from '@nestjs/common';
import { DomainWorkers } from './domain-workers.service';
import { RbacModule } from '../rbac/rbac.module';
import { DomainWorkerOperations } from './domain-worker-operations.service';
import { DomainWorkerOperationsController } from './domain-worker-operations.controller';
import { BackupHealthService } from './backup-health.service';
import { BackupHealthController } from './backup-health.controller';

@Global()
@Module({ imports: [RbacModule], providers: [DomainWorkers, DomainWorkerOperations, BackupHealthService], controllers: [DomainWorkerOperationsController, BackupHealthController], exports: [DomainWorkers] })
export class DomainOperationsModule {}
