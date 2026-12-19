const mongoose = require('mongoose');

const READY_STATE_LABELS = {
  0: 'disconnected',
  1: 'connected',
  2: 'connecting',
  3: 'disconnecting'
};

let listenersAttached = false;

const sanitizeDbError = (err) => {
  const raw = String(err?.message || 'Database connection error');
  return raw.replace(/mongodb(?:\+srv)?:\/\/[^\s/]+/gi, 'mongodb://[redacted]');
};

const attachDatabaseEventListeners = () => {
  if (listenersAttached) return;
  listenersAttached = true;

  mongoose.connection.on('error', (err) => {
    console.error(`[MongoDB Error]: ${sanitizeDbError(err)}`);
  });

  mongoose.connection.on('disconnected', () => {
    console.warn('[MongoDB Disconnected]: Connection lost; waiting for driver reconnect.');
  });

  mongoose.connection.on('reconnected', () => {
    console.log('[MongoDB Reconnected]: Connection restored.');
  });
};

const checkDatabaseReadiness = async ({ pingTimeoutMs = 2000 } = {}) => {
  const readyState = mongoose.connection.readyState;
  const status = READY_STATE_LABELS[readyState] || 'unknown';

  if (readyState !== 1 || !mongoose.connection.db) {
    return { ready: false, status };
  }

  let timer = null;
  try {
    await Promise.race([
      mongoose.connection.db.admin().ping(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Database readiness ping timed out')), pingTimeoutMs);
        if (typeof timer.unref === 'function') timer.unref();
      })
    ]);
    return { ready: true, status: 'connected' };
  } catch {
    return { ready: false, status: 'unavailable' };
  } finally {
    if (timer) clearTimeout(timer);
  }
};

const connectDB = async () => {
  try {
    attachDatabaseEventListeners();
    const conn = await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/matrimony_saas', {
      serverSelectionTimeoutMS: Math.max(2000, Number(process.env.DB_SERVER_SELECTION_TIMEOUT_MS) || 5000),
      socketTimeoutMS: Math.max(5000, Number(process.env.DB_SOCKET_TIMEOUT_MS) || 45000)
    });
    console.log(`[MongoDB Connected]: ${conn.connection.host}`);
    return conn;
  } catch (error) {
    console.error(`[MongoDB Connection Error]: ${sanitizeDbError(error)}`);
    process.exit(1);
  }
};

connectDB.attachDatabaseEventListeners = attachDatabaseEventListeners;
connectDB.checkDatabaseReadiness = checkDatabaseReadiness;

module.exports = connectDB;
