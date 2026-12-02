import { BadRequestException, Body, Controller, Get, Param, Patch, Post, Query, Req, UseGuards } from "@nestjs/common";
import type { MultipartFile } from "@fastify/multipart";
import { AuthenticatedUser, AuthGuard, RequestWithUser } from "../auth/auth.guard";
import { CurrentUser } from "../auth/current-user.decorator";
import { RequirePermissions } from "../rbac/permissions.decorator";
import { PermissionsGuard } from "../rbac/permissions.guard";
import { RepositoryService } from "./repository.service";

@UseGuards(AuthGuard, PermissionsGuard)
@Controller("trademarks")
export class TrademarksController {
  constructor(private readonly repository: RepositoryService) {}

  @Get()
  @RequirePermissions("file.read")
  list(@CurrentUser() user: AuthenticatedUser, @Query("q") q?: string, @Query("page") page?: string) {
    return this.repository.listTrademarks(user, q, Number(page) || 1);
  }

  @Post("upload")
  @RequirePermissions("file.create")
  async upload(@Req() request: RequestWithUser & { file: () => Promise<MultipartFile | undefined> }, @CurrentUser() user: AuthenticatedUser) {
    const file = await request.file();
    if (!file) throw new BadRequestException("A file is required");
    const fields = file.fields as Record<string, { value?: unknown }>;
    const expiresAt = fields.expiresAt?.value;
    const description = fields.description?.value;
    if (typeof expiresAt !== "string" || !expiresAt.trim()) throw new BadRequestException("An expiry date is required for Trademark files");
    return this.repository.uploadTrademark(file, expiresAt, typeof description === "string" ? description : undefined, user);
  }

  @Patch(":id/expiry")
  @RequirePermissions("file.update")
  updateExpiry(@Param("id") id: string, @Body() body: { expiresAt?: unknown }, @CurrentUser() user: AuthenticatedUser) {
    if (typeof body?.expiresAt !== "string" || !body.expiresAt.trim()) throw new BadRequestException("An expiry date is required");
    return this.repository.updateTrademarkExpiry(id, body.expiresAt, user);
  }
}
