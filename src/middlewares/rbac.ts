import type { FastifyRequest, FastifyReply } from 'fastify';
import { AdminUserModel, IModulePermissions } from '../models/AdminUser';
import { withCreatorGrants } from '../lib/creatorAccess';

/** Influencers authorize against the creator pack, not only the stored document. */
const applyRolePermissions = (user: any) => {
  if (user?.role === 'influencer') {
    user.modulePermissions = withCreatorGrants(user.modulePermissions);
  }
  return user;
};

// Role hierarchy: higher index = more power
const ROLE_HIERARCHY = ['influencer', 'moderator', 'admin', 'superadmin'] as const;
type Role = (typeof ROLE_HIERARCHY)[number];

export const getRoleRank = (role: string): number => ROLE_HIERARCHY.indexOf(role as Role);

export const isRoleAtLeast = (userRole: string, requiredRole: string): boolean => {
  return getRoleRank(userRole) >= getRoleRank(requiredRole);
};

export const isRoleHigherThan = (userRole: string, targetRole: string): boolean => {
  return getRoleRank(userRole) > getRoleRank(targetRole);
};

/**
 * Core permission checker — reusable in middleware AND controllers
 */
export const checkUserPermission = async (
  userId: string,
  moduleName: keyof IModulePermissions | 'superadmin',
  action?: 'canView' | 'canCreate' | 'canEdit' | 'canDelete' | 'canUpload'
) => {
  const user = await AdminUserModel.findById(userId).lean();
  if (!user) return { allowed: false, error: 'Unauthorized — User not found', statusCode: 401 };
  if (!user.isActive) return { allowed: false, error: 'Unauthorized — Account is inactive', statusCode: 401 };

  applyRolePermissions(user);

  // Superadmin bypass
  if (user.role === 'superadmin') return { allowed: true, user };

  // If route requires superadmin role, block non-superadmin
  if (moduleName === 'superadmin') {
    return { allowed: false, error: 'Forbidden — Superadmin access required', statusCode: 403 };
  }

  // If no action specified, require at least canView for the module
  if (!action) {
    const modulePermissions = (user.modulePermissions as any)?.[moduleName];
    if (!modulePermissions || !modulePermissions.canView) {
      return { allowed: false, error: `Forbidden — No view access for ${moduleName}`, statusCode: 403 };
    }
    return { allowed: true, user };
  }

  // Check specific action permission
  const modulePermissions = (user.modulePermissions as any)?.[moduleName];
  if (!modulePermissions || !modulePermissions[action]) {
    return { allowed: false, error: `Forbidden — Insufficient permissions for ${moduleName}.${action}`, statusCode: 403 };
  }

  return { allowed: true, user };
};

/**
 * Fastify middleware: require a specific permission on a module
 * Usage: fastify.get('/path', { onRequest: [requirePermission('movies', 'canView')] }, handler)
 */
export const requirePermission = (
  moduleName: keyof IModulePermissions | 'superadmin',
  action?: 'canView' | 'canCreate' | 'canEdit' | 'canDelete' | 'canUpload'
) => {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      // 1. Verify JWT
      await request.jwtVerify();
      const decodedUser = request.user as { id: string; role: string };

      if (!decodedUser || !decodedUser.id) {
        return reply.status(401).send({ error: 'Unauthorized — valid Bearer token required' });
      }

      // 2. Check permission
      const result = await checkUserPermission(decodedUser.id, moduleName, action);
      if (!result.allowed) {
        return reply.status(result.statusCode).send({ error: result.error });
      }

      // 3. Attach fresh user data to request for downstream use
      (request as any).adminUser = result.user;
    } catch (err: any) {
      if (err.statusCode === 401 || err.code === 'FST_JWT_NO_AUTHORIZATION_IN_HEADER' || err.code === 'FAST_JWT_EXPIRED') {
        return reply.status(401).send({ error: 'Unauthorized — valid Bearer token required' });
      }
      return reply.status(500).send({ error: 'Internal Server Error' });
    }
  };
};

/**
 * Allow the request when any one of the module actions is granted.
 * Superadmin bypasses. Used where staff and creators authorize through different keys
 * (country writes: settings.* for staff, countries.* for creators).
 */
export const requireAnyPermission = (
  checks: Array<[keyof IModulePermissions, 'canView' | 'canCreate' | 'canEdit' | 'canDelete' | 'canUpload']>
) => {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      await request.jwtVerify();
      const decodedUser = request.user as { id: string; role: string };
      if (!decodedUser || !decodedUser.id) {
        return reply.status(401).send({ error: 'Unauthorized — valid Bearer token required' });
      }

      const user = await AdminUserModel.findById(decodedUser.id).lean();
      if (!user) return reply.status(401).send({ error: 'Unauthorized — User not found' });
      if (!user.isActive) return reply.status(401).send({ error: 'Unauthorized — Account is inactive' });

      applyRolePermissions(user);

      if (user.role !== 'superadmin') {
        const allowed = checks.some(([moduleName, action]) => !!(user.modulePermissions as any)?.[moduleName]?.[action]);
        if (!allowed) {
          const needed = checks.map(([moduleName, action]) => `${moduleName}.${action}`).join(' or ');
          return reply.status(403).send({ error: `Forbidden — Insufficient permissions (${needed})` });
        }
      }

      (request as any).adminUser = user;
    } catch (err: any) {
      if (err.statusCode === 401 || err.code === 'FST_JWT_NO_AUTHORIZATION_IN_HEADER' || err.code === 'FAST_JWT_EXPIRED') {
        return reply.status(401).send({ error: 'Unauthorized — valid Bearer token required' });
      }
      return reply.status(500).send({ error: 'Internal Server Error' });
    }
  };
};

/**
 * Fastify middleware: require one of the allowed roles
 * Usage: fastify.get('/path', { onRequest: [requireRole('admin', 'superadmin')] }, handler)
 */
export const requireRole = (...allowedRoles: string[]) => {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      await request.jwtVerify();
      const decodedUser = request.user as { id: string; role: string };

      if (!decodedUser || !decodedUser.id) {
        return reply.status(401).send({ error: 'Unauthorized — valid Bearer token required' });
      }

      const user = await AdminUserModel.findById(decodedUser.id).lean();
      if (!user || !user.isActive) {
        return reply.status(401).send({ error: 'Unauthorized — Account is inactive or deleted' });
      }

      if (!allowedRoles.includes(user.role)) {
        return reply.status(403).send({ error: `Forbidden — Required role: ${allowedRoles.join(' or ')}` });
      }

      (request as any).adminUser = user;
    } catch (err: any) {
      if (err.statusCode === 401 || err.code === 'FST_JWT_NO_AUTHORIZATION_IN_HEADER' || err.code === 'FAST_JWT_EXPIRED') {
        return reply.status(401).send({ error: 'Unauthorized — valid Bearer token required' });
      }
      return reply.status(500).send({ error: 'Internal Server Error' });
    }
  };
};

/**
 * Fastify middleware: require admin or higher
 */
export const requireAdmin = requireRole('admin', 'superadmin');

/**
 * Fastify middleware: require superadmin
 */
export const requireSuperAdmin = requireRole('superadmin');

/**
 * Fastify middleware: require minimum role rank
 * Usage: fastify.get('/path', { onRequest: [requireMinRole('moderator')] }, handler)
 */
export const requireMinRole = (minRole: string) => {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      await request.jwtVerify();
      const decodedUser = request.user as { id: string; role: string };

      if (!decodedUser || !decodedUser.id) {
        return reply.status(401).send({ error: 'Unauthorized — valid Bearer token required' });
      }

      const user = await AdminUserModel.findById(decodedUser.id).lean();
      if (!user || !user.isActive) {
        return reply.status(401).send({ error: 'Unauthorized — Account is inactive or deleted' });
      }

      if (!isRoleAtLeast(user.role, minRole)) {
        return reply.status(403).send({ error: `Forbidden — Minimum role required: ${minRole}` });
      }

      (request as any).adminUser = user;
    } catch (err: any) {
      if (err.statusCode === 401 || err.code === 'FST_JWT_NO_AUTHORIZATION_IN_HEADER' || err.code === 'FAST_JWT_EXPIRED') {
        return reply.status(401).send({ error: 'Unauthorized — valid Bearer token required' });
      }
      return reply.status(500).send({ error: 'Internal Server Error' });
    }
  };
};

/**
 * Review creator applications.
 * Superadmins and admins are allowed. Other non-influencer roles need the
 * influencers module permission. Influencer accounts are always rejected.
 */
export const requireCreatorReviewer = (action: 'canView' | 'canEdit' = 'canView') => {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      await request.jwtVerify();
      const decodedUser = request.user as { id: string; role: string };

      if (!decodedUser || !decodedUser.id) {
        return reply.status(401).send({ error: 'Unauthorized — valid Bearer token required' });
      }

      const user = await AdminUserModel.findById(decodedUser.id).lean();
      if (!user || !user.isActive) {
        return reply.status(401).send({ error: 'Unauthorized — Account is inactive or deleted' });
      }

      if (user.role === 'influencer') {
        return reply.status(403).send({ error: 'Forbidden — Creator accounts cannot review applications' });
      }

      const isAdminRole = user.role === 'admin' || user.role === 'superadmin';
      const permitted = !!(user.modulePermissions as any)?.influencers?.[action];
      if (!isAdminRole && !permitted) {
        return reply.status(403).send({ error: `Forbidden — influencers.${action} permission required` });
      }

      (request as any).adminUser = user;
    } catch (err: any) {
      if (err.statusCode === 401 || err.code === 'FST_JWT_NO_AUTHORIZATION_IN_HEADER' || err.code === 'FAST_JWT_EXPIRED') {
        return reply.status(401).send({ error: 'Unauthorized — valid Bearer token required' });
      }
      return reply.status(500).send({ error: 'Internal Server Error' });
    }
  };
};

/**
 * Creator revenue admin.
 * Viewing is open to superadmin, admin, or creatorRevenue.canView / canEdit.
 * Changing a rate is open to superadmin, admin, or creatorRevenue.canEdit.
 * Influencers are never included, even when the flag is on.
 * Influencer accounts are always rejected, even if that flag is turned on, so a creator
 * cannot open the cross-creator overview or edit any rate.
 */
export const requireCreatorRevenueAccess = (action: 'canView' | 'canEdit') => {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      await request.jwtVerify();
      const decodedUser = request.user as { id: string; role: string };
      if (!decodedUser || !decodedUser.id) {
        return reply.status(401).send({ success: false, error: 'Unauthorized — valid Bearer token required' });
      }

      const user = await AdminUserModel.findById(decodedUser.id).lean();
      if (!user || !user.isActive) {
        return reply.status(401).send({ success: false, error: 'Unauthorized — Account is inactive or deleted' });
      }

      if (user.role === 'influencer') {
        return reply.status(403).send({ success: false, error: 'Forbidden — Creators can only view their own revenue' });
      }

      const perms = (user.modulePermissions as any)?.creatorRevenue;
      const allowed = action === 'canView'
        ? user.role === 'superadmin' || user.role === 'admin' || !!perms?.canView || !!perms?.canEdit
        : user.role === 'superadmin' || user.role === 'admin' || !!perms?.canEdit;
      if (!allowed) {
        return reply.status(403).send({ success: false, error: `Forbidden — creatorRevenue.${action} permission required` });
      }

      (request as any).adminUser = user;
    } catch (err: any) {
      if (err.statusCode === 401 || err.code === 'FST_JWT_NO_AUTHORIZATION_IN_HEADER' || err.code === 'FAST_JWT_EXPIRED') {
        return reply.status(401).send({ success: false, error: 'Unauthorized — valid Bearer token required' });
      }
      return reply.status(500).send({ success: false, error: 'Internal Server Error' });
    }
  };
};

/**
 * Platform admin routes for creator revenue rates.
 * Only the admin and superadmin roles. A moderator with creatorRevenue.canEdit
 * and an influencer are rejected.
 */
export const requirePlatformAdmin = async (request: FastifyRequest, reply: FastifyReply) => {
  try {
    await request.jwtVerify();
    const decodedUser = request.user as { id: string; role: string };
    if (!decodedUser || !decodedUser.id) {
      return reply.status(401).send({ success: false, error: 'Unauthorized — valid Bearer token required' });
    }

    const user = await AdminUserModel.findById(decodedUser.id).lean();
    if (!user || !user.isActive) {
      return reply.status(401).send({ success: false, error: 'Unauthorized — Account is inactive or deleted' });
    }

    if (user.role !== 'admin' && user.role !== 'superadmin') {
      return reply.status(403).send({ success: false, error: 'Forbidden — admin or superadmin role required' });
    }

    (request as any).adminUser = user;
  } catch (err: any) {
    if (err.statusCode === 401 || err.code === 'FST_JWT_NO_AUTHORIZATION_IN_HEADER' || err.code === 'FAST_JWT_EXPIRED') {
      return reply.status(401).send({ success: false, error: 'Unauthorized — valid Bearer token required' });
    }
    return reply.status(500).send({ success: false, error: 'Internal Server Error' });
  }
};

/**
 * Fastify middleware: just authenticate and attach fresh user
 * Usage: fastify.get('/path', { onRequest: [authenticateAndAttach] }, handler)
 */
export const authenticateAndAttach = async (request: FastifyRequest, reply: FastifyReply) => {
  try {
    await request.jwtVerify();
    const decodedUser = request.user as { id: string; role: string };

    if (!decodedUser || !decodedUser.id) {
      return reply.status(401).send({ error: 'Unauthorized — valid Bearer token required' });
    }

    const user = await AdminUserModel.findById(decodedUser.id).lean();
    if (!user || !user.isActive) {
      return reply.status(401).send({ error: 'Unauthorized — Account is inactive or deleted' });
    }

    (request as any).adminUser = user;
  } catch (err: any) {
    if (err.statusCode === 401 || err.code === 'FST_JWT_NO_AUTHORIZATION_IN_HEADER' || err.code === 'FAST_JWT_EXPIRED') {
      return reply.status(401).send({ error: 'Unauthorized — valid Bearer token required' });
    }
    return reply.status(500).send({ error: 'Internal Server Error' });
  }
};
