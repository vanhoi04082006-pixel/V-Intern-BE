import { Module } from "@nestjs/common";
import { AiModule } from "../ai/ai.module";
import { GithubModule } from "../github/github.module";
import { RbacModule } from "../rbac/rbac.module";
import { TasksModule } from "../tasks/tasks.module";
import { CodeReviewController } from "./code-review.controller";
import { CodeReviewService } from "./code-review.service";
import { GradingRunnerService } from "./grading-runner.service";
import {DomainOperationsModule} from '../operations/domain-operations.module';
import {CodeReviewWorker} from './code-review.worker';
import {CodeReviewOperations} from './code-review-operations.service';
import {CodeReviewOperationsController} from './code-review-operations.controller';
@Module({
  imports: [AiModule, GithubModule, RbacModule, TasksModule,DomainOperationsModule],
  controllers: [CodeReviewController,CodeReviewOperationsController],
  providers: [CodeReviewService, GradingRunnerService,CodeReviewWorker,CodeReviewOperations],
  exports: [CodeReviewService],
})
export class CodeReviewModule {}
