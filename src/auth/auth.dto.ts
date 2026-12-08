import { IsEmail, IsString, Length, Matches } from 'class-validator';

const CODE_REGEX = /^\d{6}$/;
const CODE_MESSAGE = 'Code must be 6 digits';

export class RegisterDto {
  @IsString()
  @Length(2, 80)
  name: string;

  @IsEmail()
  email: string;

  @IsString()
  @Length(6, 72)
  password: string;
}

export class LoginDto {
  @IsEmail()
  email: string;

  @IsString()
  password: string;
}

export class VerifyEmailDto {
  @IsEmail()
  email: string;

  @Matches(CODE_REGEX, { message: CODE_MESSAGE })
  code: string;
}

export class ResendCodeDto {
  @IsEmail()
  email: string;
}

export class ForgotPasswordDto {
  @IsEmail()
  email: string;
}

export class ResetPasswordDto {
  @IsEmail()
  email: string;

  @Matches(CODE_REGEX, { message: CODE_MESSAGE })
  code: string;

  @IsString()
  @Length(6, 72)
  newPassword: string;
}

export class UpdateProfileDto {
  @IsString()
  @Length(2, 80)
  name: string;
}

export class ChangePasswordDto {
  @IsString()
  currentPassword: string;

  @IsString()
  @Length(6, 72)
  newPassword: string;
}
