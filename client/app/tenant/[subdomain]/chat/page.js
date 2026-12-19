'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { io } from 'socket.io-client';
import {
  MessageCircle,
  Send,
  Lock,
  Search,
  CheckCheck,
  Wifi,
  WifiOff,
  MapPin,
  Briefcase
} from 'lucide-react';
import TenantHeader from '../../../../components/TenantHeader';
import PortalUnavailable from '../../../../components/PortalUnavailable';
import MediaImage from '../../../../components/MediaImage';
import { API_ORIGIN, apiRequest, calculateAge, getAuthSession } from '../../../../lib/api';

export default function TenantChatPage({ params, searchParams }) {
  const { subdomain } = params;
  const initialPartnerId = searchParams?.partnerId || null;

  const [tenant, setTenant] = useState(null);
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [conversations, setConversations] = useState([]);
  const [selectedPartnerId, setSelectedPartnerId] = useState(initialPartnerId);
  const [messages, setMessages] = useState([]);
  const [msgsLoading, setMsgsLoading] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState(null);
  const [socketConnected, setSocketConnected] = useState(false);
  const [partnerTyping, setPartnerTyping] = useState(false);
  const [portalError, setPortalError] = useState(null);
  const [authTrigger, setAuthTrigger] = useState({ open: false, mode: 'login', seq: 0 });

  const socketRef = useRef(null);
  const messagesEndRef = useRef(null);
  const selectedPartnerRef = useRef(selectedPartnerId);
  const typingTimeoutRef = useRef(null);

  useEffect(() => {
    selectedPartnerRef.current = selectedPartnerId;
    setPartnerTyping(false);
  }, [selectedPartnerId]);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages, partnerTyping]);

  const loadUserAndConversations = useCallback(async () => {
    try {
      const tenantData = await apiRequest(`/api/tenants/config/${subdomain}`);
      setTenant(tenantData.tenant);
      setPortalError(null);

      const { token } = getAuthSession(subdomain);
      if (!token) {
        setUser(null);
        setConversations([]);
        return;
      }

      const [meData, convData] = await Promise.all([
        apiRequest('/api/auth/me', { subdomain, token }),
        apiRequest('/api/messages/conversations', { subdomain, token })
      ]);

      setUser(meData.user);
      const convList = convData.conversations || [];
      setConversations(convList);

      if (!selectedPartnerRef.current && convList.length > 0) {
        setSelectedPartnerId(convList[0].partner._id);
      }
    } catch (err) {
      if (
        err.status === 404 ||
        ['SUBSCRIPTION_EXPIRED', 'TENANT_SUSPENDED', 'SUBSCRIPTION_CANCELED'].includes(err.code)
      ) {
        setPortalError(err);
      } else if (err.status === 401) {
        setUser(null);
      } else {
        setErrorMsg(err.message);
      }
    } finally {
      setLoading(false);
    }
  }, [subdomain]);

  useEffect(() => {
    loadUserAndConversations();
  }, [loadUserAndConversations]);

  // Load message history when active partner changes
  useEffect(() => {
    if (!user || !selectedPartnerId) {
      setMessages([]);
      return;
    }

    let cancelled = false;
    setMsgsLoading(true);
    setErrorMsg(null);

    apiRequest(`/api/messages/${selectedPartnerId}`, { subdomain })
      .then((data) => {
        if (!cancelled) {
          setMessages(data.messages || []);
          setConversations((prev) =>
            prev.map((c) => (c.partner._id === selectedPartnerId ? { ...c, unreadCount: 0 } : c))
          );
        }
      })
      .catch((err) => {
        if (!cancelled) setErrorMsg(err.message);
      })
      .finally(() => {
        if (!cancelled) setMsgsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [subdomain, user, selectedPartnerId]);

  // Socket.io connection lifecycle
  useEffect(() => {
    if (!user) return;
    const { token } = getAuthSession(subdomain);
    if (!token) return;

    const socket = io(API_ORIGIN, {
      auth: { token },
      transports: ['websocket', 'polling']
    });
    socketRef.current = socket;

    socket.on('connect', () => setSocketConnected(true));
    socket.on('disconnect', () => setSocketConnected(false));

    const handleIncomingOrSent = (msg) => {
      const currentUserId = String(user._id);
      const partnerId = String(msg.senderId) === currentUserId ? String(msg.receiverId) : String(msg.senderId);
      const isCurrentChat = selectedPartnerRef.current === partnerId;

      if (isCurrentChat) {
        setMessages((prev) => (prev.some((m) => m._id === msg._id) ? prev : [...prev, msg]));
      }

      setConversations((prev) => {
        const updated = prev.map((c) => {
          if (c.partner._id !== partnerId) return c;
          const incUnread = String(msg.senderId) !== currentUserId && !isCurrentChat ? 1 : 0;
          return {
            ...c,
            lastMessage: msg,
            unreadCount: (c.unreadCount || 0) + incUnread,
            sortTime: msg.createdAt
          };
        });
        return [...updated].sort((a, b) => new Date(b.sortTime) - new Date(a.sortTime));
      });
    };

    socket.on('new_message', handleIncomingOrSent);
    socket.on('message_sent', handleIncomingOrSent);

    socket.on('partner_typing', ({ senderId, isTyping }) => {
      if (selectedPartnerRef.current === String(senderId)) {
        setPartnerTyping(Boolean(isTyping));
      }
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
      setSocketConnected(false);
    };
  }, [subdomain, user]);

  const handleDraftChange = (val) => {
    setDraft(val);
    if (!socketRef.current || !selectedPartnerId) return;

    socketRef.current.emit('typing', { receiverId: selectedPartnerId });
    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = setTimeout(() => {
      socketRef.current?.emit('stop_typing', { receiverId: selectedPartnerId });
    }, 1200);
  };

  const handleSendMessage = async (e) => {
    e.preventDefault();
    const content = draft.trim();
    if (!content || !selectedPartnerId || sending) return;

    setSending(true);
    setErrorMsg(null);
    setDraft('');
    socketRef.current?.emit('stop_typing', { receiverId: selectedPartnerId });

    try {
      if (socketRef.current && socketConnected) {
        await new Promise((resolve, reject) => {
          socketRef.current.emit('send_message', { receiverId: selectedPartnerId, content }, (ack) => {
            if (ack?.success) resolve(ack.message);
            else reject(new Error(ack?.message || 'Failed to send message'));
          });
        });
      } else {
        const res = await apiRequest(`/api/messages/${selectedPartnerId}`, {
          subdomain,
          method: 'POST',
          body: { content }
        });
        const saved = res.message;
        setMessages((prev) => (prev.some((m) => m._id === saved._id) ? prev : [...prev, saved]));
      }
    } catch (err) {
      setErrorMsg(err.message);
      setDraft(content);
    } finally {
      setSending(false);
    }
  };

  const primaryColor = tenant?.branding?.colors?.primary || '#E11D48';
  const activeConversation = conversations.find((c) => c.partner._id === selectedPartnerId) || null;
  const activePartner = activeConversation?.partner || null;

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <div
          className="w-10 h-10 border-4 border-t-transparent rounded-full animate-spin"
          style={{ borderColor: `${primaryColor} transparent transparent transparent` }}
        />
      </div>
    );
  }

  if (portalError || !tenant) {
    return <PortalUnavailable subdomain={subdomain} error={portalError} />;
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-800 flex flex-col">
      <TenantHeader
        subdomain={subdomain}
        tenant={tenant}
        openAuthRequest={authTrigger}
        onAuthChange={() => loadUserAndConversations()}
      />

      <main className="max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 flex-1 flex flex-col">
        {!user ? (
          <div className="max-w-md mx-auto bg-white p-8 rounded-3xl border border-slate-200 shadow-sm text-center mt-10">
            <div
              className="w-14 h-14 rounded-2xl mx-auto flex items-center justify-center text-white mb-4 shadow"
              style={{ backgroundColor: primaryColor }}
            >
              <Lock className="w-7 h-7" />
            </div>
            <h2 className="text-2xl font-bold text-slate-900">Sign In to Chat</h2>
            <p className="text-sm text-slate-600 mt-2">
              Real-time messaging is private and restricted to mutually accepted matrimony matches.
            </p>
            <button
              type="button"
              onClick={() => setAuthTrigger({ open: true, mode: 'login', seq: Date.now() })}
              className="mt-6 w-full py-3 rounded-xl text-white font-bold text-sm shadow"
              style={{ backgroundColor: primaryColor }}
            >
              Sign In
            </button>
          </div>
        ) : conversations.length === 0 ? (
          <div className="max-w-lg mx-auto bg-white p-10 rounded-3xl border border-slate-200 shadow-sm text-center mt-10">
            <MessageCircle className="w-12 h-12 text-slate-300 mx-auto mb-3" />
            <h2 className="text-xl font-bold text-slate-900">No Active Connections to Chat With</h2>
            <p className="text-sm text-slate-500 mt-2">
              Chat unlocks automatically once an interest request is mutually accepted. Accept pending requests in your Dashboard or discover new matches!
            </p>
            <div className="mt-6 flex flex-wrap justify-center gap-3">
              <Link
                href={`/tenant/${subdomain}/dashboard`}
                className="px-5 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-semibold text-sm hover:bg-slate-50"
              >
                Check Dashboard
              </Link>
              <Link
                href={`/tenant/${subdomain}/search`}
                className="px-5 py-2.5 rounded-xl text-white font-semibold text-sm shadow"
                style={{ backgroundColor: primaryColor }}
              >
                Browse Matches
              </Link>
            </div>
          </div>
        ) : (
          <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden grid grid-cols-1 md:grid-cols-3 min-h-[600px] max-h-[78vh]">
            {/* Left Sidebar: Accepted Connections List */}
            <aside className="border-b md:border-b-0 md:border-r border-slate-200 flex flex-col bg-slate-50/50">
              <div className="p-4 border-b border-slate-200 bg-white flex items-center justify-between">
                <h2 className="font-bold text-slate-900 flex items-center space-x-2">
                  <MessageCircle className="w-5 h-5" style={{ color: primaryColor }} />
                  <span>Connected Chats</span>
                </h2>
                <span
                  className={`inline-flex items-center space-x-1 text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                    socketConnected ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'
                  }`}
                >
                  {socketConnected ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
                  <span>{socketConnected ? 'Live' : 'Sync'}</span>
                </span>
              </div>

              <div className="overflow-y-auto divide-y divide-slate-100 flex-1">
                {conversations.map((conv) => {
                  const p = conv.partner;
                  const isActive = p._id === selectedPartnerId;

                  return (
                    <button
                      key={conv.conversationId}
                      type="button"
                      onClick={() => setSelectedPartnerId(p._id)}
                      className={`w-full p-4 text-left flex items-center space-x-3 transition ${
                        isActive ? 'bg-white border-l-4' : 'hover:bg-white/80'
                      }`}
                      style={isActive ? { borderLeftColor: primaryColor } : undefined}
                    >
                      <MediaImage
                        subdomain={subdomain}
                        src={p.photos?.[0]?.url}
                        alt={p.personal?.firstName}
                        className="w-12 h-12 rounded-full object-cover border border-slate-200 shrink-0"
                      />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-sm text-slate-900 truncate">
                            {p.personal?.firstName} {p.personal?.lastName}
                          </span>
                          {conv.unreadCount > 0 && (
                            <span
                              className="px-2 py-0.5 rounded-full text-white text-[10px] font-bold shrink-0"
                              style={{ backgroundColor: primaryColor }}
                            >
                              {conv.unreadCount}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-500 truncate mt-0.5">
                          {conv.lastMessage?.content || `${p.professional?.occupation || 'Connected Match'} • Say hello!`}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </aside>

            {/* Right Panel: Active Thread */}
            <section className="md:col-span-2 flex flex-col bg-white h-full overflow-hidden">
              {!activePartner ? (
                <div className="flex-1 flex flex-col items-center justify-center text-slate-400 p-8">
                  <Search className="w-10 h-10 mb-2" />
                  <p className="text-sm font-medium">Select a connected match to start chatting</p>
                </div>
              ) : (
                <>
                  {/* Chat Partner Top Bar */}
                  <div className="p-4 border-b border-slate-200 flex items-center justify-between gap-3 bg-white">
                    <div className="flex items-center space-x-3 min-w-0">
                      <MediaImage
                        subdomain={subdomain}
                        src={activePartner.photos?.[0]?.url}
                        alt={activePartner.personal?.firstName}
                        className="w-10 h-10 rounded-full object-cover border border-slate-200 shrink-0"
                      />
                      <div className="min-w-0">
                        <h3 className="font-bold text-slate-900 truncate">
                          {activePartner.personal?.firstName} {activePartner.personal?.lastName}
                        </h3>
                        <p className="text-xs text-slate-500 truncate flex items-center space-x-2">
                          <span>{calculateAge(activePartner.personal?.dob)} yrs</span>
                          <span>•</span>
                          <span className="inline-flex items-center space-x-1">
                            <Briefcase className="w-3 h-3" />
                            <span>{activePartner.professional?.occupation || 'Member'}</span>
                          </span>
                          <span>•</span>
                          <span className="inline-flex items-center space-x-1">
                            <MapPin className="w-3 h-3" />
                            <span>{activePartner.location?.city || 'India'}</span>
                          </span>
                        </p>
                      </div>
                    </div>

                    <Link
                      href={`/tenant/${subdomain}/profile/${activePartner._id}`}
                      className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 shrink-0"
                    >
                      View Biodata
                    </Link>
                  </div>

                  {/* Messages Scroll Area */}
                  <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-3 bg-slate-50/70">
                    {msgsLoading ? (
                      <div className="text-center text-xs text-slate-400 py-10">Loading conversation...</div>
                    ) : messages.length === 0 ? (
                      <div className="text-center py-12 text-slate-400 text-sm">
                        You and <strong className="text-slate-600">{activePartner.personal?.firstName}</strong> are connected! Send a warm message to begin.
                      </div>
                    ) : (
                      messages.map((msg) => {
                        const isMine = String(msg.senderId) === String(user._id);
                        return (
                          <div key={msg._id} className={`flex ${isMine ? 'justify-end' : 'justify-start'}`}>
                            <div
                              className={`max-w-[78%] px-4 py-2.5 rounded-2xl text-sm shadow-sm ${
                                isMine ? 'text-white rounded-br-sm' : 'bg-white border border-slate-200 text-slate-800 rounded-bl-sm'
                              }`}
                              style={isMine ? { backgroundColor: primaryColor } : undefined}
                            >
                              <p className="whitespace-pre-wrap break-words">{msg.content}</p>
                              <div
                                className={`mt-1 flex items-center justify-end space-x-1 text-[10px] ${
                                  isMine ? 'text-white/80' : 'text-slate-400'
                                }`}
                              >
                                <span>
                                  {new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                </span>
                                {isMine && <CheckCheck className="w-3 h-3" />}
                              </div>
                            </div>
                          </div>
                        );
                      })
                    )}

                    {partnerTyping && (
                      <div className="flex justify-start">
                        <div className="px-4 py-2 rounded-2xl bg-white border border-slate-200 text-xs text-slate-500 italic">
                          {activePartner.personal?.firstName} is typing...
                        </div>
                      </div>
                    )}
                    <div ref={messagesEndRef} />
                  </div>

                  {errorMsg && (
                    <div className="px-4 py-2 bg-rose-50 text-rose-700 text-xs border-t border-rose-200">
                      {errorMsg}
                    </div>
                  )}

                  {/* Message Input Composer */}
                  <form onSubmit={handleSendMessage} className="p-4 border-t border-slate-200 bg-white flex items-center space-x-3">
                    <input
                      type="text"
                      value={draft}
                      onChange={(e) => handleDraftChange(e.target.value)}
                      placeholder={`Message ${activePartner.personal?.firstName}...`}
                      className="flex-1 px-4 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-slate-900 bg-slate-50"
                    />
                    <button
                      type="submit"
                      disabled={!draft.trim() || sending}
                      className="px-5 py-2.5 rounded-xl text-white font-bold text-sm shadow hover:opacity-90 transition flex items-center space-x-1.5 disabled:opacity-50"
                      style={{ backgroundColor: primaryColor }}
                    >
                      <Send className="w-4 h-4" />
                      <span>Send</span>
                    </button>
                  </form>
                </>
              )}
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
