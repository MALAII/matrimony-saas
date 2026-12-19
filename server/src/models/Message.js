const mongoose = require('mongoose');

const MessageSchema = new mongoose.Schema({
  tenantId: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'Tenant', 
    required: true, 
    index: true 
  },
  conversationId: { 
    type: String, 
    required: true, 
    index: true 
  },
  senderId: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'User', 
    required: true 
  },
  receiverId: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'User', 
    required: true 
  },
  content: { 
    type: String, 
    required: true, 
    trim: true 
  },
  messageType: { 
    type: String, 
    enum: ['text', 'image', 'contact_card'], 
    default: 'text' 
  },
  isRead: { type: Boolean, default: false },
  readAt: { type: Date }
}, { timestamps: true });

MessageSchema.index({ tenantId: 1, conversationId: 1, createdAt: -1 });

module.exports = mongoose.model('Message', MessageSchema);
