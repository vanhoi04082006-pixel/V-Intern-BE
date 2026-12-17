import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Notification } from './entities/notification.entity';
import { NotificationPreference } from './entities/notification-preference.entity';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import { LearningAlertsService } from './learning-alerts.service';
import { DomainOperationsModule } from '../operations/domain-operations.module';

@Module({
  imports: [DomainOperationsModule, TypeOrmModule.forFeature([Notification, NotificationPreference])],
  controllers: [NotificationsController],
  providers: [NotificationsService, LearningAlertsService],
  exports: [NotificationsService, LearningAlertsService],
})
export class NotificationsModule {}
