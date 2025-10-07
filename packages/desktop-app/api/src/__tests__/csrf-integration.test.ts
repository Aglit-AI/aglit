import express from 'express';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import { setupCSRFMiddleware, csrfMiddleware } from '../middleware/csrf-middleware';

describe('CSRF Integration Tests', () => {
  let app: express.Application;

  beforeEach(() => {
    app = express();
    app.use(express.json());
    app.use(express.urlencoded({ extended: true }));
    app.use(cookieParser());

    // Setup CSRF middleware
    setupCSRFMiddleware(app);

    // Test routes
    app.get('/test', (req, res) => {
      res.json({ message: 'GET request successful' });
    });

    app.post('/test', csrfMiddleware, (req, res) => {
      res.json({ message: 'POST request successful' });
    });

    app.put('/test', csrfMiddleware, (req, res) => {
      res.json({ message: 'PUT request successful' });
    });

    app.delete('/test', csrfMiddleware, (req, res) => {
      res.json({ message: 'DELETE request successful' });
    });

    // Health check (should be exempt)
    app.get('/health', (req, res) => {
      res.json({ status: 'ok' });
    });

    // Test route without CSRF (should work for safe methods)
    app.get('/unprotected', (req, res) => {
      res.json({ message: 'Unprotected route' });
    });
  });

  describe('CSRF Token Generation', () => {
    it('should provide CSRF token endpoint', async () => {
      const response = await request(app)
        .get('/csrf-token')
        .expect(200);

      expect(response.body).toHaveProperty('token');
      expect(response.body).toHaveProperty('headerName');
      expect(response.body).toHaveProperty('cookieName');
      expect(typeof response.body.token).toBe('string');
      expect(response.body.token.length).toBeGreaterThan(0);
    });

    it('should set CSRF cookie when requesting token', async () => {
      const response = await request(app)
        .get('/csrf-token')
        .expect(200);

      expect(response.headers['set-cookie']).toBeDefined();
      const cookieHeader = response.headers['set-cookie'][0];
      expect(cookieHeader).toMatch(/_csrf=/);
    });
  });

  describe('Safe HTTP Methods (No CSRF Required)', () => {
    it('should allow GET requests without CSRF token', async () => {
      await request(app)
        .get('/test')
        .expect(200)
        .expect({ message: 'GET request successful' });
    });

    it('should allow GET requests to unprotected routes', async () => {
      await request(app)
        .get('/unprotected')
        .expect(200)
        .expect({ message: 'Unprotected route' });
    });

    it('should allow access to health check without CSRF', async () => {
      await request(app)
        .get('/health')
        .expect(200)
        .expect({ status: 'ok' });
    });
  });

  describe('State-Changing Methods (CSRF Required)', () => {
    it('should reject POST requests without CSRF token', async () => {
      await request(app)
        .post('/test')
        .send({ data: 'test' })
        .expect(403)
        .expect((res) => {
          expect(res.body.error).toMatch(/CSRF token missing/i);
          expect(res.body.code).toBe('CSRF_TOKEN_MISSING');
        });
    });

    it('should reject PUT requests without CSRF token', async () => {
      await request(app)
        .put('/test')
        .send({ data: 'test' })
        .expect(403)
        .expect((res) => {
          expect(res.body.error).toMatch(/CSRF token missing/i);
        });
    });

    it('should reject DELETE requests without CSRF token', async () => {
      await request(app)
        .delete('/test')
        .expect(403)
        .expect((res) => {
          expect(res.body.error).toMatch(/CSRF token missing/i);
        });
    });

    it('should reject requests with invalid CSRF token', async () => {
      await request(app)
        .post('/test')
        .set('x-csrf-token', 'invalid-token')
        .send({ data: 'test' })
        .expect(403)
        .expect((res) => {
          expect(res.body.error).toMatch(/CSRF token invalid/i);
          expect(res.body.code).toBe('CSRF_TOKEN_INVALID');
        });
    });
  });

  describe('Valid CSRF Token Requests', () => {
    it('should accept POST requests with valid CSRF token in header', async () => {
      // First get a token
      const tokenResponse = await request(app).get('/csrf-token');
      const csrfToken = tokenResponse.body.token;

      // Then use it in a POST request
      await request(app)
        .post('/test')
        .set('x-csrf-token', csrfToken)
        .send({ data: 'test' })
        .expect(200)
        .expect({ message: 'POST request successful' });
    });

    it('should accept PUT requests with valid CSRF token in body', async () => {
      // Get token
      const tokenResponse = await request(app).get('/csrf-token');
      const csrfToken = tokenResponse.body.token;

      // Use token in body
      await request(app)
        .put('/test')
        .send({ _csrf: csrfToken, data: 'test' })
        .expect(200)
        .expect({ message: 'PUT request successful' });
    });

    it('should accept DELETE requests with valid CSRF token in query', async () => {
      // Get token
      const tokenResponse = await request(app).get('/csrf-token');
      const csrfToken = tokenResponse.body.token;

      // Use token in query
      await request(app)
        .delete(`/test?_csrf=${csrfToken}`)
        .expect(200)
        .expect({ message: 'DELETE request successful' });
    });
  });

  describe('Cookie-Based CSRF Protection', () => {
    it('should work with cookie-based tokens', async () => {
      const agent = request.agent(app);

      // Get token and cookie
      const tokenResponse = await agent.get('/csrf-token');
      const csrfToken = tokenResponse.body.token;

      // Use the same agent to maintain cookies and send token in header
      await agent
        .post('/test')
        .set('x-csrf-token', csrfToken)
        .send({ data: 'test' })
        .expect(200);
    });
  });

  describe('Error Handling', () => {
    it('should return proper error structure for missing token', async () => {
      const response = await request(app)
        .post('/test')
        .send({ data: 'test' })
        .expect(403);

      expect(response.body).toEqual({
        error: 'CSRF token missing',
        message: 'CSRF token is required for this request',
        code: 'CSRF_TOKEN_MISSING'
      });
    });

    it('should return proper error structure for invalid token', async () => {
      const response = await request(app)
        .post('/test')
        .set('x-csrf-token', 'definitely-invalid')
        .send({ data: 'test' })
        .expect(403);

      expect(response.body).toEqual({
        error: 'CSRF token invalid',
        message: 'Invalid or expired CSRF token',
        code: 'CSRF_TOKEN_INVALID'
      });
    });
  });

  describe('Configuration Validation', () => {
    it('should have proper CSRF configuration', async () => {
      const response = await request(app).get('/csrf-token');

      expect(response.body.headerName).toBe('x-csrf-token');
      expect(response.body.cookieName).toBe('_csrf');
    });
  });
});