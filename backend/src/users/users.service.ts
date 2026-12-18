import { ConflictException, Injectable } from '@nestjs/common';
import argon2 from 'argon2';
import { Role } from '../generated/prisma/client.js';
import { isUniqueViolation } from '../prisma/prisma-errors.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { CreateOrganizerDto } from './dto/create-organizer.dto.js';

export interface UserView {
  id: string;
  email: string;
  name: string;
  role: Role;
}

const userView = { id: true, email: true, name: true, role: true } as const;

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  async createOrganizer(dto: CreateOrganizerDto): Promise<UserView> {
    const passwordHash = await argon2.hash(dto.password, { type: argon2.argon2id });
    try {
      return await this.prisma.user.create({
        data: { email: dto.email, name: dto.name, passwordHash, role: Role.ORGANIZER },
        select: userView,
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('Email already registered');
      throw err;
    }
  }
}
