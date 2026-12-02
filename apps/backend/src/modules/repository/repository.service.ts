import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { createHash, randomBytes } from "node:crypto";
import { FileClassification, Prisma, ResourceType, ScanStatus, SubjectType } from "@prisma/client";
import type { MultipartFile } from "@fastify/multipart";
import { AuthenticatedUser } from "../auth/auth.guard";
import { PrismaService } from "../database/prisma.service";
import { EmailQueueService } from "../queue/email-queue.service";
import { ScanQueueService } from "../queue/scan-queue.service";
import { RbacService } from "../rbac/rbac.service";
import { LocalStorageService } from "../storage/local-storage.service";
import { publicShareEmailTemplate } from "./public-share-template";

type UploadFields = {
  folderId: string;
  classification?: FileClassification;
  description?: string;
  ownerUserId?: string;
  expiresAt?: string;
};

type ListFilesInput = {
  q?: string;
  folderId?: string;
  classification?: FileClassification;
  scanStatus?: ScanStatus;
  extension?: string;
  page?: number;
  pageSize?: number;
};

type FileSharePermissionLevel = "VIEW" | "PREVIEW" | "DOWNLOAD" | "EDIT" | "DELETE";

type ShareFileInput = {
  fileId: string;
  userIds: string[];
  permissionLevel: FileSharePermissionLevel;
  expiresAt?: string;
  note?: string;
  actorUser: AuthenticatedUser;
};

type BreadcrumbFolder = {
  id: string;
  name: string;
  parentId: string | null;
  isDeleted: boolean;
};

@Injectable()
export class RepositoryService {
  private readonly trademarkFolderId = "system-trademark-repository";
  private sharingRequiresCleanScan() {
    return process.env.SHARING_REQUIRE_CLEAN_SCAN !== "false";
  }
  private readonly blockedExtensions = new Set([".exe", ".bat", ".cmd", ".msi", ".scr", ".vbs", ".ps1", ".sh"]);

  constructor(
    private readonly prisma: PrismaService,
    private readonly emailQueue: EmailQueueService,
    private readonly scanQueue: ScanQueueService,
    private readonly rbac: RbacService,
    private readonly storage: LocalStorageService
  ) {}

  async listTrademarks(user: AuthenticatedUser, q?: string, page = 1) {
    const folder = await this.prisma.folder.findUnique({ where: { id: this.trademarkFolderId } });
    if (!folder || folder.isDeleted) return { data: [], pagination: { page: 1, pageSize: 25, totalItems: 0, totalPages: 0 } };
    return this.searchFiles({ user, q, page, pageSize: 25, folderId: folder.id });
  }

  async uploadTrademark(file: MultipartFile, expiresAt: string, description: string | undefined, user: AuthenticatedUser) {
    if (!expiresAt.trim()) throw new BadRequestException("An expiry date is required for Trademark files");
    this.parseTrademarkExpiry(expiresAt);
    let folder = await this.prisma.folder.findUnique({ where: { id: this.trademarkFolderId } });
    if (!folder) {
      if (!user.roles.includes("SUPER_ADMIN")) throw new ForbiddenException("An administrator must upload the first Trademark file to initialize this section");
      folder = await this.prisma.folder.upsert({
        where: { id: this.trademarkFolderId }, update: {},
        create: { id: this.trademarkFolderId, name: "Trademark", pathCache: "Trademark", tags: ["system:trademark"], createdById: user.id }
      });
    }
    return this.upload(file, { folderId: folder.id, expiresAt, description }, user);
  }

  async updateTrademarkExpiry(id: string, expiresAt: string, user: AuthenticatedUser) {
    if (!expiresAt.trim()) throw new BadRequestException("An expiry date is required");
    const expiry = this.parseTrademarkExpiry(expiresAt);
    const file = await this.prisma.repositoryFile.findUnique({ where: { id } });
    if (!file || file.isDeleted || file.folderId !== this.trademarkFolderId) throw new NotFoundException("Trademark file not found");
    await this.rbac.assertResourceAccess({ user, permissionKey: "file.update", resourceType: ResourceType.FILE, resourceId: id });
    await this.assertFolderUnlockedForMutation(file.folderId, user);
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.repositoryFile.update({ where: { id }, data: { expiresAt: expiry, updatedById: user.id }, include: this.fileListInclude() });
      await tx.auditLog.create({ data: {
        actorUserId: user.id, action: "FILE_UPDATED", entityType: "file", entityId: id, entityName: file.originalName,
        oldValueJson: { expiresAt: file.expiresAt?.toISOString() ?? null }, newValueJson: { expiresAt: expiry!.toISOString(), section: "trademark" }
      } });
      return this.serializeFile(updated);
    });
  }

  private parseTrademarkExpiry(value: string) {
    const date = new Date(`${value}T00:00:00.000Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
      throw new BadRequestException("A valid expiry date is required");
    }
    return this.parseExpiryDate(value)!;
  }

  async listFolders(input: { parentId?: string | null; user: AuthenticatedUser }) {
    if (input.parentId) {
      await this.rbac.assertResourceAccess({
        user: input.user,
        permissionKey: "folder.read",
        resourceType: ResourceType.FOLDER,
        resourceId: input.parentId
      });
    }

    const folders = await this.prisma.folder.findMany({
      where: {
        parentId: input.parentId ?? null,
        isDeleted: false
      },
      include: {
        _count: {
          select: {
            children: {
              where: { isDeleted: false }
            },
            files: {
              where: { isDeleted: false }
            }
          }
        },
        department: {
          select: {
            id: true,
            name: true,
            code: true
          }
        }
      },
      orderBy: { name: "asc" }
    });
    const accessibleFolders = await this.filterAccessibleFolders(folders, input.user, "folder.read");

    return {
      data: accessibleFolders.map((folder) => this.serializeFolderSummary(folder))
    };
  }

  async listDepartmentFolders(departmentId: string, user: AuthenticatedUser) {
    const department = await this.prisma.department.findUnique({ where: { id: departmentId }, select: { id: true } });
    if (!department) throw new NotFoundException("Department not found");
    const folders = await this.prisma.folder.findMany({
      where: { departmentId, isDeleted: false },
      include: {
        department: { select: { id: true, name: true, code: true } },
        _count: { select: { children: { where: { isDeleted: false } }, files: { where: { isDeleted: false } } } }
      },
      orderBy: { name: "asc" }
    });
    // Reuse the repository's per-folder access checks; never expose other departments.
    const accessible = await this.filterAccessibleFolders(folders, user, "folder.read");
    return { data: accessible.map((folder) => this.serializeFolderSummary(folder)) };
  }

  async createFolder(input: {
    name: string;
    parentId?: string;
    departmentId?: string;
    tags?: string[];
    actorUser: AuthenticatedUser;
  }) {
    const folderName = input.name.trim();
    const tags = this.normalizeFolderTags(input.tags);

    if (!folderName) {
      throw new BadRequestException("Folder name is required");
    }

    const parent = input.parentId
      ? await this.prisma.folder.findUnique({ where: { id: input.parentId } })
      : null;

    if (input.parentId && (!parent || parent.isDeleted)) {
      throw new NotFoundException("Parent folder not found");
    }

    if (parent && input.departmentId && input.departmentId !== parent.departmentId) {
      throw new BadRequestException("Subfolders must belong to the same department as their parent");
    }

    if (parent) {
      await this.rbac.assertResourceAccess({
        user: input.actorUser,
        permissionKey: "folder.create",
        resourceType: ResourceType.FOLDER,
        resourceId: parent.id
      });
      await this.assertFolderUnlockedForMutation(parent.id, input.actorUser);
    }

    const folder = await this.prisma.folder.create({
      data: {
        name: input.name.trim(),
        parentId: input.parentId,
        departmentId: parent ? parent.departmentId : input.departmentId,
        tags,
        createdById: input.actorUser.id,
        pathCache: parent?.pathCache ? `${parent.pathCache}/${folderName}` : folderName
      }
    });

    await this.prisma.auditLog.create({
      data: {
        actorUserId: input.actorUser.id,
        action: "FOLDER_CREATED",
        entityType: "folder",
        entityId: folder.id,
        entityName: folder.name
      }
    });

    return folder;
  }

  async updateFolder(input: { id: string; name: string; tags?: string[]; actorUser: AuthenticatedUser }) {
    const folderName = input.name.trim();
    const tags = this.normalizeFolderTags(input.tags);

    if (!folderName) {
      throw new BadRequestException("Folder name is required");
    }

    const existing = await this.prisma.folder.findUnique({
      where: { id: input.id }
    });

    if (!existing || existing.isDeleted) {
      throw new NotFoundException("Folder not found");
    }

    await this.rbac.assertResourceAccess({
      user: input.actorUser,
      permissionKey: "folder.update",
      resourceType: ResourceType.FOLDER,
      resourceId: existing.id
    });
    await this.assertFolderUnlockedForMutation(existing.id, input.actorUser);

    const duplicate = await this.prisma.folder.findFirst({
      where: {
        id: { not: existing.id },
        parentId: existing.parentId,
        name: folderName,
        isDeleted: false
      }
    });

    if (duplicate) {
      throw new ConflictException("A folder with this name already exists in the same location");
    }

    return this.prisma.$transaction(async (tx) => {
      const parent = existing.parentId
        ? await tx.folder.findUnique({
            where: { id: existing.parentId },
            select: {
              pathCache: true
            }
          })
        : null;

      const pathCache = parent?.pathCache ? `${parent.pathCache}/${folderName}` : folderName;
      const updated = await tx.folder.update({
        where: { id: existing.id },
        data: {
          name: folderName,
          pathCache,
          tags,
          updatedById: input.actorUser.id
        },
        include: {
          department: {
            select: {
              id: true,
              name: true,
              code: true
            }
          }
        }
      });

      await this.rebuildChildPathCaches(tx, updated.id, pathCache);

      await tx.auditLog.create({
        data: {
          actorUserId: input.actorUser.id,
          action: "FOLDER_UPDATED",
          entityType: "folder",
          entityId: updated.id,
          entityName: updated.name,
          oldValueJson: {
            name: existing.name,
            pathCache: existing.pathCache,
            tags: existing.tags
          },
          newValueJson: {
            name: updated.name,
            pathCache: updated.pathCache,
            tags: updated.tags
          }
        }
      });

      return this.serializeFolder(updated);
    });
  }

  async moveFolder(input: { id: string; parentId: string; actorUser: AuthenticatedUser }) {
    const targetParentId = input.parentId?.trim();

    if (!targetParentId) {
      throw new BadRequestException("Destination folder is required");
    }

    if (targetParentId === input.id) {
      throw new BadRequestException("A folder cannot be moved into itself");
    }

    const [existing, targetParent] = await Promise.all([
      this.prisma.folder.findUnique({ where: { id: input.id } }),
      this.prisma.folder.findUnique({ where: { id: targetParentId } })
    ]);

    if (!existing || existing.isDeleted) {
      throw new NotFoundException("Folder not found");
    }

    if (!targetParent || targetParent.isDeleted) {
      throw new NotFoundException("Destination folder not found");
    }

    if (!existing.parentId) {
      throw new BadRequestException("Root folders cannot be moved");
    }

    if (existing.parentId === targetParent.id) {
      return this.serializeFolder(existing);
    }

    await Promise.all([
      this.rbac.assertResourceAccess({
        user: input.actorUser,
        permissionKey: "folder.update",
        resourceType: ResourceType.FOLDER,
        resourceId: existing.id
      }),
      this.rbac.assertResourceAccess({
        user: input.actorUser,
        permissionKey: "folder.create",
        resourceType: ResourceType.FOLDER,
        resourceId: targetParent.id
      })
    ]);
    await Promise.all([
      this.assertFolderUnlockedForMutation(existing.id, input.actorUser),
      this.assertFolderUnlockedForMutation(targetParent.id, input.actorUser)
    ]);

    const targetTreeIds = await this.collectFolderTreeIds(this.prisma, existing.id);
    if (targetTreeIds.includes(targetParent.id)) {
      throw new BadRequestException("A folder cannot be moved inside one of its child folders");
    }

    const duplicate = await this.prisma.folder.findFirst({
      where: {
        id: { not: existing.id },
        parentId: targetParent.id,
        name: existing.name,
        isDeleted: false
      }
    });

    if (duplicate) {
      throw new ConflictException("A folder with this name already exists in the destination");
    }

    return this.prisma.$transaction(async (tx) => {
      const nextPathCache = targetParent.pathCache ? `${targetParent.pathCache}/${existing.name}` : existing.name;
      const updated = await tx.folder.update({
        where: { id: existing.id },
        data: {
          parentId: targetParent.id,
          departmentId: targetParent.departmentId,
          pathCache: nextPathCache,
          updatedById: input.actorUser.id
        },
        include: {
          department: {
            select: {
              id: true,
              name: true,
              code: true
            }
          }
        }
      });

      await this.rebuildChildPathCaches(tx, updated.id, nextPathCache);
      const movedTreeIds = await this.collectFolderTreeIds(tx, updated.id);
      await tx.folder.updateMany({
        where: { id: { in: movedTreeIds } },
        data: { departmentId: targetParent.departmentId }
      });
      await tx.repositoryFile.updateMany({
        where: { folderId: { in: movedTreeIds }, isDeleted: false },
        data: {
          departmentId: targetParent.departmentId,
          updatedById: input.actorUser.id
        }
      });

      await tx.auditLog.create({
        data: {
          actorUserId: input.actorUser.id,
          action: "FOLDER_MOVED",
          entityType: "folder",
          entityId: updated.id,
          entityName: updated.name,
          oldValueJson: {
            parentId: existing.parentId,
            pathCache: existing.pathCache,
            departmentId: existing.departmentId
          },
          newValueJson: {
            parentId: updated.parentId,
            pathCache: updated.pathCache,
            departmentId: updated.departmentId
          }
        }
      });

      return this.serializeFolder(updated);
    });
  }

  async setFolderLock(input: { id: string; locked: boolean; reason?: string; actorUser: AuthenticatedUser }) {
    if (!input.actorUser.roles.includes("SUPER_ADMIN")) {
      throw new ForbiddenException("Only Super Admin can lock or unlock folders");
    }

    const folder = await this.prisma.folder.findUnique({
      where: { id: input.id },
      include: {
        department: {
          select: {
            id: true,
            name: true,
            code: true
          }
        }
      }
    });

    if (!folder || folder.isDeleted) {
      throw new NotFoundException("Folder not found");
    }

    const lockedAt = input.locked ? new Date() : null;
    const updated = await this.prisma.$transaction(async (tx) => {
      const next = await tx.folder.update({
        where: { id: folder.id },
        data: {
          lockedAt,
          lockedById: input.locked ? input.actorUser.id : null,
          lockReason: input.locked ? input.reason?.trim() || null : null,
          updatedById: input.actorUser.id
        },
        include: {
          department: {
            select: {
              id: true,
              name: true,
              code: true
            }
          }
        }
      });

      await tx.auditLog.create({
        data: {
          actorUserId: input.actorUser.id,
          action: input.locked ? "FOLDER_LOCKED" : "FOLDER_UNLOCKED",
          entityType: "folder",
          entityId: folder.id,
          entityName: folder.name,
          oldValueJson: {
            lockedAt: folder.lockedAt,
            lockReason: folder.lockReason
          },
          newValueJson: {
            lockedAt: next.lockedAt,
            lockReason: next.lockReason
          }
        }
      });

      return next;
    });

    return this.serializeFolder(updated);
  }

  async getFolder(id: string, user: AuthenticatedUser) {
    const folder = await this.prisma.folder.findUnique({
      where: { id },
      include: {
        department: {
          select: {
            id: true,
            name: true,
            code: true
          }
        },
        children: {
          where: { isDeleted: false },
          include: {
            _count: {
              select: {
                children: {
                  where: { isDeleted: false }
                },
                files: {
                  where: { isDeleted: false }
                }
              }
            },
            department: {
              select: {
                id: true,
                name: true,
                code: true
              }
            }
          },
          orderBy: { name: "asc" }
        },
        files: {
          where: { isDeleted: false },
          include: {
            currentVersion: true,
            createdBy: {
              select: {
                id: true,
                fullName: true,
                email: true
              }
            },
            department: {
              select: {
                id: true,
                name: true,
                code: true
              }
            }
          },
          orderBy: { updatedAt: "desc" }
        }
      }
    });

    if (!folder || folder.isDeleted) {
      throw new NotFoundException("Folder not found");
    }

    await this.rbac.assertResourceAccess({
      user,
      permissionKey: "folder.read",
      resourceType: ResourceType.FOLDER,
      resourceId: folder.id
    });

    const [accessibleChildren, accessibleFiles] = await Promise.all([
      this.filterAccessibleFolders(folder.children, user, "folder.read"),
      this.filterAccessibleFiles(folder.files, user, "file.read")
    ]);

    return {
      folder: this.serializeFolder(folder),
      breadcrumbs: await this.folderBreadcrumbs(folder.id),
      children: accessibleChildren.map((child) => this.serializeFolderSummary(child)),
      files: accessibleFiles.map((file) => this.serializeFile(file))
    };
  }

  async listRecentFiles(user: AuthenticatedUser, limit = 20) {
    const take = Math.min(Math.max(limit, 1), 100);
    const files = await this.prisma.repositoryFile.findMany({
      where: { isDeleted: false },
      include: this.fileListInclude(),
      orderBy: { updatedAt: "desc" },
      take
    });
    const accessibleFiles = await this.filterAccessibleFiles(files, user, "file.read");

    return {
      data: accessibleFiles.map((file) => this.serializeFile(file))
    };
  }

  async searchFiles(input: ListFilesInput & { user: AuthenticatedUser }) {
    const page = input.page && input.page > 0 ? input.page : 1;
    const pageSize = input.pageSize && input.pageSize > 0 ? Math.min(input.pageSize, 100) : 25;
    const where: Prisma.RepositoryFileWhereInput = {
      isDeleted: false
    };

    if (input.folderId) {
      await this.rbac.assertResourceAccess({
        user: input.user,
        permissionKey: "folder.read",
        resourceType: ResourceType.FOLDER,
        resourceId: input.folderId
      });
      where.folderId = input.folderId;
    }

    if (input.classification) {
      where.classification = input.classification;
    }

    if (input.extension) {
      const normalizedExtension = input.extension.startsWith(".")
        ? input.extension.toLowerCase()
        : `.${input.extension.toLowerCase()}`;
      where.extension = normalizedExtension;
    }

    if (input.scanStatus) {
      where.currentVersion = {
        scanStatus: input.scanStatus
      };
    }

    const query = input.q?.trim();
    if (query) {
      where.OR = [
        { originalName: { contains: query, mode: "insensitive" } },
        { description: { contains: query, mode: "insensitive" } },
        { extension: { contains: query.toLowerCase(), mode: "insensitive" } }
      ];
    }

    const files = await this.prisma.repositoryFile.findMany({
      where,
      include: this.fileListInclude(),
      orderBy: { updatedAt: "desc" }
    });
    const accessibleFiles = await this.filterAccessibleFiles(files, input.user, "file.read");
    const totalItems = accessibleFiles.length;
    const pageFiles = accessibleFiles.slice((page - 1) * pageSize, page * pageSize);

    return {
      data: pageFiles.map((file) => this.serializeFile(file)),
      pagination: {
        page,
        pageSize,
        totalItems,
        totalPages: Math.ceil(totalItems / pageSize)
      }
    };
  }

  async upload(file: MultipartFile, fields: UploadFields, actorUser: AuthenticatedUser) {
    const extension = this.extensionFromName(file.filename);

    if (extension && this.blockedExtensions.has(extension)) {
      throw new BadRequestException(`File type is blocked: ${extension}`);
    }

    if (fields.folderId === this.trademarkFolderId && !fields.expiresAt?.trim()) {
      throw new BadRequestException("An expiry date is required for Trademark files");
    }

    const folder = await this.prisma.folder.findUnique({
      where: { id: fields.folderId }
    });

    if (!folder || folder.isDeleted) {
      throw new NotFoundException("Folder not found");
    }

    await this.rbac.assertResourceAccess({
      user: actorUser,
      permissionKey: "file.create",
      resourceType: ResourceType.FOLDER,
      resourceId: folder.id
    });
    await this.assertFolderUnlockedForMutation(folder.id, actorUser);

    const owner = await this.resolveAssignableOwner({
      ownerUserId: fields.ownerUserId,
      actorUser,
      departmentId: folder.departmentId
    });
    const expiresAt = fields.folderId === this.trademarkFolderId
      ? this.parseTrademarkExpiry(fields.expiresAt!)
      : this.parseExpiryDate(fields.expiresAt);

    const stored = await this.storage.saveToQuarantine({
      stream: file.file,
      originalName: file.filename
    });

    const created = await this.prisma.$transaction(async (tx) => {
      const repositoryFile = await tx.repositoryFile.create({
        data: {
          folderId: folder.id,
          originalName: file.filename,
          extension,
          mimeType: file.mimetype,
          classification: fields.classification ?? "INTERNAL",
          description: fields.description,
          departmentId: folder.departmentId,
          expiresAt,
          createdById: owner.id
        }
      });

      const version = await tx.fileVersion.create({
        data: {
          fileId: repositoryFile.id,
          versionNumber: 1,
          storageKey: stored.storageKey,
          storagePath: stored.storagePath,
          sizeBytes: stored.sizeBytes,
          checksumSha256: stored.checksumSha256,
          mimeType: file.mimetype,
          scanStatus: "PENDING",
          previewStatus: "PENDING",
          uploadedById: actorUser.id
        }
      });

      const updatedFile = await tx.repositoryFile.update({
        where: { id: repositoryFile.id },
        data: { currentVersionId: version.id },
        include: { currentVersion: true }
      });

      await tx.auditLog.create({
        data: {
          actorUserId: actorUser.id,
          action: "FILE_UPLOADED",
          entityType: "file",
          entityId: repositoryFile.id,
          entityName: repositoryFile.originalName,
          newValueJson: {
            versionId: version.id,
            scanStatus: version.scanStatus,
            sizeBytes: stored.sizeBytes.toString(),
            expiresAt: expiresAt?.toISOString() ?? null
          }
        }
      });

      return updatedFile;
    });

    const serialized = this.serializeFile(created);

    try {
      if (created.currentVersion) {
        await this.scanQueue.enqueueFileScan({
          fileId: created.id,
          versionId: created.currentVersion.id
        });
      }

      return {
        ...serialized,
        scanQueued: true
      };
    } catch (error) {
      return {
        ...serialized,
        scanQueued: false,
        scanQueueError: error instanceof Error ? error.message : "Unable to enqueue scan job"
      };
    }
  }

  async getFile(id: string, user: AuthenticatedUser) {
    const file = await this.prisma.repositoryFile.findUnique({
      where: { id },
      include: {
        currentVersion: true,
        versions: {
          orderBy: { versionNumber: "desc" }
        },
        folder: {
          select: {
            id: true,
            name: true,
            pathCache: true
          }
        },
        createdBy: {
          select: {
            id: true,
            fullName: true,
            email: true
          }
        },
        department: {
          select: {
            id: true,
            name: true,
            code: true
          }
        }
      }
    });

    if (!file || file.isDeleted) {
      throw new NotFoundException("File not found");
    }

    await this.rbac.assertResourceAccess({
      user,
      permissionKey: "file.read",
      resourceType: ResourceType.FILE,
      resourceId: file.id
    });

    return this.serializeFile(file);
  }

  async moveFile(input: { fileId: string; folderId: string; actorUser: AuthenticatedUser }) {
    const destinationFolderId = input.folderId?.trim();

    if (!destinationFolderId) {
      throw new BadRequestException("Destination folder is required");
    }

    const [file, destinationFolder] = await Promise.all([
      this.prisma.repositoryFile.findUnique({
        where: { id: input.fileId },
        include: this.fileListInclude()
      }),
      this.prisma.folder.findUnique({ where: { id: destinationFolderId } })
    ]);

    if (!file || file.isDeleted) {
      throw new NotFoundException("File not found");
    }

    if (!destinationFolder || destinationFolder.isDeleted) {
      throw new NotFoundException("Destination folder not found");
    }

    if (file.folderId === destinationFolder.id) {
      return this.serializeFile(file);
    }

    await Promise.all([
      this.rbac.assertResourceAccess({
        user: input.actorUser,
        permissionKey: "file.update",
        resourceType: ResourceType.FILE,
        resourceId: file.id
      }),
      this.rbac.assertResourceAccess({
        user: input.actorUser,
        permissionKey: "file.create",
        resourceType: ResourceType.FOLDER,
        resourceId: destinationFolder.id
      })
    ]);
    await Promise.all([
      this.assertFolderUnlockedForMutation(file.folderId, input.actorUser),
      this.assertFolderUnlockedForMutation(destinationFolder.id, input.actorUser)
    ]);

    const updated = await this.prisma.$transaction(async (tx) => {
      const moved = await tx.repositoryFile.update({
        where: { id: file.id },
        data: {
          folderId: destinationFolder.id,
          departmentId: destinationFolder.departmentId,
          updatedById: input.actorUser.id
        },
        include: this.fileListInclude()
      });

      await tx.auditLog.create({
        data: {
          actorUserId: input.actorUser.id,
          action: "FILE_MOVED",
          entityType: "file",
          entityId: moved.id,
          entityName: moved.originalName,
          oldValueJson: {
            folderId: file.folderId,
            departmentId: file.departmentId
          },
          newValueJson: {
            folderId: moved.folderId,
            departmentId: moved.departmentId
          }
        }
      });

      return moved;
    });

    return this.serializeFile(updated);
  }

  async updateFile(input: { fileId: string; originalName?: string; actorUser: AuthenticatedUser }) {
    const originalName = input.originalName?.trim();

    if (!originalName) {
      throw new BadRequestException("File name is required");
    }

    if (originalName.length > 180) {
      throw new BadRequestException("File name must be 180 characters or fewer");
    }

    if (/[\\/:*?"<>|]/.test(originalName)) {
      throw new BadRequestException("File name contains unsupported characters");
    }

    const file = await this.prisma.repositoryFile.findUnique({
      where: { id: input.fileId },
      include: this.fileListInclude()
    });

    if (!file || file.isDeleted) {
      throw new NotFoundException("File not found");
    }

    await this.rbac.assertResourceAccess({
      user: input.actorUser,
      permissionKey: "file.update",
      resourceType: ResourceType.FILE,
      resourceId: file.id
    });
    await this.assertFolderUnlockedForMutation(file.folderId, input.actorUser);

    if (file.originalName === originalName) {
      return this.serializeFile(file);
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const renamed = await tx.repositoryFile.update({
        where: { id: file.id },
        data: {
          originalName,
          extension: this.extensionFromName(originalName),
          updatedById: input.actorUser.id
        },
        include: this.fileListInclude()
      });

      await tx.auditLog.create({
        data: {
          actorUserId: input.actorUser.id,
          action: "FILE_UPDATED",
          entityType: "file",
          entityId: file.id,
          entityName: originalName,
          oldValueJson: {
            originalName: file.originalName,
            extension: file.extension
          },
          newValueJson: {
            originalName: renamed.originalName,
            extension: renamed.extension
          }
        }
      });

      return renamed;
    });

    return this.serializeFile(updated);
  }

  async prepareDownload(id: string, user: AuthenticatedUser) {
    const file = await this.prisma.repositoryFile.findUnique({
      where: { id },
      include: { currentVersion: true }
    });

    if (!file || file.isDeleted || !file.currentVersion) {
      throw new NotFoundException("File not found");
    }

    await this.rbac.assertResourceAccess({
      user,
      permissionKey: "file.download",
      resourceType: ResourceType.FILE,
      resourceId: file.id
    });

    if (file.currentVersion.scanStatus !== ScanStatus.CLEAN) {
      throw new ConflictException("File is not available for download until antivirus scanning marks it clean");
    }

    await this.prisma.auditLog.create({
      data: {
        actorUserId: user.id,
        action: "FILE_DOWNLOADED",
        entityType: "file",
        entityId: file.id,
        entityName: file.originalName
      }
    });

    return {
      fileName: file.originalName,
      mimeType: file.currentVersion.mimeType ?? "application/octet-stream",
      stream: await this.storage.openReadStream(file.currentVersion.storagePath)
    };
  }

  async preparePreview(id: string, user: AuthenticatedUser) {
    const file = await this.prisma.repositoryFile.findUnique({
      where: { id },
      include: { currentVersion: true }
    });

    if (!file || file.isDeleted || !file.currentVersion) {
      throw new NotFoundException("File not found");
    }

    await this.rbac.assertResourceAccess({
      user,
      permissionKey: "file.preview",
      resourceType: ResourceType.FILE,
      resourceId: file.id
    });

    if (file.currentVersion.scanStatus !== ScanStatus.CLEAN) {
      throw new ConflictException("File is not available for preview until antivirus scanning marks it clean");
    }

    const mimeType = file.currentVersion.mimeType ?? file.mimeType ?? "application/octet-stream";
    const previewable = mimeType.startsWith("image/") ||
      mimeType.startsWith("text/") ||
      mimeType === "application/pdf" ||
      mimeType === "application/json";

    if (!previewable) {
      throw new ConflictException("Preview is not supported for this file type");
    }

    await this.prisma.auditLog.create({
      data: {
        actorUserId: user.id,
        action: "FILE_PREVIEWED",
        entityType: "file",
        entityId: file.id,
        entityName: file.originalName
      }
    });

    return {
      fileName: file.originalName,
      mimeType,
      stream: await this.storage.openReadStream(file.currentVersion.storagePath)
    };
  }

  async restoreVersion(input: { fileId: string; versionId: string; user: AuthenticatedUser }) {
    const file = await this.prisma.repositoryFile.findUnique({
      where: { id: input.fileId },
      include: {
        currentVersion: true,
        versions: {
          where: { id: input.versionId }
        }
      }
    });

    if (!file || file.isDeleted) {
      throw new NotFoundException("File not found");
    }

    const version = file.versions[0];

    if (!version) {
      throw new NotFoundException("File version not found");
    }

    await this.rbac.assertResourceAccess({
      user: input.user,
      permissionKey: "file.version.restore",
      resourceType: ResourceType.FILE,
      resourceId: file.id
    });
    await this.assertFolderUnlockedForMutation(file.folderId, input.user);

    const updated = await this.prisma.repositoryFile.update({
      where: { id: file.id },
      data: {
        currentVersionId: version.id
      },
      include: {
        currentVersion: true,
        versions: {
          orderBy: { versionNumber: "desc" }
        },
        folder: {
          select: {
            id: true,
            name: true,
            pathCache: true
          }
        },
        createdBy: {
          select: {
            id: true,
            fullName: true,
            email: true
          }
        },
        department: {
          select: {
            id: true,
            name: true,
            code: true
          }
        }
      }
    });

    await this.prisma.auditLog.create({
      data: {
        actorUserId: input.user.id,
        action: "FILE_VERSION_RESTORED",
        entityType: "file",
        entityId: file.id,
        entityName: file.originalName,
        oldValueJson: {
          currentVersionId: file.currentVersionId
        },
        newValueJson: {
          currentVersionId: version.id,
          versionNumber: version.versionNumber
        }
      }
    });

    return this.serializeFile(updated);
  }

  async updateFileOwner(input: { fileId: string; ownerUserId: string; user: AuthenticatedUser }) {
    const file = await this.prisma.repositoryFile.findUnique({
      where: { id: input.fileId },
      include: {
        createdBy: {
          select: {
            id: true,
            fullName: true,
            email: true,
            departmentId: true
          }
        }
      }
    });

    if (!file || file.isDeleted) {
      throw new NotFoundException("File not found");
    }

    await this.rbac.assertResourceAccess({
      user: input.user,
      permissionKey: "file.update",
      resourceType: ResourceType.FILE,
      resourceId: file.id
    });
    await this.assertFolderUnlockedForMutation(file.folderId, input.user);

    const owner = await this.resolveAssignableOwner({
      ownerUserId: input.ownerUserId,
      actorUser: input.user,
      departmentId: file.departmentId
    });

    const updated = await this.prisma.$transaction(async (tx) => {
      const updatedFile = await tx.repositoryFile.update({
        where: { id: file.id },
        data: {
          createdById: owner.id
        },
        include: this.fileListInclude()
      });

      await tx.auditLog.create({
        data: {
          actorUserId: input.user.id,
          action: "FILE_OWNER_UPDATED",
          entityType: "file",
          entityId: file.id,
          entityName: file.originalName,
          oldValueJson: {
            ownerUserId: file.createdBy.id,
            ownerName: file.createdBy.fullName,
            ownerEmail: file.createdBy.email
          },
          newValueJson: {
            ownerUserId: owner.id,
            ownerName: owner.fullName,
            ownerEmail: owner.email
          }
        }
      });

      return updatedFile;
    });

    return this.serializeFile(updated);
  }

  async listFileShares(fileId: string, actorUser: AuthenticatedUser) {
    const file = await this.fileForSharing(fileId, actorUser);
    const entries = await this.prisma.accessControlEntry.findMany({
      where: {
        resourceType: ResourceType.FILE,
        resourceId: file.id,
        subjectType: SubjectType.USER
      },
      orderBy: [
        { subjectId: "asc" },
        { permissionKey: "asc" }
      ]
    });
    const users = await this.prisma.user.findMany({
      where: {
        id: {
          in: [...new Set(entries.map((entry) => entry.subjectId))]
        }
      },
      select: {
        id: true,
        fullName: true,
        email: true,
        department: {
          select: {
            id: true,
            name: true,
            code: true
          }
        }
      }
    });
    const userMap = new Map(users.map((user) => [user.id, user]));
    const grouped = new Map<string, typeof entries>();

    for (const entry of entries) {
      grouped.set(entry.subjectId, [...(grouped.get(entry.subjectId) ?? []), entry]);
    }

    return {
      file: this.serializeFile(file),
      sharingPolicy: { requiresCleanScan: this.sharingRequiresCleanScan() },
      data: [...grouped.entries()].map(([userId, userEntries]) => ({
        user: userMap.get(userId) ?? { id: userId, fullName: "Unknown user", email: "", department: null },
        permissionKeys: userEntries.map((entry) => entry.permissionKey).sort(),
        expiresAt: userEntries.find((entry) => entry.expiresAt)?.expiresAt ?? null,
        note: userEntries.find((entry) => entry.note)?.note ?? null,
        createdAt: userEntries[0]?.createdAt ?? null
      }))
    };
  }

  async shareFile(input: ShareFileInput) {
    const file = await this.fileForSharing(input.fileId, input.actorUser);
    await this.assertFolderUnlockedForMutation(file.folderId, input.actorUser);
    const userIds = [...new Set(input.userIds.map((id) => id.trim()).filter(Boolean))];

    if (userIds.length === 0) {
      throw new BadRequestException("Select at least one user to share with");
    }

    const recipients = await this.prisma.user.findMany({
      where: {
        id: { in: userIds },
        status: "ACTIVE"
      },
      select: {
        id: true,
        fullName: true,
        email: true
      }
    });

    if (recipients.length !== userIds.length) {
      throw new BadRequestException("One or more selected users are not active");
    }

    const permissionKeys = this.sharePermissionKeys(input.permissionLevel);
    const expiresAt = this.parseExpiryDate(input.expiresAt);
    const note = input.note?.trim() || null;

    await this.prisma.$transaction(async (tx) => {
      for (const recipient of recipients) {
        for (const permissionKey of permissionKeys) {
          await tx.accessControlEntry.upsert({
            where: {
              subjectType_subjectId_resourceType_resourceId_permissionKey: {
                subjectType: SubjectType.USER,
                subjectId: recipient.id,
                resourceType: ResourceType.FILE,
                resourceId: file.id,
                permissionKey
              }
            },
            update: {
              effect: "ALLOW",
              expiresAt,
              note,
              createdBy: input.actorUser.id
            },
            create: {
              subjectType: SubjectType.USER,
              subjectId: recipient.id,
              resourceType: ResourceType.FILE,
              resourceId: file.id,
              permissionKey,
              effect: "ALLOW",
              expiresAt,
              note,
              createdBy: input.actorUser.id
            }
          });
        }
      }

      await tx.auditLog.create({
        data: {
          actorUserId: input.actorUser.id,
          action: "PERMISSION_ASSIGNED",
          entityType: "file",
          entityId: file.id,
          entityName: file.originalName,
          newValueJson: {
            sharedWith: recipients.map((recipient) => recipient.id),
            permissionLevel: input.permissionLevel,
            permissionKeys,
            expiresAt: expiresAt?.toISOString() ?? null,
            note
          }
        }
      });
    });

    await this.notifyFileShareCreated({
      file,
      recipients,
      permissionLevel: input.permissionLevel,
      expiresAt,
      note,
      actorUser: input.actorUser
    });

    return this.listFileShares(file.id, input.actorUser);
  }

  async revokeFileShare(fileId: string, userId: string, actorUser: AuthenticatedUser) {
    const file = await this.fileForSharing(fileId, actorUser);
    await this.assertFolderUnlockedForMutation(file.folderId, actorUser);

    await this.prisma.$transaction(async (tx) => {
      await tx.accessControlEntry.deleteMany({
        where: {
          resourceType: ResourceType.FILE,
          resourceId: file.id,
          subjectType: SubjectType.USER,
          subjectId: userId
        }
      });

      await tx.auditLog.create({
        data: {
          actorUserId: actorUser.id,
          action: "PERMISSION_ASSIGNED",
          entityType: "file",
          entityId: file.id,
          entityName: file.originalName,
          newValueJson: {
            revokedUserId: userId
          }
        }
      });
    });

    return this.listFileShares(file.id, actorUser);
  }

  async listShareRecipients(fileId: string, actorUser: AuthenticatedUser) {
    await this.fileForSharing(fileId, actorUser);
    return { data: await this.prisma.user.findMany({
      where: { status: "ACTIVE", id: { not: actorUser.id } },
      select: { id: true, fullName: true, email: true, status: true, departmentId: true, department: { select: { name: true, code: true } } },
      orderBy: { fullName: "asc" }
    }) };
  }

  async listPublicFileLinks(fileId: string, actorUser: AuthenticatedUser) {
    await this.fileForSharing(fileId, actorUser);
    return { data: await this.prisma.publicFileLink.findMany({
      where: { fileId, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true, createdAt: true, expiresAt: true },
      orderBy: { createdAt: "desc" }
    }) };
  }

  async createPublicFileLink(fileId: string, actorUser: AuthenticatedUser, expiry?: unknown) {
    const file = await this.fileForSharing(fileId, actorUser);
    await this.assertFolderUnlockedForMutation(file.folderId, actorUser);
    if (!file.currentVersion || (file.expiresAt && file.expiresAt <= new Date())) {
      throw new ConflictException("Only unexpired files with an available version can be shared by link");
    }
    if (this.sharingRequiresCleanScan() && file.currentVersion.scanStatus !== ScanStatus.CLEAN) {
      throw new ConflictException("Only clean, unexpired files can be shared by link");
    }
    if (expiry !== undefined && (typeof expiry !== "string" || !expiry.trim())) {
      throw new BadRequestException("A valid future expiry is required");
    }
    const expiresAt = expiry === undefined ? new Date(Date.now() + 7 * 86400000) : new Date(expiry as string);
    if (!Number.isFinite(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) {
      throw new BadRequestException("A valid future expiry is required");
    }
    const token = randomBytes(32).toString("hex");
    const link = await this.prisma.$transaction(async (tx) => {
      const created = await tx.publicFileLink.create({ data: {
        fileId, versionId: file.currentVersion!.id, createdById: actorUser.id,
        tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt
      }, select: { id: true, createdAt: true, expiresAt: true } });
      await tx.auditLog.create({ data: {
        actorUserId: actorUser.id, action: "PERMISSION_ASSIGNED", entityType: "public_file_link",
        entityId: created.id, entityName: file.originalName,
        newValueJson: { fileId, audience: "anyone_with_link", permission: "download", expiresAt: expiresAt.toISOString() }
      } });
      return created;
    });
    // Only the token hash is persisted in the link table; the bearer token is not audited.
    return { ...link, path: `/public/files/${token}` };
  }

  async emailPublicFileLink(fileId: string, actorUser: AuthenticatedUser, recipients: unknown, expiry?: unknown) {
    if (!Array.isArray(recipients) || recipients.length === 0 || recipients.length > 10) {
      throw new BadRequestException("Enter between 1 and 10 recipient email addresses");
    }
    const emails: string[] = [];
    for (const value of recipients) {
      if (typeof value !== "string") throw new BadRequestException("Invalid recipient email address");
      const email = value.trim().toLowerCase();
      const [local] = email.split("@");
      if (email.length > 254 || local.length > 64 || local.startsWith(".") || local.endsWith(".") || local.includes("..") ||
          !/^[^\s@<>,;:"\\]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(email)) {
        throw new BadRequestException("Invalid recipient email address");
      }
      if (!emails.includes(email)) emails.push(email);
    }
    const file = await this.fileForSharing(fileId, actorUser);
    await this.emailQueue.assertReadyToSend();
    const template = await this.prisma.emailTemplate.upsert({
      where: { templateKey: publicShareEmailTemplate.templateKey }, update: {}, create: publicShareEmailTemplate
    });
    if (!template.isEnabled) throw new ConflictException("The external-sharing email template is disabled");
    const link = await this.createPublicFileLink(fileId, actorUser, expiry);
    const defaultApi = process.env.NODE_ENV === "production" ? `${this.appUrl()}/api/v1` : `http://localhost:${process.env.PORT ?? 4000}/api/v1`;
    const publicApi = (process.env.PUBLIC_API_URL ?? process.env.NEXT_PUBLIC_API_URL ?? defaultApi).replace(/\/$/, "");
    const downloadUrl = new URL(publicApi + link.path, this.appUrl()).href;
    const actor = await this.prisma.user.findUnique({ where: { id: actorUser.id }, select: { fullName: true } });
    // Each email contains only its own recipient and a public download link, never internal folder paths or other recipients.
    const deliveries = await Promise.allSettled(emails.map((to) => this.emailQueue.enqueue({
      to, templateKey: publicShareEmailTemplate.templateKey,
      variables: {
        senderName: this.emailSafe(actor?.fullName ?? actorUser.email),
        fileName: this.emailSafe(file.originalName), downloadUrl,
        expiresAt: link.expiresAt.toISOString()
      }
    })));
    const queued = emails.filter((_, index) => deliveries[index].status === "fulfilled");
    const failed = emails.filter((_, index) => deliveries[index].status === "rejected");
    if (queued.length === 0) {
      await this.revokePublicFileLink(fileId, link.id, actorUser);
      throw new ServiceUnavailableException("Email could not be queued. The new link was revoked; please retry.");
    }
    return { ...link, queued, failed };
  }

  async revokePublicFileLink(fileId: string, linkId: string, actorUser: AuthenticatedUser) {
    await this.fileForSharing(fileId, actorUser);
    await this.prisma.$transaction(async (tx) => {
      const result = await tx.publicFileLink.updateMany({
        where: { id: linkId, fileId, revokedAt: null }, data: { revokedAt: new Date() }
      });
      if (!result.count) throw new NotFoundException("Link not found");
      await tx.auditLog.create({ data: {
        actorUserId: actorUser.id, action: "PERMISSION_ASSIGNED", entityType: "public_file_link",
        entityId: linkId, newValueJson: { fileId, revoked: true }
      } });
    });
    return { revoked: true };
  }

  async preparePublicDownload(token: string) {
    const unavailable = () => new NotFoundException("This link is unavailable or has expired");
    if (!/^[a-f0-9]{64}$/.test(token)) throw unavailable();
    const link = await this.prisma.publicFileLink.findUnique({
      where: { tokenHash: createHash("sha256").update(token).digest("hex") },
      include: { file: { include: { currentVersion: true } } }
    });
    const now = new Date();
    const file = link?.file;
    if (!link || link.revokedAt || link.expiresAt <= now || !file || file.isDeleted ||
        (file.expiresAt && file.expiresAt <= now) || !file.currentVersion ||
        file.currentVersion.id !== link.versionId ||
        (this.sharingRequiresCleanScan() && file.currentVersion.scanStatus !== ScanStatus.CLEAN)) {
      throw unavailable();
    }
    const creator = await this.prisma.user.findUnique({ where: { id: link.createdById }, select: { status: true } });
    if (creator?.status !== "ACTIVE") throw unavailable();
    let parentId: string | null = file.folderId;
    const visited = new Set<string>();
    while (parentId) {
      if (visited.has(parentId)) throw unavailable();
      visited.add(parentId);
      const folder: { parentId: string | null; isDeleted: boolean } | null = await this.prisma.folder.findUnique({
        where: { id: parentId }, select: { parentId: true, isDeleted: true }
      });
      if (!folder || folder.isDeleted) throw unavailable();
      parentId = folder.parentId;
    }
    const stream = await this.storage.openReadStream(file.currentVersion.storagePath);
    await this.prisma.auditLog.create({ data: {
      action: "FILE_DOWNLOADED", entityType: "file", entityId: file.id, entityName: file.originalName,
      newValueJson: { publicLinkId: link.id, audience: "anyone_with_link" }
    } });
    return { fileName: file.originalName, stream };
  }

  private async resolveAssignableOwner(input: {
    ownerUserId?: string | null;
    actorUser: AuthenticatedUser;
    departmentId: string | null;
  }) {
    const ownerId = input.ownerUserId?.trim() || input.actorUser.id;
    const owner = await this.prisma.user.findUnique({
      where: { id: ownerId },
      select: {
        id: true,
        fullName: true,
        email: true,
        departmentId: true,
        status: true
      }
    });

    if (!owner || owner.status !== "ACTIVE") {
      throw new BadRequestException("Active owner user not found");
    }

    if (!input.actorUser.roles.includes("SUPER_ADMIN") && owner.departmentId !== input.departmentId) {
      throw new BadRequestException("Department admins can assign files only to users in the file department");
    }

    return owner;
  }

  private async fileForSharing(fileId: string, actorUser: AuthenticatedUser) {
    const file = await this.prisma.repositoryFile.findUnique({
      where: { id: fileId },
      include: this.fileListInclude()
    });

    if (!file || file.isDeleted) {
      throw new NotFoundException("File not found");
    }

    const isSuperAdmin = actorUser.roles.includes("SUPER_ADMIN");
    const isOwner = file.createdById === actorUser.id;
    const actor = actorUser.roles.includes("DEPARTMENT_ADMIN")
      ? await this.prisma.user.findUnique({
          where: { id: actorUser.id },
          select: { departmentId: true }
        })
      : null;
    const isDepartmentAdmin = actorUser.roles.includes("DEPARTMENT_ADMIN") && file.departmentId && actor?.departmentId === file.departmentId;

    if (!isSuperAdmin && !isOwner && !isDepartmentAdmin) {
      throw new BadRequestException("Only the file owner or an authorized admin can share this file");
    }

    return file;
  }

  private sharePermissionKeys(level: FileSharePermissionLevel) {
    if (level === "VIEW") {
      return ["file.read"];
    }

    if (level === "PREVIEW") {
      return ["file.read", "file.preview"];
    }

    if (level === "DOWNLOAD") {
      return ["file.read", "file.preview", "file.download"];
    }

    if (level === "EDIT") {
      return ["file.read", "file.preview", "file.download", "file.update", "file.version.create", "file.version.read"];
    }

    if (level === "DELETE") {
      return ["file.read", "file.preview", "file.download", "file.delete"];
    }

    throw new BadRequestException("Unsupported share permission level");
  }

  private async notifyFileShareCreated(input: {
    file: {
      id: string;
      originalName: string;
      folder?: {
        pathCache: string | null;
      } | null;
    };
    recipients: Array<{
      id: string;
      fullName: string;
      email: string;
    }>;
    permissionLevel: FileSharePermissionLevel;
    expiresAt: Date | null;
    note: string | null;
    actorUser: AuthenticatedUser;
  }) {
    const [actor, admins] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: input.actorUser.id },
        select: {
          fullName: true,
          email: true
        }
      }),
      this.prisma.user.findMany({
        where: {
          status: "ACTIVE",
          roles: {
            some: {
              role: {
                code: "SUPER_ADMIN"
              }
            }
          }
        },
        select: {
          id: true,
          fullName: true,
          email: true
        }
      })
    ]);
    const actorName = actor?.fullName ?? input.actorUser.email;
    const actorEmail = actor?.email ?? input.actorUser.email;
    const recipientNames = input.recipients.map((recipient) => recipient.fullName || recipient.email).join(", ");

    await Promise.all([
      ...input.recipients.map((recipient) =>
        this.queueFileShareEmail({
          to: recipient.email,
          recipientName: recipient.fullName || recipient.email,
          notificationContext: `${actorName} shared a file with you.`,
          sharedWith: recipient.fullName || recipient.email,
          file: input.file,
          permissionLevel: input.permissionLevel,
          expiresAt: input.expiresAt,
          note: input.note,
          actorName,
          actorEmail
        })
      ),
      ...admins.map((admin) =>
        this.queueFileShareEmail({
          to: admin.email,
          recipientName: admin.fullName || admin.email,
          notificationContext: `${actorName} shared a file with: ${recipientNames}.`,
          sharedWith: recipientNames,
          file: input.file,
          permissionLevel: input.permissionLevel,
          expiresAt: input.expiresAt,
          note: input.note,
          actorName,
          actorEmail
        })
      )
    ]);
  }

  private async queueFileShareEmail(input: {
    to: string;
    recipientName: string;
    notificationContext: string;
    sharedWith: string;
    file: {
      id: string;
      originalName: string;
      folder?: {
        pathCache: string | null;
      } | null;
    };
    permissionLevel: FileSharePermissionLevel;
    expiresAt: Date | null;
    note: string | null;
    actorName: string;
    actorEmail: string;
  }) {
    if (!input.to.trim()) {
      return;
    }

    try {
      await this.emailQueue.enqueue({
        to: input.to,
        templateKey: "file.share.created",
        variables: {
          appName: "Enterprise File Repository",
          recipientName: this.emailSafe(input.recipientName),
          notificationContext: this.emailSafe(input.notificationContext),
          actorName: this.emailSafe(input.actorName),
          actorEmail: this.emailSafe(input.actorEmail),
          sharedWith: this.emailSafe(input.sharedWith),
          fileName: this.emailSafe(input.file.originalName),
          fileId: input.file.id,
          folderPath: this.emailSafe(input.file.folder?.pathCache ?? "Company Repository"),
          permissionLevel: input.permissionLevel,
          expiresAt: this.emailSafe(this.shareExpiryLabel(input.expiresAt)),
          note: this.emailSafe(input.note ?? "No note provided"),
          repositoryUrl: `${this.appUrl()}/?module=repository`
        }
      });
    } catch (error) {
      console.error("Failed to enqueue file share notification", error);
    }
  }

  private shareExpiryLabel(expiresAt: Date | null) {
    return expiresAt ? expiresAt.toISOString().slice(0, 10) : "No expiry date";
  }

  private appUrl() {
    return (process.env.APP_URL ?? process.env.FRONTEND_URL ?? "https://www.ergode.tech").replace(/\/$/, "");
  }

  private emailSafe(value: string) {
    return value.replaceAll(/[<>]/g, "");
  }

  async deleteFile(id: string, user: AuthenticatedUser) {
    const file = await this.prisma.repositoryFile.findUnique({ where: { id } });

    if (!file || file.isDeleted) {
      throw new NotFoundException("File not found");
    }

    await this.rbac.assertResourceAccess({
      user,
      permissionKey: "file.delete",
      resourceType: ResourceType.FILE,
      resourceId: file.id
    });
    await this.assertFolderUnlockedForMutation(file.folderId, user);

    const updated = await this.prisma.repositoryFile.update({
      where: { id },
      data: {
        isDeleted: true,
        deletedAt: new Date(),
        deletedById: user.id
      }
    });

    await this.prisma.auditLog.create({
      data: {
        actorUserId: user.id,
        action: "FILE_DELETED",
        entityType: "file",
        entityId: file.id,
        entityName: file.originalName
      }
    });

    return this.serializeFile(updated);
  }

  async restoreFile(id: string, user: AuthenticatedUser) {
    const file = await this.prisma.repositoryFile.findUnique({ where: { id } });

    if (!file || !file.isDeleted) {
      throw new NotFoundException("Deleted file not found");
    }

    const updated = await this.prisma.repositoryFile.update({
      where: { id },
      data: {
        isDeleted: false,
        deletedAt: null,
        deletedById: null
      },
      include: this.fileListInclude()
    });

    await this.prisma.auditLog.create({
      data: {
        actorUserId: user.id,
        action: "FILE_RESTORED",
        entityType: "file",
        entityId: file.id,
        entityName: file.originalName
      }
    });

    return this.serializeFile(updated);
  }

  async permanentlyDeleteFile(id: string, user: AuthenticatedUser) {
    const file = await this.prisma.repositoryFile.findUnique({ where: { id } });

    if (!file || !file.isDeleted) {
      throw new NotFoundException("Deleted file not found");
    }

    await this.prisma.repositoryFile.update({
      where: { id },
      data: { currentVersionId: null }
    });
    await this.prisma.repositoryFile.delete({ where: { id } });

    await this.prisma.auditLog.create({
      data: {
        actorUserId: user.id,
        action: "FILE_PERMANENTLY_DELETED",
        entityType: "file",
        entityId: file.id,
        entityName: file.originalName
      }
    });

    return { deleted: true, id };
  }

  async listFileRecycleBin(user: AuthenticatedUser, limit = 50) {
    const files = await this.prisma.repositoryFile.findMany({
      where: { isDeleted: true },
      include: this.fileListInclude(),
      orderBy: { deletedAt: "desc" },
      take: Math.min(Math.max(limit, 1), 100)
    });

    return {
      data: files.map((file) => this.serializeFile(file))
    };
  }

  async deleteFolder(id: string, user: AuthenticatedUser) {
    const folder = await this.prisma.folder.findUnique({ where: { id } });

    if (!folder || folder.isDeleted) {
      throw new NotFoundException("Folder not found");
    }

    await this.rbac.assertResourceAccess({
      user,
      permissionKey: "folder.delete",
      resourceType: ResourceType.FOLDER,
      resourceId: folder.id
    });
    await this.assertFolderUnlockedForMutation(folder.id, user);

    const updated = await this.prisma.folder.update({
      where: { id },
      data: {
        isDeleted: true,
        deletedAt: new Date(),
        deletedById: user.id
      }
    });

    await this.prisma.auditLog.create({
      data: {
        actorUserId: user.id,
        action: "FOLDER_DELETED",
        entityType: "folder",
        entityId: folder.id,
        entityName: folder.name
      }
    });

    return this.serializeFolder(updated);
  }

  async restoreFolder(id: string, user: AuthenticatedUser) {
    const folder = await this.prisma.folder.findUnique({ where: { id } });

    if (!folder || !folder.isDeleted) {
      throw new NotFoundException("Deleted folder not found");
    }

    const updated = await this.prisma.folder.update({
      where: { id },
      data: {
        isDeleted: false,
        deletedAt: null,
        deletedById: null
      }
    });

    await this.prisma.auditLog.create({
      data: {
        actorUserId: user.id,
        action: "FOLDER_RESTORED",
        entityType: "folder",
        entityId: folder.id,
        entityName: folder.name
      }
    });

    return this.serializeFolder(updated);
  }

  async permanentlyDeleteFolder(id: string, user: AuthenticatedUser) {
    const folder = await this.prisma.folder.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        isDeleted: true
      }
    });

    if (!folder || !folder.isDeleted) {
      throw new NotFoundException("Deleted folder not found");
    }

    const deletedCounts = await this.prisma.$transaction(async (tx) => {
      const folderIds = await this.collectFolderTreeIds(tx, folder.id);
      const files = await tx.repositoryFile.findMany({
        where: {
          folderId: {
            in: folderIds
          }
        },
        select: {
          id: true
        }
      });
      const fileIds = files.map((file) => file.id);

      if (fileIds.length > 0) {
        await tx.repositoryFile.updateMany({
          where: {
            id: {
              in: fileIds
            }
          },
          data: {
            currentVersionId: null
          }
        });
        await tx.repositoryFile.deleteMany({
          where: {
            id: {
              in: fileIds
            }
          }
        });
      }

      for (const folderId of [...folderIds].reverse()) {
        await tx.folder.delete({ where: { id: folderId } });
      }

      return {
        folders: folderIds.length,
        files: fileIds.length
      };
    });

    await this.prisma.auditLog.create({
      data: {
        actorUserId: user.id,
        action: "FOLDER_PERMANENTLY_DELETED",
        entityType: "folder",
        entityId: folder.id,
        entityName: folder.name,
        newValueJson: deletedCounts
      }
    });

    return { deleted: true, id, ...deletedCounts };
  }

  async listFolderRecycleBin(user: AuthenticatedUser, limit = 50) {
    const folders = await this.prisma.folder.findMany({
      where: { isDeleted: true },
      include: {
        _count: {
          select: {
            children: true,
            files: true
          }
        },
        department: {
          select: {
            id: true,
            name: true,
            code: true
          }
        }
      },
      orderBy: { deletedAt: "desc" },
      take: Math.min(Math.max(limit, 1), 100)
    });

    return {
      data: folders.map((folder) => this.serializeFolderSummary(folder))
    };
  }

  private async filterAccessibleFolders<T extends { id: string }>(
    folders: T[],
    user: AuthenticatedUser,
    permissionKey: string
  ) {
    const decisions = await Promise.all(
      folders.map(async (folder) => ({
        folder,
        allowed: await this.rbac.canAccessResource({
          user,
          permissionKey,
          resourceType: ResourceType.FOLDER,
          resourceId: folder.id
        })
      }))
    );

    return decisions.filter((decision) => decision.allowed).map((decision) => decision.folder);
  }

  private async filterAccessibleFiles<T extends { id: string }>(files: T[], user: AuthenticatedUser, permissionKey: string) {
    const decisions = await Promise.all(
      files.map(async (file) => ({
        file,
        allowed: await this.rbac.canAccessResource({
          user,
          permissionKey,
          resourceType: ResourceType.FILE,
          resourceId: file.id
        })
      }))
    );

    return decisions.filter((decision) => decision.allowed).map((decision) => decision.file);
  }

  private async assertFolderUnlockedForMutation(folderId: string, user: AuthenticatedUser) {
    if (user.roles.includes("SUPER_ADMIN")) {
      return;
    }

    let currentId: string | null = folderId;

    while (currentId) {
      const folder: Prisma.FolderGetPayload<{
        select: {
          id: true;
          name: true;
          parentId: true;
          lockedAt: true;
        };
      }> | null = await this.prisma.folder.findUnique({
        where: { id: currentId },
        select: {
          id: true,
          name: true,
          parentId: true,
          lockedAt: true
        }
      });

      if (!folder) {
        return;
      }

      if (folder.lockedAt) {
        throw new ForbiddenException(`Folder is locked by Super Admin: ${folder.name}`);
      }

      currentId = folder.parentId;
    }
  }

  private async rebuildChildPathCaches(
    tx: Prisma.TransactionClient,
    parentId: string,
    parentPath: string
  ): Promise<void> {
    const children = await tx.folder.findMany({
      where: {
        parentId,
        isDeleted: false
      },
      select: {
        id: true,
        name: true
      }
    });

    for (const child of children) {
      const childPath = `${parentPath}/${child.name}`;
      await tx.folder.update({
        where: { id: child.id },
        data: { pathCache: childPath }
      });
      await this.rebuildChildPathCaches(tx, child.id, childPath);
    }
  }

  private async collectFolderTreeIds(tx: Prisma.TransactionClient, parentId: string): Promise<string[]> {
    const children = await tx.folder.findMany({
      where: { parentId },
      select: { id: true }
    });

    const childTrees = await Promise.all(children.map((child) => this.collectFolderTreeIds(tx, child.id)));
    return [parentId, ...childTrees.flat()];
  }

  private extensionFromName(name: string) {
    const index = name.lastIndexOf(".");
    return index >= 0 ? name.slice(index).toLowerCase() : null;
  }

  private parseExpiryDate(value?: string) {
    if (!value?.trim()) {
      return null;
    }

    const date = new Date(`${value.trim()}T23:59:59.999Z`);

    if (Number.isNaN(date.getTime())) {
      throw new BadRequestException("Expiry date is invalid");
    }

    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);

    if (date < today) {
      throw new BadRequestException("Expiry date cannot be in the past");
    }

    return date;
  }

  private fileListInclude() {
    return {
      currentVersion: true,
      folder: {
        select: {
          id: true,
          name: true,
          pathCache: true
        }
      },
      createdBy: {
        select: {
          id: true,
          fullName: true,
          email: true
        }
      },
      department: {
        select: {
          id: true,
          name: true,
          code: true
        }
      }
    };
  }

  private async folderBreadcrumbs(folderId: string) {
    const breadcrumbs: Array<{ id: string; name: string; parentId: string | null }> = [];
    let currentId: string | null = folderId;

    while (currentId) {
      const folder: BreadcrumbFolder | null = await this.prisma.folder.findUnique({
        where: { id: currentId },
        select: {
          id: true,
          name: true,
          parentId: true,
          isDeleted: true
        }
      });

      if (!folder || folder.isDeleted) {
        break;
      }

      breadcrumbs.unshift({
        id: folder.id,
        name: folder.name,
        parentId: folder.parentId
      });
      currentId = folder.parentId;
    }

    return breadcrumbs;
  }

  private normalizeFolderTags(tags?: string[]) {
    if (!Array.isArray(tags)) {
      return [];
    }

    return [...new Set(tags.map((tag) => tag.trim()).filter(Boolean).map((tag) => tag.slice(0, 32)))].slice(0, 8);
  }

  private serializeFolder(folder: {
    id: string;
    parentId: string | null;
    name: string;
    pathCache: string | null;
    tags: string[];
    departmentId: string | null;
    createdById: string;
    createdAt: Date;
    updatedAt: Date;
    lockedAt?: Date | null;
    lockedById?: string | null;
    lockReason?: string | null;
    department?: {
      id: string;
      name: string;
      code: string;
    } | null;
  }) {
    return {
      id: folder.id,
      parentId: folder.parentId,
      name: folder.name,
      pathCache: folder.pathCache,
      tags: folder.tags,
      departmentId: folder.departmentId,
      department: folder.department ?? null,
      createdById: folder.createdById,
      lockedAt: folder.lockedAt ?? null,
      lockedById: folder.lockedById ?? null,
      lockReason: folder.lockReason ?? null,
      createdAt: folder.createdAt,
      updatedAt: folder.updatedAt
    };
  }

  private serializeFolderSummary(folder: {
    id: string;
    parentId: string | null;
    name: string;
    pathCache: string | null;
    tags: string[];
    departmentId: string | null;
    createdAt: Date;
    updatedAt: Date;
    lockedAt?: Date | null;
    lockedById?: string | null;
    lockReason?: string | null;
    department?: {
      id: string;
      name: string;
      code: string;
    } | null;
    _count?: {
      children: number;
      files: number;
    };
  }) {
    return {
      id: folder.id,
      parentId: folder.parentId,
      name: folder.name,
      pathCache: folder.pathCache,
      tags: folder.tags,
      departmentId: folder.departmentId,
      department: folder.department ?? null,
      childFolderCount: folder._count?.children ?? 0,
      fileCount: folder._count?.files ?? 0,
      lockedAt: folder.lockedAt ?? null,
      lockedById: folder.lockedById ?? null,
      lockReason: folder.lockReason ?? null,
      createdAt: folder.createdAt,
      updatedAt: folder.updatedAt
    };
  }

  private serializeFile(file: {
    id: string;
    folderId: string;
    originalName: string;
    extension: string | null;
    mimeType: string | null;
    classification: FileClassification;
    description: string | null;
    createdAt: Date;
    updatedAt: Date;
    expiresAt?: Date | null;
    folder?: {
      id: string;
      name: string;
      pathCache: string | null;
    };
    createdBy?: {
      id: string;
      fullName: string;
      email: string;
    };
    department?: {
      id: string;
      name: string;
      code: string;
    } | null;
    currentVersion?: {
      id: string;
      versionNumber: number;
      sizeBytes: bigint;
      checksumSha256: string;
      scanStatus: ScanStatus;
      previewStatus: string;
      uploadedAt: Date;
    } | null;
    versions?: Array<{
      id: string;
      versionNumber: number;
      sizeBytes: bigint;
      checksumSha256: string;
      scanStatus: ScanStatus;
      previewStatus: string;
      uploadedAt: Date;
    }>;
  }) {
    return {
      ...file,
      currentVersion: file.currentVersion
        ? {
            ...file.currentVersion,
            sizeBytes: file.currentVersion.sizeBytes.toString()
          }
        : null,
      versions: file.versions?.map((version) => ({
        ...version,
        sizeBytes: version.sizeBytes.toString()
      }))
    };
  }
}
