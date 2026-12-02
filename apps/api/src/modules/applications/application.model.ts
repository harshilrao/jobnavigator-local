import mongoose, { Schema, type Types } from 'mongoose';
import { ApplicationStatusSchema, type ApplicationProvider, type ApplicationStatus } from '@jobnavigator/shared';

interface ApplicationEvent {
  status: ApplicationStatus;
  at: Date;
  message: string;
  sourceUrl?: string;
}

export interface ApplicationRecord {
  _id: Types.ObjectId;
  ownerId: Types.ObjectId;
  jobId: Types.ObjectId;
  title: string;
  company?: string;
  source: string;
  url?: string;
  provider?: ApplicationProvider;
  targetKey?: string;
  status: ApplicationStatus;
  resumeId?: Types.ObjectId;
  coverLetterId?: Types.ObjectId;
  notes?: string;
  answers?: string;
  lease?: string;
  timeline: ApplicationEvent[];
  createdAt: Date;
  updatedAt: Date;
}

const schema = new Schema<ApplicationRecord>({
  ownerId: { type: Schema.Types.ObjectId, required: true },
  jobId: { type: Schema.Types.ObjectId, required: true },
  title: { type: String, required: true },
  company: String,
  source: { type: String, required: true },
  url: String,
  provider: { type: String, enum: ['greenhouse', 'lever'] },
  targetKey: String,
  status: { type: String, enum: ApplicationStatusSchema.options, required: true },
  resumeId: Schema.Types.ObjectId,
  coverLetterId: Schema.Types.ObjectId,
  notes: String,
  answers: String,
  lease: String,
  timeline: [{ _id: false, status: String, at: Date, message: String, sourceUrl: String }],
}, { timestamps: true });

schema.index({ ownerId: 1, jobId: 1 }, { unique: true });
schema.index({ ownerId: 1, targetKey: 1 }, {
  unique: true,
  partialFilterExpression: { targetKey: { $type: 'string' } },
});
schema.index({ status: 1, updatedAt: 1 });
schema.index({ ownerId: 1, updatedAt: -1 });

export const Application = mongoose.models.Application as mongoose.Model<ApplicationRecord> | undefined
  ?? mongoose.model<ApplicationRecord>('Application', schema);
