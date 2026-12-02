import { Body, Controller, Post, UseGuards } from "@nestjs/common";
import { CurrentUser } from "./current-user.decorator";
import { AuthenticatedUser, AuthGuard } from "./auth.guard";
import { AuthService } from "./auth.service";

type LoginBody = {
  email: string;
  password: string;
  totpCode?: string;
};

type ImpersonateBody = {
  userId: string;
};

type EnableMfaBody = {
  code: string;
};

type DisableMfaBody = {
  password: string;
  code?: string;
};

type ForgotPasswordBody = {
  email: string;
};

type ResetPasswordBody = {
  token: string;
  password: string;
};

@Controller("auth")
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post("login")
  login(@Body() body: LoginBody) {
    return this.auth.login(body);
  }

  @Post("forgot-password")
  forgotPassword(@Body() body: ForgotPasswordBody) {
    return this.auth.requestPasswordReset(body.email);
  }

  @Post("reset-password")
  resetPassword(@Body() body: ResetPasswordBody) {
    return this.auth.resetPassword(body.token, body.password);
  }

  @Post("mfa/setup")
  @UseGuards(AuthGuard)
  setupMfa(@CurrentUser() user: AuthenticatedUser) {
    return this.auth.setupMfa(user);
  }

  @Post("mfa/enable")
  @UseGuards(AuthGuard)
  enableMfa(@Body() body: EnableMfaBody, @CurrentUser() user: AuthenticatedUser) {
    return this.auth.enableMfa(user, body.code);
  }

  @Post("mfa/disable")
  @UseGuards(AuthGuard)
  disableMfa(@Body() body: DisableMfaBody, @CurrentUser() user: AuthenticatedUser) {
    return this.auth.disableMfa(user, body.password, body.code);
  }

  @Post("impersonate")
  @UseGuards(AuthGuard)
  impersonate(@Body() body: ImpersonateBody, @CurrentUser() actor: AuthenticatedUser) {
    return this.auth.impersonate(actor, body.userId);
  }

  @Post("logout")
  logout() {
    return {
      success: true,
      message: "Logout endpoint scaffolded. Token revocation comes with session storage."
    };
  }
}
