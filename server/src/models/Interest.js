const mongoose = require('mongoose');

const InterestSchema = new mongoose.Schema({
  tenantId: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'Tenant', 
    required: true, 
    index: true 
  },
  senderId: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'User', 
    required: true, 
    index: true 
  },
  receiverId: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'User', 
    required: true, 
    index: true 
  },
  status: { 
    type: String, 
    enum: ['pending', 'accepted', 'declined', 'cancelled'], 
    default: 'pending' 
  },
  message: { type: String, maxlength: 250, default: '' }
}, { timestamps: true });

InterestSchema.index({ tenantId: 1, senderId: 1, receiverId: 1 }, { unique: true });

module.exports = mongoose.model('Interest', InterestSchema);
