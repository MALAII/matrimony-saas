const mongoose = require('mongoose');

const JobExecutionSchema = new mongoose.Schema(
  {
    jobName: {
      type: String,
      required: true,
      unique: true,
      trim: true
    },
    status: {
      type: String,
      enum: ['idle', 'running', 'failed'],
      default: 'idle'
    },
    ownerId: {
      type: String,
      default: null
    },
    lockedUntil: {
      type: Date,
      default: null
    },
    lastStartedAt: {
      type: Date,
      default: null
    },
    lastFinishedAt: {
      type: Date,
      default: null
    },
    lastSucceededAt: {
      type: Date,
      default: null
    },
    lastError: {
      type: String,
      default: null
    },
    lastAffectedCount: {
      type: Number,
      default: 0
    },
    lastDetails: {
      type: mongoose.Schema.Types.Mixed,
      default: {}
    },
    runCount: {
      type: Number,
      default: 0
    },
    failureCount: {
      type: Number,
      default: 0
    }
  },
  { timestamps: true }
);

module.exports = mongoose.model('JobExecution', JobExecutionSchema);
