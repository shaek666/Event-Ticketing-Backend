import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller.js';
import { UsersService } from './users.service.js';

@Module({
  controllers: [AdminController],
  providers: [UsersService],
  exports: [UsersService],
})
export class UsersModule {}
