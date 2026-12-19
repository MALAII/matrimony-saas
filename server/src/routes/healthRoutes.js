const express = require('express');
const { checkDatabaseReadiness } = require('../config/db');

const SERVICE_NAME = 'Multi-Tenant Matrimony SaaS API';

/**
 * Create liveness and readiness probe router.
 * Accepts optional dependency injection for deterministic unit testing.
 */
const createHealthRouter = ({ checkDb = checkDatabaseReadiness } = {}) => {
  const router = express.Router();

  // Liveness: confirms Node.js HTTP process is responsive (independent of downstream dependencies)
  router.get('/health/live', (req, res) => {
    return res.status(200).json({
      success: true,
      status: 'live',
      check: 'liveness',
      service: SERVICE_NAME,
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString()
    });
  });

  // Readiness: verifies MongoDB connection + ping before reporting ready to serve traffic
  const handleReadiness = async (req, res) => {
    try {
      const dbHealth = await checkDb();
      const timestamp = new Date().toISOString();

      if (!dbHealth || !dbHealth.ready) {
        return res.status(503).json({
          success: false,
          status: 'not_ready',
          check: 'readiness',
          service: SERVICE_NAME,
          checks: {
            database: dbHealth?.status || 'unavailable'
          },
          timestamp
        });
      }

      return res.status(200).json({
        success: true,
        status: req.path === '/health' ? 'online' : 'ready',
        check: 'readiness',
        service: SERVICE_NAME,
        checks: {
          database: dbHealth.status || 'connected'
        },
        timestamp
      });
    } catch {
      return res.status(503).json({
        success: false,
        status: 'not_ready',
        check: 'readiness',
        service: SERVICE_NAME,
        checks: {
          database: 'unavailable'
        },
        timestamp: new Date().toISOString()
      });
    }
  };

  router.get('/health/ready', handleReadiness);
  router.get('/health', handleReadiness);

  return router;
};

module.exports = {
  createHealthRouter
};
