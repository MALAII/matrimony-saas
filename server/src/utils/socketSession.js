/**
 * Immediately revoke and disconnect all active Socket.io sessions for a tenant user.
 */
const disconnectUserSockets = async (
  io,
  tenantId,
  userId,
  reason = 'Your account is suspended or no longer active.'
) => {
  if (!io || !tenantId || !userId) return;
  const room = `tenant_${tenantId}_user_${userId}`;
  try {
    const sockets = await io.in(room).fetchSockets();
    for (const sock of sockets) {
      sock.emit('session_revoked', { message: reason });
      sock.disconnect(true);
    }
  } catch (err) {
    console.error('[Socket Disconnect Error]:', err.message);
  }
};

/**
 * Immediately revoke and disconnect all active Socket.io sessions for a suspended/canceled tenant.
 */
const disconnectTenantSockets = async (
  io,
  tenantId,
  reason = 'This matrimony portal is suspended or unavailable.'
) => {
  if (!io || !tenantId) return;
  try {
    const sockets = await io.fetchSockets();
    const targetTenantId = String(tenantId);
    for (const sock of sockets) {
      if (String(sock.tenantId) === targetTenantId) {
        sock.emit('session_revoked', { message: reason });
        sock.disconnect(true);
      }
    }
  } catch (err) {
    console.error('[Tenant Socket Disconnect Error]:', err.message);
  }
};

module.exports = {
  disconnectUserSockets,
  disconnectTenantSockets
};
