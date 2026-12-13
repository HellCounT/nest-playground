import { Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { PinoLogger } from 'nestjs-pino';
import { AppConfigService } from '../../../../config/app-config.service.js';
import { CronJob } from 'cron';
import { AvatarCleanupService } from './avatar-cleanup.service.js';
import { Environments } from '../../../../config/environments.js';
import { AVATAR_CLEANUP_JOB_NAME } from '../constants/avatar-job-names.constant.js';

@Injectable()
export class AvatarCleanupScheduler implements OnApplicationBootstrap {
  constructor(
    private readonly schedulerRegistry: SchedulerRegistry,
    private readonly avatarCleanupService: AvatarCleanupService,
    private readonly config: AppConfigService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(AvatarCleanupScheduler.name);
  }
  onApplicationBootstrap() {
    if (this.config.env === Environments.TESTING) {
      this.logger.debug(
        'Avatar cleanup scheduler disabled in testing environment',
      );
      return;
    }

    const schedule = this.config.avatarCleanupCronSchedule;

    try {
      const job = new CronJob(schedule, async () => {
        try {
          this.logger.debug(
            { AVATAR_CLEANUP_JOB_NAME, schedule },
            `Queuing job ${AVATAR_CLEANUP_JOB_NAME} with schedule ${schedule}`,
          );
          await this.avatarCleanupService.enqueueCleanup();
        } catch (e) {
          this.logger.error(
            { AVATAR_CLEANUP_JOB_NAME, err: e },
            `Failed to queue job ${AVATAR_CLEANUP_JOB_NAME}`,
          );
        }
      });

      this.schedulerRegistry.addCronJob(AVATAR_CLEANUP_JOB_NAME, job);

      job.start();

      this.logger.info(
        { AVATAR_CLEANUP_JOB_NAME, schedule },
        `Job ${AVATAR_CLEANUP_JOB_NAME} started with the schedule ${schedule}`,
      );
    } catch (e) {
      this.logger.error(
        { AVATAR_CLEANUP_JOB_NAME, err: e },
        `Failed to start cron job ${AVATAR_CLEANUP_JOB_NAME}`,
      );
      throw e;
    }
  }
}
