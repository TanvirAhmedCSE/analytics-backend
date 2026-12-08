import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { createHmac, randomInt, timingSafeEqual } from 'crypto';
import { Role } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { MailService } from '../mail/mail.service';
import {
  ChangePasswordDto,
  ForgotPasswordDto,
  LoginDto,
  RegisterDto,
  ResendCodeDto,
  ResetPasswordDto,
  UpdateProfileDto,
  VerifyEmailDto,
} from './auth.dto';

const CODE_TTL = 10 * 60 * 1000; // 10 minutes
const RESEND_COOLDOWN = 60 * 1000; // 60 seconds
const MAX_ATTEMPTS = 5;
const BCRYPT_ROUNDS = 10;

type CodeKind = 'verify' | 'reset';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly mail: MailService,
    private readonly config: ConfigService,
  ) {}

  // ---------- helpers ----------

  private normalizeEmail(email: string) {
    return email.trim().toLowerCase();
  }

  private isAdminEmail(email: string): boolean {
    const list = (this.config.get<string>('ADMIN_EMAILS') || '')
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);
    return list.includes(email);
  }

  private roleFor(email: string): Role {
    return this.isAdminEmail(email) ? Role.ADMIN : Role.VIEWER;
  }

  private generateCode(): string {
    return String(randomInt(100000, 1000000));
  }

  private hashCode(kind: CodeKind, email: string, code: string): string {
    const secret = this.config.get<string>('JWT_SECRET') as string;
    const payload = kind === 'verify' ? `${email}:${code}` : `reset:${email}:${code}`;
    return createHmac('sha256', secret).update(payload).digest('hex');
  }

  private hashesMatch(a: string, b: string): boolean {
    const bufA = Buffer.from(a, 'hex');
    const bufB = Buffer.from(b, 'hex');
    if (bufA.length !== bufB.length) return false;
    return timingSafeEqual(bufA, bufB);
  }

  private inCooldown(sentAt: Date | null | undefined): boolean {
    return !!sentAt && Date.now() - sentAt.getTime() < RESEND_COOLDOWN;
  }

  private session(user: { id: string; name: string; email: string; role: Role }) {
    const token = this.jwt.sign({ sub: user.id, email: user.email });
    return { token, user: { id: user.id, name: user.name, email: user.email, role: user.role } };
  }

  private async issueVerifyCode(user: { id: string; name: string; email: string }) {
    const code = this.generateCode();
    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        verifyCodeHash: this.hashCode('verify', user.email, code),
        verifyExpiresAt: new Date(Date.now() + CODE_TTL),
        verifyAttempts: 0,
        verifySentAt: new Date(),
      },
    });
    try {
      await this.mail.sendVerificationCode(user.email, user.name, code);
    } catch (err) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { verifySentAt: null },
      });
      throw err;
    }
  }

  private async issueResetCode(user: { id: string; name: string; email: string }) {
    const code = this.generateCode();
    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        resetCodeHash: this.hashCode('reset', user.email, code),
        resetExpiresAt: new Date(Date.now() + CODE_TTL),
        resetAttempts: 0,
        resetSentAt: new Date(),
      },
    });
    try {
      await this.mail.sendPasswordResetCode(user.email, user.name, code);
    } catch (err) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { resetSentAt: null },
      });
      throw err;
    }
  }

  // ---------- public methods ----------

  async register(dto: RegisterDto) {
    const email = this.normalizeEmail(dto.email);
    const name = dto.name.trim();

    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing?.emailVerified) {
      throw new ConflictException('Email already registered');
    }

    const password = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);

    let user: { id: string; name: string; email: string };
    let shouldSend: boolean;

    if (existing) {
      // Unverified: overwrite so nobody can hold an email they do not own
      user = await this.prisma.user.update({
        where: { id: existing.id },
        data: { name, password, role: this.roleFor(email) },
      });
      shouldSend = !this.inCooldown(existing.verifySentAt);
    } else {
      user = await this.prisma.user.create({ data: { name, email, password, role: this.roleFor(email) } });
      shouldSend = true;
    }

    if (shouldSend) await this.issueVerifyCode(user);

    return { email, requiresVerification: true };
  }

  async verifyEmail(dto: VerifyEmailDto) {
    const email = this.normalizeEmail(dto.email);
    const invalid = () => new BadRequestException('Invalid or expired code');

    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user) throw invalid();
    if (user.emailVerified) {
      throw new BadRequestException('Email is already verified. Please log in.');
    }
    if (!user.verifyCodeHash || !user.verifyExpiresAt || user.verifyExpiresAt.getTime() < Date.now()) {
      throw invalid();
    }
    if (user.verifyAttempts >= MAX_ATTEMPTS) {
      throw new BadRequestException('Too many wrong attempts. Please request a new code.');
    }

    const expected = this.hashCode('verify', email, dto.code);
    if (!this.hashesMatch(expected, user.verifyCodeHash)) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { verifyAttempts: { increment: 1 } },
      });
      throw invalid();
    }

    const updated = await this.prisma.user.update({
      where: { id: user.id },
      data: {
        emailVerified: true,
        verifyCodeHash: null,
        verifyExpiresAt: null,
        verifyAttempts: 0,
        verifySentAt: null,
      },
    });
    return this.session(updated);
  }

  async resendCode(dto: ResendCodeDto) {
    const email = this.normalizeEmail(dto.email);
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (user && !user.emailVerified && !this.inCooldown(user.verifySentAt)) {
      await this.issueVerifyCode(user);
    }
    return { ok: true };
  }

  async login(dto: LoginDto) {
    const email = this.normalizeEmail(dto.email);
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user || !(await bcrypt.compare(dto.password, user.password))) {
      throw new UnauthorizedException('Invalid email or password');
    }
    if (!user.emailVerified) {
      throw new ForbiddenException({
        statusCode: 403,
        message: 'Please verify your email to continue',
        code: 'EMAIL_NOT_VERIFIED',
      });
    }
    let current = user;
    if (user.role !== Role.ADMIN && this.isAdminEmail(email)) {
      current = await this.prisma.user.update({ where: { id: user.id }, data: { role: Role.ADMIN } });
    }
    return this.session(current);
  }

  async forgotPassword(dto: ForgotPasswordDto) {
    const email = this.normalizeEmail(dto.email);
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (user && user.emailVerified && !this.inCooldown(user.resetSentAt)) {
      await this.issueResetCode(user);
    }
    return { ok: true };
  }

  async resetPassword(dto: ResetPasswordDto) {
    const email = this.normalizeEmail(dto.email);
    const invalid = () => new BadRequestException('Invalid or expired code');

    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user || !user.emailVerified) throw invalid();
    if (!user.resetCodeHash || !user.resetExpiresAt || user.resetExpiresAt.getTime() < Date.now()) {
      throw invalid();
    }
    if (user.resetAttempts >= MAX_ATTEMPTS) {
      throw new BadRequestException('Too many wrong attempts. Please request a new code.');
    }

    const expected = this.hashCode('reset', email, dto.code);
    if (!this.hashesMatch(expected, user.resetCodeHash)) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { resetAttempts: { increment: 1 } },
      });
      throw invalid();
    }

    const password = await bcrypt.hash(dto.newPassword, BCRYPT_ROUNDS);
    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        password,
        resetCodeHash: null,
        resetExpiresAt: null,
        resetAttempts: 0,
        resetSentAt: null,
      },
    });
    return { ok: true };
  }

  async updateProfile(userId: string, dto: UpdateProfileDto) {
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: { name: dto.name.trim() },
    });
    return { id: user.id, name: user.name, email: user.email, role: user.role };
  }

  async changePassword(userId: string, dto: ChangePasswordDto) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException('Invalid email or password');

    // 400 (not 401): the frontend logs out on every 401
    if (!(await bcrypt.compare(dto.currentPassword, user.password))) {
      throw new BadRequestException('Current password is incorrect');
    }
    if (dto.newPassword === dto.currentPassword) {
      throw new BadRequestException('New password must be different from the current one');
    }

    const password = await bcrypt.hash(dto.newPassword, BCRYPT_ROUNDS);
    await this.prisma.user.update({ where: { id: userId }, data: { password } });
    return { ok: true };
  }
}
