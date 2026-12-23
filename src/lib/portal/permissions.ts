/**
 * What a portal member may do. Every member has the same permission set for
 * now ("member"). Roles can be added later as named sets here without
 * touching each page or action: callers ask `portalCan(viewer, permission)`.
 */
export const PORTAL_PERMISSIONS = [
  "view_workspace",
  "view_team",
  "view_activity",
  "manage_own_devices",
  "view_orders",
  "view_unit_details",
  "edit_unit_notes",
  "distribute_units",
  "place_orders",
  "view_archive",
] as const;
export type PortalPermission = (typeof PORTAL_PERMISSIONS)[number];

const ROLE_PERMISSIONS: Record<string, readonly PortalPermission[]> = {
  member: PORTAL_PERMISSIONS,
};

export function portalCan(viewer: { role: string }, permission: PortalPermission): boolean {
  return (ROLE_PERMISSIONS[viewer.role] ?? []).includes(permission);
}
