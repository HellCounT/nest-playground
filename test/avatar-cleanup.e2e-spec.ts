import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { AppModule } from '../src/app.module.js';
import { applyAppSettings } from '../src/settings/apply-app-settings.js';
import { UserRepository } from '../src/features/user/repository/user.repository.js';
import { AvatarRepository } from '../src/features/avatar/repository/avatar.repository.js';
import { SessionRepository } from '../src/features/session/repository/session.repository.js';
import request from 'supertest';
import { testUsers } from './stabs/test-users.stab.js';
import { AvatarCleanupExecutorService } from '../src/features/avatar/avatar-cleanup/domain/avatar-cleanup-executor.service.js';
import { uploadMultipleAvatarsTestHelper } from './helpers/avatar-test.helper.js';
import { DataSource, Repository } from 'typeorm';
import { Avatar } from '../src/features/avatar/entity/avatar.entity.js';
import { IFileService } from '../src/providers/files/files.adapter.js';
import { MoneyTransferRepository } from '../src/features/money-transfer/repository/money-transfer.repository.js';
import { S3Module } from '../src/providers/files/s3/s3.module.js';
import { HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { S3_CLIENT } from '../src/providers/files/s3/constants/s3-client.token.js';
import { AppConfigService } from '../src/config/app-config.service.js';
import { AvatarCleanupResult } from '../src/features/avatar/avatar-cleanup/api/dto/avatar-cleanup-result.dto.js';
import { Queue, QueueEvents } from 'bullmq';
import { getQueueToken } from '@nestjs/bullmq';
import { AVATAR_DELETE_JOB_NAME } from '../src/features/avatar/avatar-cleanup/constants/avatar-job-names.constant.js';
import { v4 as uuidv4 } from 'uuid';
import { AvatarDeletePayload } from '../src/features/avatar/avatar-cleanup/types/avatar-delete-payload.type.js';

describe('Avatar Cleanup (e2e)', () => {
  let app: INestApplication;

  let userRepo: UserRepository;
  let avatarRepo: AvatarRepository;
  let sessionRepo: SessionRepository;
  let executor: AvatarCleanupExecutorService;
  let fileService: IFileService;
  let moneyTransferRepo: MoneyTransferRepository;

  let avatarTypeOrmRepo: Repository<Avatar>;

  let s3Client: S3Client;
  let appConfig: AppConfigService;

  let testAvatars: Avatar[];

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    applyAppSettings(app);

    userRepo = app.get(UserRepository);
    avatarRepo = app.get(AvatarRepository);
    sessionRepo = app.get(SessionRepository);
    moneyTransferRepo = app.get(MoneyTransferRepository);
    executor = app.get(AvatarCleanupExecutorService);
    const dataSource = app.get(DataSource);
    avatarTypeOrmRepo = dataSource.getRepository(Avatar);
    fileService = app.get(IFileService);
    appConfig = app.get(AppConfigService);

    s3Client = app.select(S3Module).get<S3Client>(S3_CLIENT, { strict: true });

    await app.init();
  });

  beforeEach(async () => {
    // Entries deletion
    const avatarsForDeletion = await avatarTypeOrmRepo.find({
      withDeleted: true,
    });

    for (const avatar of avatarsForDeletion) {
      await fileService.removeFile({ path: avatar.fileName });
    }

    await moneyTransferRepo.testingDeleteAllRecords();
    await sessionRepo.testingDeleteAllRecords();
    await avatarRepo.testingDeleteAllRecords();
    await userRepo.testingDeleteAllRecords();

    await request(app.getHttpServer())
      .post('/api/v1/auth/user-registration')
      .send(testUsers[0])
      .expect(201);

    const loginResponse = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ login: testUsers[0].login, password: testUsers[0].password })
      .expect(200);

    const accessToken = loginResponse.body.accessToken;

    testAvatars = await uploadMultipleAvatarsTestHelper(
      app,
      accessToken,
      4,
      'test',
    );

    await avatarTypeOrmRepo.update(testAvatars[0].id, {
      deletedAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
    });

    await avatarTypeOrmRepo.findOne({
      where: { id: testAvatars[0].id },
      withDeleted: true,
    });

    await avatarTypeOrmRepo.update(testAvatars[1].id, {
      deletedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000),
    });

    await avatarTypeOrmRepo.update(testAvatars[2].id, {
      deletedAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
    });
  });

  afterEach(async () => {});

  afterAll(async () => {
    await app.close();
  });

  it('Should successfully delete all expired avatars', async () => {
    const executionResult = await executor.cleanup();

    expect(executionResult.enqueued).toBe(2);

    await vi.waitFor(
      async () => {
        const testAvatar0 = await avatarTypeOrmRepo.findOne({
          where: { id: testAvatars[0].id },
          withDeleted: true,
        });
        const testAvatar1 = await avatarTypeOrmRepo.findOne({
          where: { id: testAvatars[1].id },
          withDeleted: true,
        });

        expect(testAvatar0).toBeNull();
        expect(testAvatar1).toBeNull();
      },
      { timeout: 5_000, interval: 100 },
    );

    const testAvatar2 = await avatarTypeOrmRepo.findOne({
      where: { id: testAvatars[2].id },
      withDeleted: true,
    });
    const testAvatar3 = await avatarTypeOrmRepo.findOne({
      where: { id: testAvatars[3].id },
      withDeleted: true,
    });

    expect(testAvatar2).not.toBeNull();
    expect(testAvatar2?.deletedAt).not.toBeNull();
    expect(testAvatar3).not.toBeNull();
    expect(testAvatar3?.deletedAt).toBeNull();

    const command0 = new HeadObjectCommand({
      Bucket: appConfig.storageBucketName,
      Key: testAvatars[0].fileName,
    });

    const command1 = new HeadObjectCommand({
      Bucket: appConfig.storageBucketName,
      Key: testAvatars[1].fileName,
    });

    const command2 = new HeadObjectCommand({
      Bucket: appConfig.storageBucketName,
      Key: testAvatars[2].fileName,
    });

    const command3 = new HeadObjectCommand({
      Bucket: appConfig.storageBucketName,
      Key: testAvatars[3].fileName,
    });

    await expect(s3Client.send(command0)).rejects.toMatchObject({
      $metadata: {
        httpStatusCode: 404,
      },
    });

    await expect(s3Client.send(command1)).rejects.toMatchObject({
      $metadata: {
        httpStatusCode: 404,
      },
    });

    await expect(s3Client.send(command2)).resolves.toBeDefined();

    await expect(s3Client.send(command3)).resolves.toBeDefined();
  });

  it('Should retry avatar deletion after temporary MinIO failure', async () => {
    let executionResult: AvatarCleanupResult;
    const originalRemoveFile = fileService.removeFile.bind(fileService);
    const removeFileSpy = vi.spyOn(fileService, 'removeFile');

    let failedOnce = false;

    try {
      removeFileSpy.mockImplementation(async (dto) => {
        if (dto.path === testAvatars[0].fileName && !failedOnce) {
          failedOnce = true;
          throw new Error('Avatar deletion failure simulation');
        } else {
          await originalRemoveFile(dto);
        }
      });

      executionResult = await executor.cleanup();

      expect(executionResult).toEqual({
        enqueued: 2,
      });

      await vi.waitFor(
        async () => {
          const testAvatar0 = await avatarTypeOrmRepo.findOne({
            where: { id: testAvatars[0].id },
            withDeleted: true,
          });
          const testAvatar1 = await avatarTypeOrmRepo.findOne({
            where: { id: testAvatars[1].id },
            withDeleted: true,
          });

          expect(testAvatar0).toBeNull();
          expect(testAvatar1).toBeNull();
        },
        { timeout: 20_000, interval: 100 },
      );

      expect(
        removeFileSpy.mock.calls.filter(
          ([dto]) => dto.path === testAvatars[0].fileName,
        ),
      ).toHaveLength(2);

      expect(failedOnce).toBe(true);

      const testAvatar2 = await avatarTypeOrmRepo.findOne({
        where: { id: testAvatars[2].id },
        withDeleted: true,
      });
      const testAvatar3 = await avatarTypeOrmRepo.findOne({
        where: { id: testAvatars[3].id },
        withDeleted: true,
      });

      expect(testAvatar2).not.toBeNull();
      expect(testAvatar2?.deletedAt).not.toBeNull();
      expect(testAvatar3).not.toBeNull();
      expect(testAvatar3?.deletedAt).toBeNull();

      const command0 = new HeadObjectCommand({
        Bucket: appConfig.storageBucketName,
        Key: testAvatars[0].fileName,
      });

      const command1 = new HeadObjectCommand({
        Bucket: appConfig.storageBucketName,
        Key: testAvatars[1].fileName,
      });

      const command2 = new HeadObjectCommand({
        Bucket: appConfig.storageBucketName,
        Key: testAvatars[2].fileName,
      });

      const command3 = new HeadObjectCommand({
        Bucket: appConfig.storageBucketName,
        Key: testAvatars[3].fileName,
      });

      await expect(s3Client.send(command0)).rejects.toMatchObject({
        $metadata: {
          httpStatusCode: 404,
        },
      });

      await expect(s3Client.send(command1)).rejects.toMatchObject({
        $metadata: {
          httpStatusCode: 404,
        },
      });

      await expect(s3Client.send(command2)).resolves.toBeDefined();

      await expect(s3Client.send(command3)).resolves.toBeDefined();
    } finally {
      removeFileSpy.mockRestore();
    }
  }, 15_000);

  it('Should continue cleanup when avatar database deletion fails', async () => {
    let failedOnce = false;
    let executionResult: AvatarCleanupResult;
    const originalHardDelete = avatarRepo.hardDelete.bind(avatarRepo);
    const hardDeleteSpy = vi.spyOn(avatarRepo, 'hardDelete');
    try {
      hardDeleteSpy.mockImplementation(async (id) => {
        if (id === testAvatars[0].id && !failedOnce) {
          failedOnce = true;
          throw new Error('Repository failure simulation');
        } else {
          return await originalHardDelete(id);
        }
      });

      executionResult = await executor.cleanup();

      expect(executionResult).toEqual({
        enqueued: 2,
      });

      await vi.waitFor(
        async () => {
          const testAvatar0 = await avatarTypeOrmRepo.findOne({
            where: { id: testAvatars[0].id },
            withDeleted: true,
          });
          const testAvatar1 = await avatarTypeOrmRepo.findOne({
            where: { id: testAvatars[1].id },
            withDeleted: true,
          });

          expect(testAvatar0).toBeNull();
          expect(testAvatar1).toBeNull();
        },
        {
          timeout: 20_000,
          interval: 100,
        },
      );

      const callsForAvatar0 = hardDeleteSpy.mock.calls.filter(
        ([id]) => id === testAvatars[0].id,
      );
      expect(callsForAvatar0).toHaveLength(2);
      expect(failedOnce).toBe(true);

      const testAvatar2 = await avatarTypeOrmRepo.findOne({
        where: { id: testAvatars[2].id },
        withDeleted: true,
      });
      const testAvatar3 = await avatarTypeOrmRepo.findOne({
        where: { id: testAvatars[3].id },
        withDeleted: true,
      });

      expect(testAvatar2).not.toBeNull();
      expect(testAvatar2?.deletedAt).not.toBeNull();
      expect(testAvatar3).not.toBeNull();
      expect(testAvatar3?.deletedAt).toBeNull();

      const command0 = new HeadObjectCommand({
        Bucket: appConfig.storageBucketName,
        Key: testAvatars[0].fileName,
      });

      const command1 = new HeadObjectCommand({
        Bucket: appConfig.storageBucketName,
        Key: testAvatars[1].fileName,
      });

      const command2 = new HeadObjectCommand({
        Bucket: appConfig.storageBucketName,
        Key: testAvatars[2].fileName,
      });

      const command3 = new HeadObjectCommand({
        Bucket: appConfig.storageBucketName,
        Key: testAvatars[3].fileName,
      });

      await expect(s3Client.send(command0)).rejects.toMatchObject({
        $metadata: {
          httpStatusCode: 404,
        },
      });

      await expect(s3Client.send(command1)).rejects.toMatchObject({
        $metadata: {
          httpStatusCode: 404,
        },
      });

      await expect(s3Client.send(command2)).resolves.toBeDefined();

      await expect(s3Client.send(command3)).resolves.toBeDefined();
    } finally {
      hardDeleteSpy.mockRestore();
    }
  }, 20_000);

  it('Should retry failed avatar deletion and then complete', async () => {
    const queue = app.get<Queue>(getQueueToken('avatar-cleanup'));

    const queueEvents = new QueueEvents('avatar-cleanup', {
      connection: {
        host: appConfig.redisHost,
        port: appConfig.redisPort,
      },
    });

    await queueEvents.waitUntilReady();

    const payload: AvatarDeletePayload = {
      avatarId: testAvatars[0].id,
      fileName: testAvatars[0].fileName,
    };

    const deleteSpy = vi
      .spyOn(executor, 'deleteAvatar')
      .mockRejectedValueOnce(new Error('Simulated MinIO failure'))
      .mockResolvedValueOnce(undefined);

    try {
      const job = await queue.add(AVATAR_DELETE_JOB_NAME, payload, {
        jobId: uuidv4(),
        attempts: 2,
        backoff: { type: 'fixed', delay: 500 },
      });

      await job.waitUntilFinished(queueEvents, 10_000);

      const finishedJob = await queue.getJob(job.id!);

      expect(deleteSpy).toHaveBeenCalledTimes(2);

      expect(deleteSpy).toHaveBeenNthCalledWith(1, payload);
      expect(deleteSpy).toHaveBeenNthCalledWith(2, payload);

      expect(finishedJob?.attemptsMade).toBe(2);
      expect(await finishedJob?.getState()).toBe('completed');

      console.log({
        jobId: job.id,
        attemptsMade: finishedJob?.attemptsMade,
        state: await finishedJob?.getState(),
      });
    } finally {
      deleteSpy.mockRestore();
      await queueEvents.close();
    }
  });

  it('Should fail avatar deletion after all unsuccessful retries', async () => {
    const queue = app.get<Queue>(getQueueToken('avatar-cleanup'));

    const queueEvents = new QueueEvents('avatar-cleanup', {
      connection: {
        host: appConfig.redisHost,
        port: appConfig.redisPort,
      },
    });

    const deleteSpy = vi
      .spyOn(executor, 'deleteAvatar')
      .mockRejectedValue(new Error('Simulated permanent MinIO failure'));

    try {
      await queueEvents.waitUntilReady();

      const payload: AvatarDeletePayload = {
        avatarId: testAvatars[0].id,
        fileName: testAvatars[0].fileName,
      };

      const job = await queue.add(AVATAR_DELETE_JOB_NAME, payload, {
        jobId: uuidv4(),
        attempts: 3,
        backoff: { type: 'fixed', delay: 200 },
      });

      await expect(job.waitUntilFinished(queueEvents, 10_000)).rejects.toThrow(
        'Simulated permanent MinIO failure',
      );

      const finishedJob = await queue.getJob(job.id!);

      expect(deleteSpy).toHaveBeenCalledTimes(3);
      expect(finishedJob?.attemptsMade).toBe(3);
      expect(await finishedJob?.getState()).toBe('failed');
      expect(finishedJob?.failedReason).toContain(
        'Simulated permanent MinIO failure',
      );

      console.log({
        jobId: job.id,
        attemptsMade: finishedJob?.attemptsMade,
        state: await finishedJob?.getState(),
        failedReason: finishedJob?.failedReason,
      });
    } finally {
      deleteSpy.mockRestore();
      await queueEvents.close();
    }
  });
});
