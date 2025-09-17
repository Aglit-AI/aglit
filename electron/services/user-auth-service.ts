import crypto from 'crypto';
import EventEmitter from 'events';

export interface User {
  id: string;
  email: string;
  name: string;
  isActive: boolean;
  createdAt: Date;
  lastLoginAt?: Date;
  roles: string[];
  permissions: string[];
}

export interface UserSession {
  id: string;
  userId: string;
  expiresAt: Date;
  ipAddress?: string;
  userAgent?: string;
  lastAccessAt: Date;
}

export interface CreateUserRequest {
  email: string;
  name: string;
  password?: string;
  roles?: string[];
}

export class UserAuthService extends EventEmitter {
  private users: Map<string, User> = new Map();
  private sessions: Map<string, UserSession> = new Map();
  private userCredentials: Map<string, string> = new Map(); // userId -> hashedPassword

  constructor() {
    super();
    this.initializeDefaultUser();

    // Clean up expired sessions every hour
    setInterval(() => this.cleanupExpiredSessions(), 3600000);
  }

  private initializeDefaultUser() {
    // Create default user for development/testing
    const defaultUser: User = {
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

  async createUser(request: CreateUserRequest): Promise<User> {
    // Check if user already exists
    const existingUser = Array.from(this.users.values())
      .find(user => user.email === request.email);

    if (existingUser) {
      throw new Error(`User with email ${request.email} already exists`);
    }

    const userId = `user_${Date.now()}_${crypto.randomBytes(8).toString('hex')}`;

    const user: User = {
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

  async authenticateUser(email: string, password: string): Promise<{ user: User; sessionId: string }> {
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

  async createSession(userId: string, options?: {
    ipAddress?: string;
    userAgent?: string;
    expiresIn?: number;
  }): Promise<string> {
    const sessionId = crypto.randomBytes(32).toString('base64url');
    const expiresIn = options?.expiresIn || 86400000; // 24 hours default
    const expiresAt = new Date(Date.now() + expiresIn);

    const session: UserSession = {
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

  async validateSession(sessionId: string): Promise<{ user: User; session: UserSession } | null> {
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

  async revokeSession(sessionId: string): Promise<boolean> {
    const session = this.sessions.get(sessionId);

    if (!session) {
      return false;
    }

    this.sessions.delete(sessionId);

    console.log(`🔑 [UserAuth] Revoked session: ${sessionId}`);
    this.emit('session-revoked', session);

    return true;
  }

  async revokeAllUserSessions(userId: string): Promise<number> {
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

  getUserById(userId: string): User | undefined {
    return this.users.get(userId);
  }

  getUserByEmail(email: string): User | undefined {
    return Array.from(this.users.values())
      .find(user => user.email === email);
  }

  getAllUsers(): User[] {
    return Array.from(this.users.values());
  }

  async updateUser(userId: string, updates: Partial<User>): Promise<User> {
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

  async updateUserPassword(userId: string, newPassword: string): Promise<void> {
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

  async deactivateUser(userId: string): Promise<User> {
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

  hasPermission(user: User, permission: string): boolean {
    return user.permissions.includes(permission) || user.permissions.includes('admin:*');
  }

  hasRole(user: User, role: string): boolean {
    return user.roles.includes(role) || user.roles.includes('admin');
  }

  private hashPassword(password: string): string {
    // Simple password hashing (in production, use bcrypt or similar)
    return crypto.createHash('sha256')
      .update(password + process.env.PASSWORD_SALT || 'default-salt')
      .digest('hex');
  }

  private getRolePermissions(roles: string[]): string[] {
    const rolePermissions: Record<string, string[]> = {
      'user': ['read:agents', 'execute:tools'],
      'agent-manager': ['read:agents', 'execute:tools', 'create:agents', 'update:agents'],
      'tunnel-manager': ['read:agents', 'execute:tools', 'manage:tunnels'],
      'admin': ['admin:*']
    };

    const permissions = new Set<string>();

    for (const role of roles) {
      const rolePerms = rolePermissions[role] || [];
      rolePerms.forEach(perm => permissions.add(perm));
    }

    return Array.from(permissions);
  }

  private cleanupExpiredSessions(): void {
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

  private getUsersByRole(): Record<string, number> {
    const counts: Record<string, number> = {};

    for (const user of this.users.values()) {
      for (const role of user.roles) {
        counts[role] = (counts[role] || 0) + 1;
      }
    }

    return counts;
  }

  private getRecentLogins(): Array<{ userId: string; email: string; lastLoginAt: Date }> {
    return Array.from(this.users.values())
      .filter(user => user.lastLoginAt)
      .sort((a, b) => (b.lastLoginAt?.getTime() || 0) - (a.lastLoginAt?.getTime() || 0))
      .slice(0, 10)
      .map(user => ({
        userId: user.id,
        email: user.email,
        lastLoginAt: user.lastLoginAt!
      }));
  }
}