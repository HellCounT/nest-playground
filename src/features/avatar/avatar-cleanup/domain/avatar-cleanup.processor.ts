import { Processor, WorkerHost } from '@nestjs/bullmq';
import { PinoLogger } from 'nestjs-pino';
import { Job } from 'bullmq';
import { AvatarCleanupExecutorService } from './avatar-cleanup-executor.service.js';
import { AvatarCleanupResult } from '../api/dto/avatar-cleanup-result.dto.js';
import {
  AVATAR_CLEANUP_JOB_NAME,
  AVATAR_DELETE_JOB_NAME,
} from '../constants/avatar-job-names.constant.js';
import { AvatarDeletePayload } from '../types/avatar-delete-payload.type.js';
import { UnknownJobNameException } from '../../../../common/exceptions/domain-exceptions.js';

@Processor('avatar-cleanup')
export class AvatarCleanupProcessor extends WorkerHost {
  constructor(
    private readonly executor: AvatarCleanupExecutorService,
    private readonly logger: PinoLogger,
  ) {
    super();
    this.logger.setContext(AvatarCleanupProcessor.name);
  }
  async process(job: Job): Promise<AvatarCleanupResult | void> {
    this.logger.debug(
      {
        jobId: job.id,
        jobName: job.name,
        attemptsMade: job.attemptsMade,
      },
      'Processing BullMQ job',
    );
    try {
      switch (job.name) {
        case AVATAR_CLEANUP_JOB_NAME: {
          const result = await this.executor.cleanup();
          this.logger.info(
            { id: job.id, result },
            'Avatar cleanup process executed',
          );
          return result;
        }

        case AVATAR_DELETE_JOB_NAME: {
          const payload = job.data as AvatarDeletePayload;
          await this.executor.deleteAvatar(payload);
          break;
        }

        default: {
          // noinspection ExceptionCaughtLocallyJS
          throw new UnknownJobNameException();
        }
      }
    } catch (error) {
      this.logger.error(
        { id: job.id, jobName: job.name, err: error },
        'Avatar cleanup process failed with error',
      );
      throw error;
    }
  }
}
