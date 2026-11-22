import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { Queue } from 'bullmq';
import { AVATAR_CLEANUP_DEDUPLICATION_ID } from '../constants/avatar-cleanup-deduplication.id.constant.js';
import {
  AVATAR_CLEANUP_JOB_NAME,
  AVATAR_DELETE_JOB_NAME,
} from '../constants/avatar-job-names.constant.js';
import { AvatarDeletePayload } from '../types/avatar-delete-payload.type.js';

@Injectable()
export class AvatarCleanupService {
  constructor(
    @InjectQueue('avatar-cleanup') private avatarCleanupQueue: Queue,
  ) {}

  async enqueueCleanup() {
    return await this.avatarCleanupQueue.add(
      AVATAR_CLEANUP_JOB_NAME,
      {},
      {
        deduplication: { id: AVATAR_CLEANUP_DEDUPLICATION_ID },
        attempts: 4,
        backoff: { type: 'exponential', delay: 10_000 },
      },
    );
  }

  async enqueueAvatarDeletion(payload: AvatarDeletePayload) {
    return await this.avatarCleanupQueue.add(AVATAR_DELETE_JOB_NAME, payload, {
      deduplication: { id: `avatar-delete:${payload.avatarId}` },
      attempts: 4,
      backoff: {
        type: 'exponential',
        delay: 10_000,
      },
    });
  }
}
