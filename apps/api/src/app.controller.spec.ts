import { Test, TestingModule } from '@nestjs/testing';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { DataSource } from 'typeorm';

describe('AppController', () => {
  let appController: AppController;
  const query = vi.fn().mockResolvedValue([{ 1: 1 }]);

  beforeEach(async () => {
    query.mockClear();
    const app: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [
        AppService,
        { provide: DataSource, useValue: { query } },
      ],
    }).compile();

    appController = app.get<AppController>(AppController);
  });

  describe('health', () => {
    it('checks the database connection', async () => {
      await expect(appController.check()).resolves.toEqual({
        status: 'ok',
        database: 'sqlite',
      });
      expect(query).toHaveBeenCalledWith('SELECT 1');
    });
  });
});
