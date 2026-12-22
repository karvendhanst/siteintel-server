import mongoose from 'mongoose';
import { productSchema } from '../../modules/billing/catalog.config.js';

const schema = new mongoose.Schema({
  code: { type: String, required: true },
  version: { type: Number, required: true },
  name: String,
  type: String,
  status: String,
  amountPaise: Number,
  currency: String,
  startingPrice: Boolean,
  validityDays: Number,
  displayOrder: Number,
  scope: String,
  features: mongoose.Schema.Types.Mixed,
  limits: mongoose.Schema.Types.Mixed,
}, {
  collection: 'billing_products', minimize: false, strict: 'throw',
  timestamps: { createdAt: true, updatedAt: false }, versionKey: false,
  autoCreate: false, autoIndex: false, bufferCommands: false,
});

schema.index({ code: 1, version: -1 }, { unique: true });
schema.pre('validate', function validateProduct() {
  const { _id, createdAt, ...fields } = this.toObject({ minimize: false });
  productSchema.parse(fields);
});

export default mongoose.models.BillingProduct || mongoose.model('BillingProduct', schema);
