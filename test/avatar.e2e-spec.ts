import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { AppModule } from '../src/app.module.js';
import { applyAppSettings } from '../src/settings/apply-app-settings.js';
import { UserRepository } from '../src/features/user/repository/user.repository.js';
import { AvatarRepository } from '../src/features/avatar/repository/avatar.repository.js';
import { SessionRepository } from '../src/features/session/repository/session.repository.js';
import { MoneyTransferRepository } from '../src/features/money-transfer/repository/money-transfer.repository.js';
import request from 'supertest';
import { testUsers } from './stabs/test-users.stab.js';
import { MAX_AVATARS } from '../src/features/avatar/constraints/avatars.constraints.js';
import { v4 as uuidv4 } from 'uuid';
import { uploadAvatarAndReturnResponseTestHelper } from './helpers/avatar-test.helper.js';

describe('AvatarController (e2e)', () => {
  let app: INestApplication;
  let accessToken: string;

  let userRepository: UserRepository;
  let avatarRepository: AvatarRepository;
  let sessionRepository: SessionRepository;
  let moneyTransferRepository: MoneyTransferRepository;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    applyAppSettings(app);

    userRepository = app.get(UserRepository);
    avatarRepository = app.get(AvatarRepository);
    sessionRepository = app.get(SessionRepository);
    moneyTransferRepository = app.get(MoneyTransferRepository);

    await app.init();

    await moneyTransferRepository.testingDeleteAllRecords();
    await sessionRepository.testingDeleteAllRecords();
    await avatarRepository.testingDeleteAllRecords();
    await userRepository.testingDeleteAllRecords();

    await request(app.getHttpServer())
      .post('/api/v1/auth/user-registration')
      .send(testUsers[0])
      .expect(201);

    const loginResponse = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({
        login: testUsers[0].login,
        password: testUsers[0].password,
      })
      .expect(200);

    accessToken = loginResponse.body.accessToken;
  });

  afterAll(async () => {
    await app.close();
  }, 30_000);

  describe('POST /api/v1/avatars/upload', () => {
    it('Should not exceed avatar limit on concurrent uploads', async () => {
      console.log('1. Starting test');
      const user = await userRepository.findByLogin(testUsers[0].login);

      console.log('2. User found');

      // seeding records for 4 avatars
      for (let i = 0; i < MAX_AVATARS - 1; i++) {
        await avatarRepository.create({
          id: uuidv4(),
          userId: user!.id,
          fileName: `test-avatar-${i}.png`,
        });
      }

      console.log('3. Avatars prepared');

      const responses = await Promise.all([
        uploadAvatarAndReturnResponseTestHelper(
          app,
          accessToken,
          'concurrent-a.png',
        ),
        uploadAvatarAndReturnResponseTestHelper(
          app,
          accessToken,
          'concurrent-b.png',
        ),
      ]);

      console.log(
        '4. Both requests completed',
        responses.map((r) => r.status),
      );

      expect(responses.map((r) => r.status).sort()).toEqual([200, 400]);

      const [avatars, count] = await avatarRepository.getUserAvatars(user!.id);

      expect(count).toBe(MAX_AVATARS);
      expect(avatars).toHaveLength(MAX_AVATARS);
    }, 30_000);
  });
});
