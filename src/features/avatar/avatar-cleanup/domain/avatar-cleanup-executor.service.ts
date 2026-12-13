import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { AvatarRepository } from '../../repository/avatar.repository.js';
import { IFileService } from '../../../../providers/files/files.adapter.js';
import { AvatarCleanupResult } from '../api/dto/avatar-cleanup-result.dto.js';
import { AppConfigService } from '../../../../config/app-config.service.js';
import { AvatarDeletePayload } from '../types/avatar-delete-payload.type.js';
import { AvatarCleanupService } from './avatar-cleanup.service.js';

@Injectable()
export class AvatarCleanupExecutorService {
  constructor(
    private readonly avatarCleanupService: AvatarCleanupService,
    private readonly avatarRepository: AvatarRepository,
    private readonly configService: AppConfigService,
    private readonly fileService: IFileService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(AvatarCleanupExecutorService.name);
  }
  async cleanup(): Promise<AvatarCleanupResult> {
    this.logger.debug('Avatar cleanup executor started');
    const batchSize = this.configService.avatarCleanupBatchSize;
    const cutoffDate = new Date(
      Date.now() - this.configService.avatarCleanupRetention,
    );

    this.logger.debug(
      { cutoffDate, retention: this.configService.avatarCleanupRetention },
      'Avatar cleanup cutoff',
    );

    let enqueuedCount: number = 0;

    let currentBatch = await this.avatarRepository.findExpiredAvatars(
      cutoffDate,
      batchSize,
    );

    let cursor: string;

    while (currentBatch.length > 0) {
      for (const a of currentBatch) {
        const payload = {
          avatarId: a.id,
          fileName: a.fileName,
        };
        try {
          await this.avatarCleanupService.enqueueAvatarDeletion(payload);
          enqueuedCount++;
        } catch (e) {
          this.logger.error(
            { err: e, payload: payload },
            'Failed to enqueue avatar deletion',
          );
          throw e;
        }
      }
      if (currentBatch.length === batchSize) {
        cursor = currentBatch[currentBatch.length - 1].id;
        currentBatch = await this.avatarRepository.findExpiredAvatars(
          cutoffDate,
          batchSize,
          cursor,
        );
      } else {
        break;
      }
    }

    return {
      enqueued: enqueuedCount,
    };
  }

  async deleteAvatar(payload: AvatarDeletePayload): Promise<void> {
    await this.fileService.removeFile({ path: payload.fileName });
    await this.avatarRepository.hardDelete(payload.avatarId);
  }
}
