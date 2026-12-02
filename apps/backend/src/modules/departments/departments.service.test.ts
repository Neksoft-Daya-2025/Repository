import assert from "node:assert/strict";
import test from "node:test";
import { DepartmentsService } from "./departments.service";

const actor = { id: "admin-1", email: "admin@example.com", roles: ["SUPER_ADMIN"], permissions: ["settings.update"] };

test("department creation atomically creates its repository folder", async () => {
  const createdFolders: Array<Record<string, unknown>> = [];
  const department = {
    id: "department-1",
    name: "Finance",
    code: "FIN",
    description: null,
    storageQuotaBytes: null,
    status: "ACTIVE",
    createdAt: new Date("2026-07-14T00:00:00Z"),
    _count: { users: 0, folders: 0, files: 0 }
  };
  const prisma = {
    department: { findFirst: async () => null },
    $transaction: async (callback: (tx: unknown) => Promise<unknown>) => callback({
      department: { create: async () => department },
      folder: {
        findFirst: async () => ({ id: "root-1", pathCache: "Company Repository" }),
        create: async ({ data }: { data: Record<string, unknown> }) => {
          createdFolders.push(data);
          return { id: "folder-1", name: data.name, pathCache: data.pathCache };
        }
      },
      auditLog: { create: async () => ({}) }
    })
  };

  const service = new DepartmentsService(prisma as never);
  const result = await service.create({ name: " Finance ", code: "fin", actor });

  assert.deepEqual(createdFolders, [{
    name: "Finance",
    parentId: "root-1",
    departmentId: "department-1",
    createdById: "admin-1",
    pathCache: "Company Repository/Finance"
  }]);
  assert.deepEqual(result.repositoryFolder, {
    id: "folder-1",
    name: "Finance",
    pathCache: "Company Repository/Finance"
  });
});

test("department creation fails without a company repository root", async () => {
  const prisma = {
    department: { findFirst: async () => null },
    $transaction: async (callback: (tx: unknown) => Promise<unknown>) => callback({
      department: { create: async () => ({ id: "department-1", name: "Finance" }) },
      folder: { findFirst: async () => null },
      auditLog: { create: async () => ({}) }
    })
  };

  const service = new DepartmentsService(prisma as never);
  await assert.rejects(() => service.create({ name: "Finance", code: "FIN", actor }), /Company Repository root folder not found/);
});

test("repository access lists inherited readers and explicit restrictions", async () => {
  const prisma = {
    department: {
      findUnique: async () => ({
        id: "department-1",
        name: "Finance",
        code: "FIN",
        folders: [{ id: "folder-1", name: "Finance", pathCache: "Company Repository/Finance" }]
      })
    },
    user: {
      findUnique: async () => ({ departmentId: "department-1" }),
      findMany: async () => [
        { id: "user-1", fullName: "Allowed User", email: "allowed@example.com", status: "ACTIVE" },
        { id: "user-2", fullName: "Restricted User", email: "restricted@example.com", status: "ACTIVE" }
      ]
    },
    accessControlEntry: {
      findMany: async () => [{ subjectId: "user-2", permissionKey: "folder.read", effect: "DENY" }]
    }
  };

  const service = new DepartmentsService(prisma as never);
  const result = await service.repositoryAccess("department-1", actor);

  assert.deepEqual(result.users.map((user) => ({ id: user.id, restricted: user.restricted })), [
    { id: "user-1", restricted: false },
    { id: "user-2", restricted: true }
  ]);
});

test("restricting a department user denies folder and descendant file reads", async () => {
  const permissions: string[] = [];
  const prisma = {
    department: {
      findUnique: async () => ({
        id: "department-1",
        name: "Finance",
        code: "FIN",
        folders: [{ id: "folder-1", name: "Finance", pathCache: "Company Repository/Finance" }]
      })
    },
    user: {
      findUnique: async ({ where }: { where: { id: string } }) => where.id === "admin-1"
        ? { departmentId: "department-1", status: "ACTIVE" }
        : { id: "user-1", departmentId: "department-1", status: "ACTIVE" }
    },
    $transaction: async (callback: (tx: unknown) => Promise<unknown>) => callback({
      accessControlEntry: {
        upsert: async ({ create }: { create: { permissionKey: string } }) => permissions.push(create.permissionKey)
      },
      auditLog: { create: async () => ({}) }
    })
  };

  const service = new DepartmentsService(prisma as never);
  await service.setRepositoryAccess("department-1", "user-1", true, actor);

  assert.deepEqual(permissions.sort(), ["file.read", "folder.read"]);
});

test("repository access rejects non-boolean restriction values", async () => {
  const prisma = {
    department: {
      findUnique: async () => ({
        id: "department-1",
        name: "Finance",
        code: "FIN",
        folders: [{ id: "folder-1", name: "Finance", pathCache: "Company Repository/Finance" }]
      })
    }
  };

  const service = new DepartmentsService(prisma as never);
  await assert.rejects(
    () => service.setRepositoryAccess("department-1", "user-1", "false" as never, actor),
    /restricted must be a boolean/
  );
});

test("non-admin users cannot manage department repository access", async () => {
  const prisma = {
    department: {
      findUnique: async () => ({
        id: "department-1",
        name: "Finance",
        code: "FIN",
        folders: [{ id: "folder-1", name: "Finance", pathCache: "Company Repository/Finance" }]
      })
    }
  };
  const userActor = { ...actor, roles: ["USER"] };

  const service = new DepartmentsService(prisma as never);
  await assert.rejects(
    () => service.repositoryAccess("department-1", userActor),
    (error: unknown) => Boolean(error && typeof error === "object" && "status" in error && error.status === 403)
  );
});
