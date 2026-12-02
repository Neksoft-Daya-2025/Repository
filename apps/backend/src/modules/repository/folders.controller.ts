import { Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards } from "@nestjs/common";
import { AuthenticatedUser, AuthGuard } from "../auth/auth.guard";
import { CurrentUser } from "../auth/current-user.decorator";
import { RequirePermissions } from "../rbac/permissions.decorator";
import { PermissionsGuard } from "../rbac/permissions.guard";
import { RepositoryService } from "./repository.service";

type CreateFolderBody = {
  name: string;
  parentId?: string;
  departmentId?: string;
  tags?: string[];
};

type UpdateFolderBody = {
  name: string;
  tags?: string[];
};

type MoveFolderBody = {
  parentId: string;
};

type LockFolderBody = {
  locked: boolean;
  reason?: string;
};

@UseGuards(AuthGuard, PermissionsGuard)
@Controller("folders")
export class FoldersController {
  constructor(private readonly repository: RepositoryService) {}

  @Get()
  @RequirePermissions("folder.read")
  listFolders(@CurrentUser() user: AuthenticatedUser, @Query("parentId") parentId?: string) {
    return this.repository.listFolders({
      user,
      parentId: parentId?.trim() || null
    });
  }

  @Get("department/:departmentId/tree")
  @RequirePermissions("folder.read")
  departmentTree(@Param("departmentId") departmentId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.repository.listDepartmentFolders(departmentId, user);
  }

  @Get("recycle-bin")
  @RequirePermissions("folder.restore")
  recycleBin(@CurrentUser() user: AuthenticatedUser, @Query("limit") limit?: string) {
    return this.repository.listFolderRecycleBin(user, limit ? Number(limit) : undefined);
  }

  @Post()
  @RequirePermissions("folder.create")
  createFolder(@Body() body: CreateFolderBody, @CurrentUser() user: AuthenticatedUser) {
    return this.repository.createFolder({
      ...body,
      actorUser: user
    });
  }

  @Patch(":id")
  @RequirePermissions("folder.update")
  updateFolder(@Param("id") id: string, @Body() body: UpdateFolderBody, @CurrentUser() user: AuthenticatedUser) {
    return this.repository.updateFolder({
      id,
      name: body.name,
      tags: body.tags,
      actorUser: user
    });
  }

  @Patch(":id/move")
  @RequirePermissions("folder.update")
  moveFolder(@Param("id") id: string, @Body() body: MoveFolderBody, @CurrentUser() user: AuthenticatedUser) {
    return this.repository.moveFolder({
      id,
      parentId: body.parentId,
      actorUser: user
    });
  }

  @Patch(":id/lock")
  @RequirePermissions("folder.update")
  setFolderLock(@Param("id") id: string, @Body() body: LockFolderBody, @CurrentUser() user: AuthenticatedUser) {
    return this.repository.setFolderLock({
      id,
      locked: Boolean(body.locked),
      reason: body.reason,
      actorUser: user
    });
  }

  @Delete(":id")
  @RequirePermissions("folder.delete")
  deleteFolder(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.repository.deleteFolder(id, user);
  }

  @Patch(":id/restore")
  @RequirePermissions("folder.restore")
  restoreFolder(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.repository.restoreFolder(id, user);
  }

  @Delete(":id/permanent")
  @RequirePermissions("folder.delete")
  permanentlyDeleteFolder(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.repository.permanentlyDeleteFolder(id, user);
  }

  @Get(":id")
  @RequirePermissions("folder.read")
  getFolder(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.repository.getFolder(id, user);
  }
}
