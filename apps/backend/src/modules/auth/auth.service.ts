import { BadRequestException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import * as bcrypt from "bcryptjs";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "crypto";
import * as QRCode from "qrcode";
import { PrismaService } from "../database/prisma.service";
import { EmailQueueService } from "../queue/email-queue.service";
import { AuthenticatedUser } from "./auth.guard";

type LoginInput = {
  email: string;
  password: string;
  totpCode?: string;
};

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly emailQueue: EmailQueueService
  ) {}

  async login(input: LoginInput) {
    const user = await this.prisma.user.findUnique({
      where: { email: input.email.toLowerCase() },
      include: {
        roles: {
          include: {
            role: true
          }
        }
      }
    });

    if (!user || user.status !== "ACTIVE") {
      await this.writeLoginFailure(input.email, "Invalid credentials or inactive account");
      throw new UnauthorizedException("Invalid email or password");
    }

    const passwordMatches = await bcrypt.compare(input.password, user.passwordHash);

    if (!passwordMatches) {
      await this.writeLoginFailure(input.email, "Invalid password");
      throw new UnauthorizedException("Invalid email or password");
    }

    if (user.twoFactorEnabledAt) {
      if (!input.totpCode) {
        return {
          requiresTwoFactor: true,
          message: "Authenticator code is required for this account.",
          user: {
            email: user.email,
            fullName: user.fullName
          }
        };
      }

      if (!user.twoFactorSecret || !this.verifyTotp(this.decryptSecret(user.twoFactorSecret), input.totpCode)) {
        await this.writeLoginFailure(input.email, "Invalid authenticator code");
        throw new UnauthorizedException("Invalid authenticator code");
      }
    }

    await this.prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() }
    });

    await this.prisma.auditLog.create({
      data: {
        actorUserId: user.id,
        action: "LOGIN_SUCCESS",
        entityType: "user",
        entityId: user.id,
        entityName: user.email
      }
    });

    const roleCodes = user.roles.map((link) => link.role.code);
    await this.queueLoginNotification(user, roleCodes);
    const payload = {
      sub: user.id,
      email: user.email,
      roles: roleCodes
    };

    return {
      accessToken: await this.jwt.signAsync(payload),
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        roles: roleCodes
      }
    };
  }

  async setupMfa(actor: AuthenticatedUser) {
    const user = await this.prisma.user.findUnique({ where: { id: actor.id } });

    if (!user || user.status !== "ACTIVE") {
      throw new UnauthorizedException("Invalid account");
    }

    const secret = this.generateBase32Secret();
    const issuer = "Enterprise File Repository";
    const otpauthUrl = `otpauth://totp/${encodeURIComponent(`${issuer}:${user.email}`)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
    const qrCodeDataUrl = await QRCode.toDataURL(otpauthUrl, { margin: 1, width: 220 });

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        twoFactorSecret: this.encryptSecret(secret),
        twoFactorEnabledAt: null
      }
    });

    await this.prisma.auditLog.create({
      data: {
        actorUserId: user.id,
        action: "MFA_SETUP_STARTED",
        entityType: "user",
        entityId: user.id,
        entityName: user.email
      }
    });

    return {
      secret,
      otpauthUrl,
      qrCodeDataUrl
    };
  }

  async enableMfa(actor: AuthenticatedUser, code: string) {
    const user = await this.prisma.user.findUnique({ where: { id: actor.id } });

    if (!user?.twoFactorSecret) {
      throw new BadRequestException("Start authenticator setup first");
    }

    if (!this.verifyTotp(this.decryptSecret(user.twoFactorSecret), code)) {
      throw new BadRequestException("Invalid authenticator code");
    }

    await this.prisma.user.update({
      where: { id: user.id },
      data: { twoFactorEnabledAt: new Date() }
    });

    await this.prisma.auditLog.create({
      data: {
        actorUserId: user.id,
        action: "MFA_ENABLED",
        entityType: "user",
        entityId: user.id,
        entityName: user.email
      }
    });

    return { enabled: true };
  }

  async disableMfa(actor: AuthenticatedUser, password: string, code?: string) {
    const user = await this.prisma.user.findUnique({ where: { id: actor.id } });

    if (!user) {
      throw new UnauthorizedException("Invalid account");
    }

    const passwordMatches = await bcrypt.compare(password ?? "", user.passwordHash);

    if (!passwordMatches) {
      throw new UnauthorizedException("Invalid password");
    }

    if (user.twoFactorEnabledAt && user.twoFactorSecret && !this.verifyTotp(this.decryptSecret(user.twoFactorSecret), code ?? "")) {
      throw new BadRequestException("Invalid authenticator code");
    }

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        twoFactorSecret: null,
        twoFactorEnabledAt: null
      }
    });

    await this.prisma.auditLog.create({
      data: {
        actorUserId: user.id,
        action: "MFA_DISABLED",
        entityType: "user",
        entityId: user.id,
        entityName: user.email
      }
    });

    return { enabled: false };
  }

  async requestPasswordReset(emailInput: string) {
    const email = emailInput.trim().toLowerCase();
    const user = email
      ? await this.prisma.user.findUnique({ where: { email } })
      : null;

    if (user?.status === "ACTIVE") {
      const token = randomBytes(32).toString("base64url");
      const tokenHash = this.hashToken(token);
      const expiresAt = new Date(Date.now() + 30 * 60 * 1000);
      const resetUrl = `${this.appUrl()}/?resetToken=${encodeURIComponent(token)}`;

      await this.prisma.passwordResetToken.create({
        data: {
          tokenHash,
          expiresAt,
          userId: user.id
        }
      });

      await this.prisma.auditLog.create({
        data: {
          actorUserId: user.id,
          action: "PASSWORD_RESET_REQUESTED",
          entityType: "user",
          entityId: user.id,
          entityName: user.email
        }
      });

      try {
        await this.emailQueue.enqueue({
          to: user.email,
          templateKey: "password.reset",
          variables: {
            recipientName: user.fullName,
            resetUrl,
            expiresAt: expiresAt.toLocaleString("en-IN", { timeZone: user.timezone || "Asia/Calcutta" })
          }
        });
      } catch (error) {
        console.warn("Unable to queue password reset email", {
          userId: user.id,
          email: user.email,
          error: error instanceof Error ? error.message : error
        });
      }
    }

    return {
      success: true,
      message: "If an active account exists for this email, a password reset link has been sent."
    };
  }

  async resetPassword(token: string, password: string) {
    const trimmedToken = token?.trim();
    const newPassword = password?.trim();

    if (!trimmedToken) {
      throw new BadRequestException("Reset token is required");
    }

    if (!newPassword || newPassword.length < 10) {
      throw new BadRequestException("Password must be at least 10 characters");
    }

    const resetToken = await this.prisma.passwordResetToken.findUnique({
      where: { tokenHash: this.hashToken(trimmedToken) },
      include: { user: true }
    });

    if (!resetToken || resetToken.usedAt || resetToken.expiresAt < new Date() || resetToken.user.status !== "ACTIVE") {
      throw new BadRequestException("Reset link is invalid or expired");
    }

    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: resetToken.userId },
        data: { passwordHash: await bcrypt.hash(newPassword, 12) }
      }),
      this.prisma.passwordResetToken.update({
        where: { id: resetToken.id },
        data: { usedAt: new Date() }
      }),
      this.prisma.passwordResetToken.updateMany({
        where: {
          userId: resetToken.userId,
          usedAt: null,
          id: { not: resetToken.id }
        },
        data: { usedAt: new Date() }
      }),
      this.prisma.auditLog.create({
        data: {
          actorUserId: resetToken.userId,
          action: "PASSWORD_RESET_COMPLETED",
          entityType: "user",
          entityId: resetToken.userId,
          entityName: resetToken.user.email
        }
      })
    ]);

    return { success: true, message: "Password has been reset. Please sign in with the new password." };
  }

  async impersonate(actor: AuthenticatedUser, targetUserId: string) {
    if (!actor.roles.includes("SUPER_ADMIN")) {
      throw new ForbiddenException("Only super admins can impersonate users");
    }

    if (actor.impersonatorId) {
      throw new BadRequestException("Return to the admin session before starting another impersonation");
    }

    if (actor.id === targetUserId) {
      throw new BadRequestException("Select another active user to impersonate");
    }

    const target = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      include: {
        roles: {
          include: {
            role: true
          }
        }
      }
    });

    if (!target) {
      throw new NotFoundException("User not found");
    }

    if (target.status !== "ACTIVE") {
      throw new BadRequestException("Only active users can be impersonated");
    }

    const targetRoles = target.roles.map((link) => link.role.code);
    const payload = {
      sub: target.id,
      email: target.email,
      roles: targetRoles,
      impersonatorId: actor.id,
      impersonatorEmail: actor.email
    };

    await this.prisma.auditLog.create({
      data: {
        actorUserId: actor.id,
        action: "IMPERSONATION_STARTED",
        entityType: "user",
        entityId: target.id,
        entityName: target.email,
        newValueJson: {
          impersonatorEmail: actor.email,
          targetEmail: target.email
        }
      }
    });

    return {
      accessToken: await this.jwt.signAsync(payload),
      user: {
        id: target.id,
        email: target.email,
        fullName: target.fullName,
        roles: targetRoles,
        impersonatedBy: {
          id: actor.id,
          email: actor.email
        }
      }
    };
  }

  private async writeLoginFailure(email: string, reason: string) {
    await this.prisma.auditLog.create({
      data: {
        action: "LOGIN_FAILURE",
        entityType: "user",
        entityName: email.toLowerCase(),
        success: false,
        failureReason: reason
      }
    });
  }

  private async queueLoginNotification(user: {
    id: string;
    email: string;
    fullName: string;
    timezone: string;
    twoFactorEnabledAt: Date | null;
  }, roleCodes: string[]) {
    try {
      await this.emailQueue.enqueue({
        to: user.email,
        templateKey: "login.success",
        variables: {
          recipientName: user.fullName,
          email: user.email,
          loginAt: new Date().toLocaleString("en-IN", { timeZone: user.timezone || "Asia/Calcutta" }),
          roleNames: roleCodes.length > 0 ? roleCodes.join(", ") : "Employee",
          loginMethod: user.twoFactorEnabledAt ? "Password + Authenticator 2FA" : "Password",
          appUrl: this.appUrl()
        }
      });
    } catch (error) {
      console.warn("Unable to queue login notification email", {
        userId: user.id,
        email: user.email,
        error: error instanceof Error ? error.message : error
      });
    }
  }

  private generateBase32Secret() {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    const bytes = randomBytes(20);
    let bits = "";
    let output = "";

    for (const byte of bytes) {
      bits += byte.toString(2).padStart(8, "0");
    }

    for (let index = 0; index + 5 <= bits.length; index += 5) {
      output += alphabet[Number.parseInt(bits.slice(index, index + 5), 2)];
    }

    return output;
  }

  private verifyTotp(secret: string, code: string) {
    const normalized = code.replace(/\s/g, "");

    if (!/^\d{6}$/.test(normalized)) {
      return false;
    }

    const counter = Math.floor(Date.now() / 30_000);

    for (const offset of [-1, 0, 1]) {
      const expected = this.generateTotp(secret, counter + offset);
      if (timingSafeEqual(Buffer.from(expected), Buffer.from(normalized))) {
        return true;
      }
    }

    return false;
  }

  private generateTotp(secret: string, counter: number) {
    const key = this.base32Decode(secret);
    const buffer = Buffer.alloc(8);
    buffer.writeBigUInt64BE(BigInt(counter));
    const hmac = createHmac("sha1", key).update(buffer).digest();
    const offset = hmac[hmac.length - 1] & 0x0f;
    const binary = ((hmac[offset] & 0x7f) << 24) |
      ((hmac[offset + 1] & 0xff) << 16) |
      ((hmac[offset + 2] & 0xff) << 8) |
      (hmac[offset + 3] & 0xff);

    return String(binary % 1_000_000).padStart(6, "0");
  }

  private base32Decode(value: string) {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    const clean = value.toUpperCase().replace(/=+$/g, "");
    let bits = "";
    const bytes: number[] = [];

    for (const char of clean) {
      const index = alphabet.indexOf(char);
      if (index === -1) {
        throw new BadRequestException("Invalid authenticator secret");
      }
      bits += index.toString(2).padStart(5, "0");
    }

    for (let index = 0; index + 8 <= bits.length; index += 8) {
      bytes.push(Number.parseInt(bits.slice(index, index + 8), 2));
    }

    return Buffer.from(bytes);
  }

  private hashToken(token: string) {
    return createHash("sha256").update(token).digest("hex");
  }

  private encryptSecret(value: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.secretKey(), iv);
    const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();

    return `${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
  }

  private decryptSecret(value: string) {
    const [ivText, tagText, encryptedText] = value.split(".");

    if (!ivText || !tagText || !encryptedText) {
      return value;
    }

    const decipher = createDecipheriv("aes-256-gcm", this.secretKey(), Buffer.from(ivText, "base64url"));
    decipher.setAuthTag(Buffer.from(tagText, "base64url"));

    return Buffer.concat([
      decipher.update(Buffer.from(encryptedText, "base64url")),
      decipher.final()
    ]).toString("utf8");
  }

  private secretKey() {
    return createHash("sha256").update(process.env.JWT_SECRET ?? "dev-only-change-me").digest();
  }

  private appUrl() {
    return (process.env.APP_URL ?? process.env.FRONTEND_URL ?? "https://www.ergode.tech").replace(/\/$/, "");
  }
}
