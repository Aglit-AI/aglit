"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.UserAuthService = void 0;
const crypto_1 = __importDefault(require("crypto"));
const events_1 = __importDefault(require("events"));
class UserAuthService extends events_1.default {
    constructor() {
        super();
        this.users = new Map();
        this.sessions = new Map();
        this.userCredentials = new Map(); // userId -> hashedPassword
        this.initializeDefaultUser();
        // Clean up expired sessions every hour
        setInterval(() => this.cleanupExpiredSessions(), 3600000);
    }
    initializeDefaultUser() {
        // Create default user for development/testing
        const defaultUser = {
            id: 'default-user',
            email: 'user@localhost',
            name: 'Default User',
            isActive: true,
            createdAt: new Date(),
            roles: ['user', 'agent-manager'],
            permissions: [
                'read:agents',
                'execute:tools',
                'manage:tunnels',
                'create:agents',
                'delete:agents'
            ]
        };
        this.users.set(defaultUser.id, defaultUser);
        // Set default password hash (password: "password")
        const defaultPasswordHash = this.hashPassword('password');
        this.userCredentials.set(defaultUser.id, defaultPasswordHash);
        console.log('👤 [UserAuth] Initialized default user account');
        console.log('📧 [UserAuth] Default credentials: user@localhost / password');
    }
    async createUser(request) {
        // Check if user already exists
        const existingUser = Array.from(this.users.values())
            .find(user => user.email === request.email);
        if (existingUser) {
            throw new Error(`User with email ${request.email} already exists`);
        }
        const userId = `user_${Date.now()}_${crypto_1.default.randomBytes(8).toString('hex')}`;
        const user = {
            id: userId,
            email: request.email,
            name: request.name,
            isActive: true,
            createdAt: new Date(),
            roles: request.roles || ['user'],
            permissions: this.getRolePermissions(request.roles || ['user'])
        };
        this.users.set(userId, user);
        // Set password if provided
        if (request.password) {
            const passwordHash = this.hashPassword(request.password);
            this.userCredentials.set(userId, passwordHash);
        }
        console.log(`👤 [UserAuth] Created user: ${request.email} (${userId})`);
        this.emit('user-created', user);
        return user;
    }
    async authenticateUser(email, password) {
        // Find user by email
        const user = Array.from(this.users.values())
            .find(u => u.email === email && u.isActive);
        if (!user) {
            throw new Error('Invalid email or password');
        }
        // Check password
        const storedPasswordHash = this.userCredentials.get(user.id);
        if (!storedPasswordHash) {
            throw new Error('Invalid email or password');
        }
        const passwordHash = this.hashPassword(password);
        if (passwordHash !== storedPasswordHash) {
            throw new Error('Invalid email or password');
        }
        // Update last login
        user.lastLoginAt = new Date();
        this.users.set(user.id, user);
        // Create session
        const sessionId = await this.createSession(user.id);
        console.log(`👤 [UserAuth] User authenticated: ${email} (${user.id})`);
        this.emit('user-authenticated', { user, sessionId });
        return { user, sessionId };
    }
    async createSession(userId, options) {
        const sessionId = crypto_1.default.randomBytes(32).toString('base64url');
        const expiresIn = options?.expiresIn || 86400000; // 24 hours default
        const expiresAt = new Date(Date.now() + expiresIn);
        const session = {
            id: sessionId,
            userId,
            expiresAt,
            ipAddress: options?.ipAddress,
            userAgent: options?.userAgent,
            lastAccessAt: new Date()
        };
        this.sessions.set(sessionId, session);
        console.log(`🔑 [UserAuth] Created session for user ${userId}: ${sessionId}`);
        this.emit('session-created', session);
        return sessionId;
    }
    async validateSession(sessionId) {
        const session = this.sessions.get(sessionId);
        if (!session) {
            return null;
        }
        if (session.expiresAt < new Date()) {
            this.sessions.delete(sessionId);
            this.emit('session-expired', session);
            return null;
        }
        const user = this.users.get(session.userId);
        if (!user || !user.isActive) {
            this.sessions.delete(sessionId);
            return null;
        }
        // Update last access time
        session.lastAccessAt = new Date();
        this.sessions.set(sessionId, session);
        return { user, session };
    }
    async revokeSession(sessionId) {
        const session = this.sessions.get(sessionId);
        if (!session) {
            return false;
        }
        this.sessions.delete(sessionId);
        console.log(`🔑 [UserAuth] Revoked session: ${sessionId}`);
        this.emit('session-revoked', session);
        return true;
    }
    async revokeAllUserSessions(userId) {
        let revokedCount = 0;
        for (const [sessionId, session] of this.sessions.entries()) {
            if (session.userId === userId) {
                this.sessions.delete(sessionId);
                revokedCount++;
            }
        }
        if (revokedCount > 0) {
            console.log(`🔑 [UserAuth] Revoked ${revokedCount} sessions for user ${userId}`);
            this.emit('all-sessions-revoked', { userId, count: revokedCount });
        }
        return revokedCount;
    }
    getUserById(userId) {
        return this.users.get(userId);
    }
    getUserByEmail(email) {
        return Array.from(this.users.values())
            .find(user => user.email === email);
    }
    getAllUsers() {
        return Array.from(this.users.values());
    }
    async updateUser(userId, updates) {
        const user = this.users.get(userId);
        if (!user) {
            throw new Error(`User ${userId} not found`);
        }
        const updatedUser = { ...user, ...updates };
        this.users.set(userId, updatedUser);
        console.log(`👤 [UserAuth] Updated user: ${userId}`);
        this.emit('user-updated', updatedUser);
        return updatedUser;
    }
    async updateUserPassword(userId, newPassword) {
        const user = this.users.get(userId);
        if (!user) {
            throw new Error(`User ${userId} not found`);
        }
        const passwordHash = this.hashPassword(newPassword);
        this.userCredentials.set(userId, passwordHash);
        console.log(`🔑 [UserAuth] Updated password for user: ${userId}`);
        this.emit('password-updated', { userId });
        // Revoke all existing sessions for security
        await this.revokeAllUserSessions(userId);
    }
    async deactivateUser(userId) {
        const user = this.users.get(userId);
        if (!user) {
            throw new Error(`User ${userId} not found`);
        }
        user.isActive = false;
        this.users.set(userId, user);
        // Revoke all sessions
        await this.revokeAllUserSessions(userId);
        console.log(`👤 [UserAuth] Deactivated user: ${userId}`);
        this.emit('user-deactivated', user);
        return user;
    }
    hasPermission(user, permission) {
        return user.permissions.includes(permission) || user.permissions.includes('admin:*');
    }
    hasRole(user, role) {
        return user.roles.includes(role) || user.roles.includes('admin');
    }
    hashPassword(password) {
        // Simple password hashing (in production, use bcrypt or similar)
        return crypto_1.default.createHash('sha256')
            .update(password + process.env.PASSWORD_SALT || 'default-salt')
            .digest('hex');
    }
    getRolePermissions(roles) {
        const rolePermissions = {
            'user': ['read:agents', 'execute:tools'],
            'agent-manager': ['read:agents', 'execute:tools', 'create:agents', 'update:agents'],
            'tunnel-manager': ['read:agents', 'execute:tools', 'manage:tunnels'],
            'admin': ['admin:*']
        };
        const permissions = new Set();
        for (const role of roles) {
            const rolePerms = rolePermissions[role] || [];
            rolePerms.forEach(perm => permissions.add(perm));
        }
        return Array.from(permissions);
    }
    cleanupExpiredSessions() {
        let expiredCount = 0;
        const now = new Date();
        for (const [sessionId, session] of this.sessions.entries()) {
            if (session.expiresAt < now) {
                this.sessions.delete(sessionId);
                expiredCount++;
            }
        }
        if (expiredCount > 0) {
            console.log(`🧹 [UserAuth] Cleaned up ${expiredCount} expired sessions`);
        }
    }
    // Statistics and monitoring
    getStats() {
        return {
            totalUsers: this.users.size,
            activeUsers: Array.from(this.users.values()).filter(u => u.isActive).length,
            activeSessions: this.sessions.size,
            usersByRole: this.getUsersByRole(),
            recentLogins: this.getRecentLogins()
        };
    }
    getUsersByRole() {
        const counts = {};
        for (const user of this.users.values()) {
            for (const role of user.roles) {
                counts[role] = (counts[role] || 0) + 1;
            }
        }
        return counts;
    }
    getRecentLogins() {
        return Array.from(this.users.values())
            .filter(user => user.lastLoginAt)
            .sort((a, b) => (b.lastLoginAt?.getTime() || 0) - (a.lastLoginAt?.getTime() || 0))
            .slice(0, 10)
            .map(user => ({
            userId: user.id,
            email: user.email,
            lastLoginAt: user.lastLoginAt
        }));
    }
}
exports.UserAuthService = UserAuthService;
