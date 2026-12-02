type ResourceAccessDecision = {
  isSuperAdmin: boolean;
  isActiveUser: boolean;
  hasBasePermission: boolean;
  hasUserDeny: boolean;
  isOwner: boolean;
  isDepartmentAdminForResource: boolean;
  isSameDepartment: boolean;
  permissionKey: string;
  hasExplicitAllow: boolean;
};

const inheritedDepartmentReadPermissions = new Set(["folder.read", "file.read"]);

export function resolveResourceAccess(input: ResourceAccessDecision) {
  if (input.isSuperAdmin) {
    return true;
  }

  if (!input.isActiveUser || !input.hasBasePermission) {
    return false;
  }

  if (input.hasUserDeny) {
    return false;
  }

  if (input.isOwner || input.isDepartmentAdminForResource) {
    return true;
  }

  if (input.isSameDepartment && inheritedDepartmentReadPermissions.has(input.permissionKey)) {
    return true;
  }

  return input.hasExplicitAllow;
}
