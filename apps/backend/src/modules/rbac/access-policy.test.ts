import assert from "node:assert/strict";
import test from "node:test";
import { resolveResourceAccess } from "./access-policy";

const baseInput = {
  isSuperAdmin: false,
  isActiveUser: true,
  hasBasePermission: true,
  hasUserDeny: false,
  isOwner: false,
  isDepartmentAdminForResource: false,
  isSameDepartment: false,
  permissionKey: "folder.read",
  hasExplicitAllow: false
};

test("same-department employees inherit folder read access", () => {
  assert.equal(resolveResourceAccess({ ...baseInput, isSameDepartment: true }), true);
});

test("same-department employees inherit file metadata read access only", () => {
  assert.equal(resolveResourceAccess({ ...baseInput, isSameDepartment: true, permissionKey: "file.read" }), true);
  assert.equal(resolveResourceAccess({ ...baseInput, isSameDepartment: true, permissionKey: "file.download" }), false);
  assert.equal(resolveResourceAccess({ ...baseInput, isSameDepartment: true, permissionKey: "file.update" }), false);
});

test("user deny overrides department inheritance, ownership, admin access, and explicit grants", () => {
  assert.equal(resolveResourceAccess({
    ...baseInput,
    hasUserDeny: true,
    isSameDepartment: true,
    isOwner: true,
    isDepartmentAdminForResource: true,
    hasExplicitAllow: true
  }), false);
});

test("super admin bypasses user restrictions for emergency access", () => {
  assert.equal(resolveResourceAccess({ ...baseInput, isSuperAdmin: true, hasUserDeny: true }), true);
});

test("inactive users and users without a base permission are denied", () => {
  assert.equal(resolveResourceAccess({ ...baseInput, isActiveUser: false, isSameDepartment: true }), false);
  assert.equal(resolveResourceAccess({ ...baseInput, hasBasePermission: false, isSameDepartment: true }), false);
});

test("explicit allow grants cross-department access", () => {
  assert.equal(resolveResourceAccess({ ...baseInput, hasExplicitAllow: true }), true);
});
