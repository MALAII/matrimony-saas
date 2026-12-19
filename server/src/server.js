require('dotenv').config();
const path = require('path');
const http = require('http');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const jwt = require('jsonwebtoken');
const { Server } = require('socket.io');

const connectDB = require('./config/db');
const tenantRoutes = require('./routes/tenantRoutes');
const authRoutes = require('./routes/authRoutes');
const userRoutes = require('./routes/userRoutes');
const interestRoutes = require('./routes/interestRoutes');
const messageRoutes = require('./routes/messageRoutes');
const notificationRoutes = require('./routes/notificationRoutes');
const superAdminRoutes = require('./routes/superAdminRoutes');
const webhookRoutes = require('./routes/webhookRoutes');
const fileRoutes = require('./routes/fileRoutes');
const { createHealthRouter } = require('./routes/healthRoutes');
const Tenant = require('./models/Tenant');
const User = require('./models/User');
const Message = require('./models/Message');
const { buildConversationId, hasAcceptedConnection } = require('./controllers/messageController');
const { assertTenantAvailable } = require('./middlewares/tenantResolver');
const { disconnectUserSockets } = require('./utils/socketSession');
const { handleControllerError, isValidObjectId } = require('./utils/inputValidation');
const { startScheduler, stopScheduler } = require('./jobs/scheduler');
const { isSmtpConfigured, verifyEmailConnection } = require('./utils/mailer');
const {
  assertProductionSecurityConfig,
  createCorsOptions,
  createSocketCorsOptions,
  getJwtSecret
} = require('./config/securityConfig');

// Validate required security secrets and CORS rules before binding network or database listeners
const securityConfigSummary = assertProductionSecurityConfig();
console.log(
  `[Security Config]: mode=${securityConfigSummary.mode}, explicitCorsOrigins=${securityConfigSummary.explicitOriginsCount}`
);

const app = express();
const server = http.createServer(app);

// Connect to MongoDB and start scheduled maintenance jobs
connectDB().then(() => {
  startScheduler({ io: app.get('io') });
  if (isSmtpConfigured() || process.env.NODE_ENV === 'production') {
    verifyEmailConnection().then((status) => {
      if (!status.ok) {
        console.warn(`[Startup Email Check]: Transport not ready (${status.code}).`);
      } else if (status.verified) {
        console.log('[Startup Email Check]: SMTP transport connection verified.');
      }
    });
  }
});

// Global Middleware
app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' }
}));
app.use(cors(createCorsOptions()));
app.use(express.json({
  limit: '10mb',
  verify: (req, res, buf) => {
    req.rawBody = buf;
  }
}));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(morgan('dev'));
app.use('/uploads', fileRoutes);
app.use('/api/files', fileRoutes);

// Liveness & Readiness probe endpoints (/health/live, /health/ready, /health)
app.use(createHealthRouter());

// API Routes
app.use('/api/tenants', tenantRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/interests', interestRoutes);
app.use('/api/messages', messageRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/super-admin', superAdminRoutes);
app.use('/api/webhooks', webhookRoutes);

// 404 Handler
app.use((req, res) => {
  res.status(404).json({ success: false, message: `Route not found: ${req.originalUrl}` });
});

// Error handling middleware
app.use((err, req, res, next) => {
  if (err?.type === 'entity.too.large' || err?.status === 413) {
    return res.status(413).json({
      success: false,
      code: 'PAYLOAD_TOO_LARGE',
      message: 'Request payload too large.'
    });
  }
  return handleControllerError(res, err, 'GlobalExpress');
});

// Socket.io for Realtime Chat & Live Notifications
const io = new Server(server, {
  cors: createSocketCorsOptions()
});

app.set('io', io);

// Authenticate every Socket.io connection using the member's JWT and verify active tenant context
io.use(async (socket, next) => {
  try {
    const token = socket.handshake.auth?.token;
    if (!token) {
      return next(new Error('Authentication required'));
    }

    const decoded = jwt.verify(token, getJwtSecret());
    if (!decoded.id || decoded.role === 'super_admin') {
      return next(new Error('Tenant user authentication required'));
    }

    const user = await User.findById(decoded.id).select('_id tenantId role status');
    if (!user || user.status !== 'active') {
      return next(new Error('User not active'));
    }

    if (decoded.tenantId && String(decoded.tenantId) !== String(user.tenantId)) {
      return next(new Error('Token tenant mismatch'));
    }

    const tenant = await Tenant.findById(user.tenantId).select('_id subdomain customDomain isActive saasSubscription');
    const tenantCheck = assertTenantAvailable(tenant, { allowExpired: false, allowGrace: true });
    if (!tenantCheck.ok) {
      return next(new Error(tenantCheck.message));
    }

    // Reject if optional client-provided Socket tenant headers/auth hints contradict user's tenant
    const hintedId = String(socket.handshake.headers['x-tenant-id'] || '').trim();
    if (hintedId && hintedId !== String(tenant._id)) {
      return next(new Error('Cross-tenant socket access violation'));
    }

    const hintedKey = String(
      socket.handshake.headers['x-tenant-subdomain'] || socket.handshake.auth?.subdomain || ''
    )
      .toLowerCase()
      .trim()
      .replace(/^www\./, '');
    if (hintedKey) {
      const matchesSub = hintedKey === String(tenant.subdomain || '').toLowerCase();
      const matchesDomain = Boolean(tenant.customDomain && hintedKey === String(tenant.customDomain).toLowerCase());
      if (!matchesSub && !matchesDomain) {
        return next(new Error('Cross-tenant socket access violation'));
      }
    }

    socket.userId = String(user._id);
    socket.tenantId = String(tenant._id);
    next();
  } catch {
    next(new Error('Invalid token'));
  }
});

io.on('connection', (socket) => {
  const userRoom = `tenant_${socket.tenantId}_user_${socket.userId}`;
  socket.join(userRoom);
  console.log(`[Socket Connected]: ${socket.id} joined ${userRoom}`);

  // Handle 1-on-1 private messaging strictly between mutually accepted connections
  socket.on('send_message', async (data, ack) => {
    try {
      const { receiverId, content, messageType } = data || {};
      const cleanContent = typeof content === 'string' ? content.trim() : '';
      if (!isValidObjectId(String(receiverId || '')) || !cleanContent || cleanContent.length > 2000) {
        if (typeof ack === 'function') {
          ack({ success: false, message: 'Valid recipient ID and message content (1-2000 chars) are required.' });
        }
        return;
      }

      const [activeTenant, sender, receiver] = await Promise.all([
        Tenant.findById(socket.tenantId).select('isActive saasSubscription'),
        User.findById(socket.userId).select('status tenantId blockedProfiles'),
        User.findOne({ _id: receiverId, tenantId: socket.tenantId }).select('status blockedProfiles')
      ]);

      const tenantCheck = assertTenantAvailable(activeTenant, { allowExpired: false, allowGrace: true });
      if (!tenantCheck.ok) {
        if (typeof ack === 'function') {
          ack({ success: false, code: tenantCheck.code, message: tenantCheck.message });
        }
        socket.emit('session_revoked', { code: tenantCheck.code, message: tenantCheck.message });
        socket.disconnect(true);
        return;
      }

      if (!sender || sender.status !== 'active' || String(sender.tenantId) !== String(socket.tenantId)) {
        if (typeof ack === 'function') {
          ack({ success: false, message: 'Your account is suspended or inactive.' });
        }
        socket.emit('session_revoked', { message: 'Your account is suspended or inactive.' });
        socket.disconnect(true);
        return;
      }

      if (!receiver || receiver.status !== 'active') {
        await disconnectUserSockets(io, socket.tenantId, receiverId, 'Your account is suspended or inactive.');
        if (typeof ack === 'function') {
          ack({ success: false, message: 'Recipient account is not active.' });
        }
        return;
      }

      const senderBlocked = (sender.blockedProfiles || []).some((id) => String(id) === String(receiverId));
      const receiverBlocked = (receiver.blockedProfiles || []).some((id) => String(id) === String(socket.userId));
      if (senderBlocked || receiverBlocked) {
        if (typeof ack === 'function') {
          ack({ success: false, message: 'Unable to send message to this profile.' });
        }
        return;
      }

      const allowed = await hasAcceptedConnection(socket.tenantId, socket.userId, receiverId);
      if (!allowed) {
        if (typeof ack === 'function') {
          ack({ success: false, message: 'You can only chat with mutually accepted matches.' });
        }
        return;
      }

      const conversationId = buildConversationId(socket.userId, receiverId);

      const savedMsg = await Message.create({
        tenantId: socket.tenantId,
        conversationId,
        senderId: socket.userId,
        receiverId,
        content: cleanContent,
        messageType: messageType || 'text'
      });

      // Emit to receiver's room and confirm to sender
      const receiverRoom = `tenant_${socket.tenantId}_user_${receiverId}`;
      io.to(receiverRoom).emit('new_message', savedMsg);
      io.to(userRoom).emit('message_sent', savedMsg);

      if (typeof ack === 'function') {
        ack({ success: true, message: savedMsg });
      }
    } catch (err) {
      console.error('[Socket Message Error]:', err);
      if (typeof ack === 'function') ack({ success: false, message: err.message });
    }
  });

  const handleTypingIndicator = async (receiverId, isTyping) => {
    try {
      if (!isValidObjectId(String(receiverId || ''))) return;
      const [activeTenant, sender, receiver] = await Promise.all([
        Tenant.findById(socket.tenantId).select('isActive saasSubscription'),
        User.findById(socket.userId).select('status tenantId'),
        User.findOne({ _id: receiverId, tenantId: socket.tenantId }).select('status')
      ]);

      const tenantCheck = assertTenantAvailable(activeTenant, { allowExpired: false, allowGrace: true });
      if (!tenantCheck.ok) {
        socket.emit('session_revoked', { code: tenantCheck.code, message: tenantCheck.message });
        socket.disconnect(true);
        return;
      }

      if (!sender || sender.status !== 'active' || String(sender.tenantId) !== String(socket.tenantId)) {
        socket.emit('session_revoked', { message: 'Your account is suspended or inactive.' });
        socket.disconnect(true);
        return;
      }

      if (!receiver || receiver.status !== 'active') return;

      io.to(`tenant_${socket.tenantId}_user_${receiverId}`).emit('partner_typing', {
        senderId: socket.userId,
        isTyping
      });
    } catch {
      // Ignore typing check errors
    }
  };

  socket.on('typing', ({ receiverId }) => handleTypingIndicator(receiverId, true));
  socket.on('stop_typing', ({ receiverId }) => handleTypingIndicator(receiverId, false));

  socket.on('disconnect', () => {
    console.log(`[Socket Disconnected]: ${socket.id}`);
  });
});

const mongoose = require('mongoose');

const PORT = process.env.PORT || 5000;
server.listen(PORT, () => {
  console.log(`=======================================================`);
  console.log(` Matrimony Multi-Tenant SaaS Server Running on Port ${PORT}`);
  console.log(` Liveness:  http://localhost:${PORT}/health/live`);
  console.log(` Readiness: http://localhost:${PORT}/health/ready`);
  console.log(`=======================================================`);
});

const shutdownGracefully = () => {
  stopScheduler();
  const forceExitTimer = setTimeout(() => process.exit(0), 5000);
  if (typeof forceExitTimer.unref === 'function') forceExitTimer.unref();

  server.close(() => {
    mongoose.connection
      .close()
      .catch(() => {})
      .finally(() => {
        clearTimeout(forceExitTimer);
        process.exit(0);
      });
  });
};

process.on('SIGINT', shutdownGracefully);
process.on('SIGTERM', shutdownGracefully);
